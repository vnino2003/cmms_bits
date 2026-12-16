/**
 * integration-v1 SANDBOX tool (fictional data only; never against production or a real client).
 * Talks HTTP to a RUNNING provider server, like a real adapter would.
 *
 *   Environment: BSP_API (default http://127.0.0.1:8788), BSP_ADMIN_EMAIL, BSP_ADMIN_PASSWORD
 *   (a provider administrator of the sandbox database; never printed).
 *
 *   npm run integration -- status
 *   npm run integration -- invite --org HOSP-A --site "Main Campus=site-main" [--basis "..."] [--hours 72]
 *   npm run integration -- activate --proposal pp-xxxx --note "how the hospital was verified"
 *   npm run integration -- set-status --connection conn-xxxx --status suspended|active|revoked --reason "..."
 *   npm run integration -- fake-hospital        full milestone-1 run with a simulated hospital (PASS/FAIL list)
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACT_DIR, ulid } from '../integration/contract';

const API = (process.env.BSP_API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i > 0 ? args[i + 1] : undefined;
};
const need = (name: string) => {
  const v = opt(name);
  if (!v) throw new Error(`--${name} is required`);
  return v;
};

if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API) && process.env.BSP_SANDBOX_REMOTE !== 'yes') {
  throw new Error(`Refusing: ${API} is not a local sandbox address (set BSP_SANDBOX_REMOTE=yes only for a test environment you control).`);
}

let cookie = '';
async function admin(method: string, path: string, body?: unknown) {
  if (!cookie) {
    const email = process.env.BSP_ADMIN_EMAIL;
    const password = process.env.BSP_ADMIN_PASSWORD;
    if (!email || !password) throw new Error('Set BSP_ADMIN_EMAIL and BSP_ADMIN_PASSWORD (sandbox provider administrator)');
    const r = await fetch(`${API}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email, password }) });
    if (!r.ok) throw new Error(`admin login failed (${r.status})`);
    cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  }
  const r = await fetch(`${API}/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  const json = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(json?.error ?? json)}`);
  return json;
}

async function integ(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${API}/api/integrations/v1${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error' });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

async function invite(orgCode: string, sitePairs: string[], basis: string, hours: number) {
  const clients = await admin('GET', '/clients');
  const org = (clients.items ?? clients).find((o: any) => o.code === orgCode);
  if (!org) throw new Error(`client org ${orgCode} not found`);
  const detail = await admin('GET', `/clients/${org.id}`);
  const sites = sitePairs.map((p) => {
    const [name, ref] = p.split('=');
    const s = detail.sites.find((x: any) => x.name === name);
    if (!s || !ref) throw new Error(`site "${p}" not found (use "Site name=site_ref")`);
    return { site_id: s.id, site_ref: ref };
  });
  return admin('POST', '/integrations/invitations', { client_org_id: org.id, sites, approval_basis: basis, expires_in_hours: hours });
}

async function activate(proposalRef: string, note: string) {
  const s = await admin('GET', '/integrations');
  const p = s.proposals.find((x: any) => x.proposal_ref === proposalRef);
  if (!p) throw new Error(`proposal ${proposalRef} not found`);
  return admin('POST', `/integrations/proposals/${p.id}/activate`, { verification_note: note });
}

async function fakeHospital() {
  const results: [string, boolean, string][] = [];
  const ok = (name: string, pass: boolean, detail = '') => {
    results.push([name, pass, detail]);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  };
  const systemId = `hospital-sandbox-${randomBytes(3).toString('hex')}`;
  // Provider admin side.
  const inv = await invite('HOSP-A', ['Main Campus=site-main'], 'Fictional partnership approval (sandbox run)', 2);
  // Hospital side: proposal with its own pickup secret.
  const secret = randomBytes(24).toString('base64url');
  const prop = await integ('POST', '/pairing/proposals', {
    contract_version: '1.0',
    contract_release: '1.0-rc3',
    invitation: inv.invitation,
    pickup_secret_sha256: createHash('sha256').update(secret).digest('hex'),
    hospital: { system_id: systemId, organization_name: 'Hospital A (fictional)', installation_label: 'Sandbox fake hospital', admin_contact: { name: 'Gil Uy (fictional)', designation: 'IT Administrator' } },
  });
  ok('pairing proposal accepted as pending_verification', prop.status === 201 && prop.body.state === 'pending_verification', prop.body?.proposal_id);
  const early = await integ('GET', `/pairing/proposals/${prop.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  ok('no credential before provider activation', early.body.state === 'pending_verification' && !early.body.credential);
  await activate(prop.body.proposal_id, 'Sandbox: verified by the operator running this script (fictional)');
  const got = await integ('GET', `/pairing/proposals/${prop.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  const credential: string = got.body.credential;
  const conn: string = got.body.connection_id;
  ok('1. paired: credential collected once', got.body.state === 'active' && !!credential, `${conn}, ${got.body.credential_hint}`);
  const second = await integ('GET', `/pairing/proposals/${prop.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  ok('   credential not shown again', !second.body.credential);
  const auth = { authorization: `Bearer ${credential}` };
  const cap = await integ('GET', '/capabilities', undefined, auth);
  ok('   capabilities pin 1.0-rc3 with the agreed site', cap.body.contract_release === '1.0-rc3' && cap.body.site_refs?.[0]?.site_ref === 'site-main');

  const env = JSON.parse(readFileSync(join(CONTRACT_DIR, 'fixtures/valid/journey/01-service_request.submitted.json'), 'utf8'));
  Object.assign(env, { message_id: ulid(), idempotency_key: `idem-${randomBytes(6).toString('hex')}`, sender_system_id: systemId, recipient_system_id: cap.body.provider_system_id, connection_id: conn, correlation_id: `case-${systemId}-0001` });
  const sent = await integ('POST', '/messages', env, auth);
  ok('2-3. service request applied, one provider case', sent.status === 200 && sent.body.result === 'business_applied' && !sent.body.duplicate, sent.body.references?.provider_request);
  const page = await integ('GET', '/events?limit=50', undefined, auth);
  const received = page.body.events?.find((e: any) => e.correlation_id === env.correlation_id && e.event_type === 'service_request.received');
  ok('4. acknowledgment event received', !!received && received.data.provider_reference === sent.body.references?.provider_request, received ? received.data.lines.map((l: any) => `${l.line_ref}:${l.equipment_match}`).join(', ') : 'missing');
  const ack = await integ('POST', '/events/ack', { cursor: page.body.next_cursor }, auth);
  ok('   events acknowledged', ack.status === 204);
  const retry = await integ('POST', '/messages', env, auth);
  ok('5. retry (same message) → stored result, duplicate', retry.status === 200 && retry.body.duplicate === true && retry.body.references?.provider_request === sent.body.references?.provider_request);
  const renewed = await integ('POST', '/messages', { ...env, message_id: ulid(), idempotency_key: `idem-${randomBytes(6).toString('hex')}` }, auth);
  ok('   same case under a new message id → same case', renewed.status === 200 && renewed.body.references?.provider_request === sent.body.references?.provider_request);
  const after = await integ('GET', `/events?after=${page.body.next_cursor}`, undefined, auth);
  ok('   no second acknowledgment event', after.body.events?.length === 0);
  const wrongCred = await integ('POST', '/messages', env, { authorization: `Bearer bspi_${randomBytes(30).toString('base64url')}` });
  ok('6. wrong credential → 401 unauthorized', wrongCred.status === 401 && wrongCred.body.error?.code === 'unauthorized');
  const wrongSite = await integ('POST', '/messages', { ...env, message_id: ulid(), idempotency_key: `idem-${randomBytes(6).toString('hex')}`, correlation_id: `case-${systemId}-0002`, data: { ...env.data, site_ref: 'site-annex' } }, auth);
  ok('   site outside the agreed scope → 403 forbidden_scope', wrongSite.status === 403 && wrongSite.body.error?.code === 'forbidden_scope');
  const wrongConn = await integ('POST', '/messages', { ...env, message_id: ulid(), connection_id: 'conn-not-mine' }, auth);
  ok('   envelope for another connection → 403 identity_mismatch', wrongConn.status === 403 && wrongConn.body.error?.code === 'identity_mismatch');
  const failed = results.filter((r) => !r[1]).length;
  console.log(failed ? `\n${failed} check(s) FAILED` : `\nMilestone 1 sandbox run: all ${results.length} checks passed (connection ${conn}, provider case ${sent.body.references?.provider_request}).`);
  process.exitCode = failed ? 1 : 0;
}

switch (cmd) {
  case 'status':
    console.log(JSON.stringify(await admin('GET', '/integrations'), null, 2));
    break;
  case 'invite': {
    const sites = args.flatMap((a, i) => (a === '--site' ? [args[i + 1]!] : []));
    const r = await invite(need('org'), sites, opt('basis') ?? 'Fictional partnership approval (sandbox)', Number(opt('hours') ?? 72));
    console.log(`Invitation (shown once; give it to the hospital administrator through an approved channel):\n  ${r.invitation}\nexpires_at ${r.expires_at}, provider_system_id ${r.provider_system_id}, contract_release ${r.contract_release}`);
    break;
  }
  case 'activate':
    console.log(JSON.stringify(await activate(need('proposal'), need('note'))));
    break;
  case 'set-status': {
    const s = await admin('GET', '/integrations');
    const k = s.connections.find((x: any) => x.connection_ref === need('connection'));
    if (!k) throw new Error('connection not found');
    console.log(JSON.stringify(await admin('POST', `/integrations/connections/${k.id}/status`, { status: need('status'), reason: need('reason') })));
    break;
  }
  case 'fake-hospital':
    await fakeHospital();
    break;
  default:
    console.log('Commands: status | invite | activate | set-status | fake-hospital (see the header of this file)');
}
