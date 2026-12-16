import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../core/audit';
import { ApiError, invalid } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv } from '../http/context';
import { body, reqText } from '../http/validate';
import { getDummyHash, hashPassword, hashToken, verifyPassword } from './password';
import { clearSessionCookie, createSession } from './session';

/** Simple in-memory limiter (single instance; documented limitation). */
const failures = new Map<string, { n: number; until: number }>();
function limited(key: string, now: number, max: number) {
  const f = failures.get(key);
  return Boolean(f && f.until > now && f.n >= max);
}
function fail(key: string, now: number) {
  const f = failures.get(key);
  if (!f || f.until < now) failures.set(key, { n: 1, until: now + 15 * 60_000 });
  else f.n++;
}
export const resetLoginLimits = () => failures.clear();

const passwordRule = z.string().min(10, 'At least 10 characters').max(200);

export const authRoutes = new Hono<AppEnv>()
  .post('/login', async (c) => {
    // Staff sign-in is the only login. Hospital people are named contacts without a login.
    const { email, password } = await body(c, z.object({ email: reqText(200), password: z.string().min(1).max(200) }));
    const now = svc(c).now().getTime();
    const ip = clientIp(c);
    const key = email.toLowerCase();
    if (limited(`a:${key}`, now, 5) || limited(`i:${ip}`, now, 100)) throw new ApiError(429, 'rate_limited', 'Too many attempts. Try again in 15 minutes.');
    const signedIn = await tx(c, async (q) => {
      const [u] = await q.query<{ id: string; password_hash: string | null; is_active: boolean; kind: string }>(
        'select u.id, u.password_hash, u.is_active, u.kind from users u where lower(u.email) = lower($1)',
        [email],
      );
      const ok = await verifyPassword(password, u?.password_hash ?? (await getDummyHash()));
      // A client contact never signs in, even with an old password: refused exactly like a wrong
      // password (nothing reveals that the address exists). The refusal is audited.
      if (!u || !ok || !u.is_active || !u.password_hash || u.kind !== 'provider') {
        fail(`a:${key}`, now);
        fail(`i:${ip}`, now);
        await audit(q, u?.id ?? null, u && ok && u.kind !== 'provider' ? 'auth.login_refused_contact' : 'auth.login_failed', 'user', u?.id ?? null, null, {}, ip);
        return false;
      }
      await createSession(c, q, u.id);
      await audit(q, u.id, 'auth.login', 'user', u.id, null, {}, ip);
      return true;
    });
    if (!signedIn) throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect');
    return c.json({ ok: true });
  })
  .post('/logout', async (c) => {
    const u = c.get('user');
    if (u) await tx(c, (q) => q.query('update sessions set revoked_at = now() where id = $1', [u.session_id]));
    clearSessionCookie(c);
    return c.json({ ok: true });
  })
  .post('/activate', async (c) => {
    // One-time invitation link: the person chooses their own password.
    const { token, password } = await body(c, z.object({ token: reqText(200), password: passwordRule }));
    return tx(c, async (q) => {
      const [inv] = await q.query<{ id: string; user_id: string; expires_at: Date; used_at: Date | null }>('select * from invitations where token_hash = $1 for update', [hashToken(token)]);
      if (!inv || inv.used_at || new Date(inv.expires_at).getTime() < svc(c).now().getTime()) throw invalid('This link is invalid or has expired. Ask for a new invitation.');
      const [kind] = await q.query<{ kind: string }>('select kind from users where id = $1', [inv.user_id]);
      if (kind?.kind !== 'provider') throw invalid('This link is invalid or has expired. Ask for a new invitation.');
      await q.query('update invitations set used_at = now() where id = $1', [inv.id]);
      await q.query('update users set password_hash = $2, must_change_password = false where id = $1 and is_active', [inv.user_id, await hashPassword(password)]);
      await audit(q, inv.user_id, 'auth.activated', 'user', inv.user_id);
      return c.json({ ok: true });
    });
  });

/** Routes that need a signed-in user (mounted after the session guard). */
export const meRoutes = new Hono<AppEnv>()
  .get('/me', (c) => {
    const u = me(c);
    return c.json({
      id: u.id,
      email: u.email,
      full_name: u.full_name,
      kind: u.kind,
      roles: u.roles,
      permissions: u.permissions,
      client_org_id: u.client_org_id,
      client_org_name: u.client_org_name,
      authorities: u.authorities,
      must_change_password: u.must_change_password,
    });
  })
  .post('/change-password', async (c) => {
    const { current_password, new_password } = await body(c, z.object({ current_password: z.string().min(1), new_password: passwordRule }));
    const u = me(c);
    return tx(c, async (q) => {
      const [row] = await q.query<{ password_hash: string }>('select password_hash from users where id = $1', [u.id]);
      if (!row || !(await verifyPassword(current_password, row.password_hash))) throw invalid('Current password is incorrect', { current_password: 'Incorrect' });
      if (current_password === new_password) throw invalid('Choose a new password', { new_password: 'Must differ from the current one' });
      await q.query('update users set password_hash = $2, must_change_password = false where id = $1', [u.id, await hashPassword(new_password)]);
      await q.query('update sessions set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null', [u.id, u.session_id]);
      await audit(q, u.id, 'auth.password_changed', 'user', u.id);
      return c.json({ ok: true });
    });
  });
