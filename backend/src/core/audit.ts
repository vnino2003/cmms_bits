import type { Queryable } from '../db/types';

export async function audit(
  q: Queryable,
  actor: string | null,
  action: string,
  recordKind: string,
  recordId: string | null,
  clientOrgId: string | null = null,
  data: Record<string, unknown> = {},
  ip: string | null = null,
) {
  await q.query('insert into audit_logs (actor_user_id, action, record_kind, record_id, client_org_id, data, ip) values ($1,$2,$3,$4,$5,$6,$7)', [
    actor,
    action,
    recordKind,
    recordId,
    clientOrgId,
    JSON.stringify(data),
    ip,
  ]);
}
