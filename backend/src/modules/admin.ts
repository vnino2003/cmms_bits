import { Hono } from 'hono';
import { z } from 'zod';
import { ACTIVE_ROLES, AUTHORITY_ROLES, DEFAULT_SIGNATORY_KINDS, CLIENT_AUTHORITY_KINDS, DOC_KINDS, PROVIDER_ROLES, RETIRED_ROLE_MOVE, REVIEW_ELIGIBLE_ROLES, ROLE_LABEL, SIGNATORY_ELIGIBLE_ROLES, isRetiredRole, permissionsFor, type ProviderRole } from '@bsp/shared';
import { hashPassword, temporaryPassword } from '../auth/password';
import { has, requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { AUDIT_REF_JOIN, changeOf, cleanData } from '../core/auditRef';
import { notify, providerUsersWith } from '../core/notify';
import { DEFAULT_SETTINGS, SETTING_KEYS, getSettings } from '../core/settings';
import type { Queryable } from '../db/types';
import { ApiError, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';

const authoritySchema = z.object({
  kind: z.enum(CLIENT_AUTHORITY_KINDS),
  site_id: uuid.nullable().default(null),
  basis: reqText(500),
  effective_from: isoDate,
  effective_to: isoDate.nullable().default(null),
});

const createUser = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('provider'),
    email: z.string().trim().email().max(200),
    full_name: reqText(200),
    position_title: text(200).default(''),
    roles: z.array(z.enum(ACTIVE_ROLES)).min(1),
    role_basis: text(500).default(''),
    client_scope: z.array(uuid).default([]),
  }),
  z.object({
    kind: z.literal('client'),
    client_org_id: uuid,
    email: z.string().trim().email().max(200),
    full_name: reqText(200),
    position_title: text(200).default(''),
    authorities: z.array(authoritySchema).min(1),
  }),
]);

