import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';
import { ROLE_PERMISSIONS } from '@bsp/shared';
import { ROLE_NOTE } from './showcase-accounts';

/**
 * Moves the EXISTING showcase database to the four-role model (docs/18) without recreating it:
 * every record, upload, document and audit entry stays. Showcase only; never the demo database.
 *
 *   npm run showcase:four-roles -w backend
 *
 * 1. Applies pending migrations (010 adds authorizations and retires the catalog review queue).
 * 2. Moves each holder of a retired role through the real admin API (move-role, with a basis), the same
 *    way an administrator would; a former Technical reviewer's review duty is carried over as an
 *    explicit authorization. The showcase "senior engineer" with signatory scopes becomes a Service manager.
 * 3. Adds one walkthrough request (idempotent) that a single person can carry through every role.
 * 4. Rewrites the account descriptions in the credentials file. The password line is kept as it is and
 *    is never printed.
 */
// SHOWCASE_DATA_DIR: build the showcase in another folder (then swap it in); default backend/data.
const DATA = process.env.SHOWCASE_DATA_DIR ? resolve(process.env.SHOWCASE_DATA_DIR) : resolve(SERVER_ROOT, 'data');
const file = resolve(DATA, 'provider-showcase.db.gz');
const uploads = resolve(DATA, 'showcase-uploads');
const credFile = resolve(DATA, 'showcase-credentials.txt');
if (!file.endsWith('provider-showcase.db.gz') || file.endsWith('provider-demo.db.gz')) throw new Error('Refusing: wrong target');
if (!existsSync(file) || !existsSync(credFile)) {
  console.log('No showcase database or credentials file. Create one with: npm run demo:showcase');
  process.exit(0);
}
const cred = readFileSync(credFile, 'utf8');
const pwLine = cred.split('\n').find((l) => /Password for every showcase account:/.test(l));
const password = pwLine?.split('Password for every showcase account:')[1]?.trim();
if (!password) throw new Error('The credentials file has no password line');

const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: uploads, databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });
const WALK = 'WALKTHROUGH: calibration of one infusion pump, followed through every role';

try {
  await migrate(db);
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  const login = async (email: string) => {
    const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email, password }) });
    if (res.status !== 200) throw new Error(`login ${email} failed ${res.status}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, data?: unknown) => {
      const r = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : null;
    };
    return { get: (p: string) => call('GET', p), post: (p: string, d: unknown = {}) => call('POST', p, d), put: (p: string, d: unknown = {}) => call('PUT', p, d) };
  };
  const admin = await login('admin@provider.test');
  const users = (await admin.get('/admin/users')).items.filter((u: any) => u.kind === 'provider' && u.is_active);
  const basis = 'Showcase: four-role model';
  const moved: string[] = [];
  for (const u of users) {
    const roles = u.roles.map((r: any) => r.role) as string[];
    const retired = roles.filter((r) => !(r in { provider_admin: 1, coordinator: 1, service_manager: 1, technician: 1 }) && r in ROLE_PERMISSIONS);
    if (retired.length) {
      const p = await admin.get(`/admin/users/${u.id}/move-preview`);
      await admin.post(`/admin/users/${u.id}/move-role`, { roles: p.suggested_roles, carry_review: p.carry_review, basis });
      moved.push(`${u.email}: ${retired.join(', ')} → ${p.suggested_roles.join(', ')}${p.carry_review ? ' (+ technical review authorization)' : ''}`);
    } else if (u.email === 'signatory@provider.test' && !roles.includes('service_manager')) {
      // Showcase only: the earlier "senior engineer" (technician + signatory scopes) becomes a Service manager.
      await admin.put(`/admin/users/${u.id}/roles`, { roles: ['service_manager'], basis });
      moved.push(`${u.email}: ${roles.join(', ')} → service_manager (signatory scopes kept)`);
    }
  }

  // A walkthrough request at the very start, for one person to follow across the roles (docs/18 §9).
  const [exists] = await db.tx((q) => q.query('select 1 from service_requests where description = $1', [WALK]));
  let walkthrough = 'already present';
  if (!exists) {
    const [pick] = await db.tx((q) =>
      q.query<{ id: string; client_org_id: string; site_id: string; serial_no: string; requester: string | null }>(
        `select e.id, e.client_org_id, e.site_id, e.serial_no,
                (select u.id from users u join client_authorities a on a.user_id = u.id where a.client_org_id = e.client_org_id and a.kind = 'requester' and a.revoked_at is null limit 1) as requester
           from client_equipment e join models m on m.id = e.model_id
          where e.status = 'active' and m.name ilike '%IP-100%'
            and not exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))
            and not exists (select 1 from request_lines l join service_requests r on r.id = l.request_id where l.equipment_id = e.id and r.status not in ('completed','declined','withdrawn'))
          order by e.serial_no limit 1`,
      ),
    );
    if (pick) {
      const coord = await login('coord@provider.test');
      const r = await coord.post('/requests', {
        client_org_id: pick.client_org_id,
        channel: 'phone',
        channel_evidence: 'Call from the ICU head nurse',
        requester_name: 'Walkthrough requester',
        requested_by_user_id: pick.requester,
        site_id: pick.site_id,
        description: WALK,
        lines: [{ equipment_id: pick.id, service_type: 'calibration', service_location: 'on_site' }],
      });
      walkthrough = `created for unit ${pick.serial_no} (request ${r.number ?? r.id})`;
    } else walkthrough = 'skipped: no free infusion pump found';
  }

  // Account descriptions (the password line is copied unchanged and never printed).
  const accounts = users.map((u: any) => u.email as string).filter((e: string) => e.endsWith('@provider.test')).sort();
  const key = (e: string) => ({ 'sales@provider.test': 'commercial' })[e] ?? e.split('@')[0]!;
  const lines = [
    'FICTIONAL SHOWCASE ACCOUNTS (provider-showcase.db.gz only; not the demo database; not for real use)',
    pwLine!.trim(),
    '',
    'Four roles (docs/18). Review and signing are authorizations, shown in brackets.',
    ...accounts.map((e: string) => `${e.padEnd(30)} ${ROLE_NOTE[key(e)] ?? ''}`),
    '',
    'Walkthrough: see docs/18-FOUR-ROLES-AND-FIELD-WORK.md §9 (request "WALKTHROUGH …").',
  ];
  writeFileSync(credFile, lines.join('\n') + '\n');
  console.log(`Showcase moved to the four-role model.\n${moved.map((m) => `  ${m}`).join('\n') || '  (no account needed a move)'}\nWalkthrough request: ${walkthrough}\nAccount descriptions rewritten in ${credFile} (password unchanged, not printed).`);
} finally {
  await db.close();
}
