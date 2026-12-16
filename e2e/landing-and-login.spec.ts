import { expect, test, type Page } from '@playwright/test';
import { PUBLIC_URL, STAFF_LOOPBACK, STAFF_URL, apiInPage } from './urls';

/*
 * Public website and staff application as two apps on two host names (docs/10), and the staff
 * sign-in (the only login; hospital people are contacts without a login). Fictional e2e accounts only. Screenshots go to
 * test-results/landing/ for review.
 */
const PASSWORD = 'E2e-Fictional-Pass-1';
const SHOTS = 'test-results/landing';

async function fillSignIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
async function signOut(page: Page) {
  // Sign out is in the account menu of the top bar.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
}
/** No horizontal overflow at the current viewport. */
async function noOverflow(page: Page) {
  const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(o).toBeLessThanOrEqual(0);
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('public website: sections and CTAs, only public API calls, no session, no staff link, no overflow (desktop and mobile)', async ({ page, context }) => {
  // Every API call the public website makes, across all its pages.
  const apiCalls: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) apiCalls.push(`${u.host}${u.pathname}`);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  const res = await page.goto(`${PUBLIC_URL}/`);
  expect(res?.headers()['cache-control']).toContain('no-store');
  await expect(page).toHaveTitle(/Biomedical equipment services/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Biomedical equipment service');
  for (const h of ['Our biomedical equipment services', 'On site or in the laboratory', 'How service works', 'Documents and reports', 'About this service desk', 'Get a quote for your equipment'])
    await expect(page.getByRole('heading', { name: h })).toBeVisible();
  for (const h of ['Calibration and testing', 'Repair', 'Preventive maintenance', 'Electrical safety testing', 'Technical support', 'Training'])
    await expect(page.getByRole('heading', { level: 3, name: h, exact: true })).toBeVisible();
  await expect(page.locator('#maintenance')).toContainText('a calibration certificate is quoted as its own line');
  // No client portal, nothing from the staff workspace, no demo credentials, no claims, no staff link.
  const body = (await page.locator('body').innerText()).toLowerCase();
  for (const bad of ['client portal', 'apply for client access', 'password:', 'e2e-fictional', 'sr-2', 'job-', 'testimonial', 'iso/iec', '17025', 'accredited by', 'certified by', 'trusted by', 'go to workspace', 'sign in'])
    expect(body).not.toContain(bad);
  expect(body).toContain('not to this software');
  await expect(page.getByRole('link', { name: 'Staff access' })).toHaveCount(0);
  await noOverflow(page);
  await page.screenshot({ path: `${SHOTS}/01-landing-desktop.png`, fullPage: true });

  // CTAs: quote, training, contact (all on the public host)
  await page.getByRole('banner').getByRole('link', { name: 'Request a quote' }).click();
  await expect(page).toHaveURL(`${PUBLIC_URL}/inquiry`);
  await page.goto(`${PUBLIC_URL}/`);
  await page.getByRole('banner').getByRole('link', { name: 'Training' }).click();
  await expect(page).toHaveURL(`${PUBLIC_URL}/training`);
  await expect(page.getByTestId('training-list')).toBeVisible();
  await page.goto(`${PUBLIC_URL}/`);
  await page.getByRole('banner').getByRole('link', { name: 'Contact' }).click();
  await expect(page).toHaveURL(`${PUBLIC_URL}/contact`);

  // Mobile: menu opens with focus inside, Escape closes and returns focus, no overflow.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${PUBLIC_URL}/`);
  await noOverflow(page);
  const menu = page.getByRole('button', { name: 'Menu' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  const panel = page.locator('#site-menu');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Services' })).toBeFocused();
  await expect(panel.getByRole('link', { name: 'Staff access' })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/02-landing-mobile-menu.png` });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Menu' })).toBeFocused();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.locator('#site-menu').getByRole('link', { name: 'How it works' }).click();
  await expect(page.locator('#site-menu')).toHaveCount(0);
  await expect(page).toHaveURL(/#process$/);
  for (const p of ['/training', '/contact', '/inquiry']) {
    await page.goto(`${PUBLIC_URL}${p}`);
    await noOverflow(page);
  }
  await page.screenshot({ path: `${SHOTS}/03-training-mobile.png`, fullPage: true });

  // Reduced motion: everything is visible without scrolling through it.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${PUBLIC_URL}/`);
  await expect(page.locator('#documents dt').first()).toHaveCSS('opacity', '1');
  await expect(page.locator('.site-reveal-ready')).toHaveCount(0);

  // The public website called only the public API, on its own host, and holds no cookie at all.
  expect(apiCalls.length).toBeGreaterThan(0);
  for (const c of apiCalls) expect(c).toMatch(new RegExp(`^${esc(new URL(PUBLIC_URL).host)}/api/v1/public(/|$)`));
  expect(await context.cookies(PUBLIC_URL)).toEqual([]);
});

test('two hosts: per-surface API, SPA fallback, moved and not-found pages, loopback redirect', async ({ page, request, context }) => {
  // Public host: the public API answers; staff API paths are JSON 404 (never the SPA's HTML).
  await page.goto(`${PUBLIC_URL}/`);
  expect((await apiInPage(page, 'GET', '/api/v1/public/info')).status).toBe(200);
  expect((await apiInPage(page, 'GET', '/api/v1/health')).status).toBe(200);
  for (const p of ['/api/v1/me', '/api/v1/jobs', '/api/v1/auth/login', '/api/v1/email/config', '/api/integrations/v1/capabilities', '/api/v2/anything']) {
    const r = await apiInPage(page, 'GET', p);
    expect(r.status, p).toBe(404);
    expect(r.contentType, p).toContain('application/json');
  }
  // No sign-in on the public host, so no session cookie can ever be set there.
  const loginOnPublic = await apiInPage(page, 'POST', '/api/v1/auth/login', { email: 'admin@provider.test', password: PASSWORD });
  expect(loginOnPublic.status).toBe(404);
  expect(await context.cookies(PUBLIC_URL)).toEqual([]);
  // The public page cannot call the staff API on the staff host either (cross-origin, no CORS).
  const cross = await apiInPage(page, 'POST', `${STAFF_URL}/api/v1/auth/login`, { email: 'admin@provider.test', password: PASSWORD });
  expect(cross.status).toBe(0);
  expect(await context.cookies(STAFF_URL)).toEqual([]);

  // Staff host: unknown API paths are JSON 404 too; anonymous staff calls are 401.
  await page.goto(`${STAFF_URL}/staff/login`);
  const v2 = await apiInPage(page, 'GET', '/api/v2/anything');
  expect(v2.status).toBe(404);
  expect(v2.contentType).toContain('application/json');
  expect((await apiInPage(page, 'GET', '/api/v1/me')).status).toBe(401);
  expect((await apiInPage(page, 'GET', '/api/v1/jobs')).status).toBe(401);
  // A deep link gets the staff SPA (fallback), never cached.
  const deep = await request.get(`${STAFF_LOOPBACK}/jobs/does-not-matter`);
  expect(deep.status()).toBe(200);
  expect(await deep.text()).toContain('Staff workspace');
  expect(deep.headers()['cache-control']).toContain('no-store');

  // Former staff addresses on the public host: a "moved" page linking to the CONFIGURED staff origin;
  // no sign-in form, no workspace, no automatic redirect, no query reused.
  for (const p of ['/app', '/staff/login', '/jobs/123', '/settings/email', '/admin/integrations']) {
    await page.goto(`${PUBLIC_URL}${p}?next=https://evil.example/`);
    await expect(page.getByTestId('staff-moved')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`^${esc(PUBLIC_URL)}${esc(p)}`));
    await expect(page.getByRole('link', { name: 'Open the staff application' })).toHaveAttribute('href', `${STAFF_URL}${p}`);
    await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  }
  await page.screenshot({ path: `${SHOTS}/06-staff-moved.png`, fullPage: true });
  await page.goto(`${PUBLIC_URL}/no-such-page`);
  await expect(page.getByTestId('public-not-found')).toBeVisible();

  // Staff host: public-website and unknown addresses get a notice (with a link to the public origin).
  await page.goto(`${STAFF_URL}/inquiry`);
  await expect(page.getByTestId('staff-public-site')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the public website' })).toHaveAttribute('href', `${PUBLIC_URL}/`);
  await page.goto(`${STAFF_URL}/no-such-page`);
  await expect(page.getByTestId('staff-not-found')).toBeVisible();
  await page.goto(`${STAFF_URL}/`);
  await expect(page).toHaveURL(new RegExp(`^${esc(STAFF_URL)}/staff/login\\?next=`));

  // A bare loopback address is sent to the configured host name (same path), so cookies stay per host.
  const loop = await request.get('http://localhost:5185/jobs?queue=review', { headers: { accept: 'text/html' }, maxRedirects: 0 });
  expect(loop.status()).toBe(302);
  expect(loop.headers()['location']).toBe(`${STAFF_URL}/jobs?queue=review`);
});

test('old client addresses not found, safe staff sign-in, host-only staff cookie, deep links', async ({ page, context }) => {
  // Addresses of the removed client sign-in are ordinary unknown pages on both apps: the normal
  // not-found page, no redirect, nothing that leads into the workspace.
  for (const p of ['/client/login', '/client/anything', '/apply', '/portal/requests', '/portal-retired']) {
    await page.goto(`${PUBLIC_URL}${p}`);
    await expect(page).toHaveURL(`${PUBLIC_URL}${p}`);
    await expect(page.getByTestId('public-not-found')).toBeVisible();
    await page.goto(`${STAFF_URL}${p}`);
    await expect(page).toHaveURL(`${STAFF_URL}${p}`);
    await expect(page.getByTestId('staff-not-found')).toBeVisible();
  }
  await page.screenshot({ path: `${SHOTS}/04-old-client-address-not-found.png`, fullPage: true });
  // /login is the staff sign-in (no chooser).
  await page.goto('/login');
  await expect(page).toHaveURL(`${STAFF_URL}/staff/login`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staff sign-in');
  await expect(page.getByText('There is no self-registration')).toBeVisible();
  // Its links to quotation/training/contact go to the PUBLIC origin.
  await expect(page.getByRole('link', { name: 'register for training' })).toHaveAttribute('href', `${PUBLIC_URL}/training`);

  // A hospital contact has no password, so signing in fails like any wrong password and creates no session.
  await fillSignIn(page, 'requester@hospital-a.test');
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
  expect((await apiInPage(page, 'GET', '/api/v1/me')).status).toBe(401);
  await page.screenshot({ path: `${SHOTS}/05-client-account-refused.png`, fullPage: true });
  const refused = await apiInPage(page, 'POST', '/api/v1/auth/login', { email: 'approver@hospital-a.test', password: PASSWORD });
  expect(refused.status).toBe(401);
  expect((await apiInPage(page, 'GET', '/api/v1/me')).status).toBe(401);

  // Open-redirect attempts fall back to the workspace home on the staff origin.
  for (const evil of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', '/%2F%2Fevil.example', `${PUBLIC_URL}/`]) {
    await page.goto(`/staff/login?next=${encodeURIComponent(evil)}`);
    await fillSignIn(page, 'ops@provider.test');
    await expect(page).toHaveURL(`${STAFF_URL}/app`);
    await signOut(page);
    await expect(page).toHaveURL(/\/staff\/login$/);
  }

  // Deep link while signed out → staff sign-in → back to the exact page; a query parameter grants nothing.
  await page.goto('/jobs?queue=review');
  await expect(page).toHaveURL(/\/staff\/login\?next=/);
  await fillSignIn(page, 'reviewer@provider.test');
  await expect(page).toHaveURL(`${STAFF_URL}/jobs?queue=review`);
  // The session cookie is host-only on the staff host: the public website never receives it.
  const staffCookies = await context.cookies(STAFF_URL);
  const session = staffCookies.find((c) => c.name === 'bsp_session');
  expect(session).toMatchObject({ domain: 'staff.localhost', httpOnly: true, sameSite: 'Lax', path: '/' });
  expect((await context.cookies(PUBLIC_URL)).find((c) => c.name === 'bsp_session')).toBeUndefined();
  await page.goto('/settings/email?role=provider_admin');
  await expect(page.getByRole('heading', { name: 'Company e-mail & outbox' })).toHaveCount(0);
  expect((await apiInPage(page, 'GET', '/api/v1/email/config')).status).toBe(403);
  // Protected document download: needs the staff session (signed out: 401) and stays on the staff host.
  expect((await apiInPage(page, 'GET', '/api/v1/files/00000000-0000-0000-0000-000000000000')).status).toBe(404);
  await signOut(page);
  expect((await apiInPage(page, 'GET', '/api/v1/files/00000000-0000-0000-0000-000000000000')).status).toBe(401);
  // Signed in on staff, the public website still has no session and no protected API.
  await page.goto(`${PUBLIC_URL}/`);
  expect((await apiInPage(page, 'GET', '/api/v1/me')).status).toBe(404);
  await page.goto('/staff/login');
  // After sign-out, Back does not show a workspace page.
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('forced password change and session revocation (fictional account made for this test)', async ({ page, browser }) => {
  await page.goto('/staff/login');
  await fillSignIn(page, 'admin@provider.test');
  await expect(page).toHaveURL(/\/app$/);
  const email = `e2e-new-${Date.now()}@provider.test`;
  const made = await apiInPage(page, 'POST', '/api/v1/admin/users', { kind: 'provider', email, full_name: 'E2E New Staff (fictional)', roles: ['coordinator'], role_basis: 'E2E designation (fictional)' });
  expect(made.status).toBe(201);
  const created = made.body;
  const temp = created.temporary_password as string;
  // A client person is never a login: the staff-account form refuses one without designations, and
  // with designations it creates a contact without a password (backend test staff-login.test.ts).
  const client = await apiInPage(page, 'POST', '/api/v1/admin/users', { kind: 'client', email: `e2e-contact-${Date.now()}@hospital-a.test`, full_name: 'E2E Contact (fictional)' });
  // (Since docs/16 the account administrator holds no client authority at all: 403.)
  expect([400, 403, 422]).toContain(client.status);

  // The new staff member signs in elsewhere (own browser context) and must change the password first.
  const other = await browser.newContext({ baseURL: STAFF_URL });
  const p2 = await other.newPage();
  await p2.goto('/staff/login?next=%2Fbilling');
  await fillSignIn(p2, email, temp);
  await expect(p2).toHaveURL(`${STAFF_URL}/change-password`);
  await p2.goto('/billing');
  await expect(p2).toHaveURL(`${STAFF_URL}/change-password`);
  await p2.locator('input[autocomplete="current-password"]').fill(temp);
  await p2.locator('input[autocomplete="new-password"]').nth(0).fill('E2e-Chosen-Pass-22');
  await p2.locator('input[autocomplete="new-password"]').nth(1).fill('E2e-Chosen-Pass-22');
  await p2.getByRole('button', { name: /change password|save/i }).click();
  await expect(p2).toHaveURL(/\/app$/);
  await p2.goto('/billing');
  await expect(p2.getByRole('button', { name: 'Account menu' })).toBeVisible();

  // The administrator resets that password: every session of the account is revoked at once.
  const reset = await apiInPage(page, 'POST', `/api/v1/admin/users/${created.id}/reset-password`, {});
  expect(reset.status).toBe(200);
  await p2.goto('/billing');
  await expect(p2).toHaveURL(new RegExp(`^${esc(STAFF_URL)}/staff/login\\?next=(%2F|/)billing$`));
  await other.close();

  // Staff workspace on a phone: shell and dashboard fit without horizontal overflow.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/app');
  await noOverflow(page);
  await page.screenshot({ path: `${SHOTS}/07-staff-mobile.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await signOut(page);
});
