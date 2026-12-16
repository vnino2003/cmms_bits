import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PUBLIC_URL, STAFF_LOOPBACK, apiInPage } from './urls';

/*
 * Administration / Integrations → Hospital Connections, through the built UI, with two fictional
 * sandbox hospitals simulated over the real integration-v1 HTTP API (no outbound calls, no e-mail).
 */
const PASSWORD = 'E2e-Fictional-Pass-1';
// The hospital's own server calls integration-v1 through the staff host's integration path.
const API = `${STAFF_LOOPBACK}/api/integrations/v1`;
const SHOTS = 'test-results/hospital-connections';

async function signIn(page: Page, email: string) {
  // Provider staff only: hospital people are contacts without a login.
  await page.goto('/staff/login');
  await page.getByLabel(/^(Work e-mail|Email)$/).fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}
async function signOut(page: Page) {
  // Sign out is in the account menu of the top bar.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
}

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ulid = () => Array.from(randomBytes(26), (b) => B32[b % 32]).join('').replace(/^./, '0');
const fixture = () => JSON.parse(readFileSync(resolve('contracts/integration-v1/fixtures/valid/journey/01-service_request.submitted.json'), 'utf8'));

/** A fictional hospital CMMS: proposes with an invitation, collects its credential, sends requests. */
function hospital(request: APIRequestContext, systemId: string) {
  const secret = randomBytes(24).toString('base64url');
  const h = {
    systemId,
    proposalId: '',
    credential: '',
    connectionRef: '',
    async propose(invitation: string, release = '1.0-rc3') {
      const r = await request.post(`${API}/pairing/proposals`, {
        data: {
          contract_version: '1.0',
          contract_release: release,
          invitation,
          pickup_secret_sha256: createHash('sha256').update(secret).digest('hex'),
          hospital: { system_id: systemId, organization_name: `${systemId} (fictional)`, installation_label: 'Sandbox CMMS', admin_contact: { name: 'Ana Cruz (fictional)', designation: 'IT Administrator' } },
        },
      });
      if (r.status() === 201) h.proposalId = (await r.json()).proposal_id;
      return r;
    },
    async pickup() {
      const r = await request.get(`${API}/pairing/proposals/${h.proposalId}`, { headers: { 'x-pickup-secret': secret } });
      const body = await r.json();
      if (body.credential) Object.assign(h, { credential: body.credential, connectionRef: body.connection_id });
      return body;
    },
    call: (method: 'GET' | 'POST', path: string, data?: unknown) =>
      request.fetch(`${API}${path}`, { method, data, headers: { authorization: `Bearer ${h.credential}` } }),
    submission(correlation: string, siteRef = 'site-main') {
      const env = fixture();
      Object.assign(env, { message_id: ulid(), idempotency_key: `idem-${randomBytes(6).toString('hex')}`, sender_system_id: systemId, recipient_system_id: 'provider-sandbox-01', connection_id: h.connectionRef, correlation_id: correlation });
      env.data.site_ref = siteRef;
      return env;
    },
  };
  return h;
}

