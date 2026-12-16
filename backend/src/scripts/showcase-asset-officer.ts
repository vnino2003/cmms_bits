import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { hashPassword } from '../auth/password';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * docs/32: the Asset & instrument officer in the showcase. Idempotent. The earlier personal account of Cora Santiago
 * (custody@provider.test, deactivated in docs/20) is reactivated by the System admin and given the new role through the
 * admin API (audited). Showcase only: her password is then set to the showcase password so the walkthrough works.
 *   npm run showcase:asset-officer -w backend
 */
// SHOWCASE_DATA_DIR: build the showcase in another folder (then swap it in); default backend/data.
const DATA = process.env.SHOWCASE_DATA_DIR ? resolve(process.env.SHOWCASE_DATA_DIR) : resolve(SERVER_ROOT, 'data');
const file = process.env.DEMO_TRY ?? resolve(DATA, 'provider-showcase.db.gz');
const credFile = resolve(DATA, 'showcase-credentials.txt');
if (!file.endsWith('.db.gz') || file.endsWith('provider-demo.db.gz')) throw new Error('Refusing: wrong target');
if (!existsSync(file) || !existsSync(credFile)) {
  console.log('No showcase database or credentials file.');
  process.exit(0);
}
const password = readFileSync(credFile, 'utf8').split('\n').find((l) => l.includes('Password for every showcase account:'))?.split('Password for every showcase account:')[1]?.trim();
if (!password) throw new Error('The credentials file has no password line');
const MARK = 'Service order SO-1214';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  let uploads = 0;
  const as = async (who: string) => {
    const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: `${who}@provider.test`, password }) });
    if (res.status !== 200) throw new Error(`login ${who} failed ${res.status}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, data?: unknown) => {
      // A fresh showcase attaches the general checklists of the base data: answer exactly the attached items.
      if (method === 'POST' && /^\/jobs\/[^/]+\/submit$/.test(path) && data && typeof data === 'object') {
        const jd = await (await app.request(`/api/v1${path.replace(/\/submit$/, '')}`, { headers: { cookie, 'x-bsp-request': '1' } })).json();
        const given = ((data as any).checklist_answers ?? []) as { key: string }[];
        data = { ...(data as any), checklist_answers: ((jd.job?.procedure_checklist ?? []) as { key: string }[]).map((c) => given.find((g) => g.key === c.key) ?? { key: c.key, value: 'pass' }) };
      }
      const r = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 600)}`);
      return text ? JSON.parse(text) : null;
    };
    return {
      get: (p: string) => call('GET', p),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerKind: string, ownerId: string, name: string, kind: string) => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(Buffer.concat([PDF, Buffer.from(`% ${name} ${++uploads}\n`)]))], name));
        fd.set('owner_kind', ownerKind);
        fd.set('owner_id', ownerId);
        fd.set('kind', kind);
        const r = await app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
        if (r.status !== 201) throw new Error(`upload ${name} → ${r.status} ${await r.text()}`);
        return (await r.json()) as { id: string };
      },
    };
  };
  const coord = await as('coord');
  const ops = await as('ops');
  const reviewer = await as('reviewer');
  const signatory = await as('signatory');
  const tech1 = await as('tech1');
  const tech2 = await as('tech2');
  const admin = await as('admin');
  const [u] = await db.tx((q) => q.query<{ id: string; is_active: boolean; full_name: string; roles: string[] }>(
    `select u.id, u.is_active, u.full_name, coalesce(array_agg(r.role) filter (where r.role is not null), '{}') as roles from users u left join user_roles r on r.user_id = u.id where u.email = 'custody@provider.test' group by u.id`,
  ));
  if (!u) throw new Error('custody@provider.test not found');
  if (u.is_active && u.roles.length === 1 && u.roles[0] === 'asset_officer') {
    console.log(`${u.full_name} is already the Asset & instrument officer: nothing changed.`);
  } else {
    if (!u.is_active) await admin.post(`/admin/users/${u.id}/activate`, { verification: 'Returns as Asset & instrument officer (showcase office order)' });
    await admin.put(`/admin/users/${u.id}/roles`, { roles: ['asset_officer'], basis: 'Designated Asset & instrument officer (showcase office order)' });
    // Showcase only: the walkthrough uses one password for every account (never printed).
    const hash = await hashPassword(password);
    await db.tx((q) => q.query(`update users set password_hash = $2, must_change_password = false, position_title = 'Asset & Instrument Officer' where id = $1`, [u.id, hash]));
    console.log(`${u.full_name} (custody@provider.test) reactivated and made Asset & instrument officer.`);
  }
  const text = readFileSync(credFile, 'utf8');
  if (!process.env.DEMO_TRY && !text.includes('Asset & instrument officer:')) {
    const line = 'custody@provider.test          Asset & instrument officer: company inventory, locations, custodians, reference instruments and certificates';
    writeFileSync(credFile, text.replace('admin@provider.test            System admin', line + '\nadmin@provider.test            System admin').replace('sales@provider.test, custody@provider.test, billing@provider.test', 'sales@provider.test, billing@provider.test'));
  }
} finally {
  await db.close();
}
