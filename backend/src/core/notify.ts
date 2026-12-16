import type { ClientAuthorityKind, Permission } from '@bsp/shared';
import { ROLE_PERMISSIONS, REVIEW_AUTHORIZATION_PERMISSIONS, SIGNATORY_SCOPE_PERMISSIONS, type ProviderRole } from '@bsp/shared';
import type { Queryable } from '../db/types';

/**
 * In-app notifications carry a generic title and an internal link only. Eligibility is checked
 * when creating them AND again when they are listed (see notifications route), so a person who
 * loses access never sees later details.
 */
export async function notify(q: Queryable, userIds: string[], title: string, link: string, recordKind: string, recordId: string, clientOrgId: string | null) {
  for (const uid of [...new Set(userIds)]) {
    await q.query('insert into notifications (user_id, title, link, record_kind, record_id, client_org_id) values ($1,$2,$3,$4,$5,$6)', [uid, title, link, recordKind, recordId, clientOrgId]);
  }
}

export async function clientUsersWith(q: Queryable, orgId: string, kind: ClientAuthorityKind, siteId: string | null): Promise<string[]> {
  const rows = await q.query<{ user_id: string }>(
    `select distinct a.user_id from client_authorities a join users u on u.id = a.user_id
      where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and u.is_active
        and a.effective_from <= current_date and (a.effective_to is null or a.effective_to >= current_date)
        and (a.site_id is null or $3::uuid is null or a.site_id = $3)`,
    [orgId, kind, siteId],
  );
  return rows.map((r) => r.user_id);
}

export async function providerUsersWith(q: Queryable, perm: Permission, orgId: string | null): Promise<string[]> {
  const roles = (Object.keys(ROLE_PERMISSIONS) as ProviderRole[]).filter((r) => ROLE_PERMISSIONS[r].includes(perm));
  const rows = await q.query<{ id: string }>(
    `select distinct u.id from users u join user_roles r on r.user_id = u.id
      where u.is_active and u.kind = 'provider' and (r.role = any($1) or ($3 and exists (select 1 from signatory_scopes g where g.user_id = u.id and g.revoked_at is null))
             or ($4 and exists (select 1 from staff_authorizations a where a.user_id = u.id and a.kind = 'technical_review' and a.revoked_at is null)))
        and ($2::uuid is null or not exists (select 1 from user_client_scope s where s.user_id = u.id)
             or exists (select 1 from user_client_scope s where s.user_id = u.id and s.client_org_id = $2))`,
    [roles, orgId, SIGNATORY_SCOPE_PERMISSIONS.includes(perm), REVIEW_AUTHORIZATION_PERMISSIONS.includes(perm)],
  );
  return rows.map((r) => r.id);
}