/** Orphan prevention: a deactivated or re-scoped technician's open jobs go to the reassignment queue. */
export async function releaseAssignments(q: Queryable, userId: string, actor: string, reason: string, onlyOrgsOutside?: string[] | null) {
  const params: unknown[] = [userId];
  let extra = '';
  if (onlyOrgsOutside) {
    params.push(onlyOrgsOutside);
    extra = ` and not (client_org_id = any($2::uuid[]))`;
  }
  const jobs = await q.query<{ id: string; client_org_id: string; status: string; number: string }>(
    `select id, client_org_id, status, number from service_jobs
      where assignee_user_id = $1 and status not in ('closed','closed_with_exception','cancelled','reviewed')${extra} for update`,
    params,
  );
  for (const j of jobs) {
    await q.query('update service_jobs set assignee_user_id = null, needs_reassignment = true, updated_at = now(), version = version + 1 where id = $1', [j.id]);
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,'unassigned',$4,$5)`, [
      j.id,
      j.client_org_id,
      actor,
      reason,
      JSON.stringify({ previous_assignee: userId }),
    ]);
    await notify(q, await providerUsersWith(q, 'jobs.assign', j.client_org_id), `Job ${j.number} needs reassignment`, `/jobs/${j.id}`, 'job', j.id, j.client_org_id);
  }
  return jobs.length;
}

async function assertSitesOfOrg(q: Queryable, orgId: string, auths: { site_id: string | null }[]) {
  for (const a of auths) {
    if (!a.site_id) continue;
    const [s] = await q.query('select 1 from sites where id = $1 and client_org_id = $2', [a.site_id, orgId]);
    if (!s) throw invalid('A selected site does not belong to this client');
  }
}

async function assertEligible(q: Queryable, id: string, roles: readonly ProviderRole[], message: string) {
  const [t] = await q.query<{ ok: boolean }>(
    `select exists(select 1 from user_roles r join users x on x.id = r.user_id where r.user_id = $1 and x.kind = 'provider' and x.is_active and r.role = any($2)) as ok`,
    [id, roles],
  );
  if (!t?.ok) throw invalid(message);
}

/**
 * The Authorized signatory role comes with its signatory scope (docs/20): every report kind unless the
 * administrator narrows it later. Removing the role revokes the scopes. Both are recorded.
 */
async function syncSignatoryScopes(q: Queryable, userId: string, isSignatory: boolean, basis: string, actor: string, ip: string | null) {
  if (isSignatory) {
    const [any] = await q.query('select 1 from signatory_scopes where user_id = $1 and revoked_at is null limit 1', [userId]);
    if (any) return;
    for (const k of DEFAULT_SIGNATORY_KINDS) await q.query('insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,$3,$4)', [userId, k, basis, actor]);
    await audit(q, actor, 'signatory_scope.granted', 'user', userId, null, { doc_kinds: DEFAULT_SIGNATORY_KINDS, basis, with_role: true }, ip);
  } else {
    const gone = await q.query<{ id: string }>("update signatory_scopes set revoked_at = now(), revoked_by = $2, revoke_reason = 'Authorized signatory role removed' where user_id = $1 and revoked_at is null returning id", [userId, actor]);
    if (gone.length) await audit(q, actor, 'signatory_scope.revoked', 'user', userId, null, { count: gone.length, reason: 'Authorized signatory role removed' }, ip);
  }
}

export const adminRoutes = new Hono<AppEnv>()
  .get('/users', async (c) => {
    const u = me(c);
    requirePerm(u, 'users.manage', 'clients.manage', 'authorizations.manage', 'quality.manage', 'jobs.assign');
    // Account administrators see accounts in full. Others (assignment pickers) see provider staff only, without e-mail addresses or account state (docs/16).
    const full = has(u, 'users.manage');
    return tx(c, async (q) => {
      const users = await q.query(
        `select u.id, case when $1 then u.email else null end as email, u.full_name, u.position_title, u.kind, u.client_org_id, o.name as client_org_name, u.is_active, case when $1 then u.must_change_password else null end as must_change_password, u.created_at,
                coalesce((select json_agg(json_build_object('role', r.role, 'basis', r.basis)) from user_roles r where r.user_id = u.id), '[]') as roles,
                coalesce((select json_agg(s.client_org_id) from user_client_scope s where s.user_id = u.id), '[]') as client_scope,
                coalesce((select json_agg(json_build_object('id', a.id, 'kind', a.kind, 'site_id', a.site_id, 'basis', a.basis, 'effective_from', a.effective_from, 'effective_to', a.effective_to, 'revoked_at', a.revoked_at) order by a.created_at)
                          from client_authorities a where a.user_id = u.id), '[]') as authorities,
                coalesce((select json_agg(json_build_object('id', g.id, 'doc_kind', g.doc_kind, 'basis', g.basis)) from signatory_scopes g where g.user_id = u.id and g.revoked_at is null), '[]') as signatory_scopes,
coalesce((select json_agg(json_build_object('id', g.id, 'kind', g.kind, 'basis', g.basis, 'granted_at', g.granted_at)) from staff_authorizations g where g.user_id = u.id and g.revoked_at is null), '[]') as authorizations
           from users u left join client_orgs o on o.id = u.client_org_id
          where $1 or (u.kind = 'provider' and u.is_active)
          order by u.kind, u.full_name`,
        [full],
      );
      return c.json({ items: users });
    });
  })
  .post('/users', async (c) => {
    const u = me(c);
    const input = await body(c, createUser);
    if (input.kind === 'provider') requirePerm(u, 'users.manage');
    else requirePerm(u, 'clients.manage');
    return tx(c, async (q) => {
      const temp = temporaryPassword();
      if (input.kind === 'provider') {
        if (input.roles.some((r) => AUTHORITY_ROLES.includes(r)) && !input.role_basis.trim()) {
          throw invalid('These roles need the designation basis (e.g. office order no.)', { role_basis: 'Required for these roles' });
        }
        const [nu] = await q.query<{ id: string }>(
          `insert into users (email, full_name, position_title, kind, password_hash, created_by) values ($1,$2,$3,'provider',$4,$5) returning id`,
          [input.email, input.full_name, input.position_title, await hashPassword(temp), u.id],
        );
        for (const r of input.roles) await q.query('insert into user_roles (user_id, role, basis, granted_by) values ($1,$2,$3,$4)', [nu!.id, r, input.role_basis, u.id]);
        for (const org of input.client_scope) await q.query('insert into user_client_scope (user_id, client_org_id) values ($1,$2)', [nu!.id, org]);
        await audit(q, u.id, 'user.created', 'user', nu!.id, null, { kind: 'provider', roles: input.roles, basis: input.role_basis }, clientIp(c));
        if (input.roles.includes('signatory')) await syncSignatoryScopes(q, nu!.id, true, input.role_basis, u.id, clientIp(c));
        return c.json({ id: nu!.id, temporary_password: temp }, 201);
      }
      // A person of a client is a named contact (authority evidence, e.g. the PO approver): never a login.
      const [org] = await q.query('select id from client_orgs where id = $1 and is_active', [input.client_org_id]);
      if (!org) throw notFound('Client');
      await assertSitesOfOrg(q, input.client_org_id, input.authorities);
      const [nu] = await q.query<{ id: string }>(
        `insert into users (email, full_name, position_title, kind, client_org_id, password_hash, is_active, created_by) values ($1,$2,$3,'client',$4,null,false,$5) returning id`,
        [input.email, input.full_name, input.position_title, input.client_org_id, u.id],
      );
      for (const a of input.authorities) {
        await q.query(
          `insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, effective_to, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [input.client_org_id, nu!.id, a.kind, a.site_id, a.basis, a.effective_from, a.effective_to, u.id],
        );
      }
      await audit(q, u.id, 'user.created', 'user', nu!.id, input.client_org_id, { kind: 'client', authorities: input.authorities }, clientIp(c));
      return c.json({ id: nu!.id, temporary_password: null }, 201);
    });
  })
  .put('/users/:id/roles', async (c) => {
    const u = me(c);
    requirePerm(u, 'users.manage');
    const id = param(c, 'id');
    if (id === u.id) throw forbidden('You cannot change your own roles');
    const { roles, basis } = await body(c, z.object({ roles: z.array(z.enum(PROVIDER_ROLES)), basis: text(500).default('') }));
    return tx(c, async (q) => {
      const [target] = await q.query<{ kind: string }>('select kind from users where id = $1', [id]);
      if (!target || target.kind !== 'provider') throw notFound('User');
      const before = (await q.query<{ role: string }>('select role from user_roles where user_id = $1', [id])).map((r) => r.role);
      const added = roles.filter((r) => !before.includes(r));
      // Retired roles stay on the people who already hold them (exact access kept) but are never granted again.
      const retired = added.filter(isRetiredRole);
      if (retired.length) throw invalid(`${retired.map((r) => ROLE_LABEL[r]).join(', ')} can no longer be granted. Use one of the six current roles.`, { roles: 'Retired role' });
      if (added.some((r) => AUTHORITY_ROLES.includes(r)) && !basis.trim()) throw invalid('Granting this role needs a designation basis', { basis: 'Required' });
      await q.query('delete from user_roles where user_id = $1 and not (role = any($2))', [id, roles]);
      for (const r of added) await q.query('insert into user_roles (user_id, role, basis, granted_by) values ($1,$2,$3,$4)', [id, r, basis, u.id]);
      if (before.includes('technician') && !roles.includes('technician')) await releaseAssignments(q, id, u.id, 'Technician role removed');
      await audit(q, u.id, 'user.roles_changed', 'user', id, null, { before, after: roles, basis }, clientIp(c));
      if (added.includes('signatory') || (before.includes('signatory') && !roles.includes('signatory'))) await syncSignatoryScopes(q, id, roles.includes('signatory'), basis, u.id, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .put('/users/:id/client-scope', async (c) => {
    const u = me(c);
    requirePerm(u, 'users.manage');
    const id = param(c, 'id');
    const { client_scope } = await body(c, z.object({ client_scope: z.array(uuid) }));
    return tx(c, async (q) => {
      await q.query('delete from user_client_scope where user_id = $1', [id]);
      for (const org of client_scope) await q.query('insert into user_client_scope (user_id, client_org_id) values ($1,$2)', [id, org]);
      if (client_scope.length) await releaseAssignments(q, id, u.id, 'Client scope changed', client_scope);
      await audit(q, u.id, 'user.scope_changed', 'user', id, null, { client_scope }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/users/:id/deactivate', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    if (id === u.id) throw forbidden('You cannot deactivate your own account');
    const { reason } = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [t] = await q.query<{ kind: string; client_org_id: string | null }>('select kind, client_org_id from users where id = $1 for update', [id]);
      if (!t) throw notFound('User');
      if (t.kind === 'provider') requirePerm(u, 'users.manage');
      else requirePerm(u, 'users.manage', 'clients.manage');
      await q.query('update users set is_active = false, deactivated_at = now() where id = $1', [id]);
      await q.query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
      const moved = await releaseAssignments(q, id, u.id, `Account deactivated: ${reason}`);
      await audit(q, u.id, 'user.deactivated', 'user', id, t.client_org_id, { reason, jobs_to_reassign: moved }, clientIp(c));
      return c.json({ ok: true, jobs_to_reassign: moved });
    });
  })
  .post('/users/:id/activate', async (c) => {
    // Reactivation of a staff account. A client contact can be marked active again, but never gets a login
    // (client contacts have no login): no password is created for it.
    const u = me(c);
    const id = param(c, 'id');
    const { verification } = await body(c, z.object({ verification: reqText(500) }));
    return tx(c, async (q) => {
      const [t] = await q.query<{ kind: string; client_org_id: string | null }>('select kind, client_org_id from users where id = $1', [id]);
      if (!t) throw notFound('User');
      if (t.kind === 'provider') requirePerm(u, 'users.manage');
      else {
        requirePerm(u, 'clients.manage');
        await q.query('update users set is_active = true, deactivated_at = null where id = $1', [id]);
        await audit(q, u.id, 'contact.reactivated', 'user', id, t.client_org_id, { verification, login: false }, clientIp(c));
        return c.json({ ok: true, login: false });
      }
      const temp = temporaryPassword();
      await q.query('update users set is_active = true, deactivated_at = null, password_hash = $2, must_change_password = true where id = $1', [id, await hashPassword(temp)]);
      await audit(q, u.id, 'user.activated', 'user', id, t.client_org_id, { verification }, clientIp(c));
      return c.json({ ok: true, temporary_password: temp });
    });
  })
  .post('/users/:id/reset-password', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    if (id === u.id) throw forbidden('Use Change password for your own account');
    return tx(c, async (q) => {
      const [t] = await q.query<{ kind: string; client_org_id: string | null }>('select kind, client_org_id from users where id = $1 and is_active', [id]);
      if (!t) throw notFound('User');
      if (t.kind !== 'provider') throw new ApiError(409, 'contact_has_no_login', 'Client contacts have no login');
      requirePerm(u, 'users.manage');
      const temp = temporaryPassword();
      await q.query('update users set password_hash = $2, must_change_password = true where id = $1', [id, await hashPassword(temp)]);
      await q.query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
      await audit(q, u.id, 'user.password_reset', 'user', id, t.client_org_id, {}, clientIp(c));
      return c.json({ ok: true, temporary_password: temp });
    });
  })
  .post('/users/:id/signatory-scopes', async (c) => {
    const u = me(c);
    requirePerm(u, 'authorizations.manage');
    const id = param(c, 'id');
    if (id === u.id) throw forbidden('You cannot grant yourself signatory authority');
    const { doc_kind, basis } = await body(c, z.object({ doc_kind: z.enum(DOC_KINDS), basis: reqText(500) }));
    return tx(c, async (q) => {
      // Signing is an explicit authorization of a Service manager, recorded with its basis (docs/18 §3).
      await assertEligible(q, id, SIGNATORY_ELIGIBLE_ROLES, 'Signatory scopes belong to a person with the Authorized signatory role');
      const [dup] = await q.query('select 1 from signatory_scopes where user_id = $1 and doc_kind = $2 and revoked_at is null', [id, doc_kind]);
      if (dup) throw new ApiError(409, 'already_authorized', 'This scope is already in force for this person');
      const [row] = await q.query<{ id: string }>('insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,$3,$4) returning id', [id, doc_kind, basis, u.id]);
      await audit(q, u.id, 'signatory_scope.granted', 'user', id, null, { doc_kind, basis }, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/signatory-scopes/:id/revoke', async (c) => {
    const u = me(c);
    requirePerm(u, 'authorizations.manage');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: text(500).default('') }));
    return tx(c, async (q) => {
      const [g] = await q.query<{ user_id: string }>('update signatory_scopes set revoked_at = now(), revoked_by = $2, revoke_reason = $3 where id = $1 and revoked_at is null returning user_id', [id, u.id, reason || null]);
      if (!g) throw notFound('Signatory scope');
      await audit(q, u.id, 'signatory_scope.revoked', 'signatory_scope', id, null, { user_id: g.user_id, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Deliberate move of a holder of retired roles to one of the four roles (docs/18 §2). The administrator
   * has seen what is gained and lost (GET …/move-preview). A reviewer's technical-review responsibility is
   * carried over as an explicit authorization only when `carry_review` is set; signatory scopes are kept.
   */
  .get('/users/:id/move-preview', async (c) => {
    const u = me(c);
    requirePerm(u, 'users.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const roles = (await q.query<{ role: string }>('select role from user_roles where user_id = $1', [id])).map((r) => r.role);
      const retired = roles.filter(isRetiredRole);
      const to = [...new Set(retired.map((r) => RETIRED_ROLE_MOVE[r]!.to))];
      const after = [...new Set([...roles.filter((r) => !isRetiredRole(r)), ...to])];
      const [sig] = await q.query('select 1 from signatory_scopes where user_id = $1 and revoked_at is null limit 1', [id]);
      const [rev] = await q.query("select 1 from staff_authorizations where user_id = $1 and kind = 'technical_review' and revoked_at is null", [id]);
      const carry = retired.some((r) => RETIRED_ROLE_MOVE[r]!.review);
      const before = permissionsFor(roles, { signing: Boolean(sig), review: Boolean(rev) });
      const nowP = permissionsFor(after, { signing: Boolean(sig), review: Boolean(rev) || carry });
      return c.json({
        retired,
        suggested_roles: after,
        carry_review: carry,
        notes: retired.map((r) => ({ role: r, ...RETIRED_ROLE_MOVE[r] })),
        gains: nowP.filter((p) => !before.includes(p)),
        loses: before.filter((p) => !nowP.includes(p)),
      });
    });
  })
  .post('/users/:id/move-role', async (c) => {
    const u = me(c);
    requirePerm(u, 'users.manage');
    const id = param(c, 'id');
    if (id === u.id) throw forbidden('You cannot change your own roles');
    const input = await body(c, z.object({ roles: z.array(z.enum(ACTIVE_ROLES)).min(1), carry_review: z.boolean().default(false), basis: reqText(500) }));
    return tx(c, async (q) => {
      const [target] = await q.query<{ kind: string; is_active: boolean }>('select kind, is_active from users where id = $1 for update', [id]);
      if (!target || target.kind !== 'provider') throw notFound('User');
      const before = (await q.query<{ role: string; basis: string }>('select role, basis from user_roles where user_id = $1', [id]));
      const retired = before.filter((r) => isRetiredRole(r.role));
      if (!retired.length) throw invalid('This person holds no retired role');
      if (input.carry_review && !retired.some((r) => RETIRED_ROLE_MOVE[r.role]?.review)) throw invalid('Only a former Technical reviewer’s review responsibility can be carried over');
      if (input.carry_review && !input.roles.some((r) => (REVIEW_ELIGIBLE_ROLES as string[]).includes(r))) throw invalid('Technical review is held by a Service manager');
      await q.query('delete from user_roles where user_id = $1', [id]);
      for (const r of input.roles) {
        const kept = before.find((b) => b.role === r);
        await q.query('insert into user_roles (user_id, role, basis, granted_by) values ($1,$2,$3,$4)', [id, r, kept?.basis ?? input.basis, u.id]);
      }
      if (input.carry_review) {
        const from = retired.find((r) => r.role === 'reviewer');
        await q.query(
          `insert into staff_authorizations (user_id, kind, basis, granted_by) values ($1,'technical_review',$2,$3) on conflict do nothing`,
          [id, `Carried over from the retired Technical reviewer role${from?.basis ? ` (${from.basis})` : ''}. ${input.basis}`, u.id],
        );
      }
      const after = input.roles as string[];
      if (before.some((b) => b.role === 'technician') && !after.includes('technician') && !after.includes('service_manager')) await releaseAssignments(q, id, u.id, 'Technician role removed');
      await audit(q, u.id, 'user.role_moved', 'user', id, null, { before: before.map((b) => b.role), after, carry_review: input.carry_review, basis: input.basis }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** docs/20: technical review is the Technical reviewer role (granted under Staff and access); kept so older clients get a clear answer. */
  .post('/users/:id/review-authorization', async (c) => {
    requirePerm(me(c), 'authorizations.manage');
    throw invalid('Technical review is now a role: give this person the Technical reviewer role');
  })
  .post('/authorizations/:id/revoke', async (c) => {
    const u = me(c);
    requirePerm(u, 'authorizations.manage');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [a] = await q.query<{ user_id: string }>('update staff_authorizations set revoked_at = now(), revoked_by = $2, revoke_reason = $3 where id = $1 and revoked_at is null returning user_id', [id, u.id, reason]);
      if (!a) throw notFound('Authorization');
      await audit(q, u.id, 'authorization.review_revoked', 'user', a.user_id, null, { authorization_id: id, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .get('/settings', async (c) => {
    requirePerm(me(c), 'settings.manage', 'quality.manage', 'quotations.manage');
    return tx(c, async (q) => c.json({ settings: await getSettings(q), defaults: DEFAULT_SETTINGS }));
  })
  .put('/settings', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const raw = await body(c, z.record(z.string(), z.unknown()));
    return tx(c, async (q) => {
      for (const [k, v] of Object.entries(raw)) {
        if (!SETTING_KEYS.includes(k as never)) throw invalid(`Unknown setting ${k}`);
        const def = DEFAULT_SETTINGS[k as keyof typeof DEFAULT_SETTINGS];
        if (typeof v !== typeof def) throw invalid(`Setting ${k} has the wrong type`);
        if (k === 'work_acknowledgment_evidence' && v !== 'service_sheet') throw invalid('The completion form is retired: the signed Service Sheet acknowledges the work (work_acknowledgment_evidence is service_sheet)');
        await q.query('insert into settings (key, value, updated_by) values ($1,$2,$3) on conflict (key) do update set value = $2, updated_at = now(), updated_by = $3', [k, JSON.stringify(v), u.id]);
      }
      await audit(q, u.id, 'settings.changed', 'settings', null, null, raw, clientIp(c));
      return c.json({ settings: await getSettings(q) });
    });
  })
  .get('/audit', async (c) => {
    const u = me(c);
    requirePerm(u, 'audit.read');
    const { where, params } = auditFilter(c.req.query(), u);
    const pageSize = Math.min(100, Math.max(10, Number(c.req.query('page_size')) || 50));
    const page = Math.max(1, Number(c.req.query('page')) || 1);
    return tx(c, async (q) => {
      const [cnt] = await q.query<{ n: number }>(`select count(*)::int as n from audit_logs a left join users u on u.id = a.actor_user_id ${AUDIT_REF_JOIN} where ${where}`, params);
      const rows = await q.query<any>(
        `select a.id, a.action, a.record_kind, a.record_id, a.client_org_id, a.data, a.at, a.actor_user_id, u.full_name as actor,
                (select array_agg(ur.role order by ur.role) from user_roles ur where ur.user_id = a.actor_user_id) as actor_roles,
                ref.record_ref, ref.link_kind, ref.link_id
           from audit_logs a left join users u on u.id = a.actor_user_id ${AUDIT_REF_JOIN}
          where ${where} order by a.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`,
        params,
      );
      return c.json({ items: rows.map((r) => ({ ...r, data: cleanData(r.data), ...changeOf(cleanData(r.data)) })), total: cnt?.n ?? 0, page, page_size: pageSize });
    });
  })
  .get('/audit/facets', async (c) => {
    const u = me(c);
    requirePerm(u, 'audit.read');
    return tx(c, async (q) =>
      c.json({
        kinds: (await q.query<{ k: string }>('select distinct record_kind as k from audit_logs order by 1')).map((r) => r.k),
        actions: (await q.query<{ k: string }>('select distinct action as k from audit_logs order by 1')).map((r) => r.k),
        actors: await q.query('select distinct u.id, u.full_name, u.kind from audit_logs a join users u on u.id = a.actor_user_id order by u.full_name'),
      }),
    );
  })
  // CSV of the filtered audit log (at most 5,000 rows). The export itself is recorded in the audit log.
  .get('/audit/export.csv', async (c) => {
    const u = me(c);
    requirePerm(u, 'audit.read');
    const { where, params, filters } = auditFilter(c.req.query(), u);
    return tx(c, async (q) => {
      const rows = await q.query<any>(
        `select a.id, a.at, u.full_name as actor, a.action, a.record_kind, a.record_id, ref.record_ref, a.data
           from audit_logs a left join users u on u.id = a.actor_user_id ${AUDIT_REF_JOIN} where ${where} order by a.id desc limit 5000`,
        params,
      );
      await audit(q, u.id, 'audit.exported', 'audit_log', null, null, { filters, rows: rows.length }, clientIp(c));
      const cell = (v: unknown) => {
        const t = v == null ? '' : typeof v === 'string' ? v : v instanceof Date ? v.toISOString() : JSON.stringify(v);
        // Quote every cell; neutralise spreadsheet formulas.
        return '"' + (/^[=+\-@]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"';
      };
      const lines = [['id', 'at_utc', 'actor', 'action', 'record_kind', 'record_id', 'record', 'data'].join(',')];
      for (const r of rows) lines.push([r.id, new Date(r.at).toISOString(), r.actor ?? 'system', r.action, r.record_kind, r.record_id, r.record_ref, cleanData(r.data)].map(cell).join(','));
      return new Response('\ufeff' + lines.join('\r\n'), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`, 'cache-control': 'no-store' },
      });
    });
  });

/** Exposed for the client authority routes. */
export { authoritySchema, assertSitesOfOrg };

/**
 * Audit log filters (all optional): actor (user id), action (exact, or a prefix ending in "."), record_kind,
 * record (record id, or a number/name such as JOB-2026-00019), from/to (dates, Manila), q (free text).
 * A reader limited to some clients sees only entries for those clients (or entries tied to no client).
 */
function auditFilter(qs: Record<string, string>, u: CurrentUser) {
  const params: unknown[] = [];
  const where: string[] = ['true'];
  const add = (sql: (p: string) => string, v: unknown) => {
    params.push(v);
    where.push(sql(`$${params.length}`));
  };
  const filters: Record<string, string> = {};
  for (const k of ['actor', 'action', 'record_kind', 'record_id', 'record', 'from', 'to', 'q']) if (qs[k]?.trim()) filters[k] = qs[k].trim().slice(0, 200);
  if (filters.actor) {
    if (!/^[0-9a-f-]{36}$/i.test(filters.actor)) throw invalid('Unknown person');
    add((p) => `a.actor_user_id = ${p}::uuid`, filters.actor);
  }
  if (filters.action) filters.action.endsWith('.') ? add((p) => `a.action like ${p} || '%'`, filters.action) : add((p) => `a.action = ${p}`, filters.action);
  if (filters.record_kind) add((p) => `a.record_kind = ${p}`, filters.record_kind);
  if (filters.record_id) add((p) => `a.record_id = ${p}`, filters.record_id);
  if (filters.record) add((p) => `(a.record_id = ${p} or ref.record_ref ilike ${p} || '%')`, filters.record);
  for (const k of ['from', 'to'] as const) if (filters[k] && !/^\d{4}-\d{2}-\d{2}$/.test(filters[k]!)) throw invalid('Dates are YYYY-MM-DD');
  if (filters.from) add((p) => `a.at >= (${p}::date)::timestamp at time zone 'Asia/Manila'`, filters.from);
  if (filters.to) add((p) => `a.at < (${p}::date + 1)::timestamp at time zone 'Asia/Manila'`, filters.to);
  if (filters.q) add((p) => `(a.action ilike '%' || ${p} || '%' or a.data::text ilike '%' || ${p} || '%' or coalesce(ref.record_ref, '') ilike '%' || ${p} || '%' or coalesce(u.full_name, '') ilike '%' || ${p} || '%')`, filters.q);
  if (u.client_scope !== null) add((p) => `(a.client_org_id is null or a.client_org_id = any(${p}::uuid[]))`, u.client_scope);
  return { where: where.join(' and '), params, filters };
}
