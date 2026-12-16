import { hashPassword, temporaryPassword } from '../auth/password';
import { loadConfig } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Creates the FIRST provider IT administrator of a fresh installation, with a one-time temporary
 * password that must be changed at first sign-in. Refuses when an administrator already exists:
 * further accounts are created inside the application, where every change is audited.
 *
 *   npm run bootstrap-admin -- --email it@yourcompany.ph --name "Full Name"
 */
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]?.trim() : undefined;
};
const email = arg('email')?.toLowerCase();
const name = arg('name');
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) {
  console.error('Usage: npm run bootstrap-admin -- --email <address> --name "<full name>"');
  process.exit(2);
}
const config = loadConfig();
const db = await openDb(config);
try {
  await migrate(db);
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  await db.tx(async (q) => {
    const [existing] = await q.query<{ n: number }>(`select count(*)::int as n from user_roles where role = 'provider_admin'`);
    if (existing!.n > 0) throw new Error('An administrator already exists. Create further accounts inside the application.');
    const [taken] = await q.query('select 1 from users where lower(email) = $1', [email]);
    if (taken) throw new Error('That email address is already registered.');
    const [u] = await q.query<{ id: string }>(
      `insert into users (email, full_name, position_title, kind, password_hash, must_change_password) values ($1,$2,'IT Administrator','provider',$3,true) returning id`,
      [email, name, hash],
    );
    await q.query(`insert into user_roles (user_id, role, basis) values ($1, 'provider_admin', 'Installation bootstrap')`, [u!.id]);
    await q.query(`insert into audit_logs (actor_user_id, action, record_kind, record_id, data) values (null, 'user.bootstrap_admin', 'user', $1, $2)`, [u!.id, JSON.stringify({ email })]);
  });
  console.log(`Administrator created: ${email}`);
  console.log(`Temporary password (shown once, must be changed at first sign-in): ${password}`);
  console.log('The administrator manages accounts and settings only; give commercial, technical, review and signatory roles to the responsible people.');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.close();
}