async function invite(page: Page, clientCode: string, site: string) {
  await page.getByRole('button', { name: 'Invite a hospital' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Invite a hospital' });
  const select = dialog.getByLabel('Client hospital');
  const value = await select.locator('option', { hasText: clientCode }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('checkbox', { name: site, exact: true }).check();
  await dialog.getByLabel(`site_ref for ${site}`).fill('site-main');
  await dialog.getByLabel('Partnership approval basis').fill('Fictional partnership memo PM-0001 (sandbox)');
  await dialog.getByRole('button', { name: 'Create invitation' }).click();
  const shown = page.getByRole('dialog', { name: 'Invitation created — shown once' });
  await expect(shown).toBeVisible();
  const token = (await shown.getByTestId('one-time-invitation').textContent())!.trim();
  expect(token).toMatch(/^inv_/);
  await page.screenshot({ path: `${SHOTS}/02-invitation-once-${clientCode}.png` });
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(token)).toHaveCount(0); // gone from the page
  return token;
}

async function activate(page: Page, systemId: string) {
  await page.reload();
  await page.getByRole('tab', { name: /Pairing proposals/ }).click();
  const card = page.locator('article', { hasText: systemId });
  await expect(card.getByText('Stated by the hospital (unverified)')).toBeVisible();
  await expect(card.getByText('Fictional partnership memo PM-0001 (sandbox)')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03-proposal-${systemId}.png`, fullPage: true });
  await card.getByRole('button', { name: 'Activate…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Activate this connection' });
  await dlg.getByLabel('How you verified the hospital').fill('Called the hospital IT office on the number in our client file (fictional)');
  const go = dlg.getByRole('button', { name: 'Activate connection' });
  await expect(go).toBeDisabled(); // independent-verification confirmation required
  await dlg.getByRole('checkbox').check();
  await go.click();
  await expect(page.getByText(/activated\. The hospital can now collect/)).toBeVisible();
}

test('Hospital Connections: invite, verify, activate, monitor, map, revoke — two isolated fictional hospitals', async ({ page, request }) => {
  const a = hospital(request, 'hospital-a-e2e-01');
  const b = hospital(request, 'hospital-b-e2e-01');

  await signIn(page, 'admin@provider.test');
  await page.getByRole('link', { name: 'Hospital connections' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Hospital Connections' })).toBeVisible();
  await expect(page.getByText('Contract 1.0-rc3 verified')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-empty.png`, fullPage: true });

  // Hospital A: invitation shown once, proposal reviewed, activated, credential collected once.
  const tokenA = await invite(page, 'HOSP-A', 'Main Campus');
  expect((await a.propose(tokenA)).status()).toBe(201);
  expect((await a.propose(tokenA)).status()).toBe(401); // single use
  expect((await a.pickup()).credential).toBeUndefined(); // nothing before activation
  await activate(page, a.systemId);
  expect((await a.pickup()).state).toBe('active');
  expect(a.credential).toMatch(/^bspi_/);
  expect((await a.pickup()).credential).toBeUndefined();

  // Release mismatch is refused without using up an invitation.
  const tokenB = await invite(page, 'HOSP-B', 'Main');
  const rc2 = await b.propose(tokenB, '1.0-rc2');
  expect(rc2.status()).toBe(400);
  expect((await rc2.json()).error.code).toBe('unsupported_version');
  expect((await b.propose(tokenB)).status()).toBe(201);
  await activate(page, b.systemId);
  await b.pickup();

  // Traffic: one in-scope request each, one out-of-scope request from A.
  expect((await a.call('POST', '/messages', a.submission('case-e2e-a-1'))).status()).toBe(200);
  const outOfScope = await a.call('POST', '/messages', a.submission('case-e2e-a-2', 'site-annex'));
  expect(outOfScope.status()).toBe(403);
  expect((await b.call('POST', '/messages', b.submission('case-e2e-b-1'))).status()).toBe(200);
  const bEvents = await (await b.call('GET', '/events?limit=200')).json();
  expect(bEvents.events.map((e: any) => e.correlation_id)).toEqual(['case-e2e-b-1']);

  // Connection list: status, sites, last communication, actionable error.
  await page.reload();
  const rowA = page.locator('tr', { hasText: a.systemId });
  await expect(rowA.getByText('Active')).toBeVisible();
  await expect(rowA.getByText('Main Campus')).toBeVisible();
  await expect(rowA.getByText('1 failed item(s)')).toBeVisible();
  await expect(rowA.getByText('forbidden_scope')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/04-connections.png`, fullPage: true });
  const html = await page.content();
  expect(html).not.toContain(a.credential);
  expect(html).not.toContain(b.credential);

  // Connection A detail.
  await rowA.getByRole('link', { name: 'Manage' }).click();
  await expect(page.getByText('Identity and authorization')).toBeVisible();
  await page.getByRole('button', { name: 'Test compatibility' }).click();
  await expect(page.getByText('Frozen contract loaded')).toBeVisible();
  await expect(page.getByText('Release pinned and served')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/05-detail-check.png`, fullPage: true });
  const received = page.locator('section[aria-label="Delivery and activity"]');
  await expect(received.getByRole('link', { name: /^SR-/ })).toHaveCount(1); // only A's case
  await expect(received.getByText('case-e2e-b-1')).toHaveCount(0);

  await page.getByRole('tab', { name: /Failed items/ }).click();
  await expect(page.getByText('403 forbidden_scope')).toBeVisible();
  await page.getByRole('button', { name: 'Mark reviewed…' }).click();
  await page.getByRole('dialog').getByLabel('What was done').fill('Told the hospital that Annex Clinic is not in the agreement (fictional)');
  await page.getByRole('dialog').getByRole('button', { name: 'Mark failed item reviewed' }).click();
  await expect(page.getByText('Failed item marked reviewed.')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/06-failures.png`, fullPage: true });

  await page.getByRole('tab', { name: /Unit mapping/ }).click();
  const unitRow = page.locator('tr', { hasText: 'u-88213' });
  await unitRow.getByRole('button', { name: 'Map…' }).click();
  const map = page.getByRole('dialog', { name: 'Map hospital unit to registered equipment' });
  await map.getByRole('radio').first().check();
  await map.getByLabel('How you verified this is the same unit').fill('Asset tag read on site with hospital biomed (fictional)');
  await map.getByRole('checkbox').check();
  await page.screenshot({ path: `${SHOTS}/07-map-dialog.png` });
  await map.getByRole('button', { name: 'Map hospital unit to registered equipment' }).click();
  await expect(page.getByText('Hospital unit u-88213 mapped.')).toBeVisible();
  await expect(page.locator('section[aria-label="Unit mapping"] tr', { hasText: 'u-88213' }).getByRole('button', { name: 'Remove…' })).toBeVisible();

  // Revoke A: its credential stops at once; B keeps working.
  await page.getByRole('button', { name: 'Revoke' }).click();
  const rev = page.getByRole('dialog', { name: 'Revoke connection' });
  await rev.getByLabel('Reason').fill('Sandbox end of test');
  await rev.getByRole('checkbox').check();
  await rev.getByRole('button', { name: 'Revoke connection' }).click();
  await expect(page.getByText('Connection revoked. Its credential no longer works.')).toBeVisible();
  expect((await a.call('GET', '/health')).status()).toBe(401);
  expect((await b.call('GET', '/capabilities')).status()).toBe(200);
  await page.screenshot({ path: `${SHOTS}/08-revoked.png`, fullPage: true });
  await signOut(page);

  // Unauthorized: a coordinator sees no entry and the server refuses the operations.
  await signIn(page, 'coord@provider.test');
  await expect(page.getByRole('link', { name: 'Hospital connections' })).toHaveCount(0);
  await page.goto('/admin/integrations');
  await expect(page.getByRole('heading', { name: 'Hospital Connections' })).toHaveCount(0);
  const denied = await apiInPage(page, 'GET', '/api/v1/integrations');
  expect(denied.status).toBe(403);
  await signOut(page);

  // Old client sign-in addresses are ordinary not-found pages on either app; the public inquiry keeps working.
  await page.goto('/client/login');
  await expect(page.getByTestId('staff-not-found')).toBeVisible();
  await page.goto(`${PUBLIC_URL}/client/login`);
  await expect(page.getByTestId('public-not-found')).toBeVisible();
  await page.goto(`${PUBLIC_URL}/inquiry`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
