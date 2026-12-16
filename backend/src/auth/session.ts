import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { manilaDate, permissionsFor, type ClientAuthorityKind } from '@bsp/shared';
import type { Queryable } from '../db/types';
import { ApiError } from '../http/errors';
import type { Ctx, CurrentUser } from '../http/context';
import { svc } from '../http/context';
import { hashToken, newToken } from './password';

const IDLE_MS = 8 * 60 * 60 * 1000;
const ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;

export async function createSession(c: Ctx, q: Queryable, userId: string) {
  const { token, hash } = newToken();
  const now = svc(c).now();
  await q.query('insert into sessions (user_id, token_hash, created_at, last_seen_at, expires_at) values ($1,$2,$3,$3,$4)', [userId, hash, now, new Date(now.getTime() + ABSOLUTE_MS)]);
  const cfg = svc(c).config;
  // Staff session cookie (docs/10): HOST-ONLY on purpose (no Domain attribute), so it is sent to the
  // staff host only, never to the public website or another sibling subdomain. HttpOnly; Secure in
  // production. SameSite=Lax, not Strict: the Gmail OAuth callback is a top-level navigation back from
  // Google that must carry the admin's session. Sibling subdomains are same-site, so mutations are
  // additionally guarded by the custom header and the Origin allowlist (http/surfaces.ts).
  setCookie(c, cfg.cookieName, token, { httpOnly: true, sameSite: 'Lax', secure: cfg.secureCookies, path: '/', maxAge: ABSOLUTE_MS / 1000 });
}

export function clearSessionCookie(c: Ctx) {
  deleteCookie(c, svc(c).config.cookieName, { path: '/' });
}

/** Loads the signed-in person fresh on every request: roles, scope and authorities are never cached. */
export async function loadUser(c: Ctx): Promise<CurrentUser | null> {
  const token = getCookie(c, svc(c).config.cookieName);
  if (!token) return null;
  const now = svc(c).now();
  return svc(c).db.tx(async (q) => {
    const [s] = await q.query<{ id: string; user_id: string; last_seen_at: Date; expires_at: Date }>(
      'select id, user_id, last_seen_at, expires_at from sessions where token_hash = $1 and revoked_at is null',
      [hashToken(token)],
    );
    if (!s) return null;
    if (new Date(s.expires_at).getTime() < now.getTime() || now.getTime() - new Date(s.last_seen_at).getTime() > IDLE_MS) {
      await q.query('update sessions set revoked_at = $2 where id = $1', [s.id, now]);
      return null;
    }
    const user = await buildUser(q, s.user_id, s.id, manilaDate(now));
    if (!user) return null;
    await q.query('update sessions set last_seen_at = $2 where id = $1', [s.id, now]);
    return user;
  });
}

export async function buildUser(q: Queryable, userId: string, sessionId: string, today: string): Promise<CurrentUser | null> {
  const [u] = await q.query<{ id: string; email: string; full_name: string; kind: 'provider' | 'client'; client_org_id: string | null; must_change_password: boolean; is_active: boolean; org_name: string | null; org_active: boolean | null }>(
    `select u.id, u.email, u.full_name, u.kind, u.client_org_id, u.must_change_password, u.is_active, o.name as org_name, o.is_active as org_active
       from users u left join client_orgs o on o.id = u.client_org_id where u.id = $1`,
    [userId],
  );
  if (!u || !u.is_active || (u.kind === 'client' && !u.org_active)) return null;
  // Hospital people are contacts without a login: a client contact never holds a working session,
  // whatever cookie, URL or query parameter is presented. Their records and attribution are kept.
  if (u.kind === 'client') return null;
  if (u.kind === 'provider') {
    const roles = (await q.query<{ role: string }>('select role from user_roles where user_id = $1', [userId])).map((r) => r.role);
    const scope = (await q.query<{ client_org_id: string }>('select client_org_id from user_client_scope where user_id = $1', [userId])).map((r) => r.client_org_id);
    // Signing authority comes from an active signatory scope, not from a role (docs/16).
    const [sig] = await q.query('select 1 from signatory_scopes where user_id = $1 and revoked_at is null limit 1', [userId]);
    // Technical review likewise comes from an explicit authorization (docs/18).
    const [rev] = await q.query("select 1 from staff_authorizations where user_id = $1 and kind = 'technical_review' and revoked_at is null limit 1", [userId]);
    return {
      id: u.id,
      email: u.email,
      full_name: u.full_name,
      kind: 'provider',
      roles,
      permissions: permissionsFor(roles, { signing: Boolean(sig), review: Boolean(rev) }),
      client_org_id: null,
      client_org_name: null,
      client_scope: scope.length ? scope : null,
      authorities: [],
      must_change_password: u.must_change_password,
      session_id: sessionId,
    };
  }
  const authorities = await q.query<{ id: string; kind: ClientAuthorityKind; site_id: string | null }>(
    `select id, kind, site_id from client_authorities
      where user_id = $1 and client_org_id = $2 and revoked_at is null and effective_from <= $3 and (effective_to is null or effective_to >= $3)`,
    [userId, u.client_org_id, today],
  );
  return {
    id: u.id,
    email: u.email,
    full_name: u.full_name,
    kind: 'client',
    roles: [],
    permissions: [],
    client_org_id: u.client_org_id,
    client_org_name: u.org_name,
    client_scope: [u.client_org_id!],
    authorities,
    must_change_password: u.must_change_password,
    session_id: sessionId,
  };
}

export const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Please sign in');
