import { PGlite } from '@electric-sql/pglite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { hashPassword } from '../auth/password';
import { SERVER_ROOT } from '../config';

/**
 * Loads the fictional SHOWCASE into a hosted CLIENT-DEMO PostgreSQL database (Supabase), for
 * docs/CLIENT-DEMO-DEPLOYMENT.md. It copies the rows of backend/data/provider-showcase.db.gz exactly
 * (every record there was made through the real API, so it already passed the business rules) and
 * then gives every active staff account a NEW random password, written only to a git-ignored file.
 *
 * Guards (it refuses unless ALL hold):
 *   - BSP_DEPLOYMENT=demo is set in the environment of this command;
 *   - --confirm=<database host> repeats the host of DEMO_ADMIN_DATABASE_URL;
 *   - the target schema has every migration applied (start the demo API once first: it migrates);
 *   - the target has no staff account that can sign in yet, or it is marked as a demo database (settings
 *     deployment_kind = "demo", written by this script) AND --reset is given.
 * A production database never carries the demo marker, so this cannot overwrite one by accident.
 *
 *   BSP_DEPLOYMENT=demo DEMO_ADMIN_DATABASE_URL=postgres://... npm run demo:load -w backend -- --confirm=<host> [--reset]
 *
 * DEMO_ADMIN_DATABASE_URL: the Supabase "postgres" user through the SESSION pooler (port 5432), used
 * only here: the copy needs session_replication_role=replica (as Supabase's own restore guide does)
 * because issued records are immutable and some references point both ways. The API itself runs as
 * the restricted bsp_app role. Options: DEMO_SCHEMA (default bsp), DEMO_SOURCE (showcase file),
 * DATABASE_SSL (off | require | verify) and DATABASE_SSL_CA as for the API.
 *
 * Uploaded files and issued PDFs are NOT in the database: copy backend/data/showcase-uploads/ to the
 * demo server's upload volume afterwards (the guide shows how). The script checks they are all there.
 */

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const value = (name: string) => flag(name)?.split('=').slice(1).join('=') || null;
const fail = (msg: string): never => {
  console.error(`demo:load refused: ${msg}`);
  process.exit(1);
};

if (process.env.BSP_DEPLOYMENT !== 'demo') fail('set BSP_DEPLOYMENT=demo for this command (it only ever writes a client-demo database).');
const url = process.env.DEMO_ADMIN_DATABASE_URL?.trim() || fail('set DEMO_ADMIN_DATABASE_URL (Supabase session pooler, postgres user).');
const host = new URL(url).hostname;
if (value('confirm') !== host) fail(`repeat the database host to confirm: --confirm=${host}`);
const schema = process.env.DEMO_SCHEMA?.trim() || 'bsp';
if (!/^[a-z_][a-z0-9_]*$/.test(schema)) fail('DEMO_SCHEMA must be a plain lower-case identifier.');
const sourceFile = resolve(process.env.DEMO_SOURCE?.trim() || resolve(SERVER_ROOT, 'data', 'provider-showcase.db.gz'));
const sourceUploads = resolve(sourceFile, '..', 'showcase-uploads');
if (!existsSync(sourceFile)) fail(`no showcase database at ${sourceFile} (build it with npm run demo:showcase).`);
const sslMode = process.env.DATABASE_SSL || 'off';
const ssl =
  sslMode === 'verify'
    ? { rejectUnauthorized: true, ...(process.env.DATABASE_SSL_CA ? { ca: readFileSync(process.env.DATABASE_SSL_CA, 'utf8') } : {}) }
    : sslMode === 'require'
      ? { rejectUnauthorized: false }
      : undefined;

/** Never copied: sign-in sessions (testers sign in fresh) and stored e-mail credentials (encrypted with another key). */
const SKIP = new Set(['schema_migrations', 'sessions', 'secrets']);
const q = (id: string) => `"${id.replace(/"/g, '""')}"`;

