import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';
import { ROLE_NOTE, SHOWCASE_ACCOUNTS } from './showcase-accounts';

/**
 * Moves the EXISTING showcase database to the six-role model (docs/20) without recreating it: every
 * record, upload, document and audit entry stays. Showcase only; never the demo database.
 *
 *   npm run showcase:six-roles -w backend
 *
 * 1. Applies pending migrations (012 turns active review authorizations and signatory scopes into the
 *    Technical reviewer and Authorized signatory roles).
 * 2. Through the real admin API (audited, the way an administrator would): reviewer@ becomes only a
 *    Technical reviewer, signatory@ only an Authorized signatory, ops@ only a Service manager.
 * 3. One account per role: the extra showcase accounts are DEACTIVATED (not deleted; their history stays).
 *    Their open jobs are first reassigned to a technician by the coordinator, so nothing is left hanging.
 * 4. Rewrites the account list in the credentials file. The password line is copied unchanged, never printed.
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
// SHOWCASE_PW_FROM: another copy of the credentials file to take the password line from (e.g. a backup).
const cred = readFileSync(process.env.SHOWCASE_PW_FROM ?? credFile, 'utf8');
const pwLine = cred.split('\n').find((l) => /Password for every showcase account:/.test(l));
const password = pwLine?.split('Password for every showcase account:')[1]?.trim();
if (!password) throw new Error('The credentials file has no password line');

const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: uploads, databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });
const TARGET: Record<string, string[]> = { 'reviewer@provider.test': ['reviewer'], 'signatory@provider.test': ['signatory'], 'ops@provider.test': ['service_manager'] };
const EXTRA = ['sales@provider.test', 'custody@provider.test', 'billing@provider.test', 'quality@provider.test', 'revsign@provider.test'];
const BASIS = 'Showcase: six-role model, one account per role';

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
  const coord = await login('coord@provider.test');
  const all = (await admin.get('/admin/users')).items.filter((u: any) => u.kind === 'provider');
  const byEmail = (e: string) => all.find((u: any) => u.email === e);
  const done: string[] = [];

  for (const [email, roles] of Object.entries(TARGET)) {
    const u = byEmail(email);
    if (!u?.is_active) continue;
    const now = u.roles.map((r: any) => r.role).sort();
    if (JSON.stringify(now) === JSON.stringify([...roles].sort())) continue;
    await admin.put(`/admin/users/${u.id}/roles`, { roles, basis: BASIS });
    done.push(`${email}: ${now.join(', ')} → ${roles.join(', ')}`);
  }

  const tech2 = byEmail('tech2@provider.test')?.is_active ? byEmail('tech2@provider.test') : byEmail('tech1@provider.test');
  for (const email of EXTRA) {
    const u = byEmail(email);
    if (!u?.is_active) continue;
    const open = await db.tx((q) => q.query<{ id: string; number: string }>(`select id, number from service_jobs where assignee_user_id = $1 and status not in ('closed','closed_with_exception','cancelled','reviewed','awaiting_review')`, [u.id]));
    for (const j of open) {
      try {
        await coord.post(`/jobs/${j.id}/assign`, { assignee_user_id: tech2.id, note: 'Showcase: one account per role' });
        done.push(`${j.number}: reassigned from ${email} to ${tech2.email}`);
      } catch (e) {
        done.push(`${j.number}: left for reassignment (${(e as Error).message.slice(0, 80)})`);
      }
    }
    await admin.post(`/admin/users/${u.id}/deactivate`, { reason: 'Showcase simplified to one account per role (docs/20); account and history kept' });
    done.push(`${email}: deactivated (kept)`);
  }

  const key = (e: string) => e.split('@')[0]!;
  const lines = [
    'FICTIONAL SHOWCASE ACCOUNTS (provider-showcase.db.gz only; not the demo database; not for real use)',
    pwLine!.trim(),
    '',
    'Six roles (docs/20), one account per role, in the order the work flows:',
    ...SHOWCASE_ACCOUNTS.map((k) => `${`${k}@provider.test`.padEnd(30)} ${ROLE_NOTE[k] ?? ''}`),
    '',
    `Deactivated earlier showcase accounts (kept with their history): ${EXTRA.join(', ')}`,
    'Walkthrough: see docs/20-SIX-ROLES.md (request "WALKTHROUGH …").',
  ];
  writeFileSync(credFile, lines.join('\n') + '\n');
  console.log(`Showcase moved to six roles.\n${done.map((m) => `  ${m}`).join('\n') || '  (nothing to change)'}\nAccount list rewritten in ${credFile} (password unchanged, not printed).`);
} finally {
  await db.close();
}