const src = new PGlite({ loadDataDir: new Blob([readFileSync(sourceFile)]) });
await src.waitReady;
const client = new pg.Client({ connectionString: url, ssl });
await client.connect();
try {
  await client.query(`set search_path = ${q(schema)}`);
  const local = readdirSync(resolve(SERVER_ROOT, 'migrations')).filter((f) => f.endsWith('.sql'));
  const applied = await client.query<{ name: string }>('select name from schema_migrations').then(
    (r) => new Set(r.rows.map((x) => x.name)),
    () => new Set<string>(),
  );
  const missing = local.filter((f) => !applied.has(f));
  if (missing.length) fail(`the target schema "${schema}" lacks ${missing.length} migration(s) (${missing[0]}…). Start the demo API once so it migrates, then run this again.`);
  const srcApplied = new Set((await src.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
  const ahead = [...srcApplied].filter((n) => !applied.has(n));
  if (ahead.length) fail(`the showcase has migrations the target lacks (${ahead[0]}…); deploy the current backend first.`);

  const [{ n: staff }] = (await client.query<{ n: number }>(`select count(*)::int as n from users where kind = 'provider' and password_hash is not null`)).rows as [{ n: number }];
  const marker = (await client.query<{ value: unknown }>(`select value from settings where key = 'deployment_kind'`)).rows[0]?.value;
  if (staff > 0) {
    if (marker !== 'demo') fail('the target already has staff accounts and is NOT marked as a demo database. Nothing was changed.');
    if (!flag('reset')) fail('the target is a demo database with data; add --reset to replace it with the showcase.');
  }

  const tables = (
    await client.query<{ t: string }>(`select table_name as t from information_schema.tables where table_schema = $1 and table_type = 'BASE TABLE' order by 1`, [schema])
  ).rows
    .map((r) => r.t)
    .filter((t) => !SKIP.has(t));
  const cols = new Map<string, { name: string; udt: string; identity: boolean }[]>();
  for (const r of (
    await client.query<{ t: string; c: string; udt: string; ident: string }>(
      `select table_name t, column_name c, udt_name udt, is_identity ident from information_schema.columns where table_schema = $1 and is_generated = 'NEVER' order by table_name, ordinal_position`,
      [schema],
    )
  ).rows) {
    if (!cols.has(r.t)) cols.set(r.t, []);
    cols.get(r.t)!.push({ name: r.c, udt: r.udt, identity: r.ident === 'YES' });
  }

  console.log(`Copying ${tables.length} tables from ${sourceFile} into schema "${schema}" on ${host}…`);
  await client.query('begin');
  // Issued records are immutable and a few references point both ways: load the rows as they are,
  // with triggers and foreign-key checks off for THIS transaction only (Supabase's restore method).
  await client.query(`set local session_replication_role = replica`);
  // Rows the migrations seeded (settings, the integration system user…) are in the showcase too: start empty.
  await client.query(`truncate ${tables.map(q).join(', ')} cascade`);
  let total = 0;
  for (const t of tables) {
    const c = cols.get(t) ?? [];
    const srcCols = new Set((await src.query<{ c: string }>(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1`, [t])).rows.map((r) => r.c));
    const use = c.filter((x) => srcCols.has(x.name));
    if (!use.length) continue;
    const rows = (await src.query<Record<string, unknown>>(`select ${use.map((x) => q(x.name)).join(', ')} from ${q(t)}`)).rows;
    const overriding = use.some((x) => x.identity) ? ' overriding system value' : '';
    const conv = (v: unknown, udt: string) => {
      if (v === null || v === undefined) return null;
      if (udt === 'json' || udt === 'jsonb') return JSON.stringify(v);
      if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
      return v;
    };
    const per = Math.max(1, Math.floor(30000 / use.length));
    for (let i = 0; i < rows.length; i += per) {
      const chunk = rows.slice(i, i + per);
      const params: unknown[] = [];
      const values = chunk.map((row) => `(${use.map((x) => (params.push(conv(row[x.name], x.udt)), `$${params.length}`)).join(', ')})`);
      await client.query(`insert into ${q(t)} (${use.map((x) => q(x.name)).join(', ')})${overriding} values ${values.join(', ')}`, params);
    }
    for (const x of use.filter((y) => y.identity))
      await client.query(`select setval(pg_get_serial_sequence($1, $2), greatest(coalesce((select max(${q(x.name)}) from ${q(t)}), 0), 1))`, [`${schema}.${t}`, x.name]);
    total += rows.length;
  }
  await client.query(`set local session_replication_role = origin`);

  // Mark the database as a client demo (the guard above relies on it) and keep real e-mail impossible
  // from the data side too: the showcase's outbox stays on the local test sink.
  await client.query(`insert into settings (key, value) values ('deployment_kind', '"demo"') on conflict (key) do update set value = excluded.value, updated_at = now()`);

  // New, separate passwords per staff account: never the local showcase password.
  const accounts = (
    await client.query<{ id: string; email: string; full_name: string }>(`select id, email, full_name from users where kind = 'provider' and is_active and password_hash is not null order by email`)
  ).rows;
  const lines: string[] = [];
  for (const a of accounts) {
    const pw = `Demo-${randomBytes(9).toString('base64url')}-${randomBytes(1)[0]! % 10}`;
    await client.query(`update users set password_hash = $2, must_change_password = false where id = $1`, [a.id, await hashPassword(pw)]);
    const roles = (await client.query<{ role: string }>(`select role from user_roles where user_id = $1 order by role`, [a.id])).rows.map((r) => r.role).join(', ');
    lines.push(`${a.email.padEnd(30)} ${pw}   ${a.full_name}${roles ? ` (${roles})` : ''}`);
  }
  await client.query('commit');

  const out = resolve(SERVER_ROOT, 'data', 'demo-deploy-credentials.txt');
  mkdirSync(resolve(out, '..'), { recursive: true });
  writeFileSync(
    out,
    [
      `CLIENT-DEMO ACCOUNTS for ${host} (schema ${schema}), loaded ${new Date().toISOString()}`,
      'Fictional demo data. Share each password privately with its tester; never in the repository, chat or e-mail threads.',
      '',
      ...lines,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );

  const files = (await client.query<{ storage_name: string }>(`select storage_name from files`)).rows;
  const missingFiles = files.filter((f) => !existsSync(resolve(sourceUploads, f.storage_name))).length;
  console.log(`Done: ${total} rows, ${accounts.length} staff accounts with new passwords (written to ${out}; not printed).`);
  console.log(`Next: copy ${sourceUploads}${missingFiles ? ` (WARNING: ${missingFiles} of ${files.length} referenced files are missing locally)` : ` (${files.length} files)`} to the demo server's upload volume.`);
} catch (e) {
  await client.query('rollback').catch(() => undefined);
  console.error('demo:load failed, nothing was changed:', (e as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
  await src.close();
}
