import type { ClientAuthorityKind, Permission } from '@bsp/shared';
import type { Queryable } from '../db/types';
import { conflict, forbidden, notFound } from '../http/errors';
import type { CurrentUser } from '../http/context';

/**
 * The single place where client isolation is decided. Every query over client-owned rows uses
 * scopeClause(); every fetched record passes assertInScope(). Out-of-scope records answer
 * "not found", so their existence is not disclosed.
 */

export const isProvider = (u: CurrentUser) => u.kind === 'provider';
export const has = (u: CurrentUser, p: Permission) => isProvider(u) && u.permissions.includes(p);

export function requirePerm(u: CurrentUser, ...anyOf: Permission[]) {
  if (!anyOf.some((p) => has(u, p))) throw forbidden();
}

export function requireProvider(u: CurrentUser) {
  if (!isProvider(u)) throw notFound();
}

/** Sites a client user may see; null = all sites of the org (or a provider user). */
export function clientSites(u: CurrentUser, kinds?: ClientAuthorityKind[]): string[] | null {
  if (isProvider(u)) return null;
  const auth = u.authorities.filter((a) => !kinds || kinds.includes(a.kind));
  if (auth.some((a) => a.site_id === null)) return null;
  return auth.map((a) => a.site_id!).filter(Boolean);
}

export function hasAuthority(u: CurrentUser, kind: ClientAuthorityKind, siteId?: string | null): boolean {
  if (isProvider(u)) return false;
  return u.authorities.some((a) => a.kind === kind && (a.site_id === null || !siteId || a.site_id === siteId));
}

export function authorityFor(u: CurrentUser, kind: ClientAuthorityKind, siteId: string | null) {
  return u.authorities.find((a) => a.kind === kind && (a.site_id === null || a.site_id === siteId)) ?? null;
}

/**
 * SQL fragment restricting `alias.client_org_id` (and `alias.site_id` when given) to the
 * caller's scope. Pushes parameters onto `params`.
 */
export function scopeClause(u: CurrentUser, params: unknown[], orgCol: string, siteCol?: string): string {
  const parts: string[] = [];
  if (u.client_scope !== null) {
    params.push(u.client_scope);
    parts.push(`${orgCol} = any($${params.length}::uuid[])`);
  }
  if (siteCol && !isProvider(u)) {
    const sites = clientSites(u);
    if (sites !== null) {
      params.push(sites);
      parts.push(`${siteCol} = any($${params.length}::uuid[])`);
    }
  }
  if (!isProvider(u) && u.authorities.length === 0) parts.push('false');
  return parts.length ? parts.join(' and ') : 'true';
}

export function inScope(u: CurrentUser, row: { client_org_id: string | null; site_id?: string | null }): boolean {
  if (!row.client_org_id) return isProvider(u);
  if (u.client_scope !== null && !u.client_scope.includes(row.client_org_id)) return false;
  if (!isProvider(u)) {
    if (!u.authorities.length) return false;
    const sites = clientSites(u);
    if (sites !== null && row.site_id && !sites.includes(row.site_id)) return false;
  }
  return true;
}

export function assertInScope<T extends { client_org_id: string | null; site_id?: string | null }>(u: CurrentUser, row: T | null | undefined, what = 'Record'): T {
  if (!row || !inScope(u, row)) throw notFound(what);
  return row;
}

/** Loads a client org id/site the caller may act on, checking the submitted ids belong together. */
export async function assertSiteOfOrg(q: Queryable, orgId: string, siteId: string) {
  const [s] = await q.query<{ id: string }>('select id from sites where id = $1 and client_org_id = $2 and is_active', [siteId, orgId]);
  if (!s) throw notFound('Site');
}

/**
 * Agreed mutation policy for connected cases (integration-v1 capabilities `portal_decisions_allowed: false`,
 * COORDINATION P12): for a request that came from a connected hospital CMMS, quotation decisions and
 * receipts are made in that CMMS. Provider-recorded alternatives show the case read-only,
 * so two channels can never record conflicting decisions. Everything else (progress, documents) is unchanged.
 */
export async function assertNotConnectedCase(q: Queryable, requestId: string, what: string) {
  const [r] = await q.query<{ channel: string }>('select channel from service_requests where id = $1', [requestId]);
  if (r?.channel === 'hospital_integration') {
    throw conflict(`${what} for this case is made in the hospital's connected CMMS, not here`, 'connected_case');
  }
}

/* ------------------------------------------------------------------ read access by responsibility (docs/16) */
/*
 * The menu is not the security boundary. These checks decide who may READ each kind of record through the API.
 * - Technicians get no lists. They read what their own jobs need: the job and its files, the unit, and
 *   the unit's earlier service history.
 * - A read outside the caller's responsibilities answers 403.
 * - A record outside the client scope answers 404, as before.
 */
const anyOf = (u: CurrentUser, ps: Permission[]) => ps.some((p) => has(u, p));
/** Clients, the equipment registry and issued documents: office and technical staff who work across jobs. */
export const OFFICE_READ: Permission[] = ['jobs.read_all', 'clients.manage', 'equipment.manage', 'requests.manage', 'quotations.manage', 'contracts.manage', 'billing.manage', 'reports.read'];
/** Service requests: intake, quotation, assignment, closure and complaint handling. */
export const REQUEST_READ: Permission[] = ['requests.manage', 'quotations.manage', 'contracts.manage', 'jobs.assign', 'jobs.close', 'quality.manage', 'reports.read'];
/** Quotations and prices: preparation, internal approval, agreements and billing. */
export const QUOTATION_READ: Permission[] = ['quotations.manage', 'quotations.approve_internal', 'contracts.manage', 'requests.manage', 'billing.manage', 'reports.read'];
/** Complaints and concerns. */
export const COMPLAINT_READ: Permission[] = ['quality.manage', 'requests.manage', 'jobs.assign', 'jobs.close', 'reports.read'];
/** Receipt sets and completion evidence. */
export const RECEIPT_READ: Permission[] = ['custody.manage', 'jobs.close', 'jobs.assign', 'requests.manage', 'billing.manage', 'reports.read', 'quality.manage'];

export const canReadOffice = (u: CurrentUser) => isProvider(u) && anyOf(u, OFFICE_READ);
export const canReadRequests = (u: CurrentUser) => isProvider(u) && anyOf(u, REQUEST_READ);
export const canReadQuotations = (u: CurrentUser) => isProvider(u) && anyOf(u, QUOTATION_READ);
export const canReadComplaints = (u: CurrentUser) => isProvider(u) && anyOf(u, COMPLAINT_READ);
export const canReadReceipts = (u: CurrentUser) => isProvider(u) && anyOf(u, RECEIPT_READ);

export function requireRead(ok: boolean) {
  if (!ok) throw forbidden('This record is outside your responsibilities');
}

/** SQL: the jobs that a person without jobs.read_all may see (assigned to them now, or they performed a result). */
export function ownJobsSql(u: CurrentUser, params: unknown[], jobAlias = 'j'): string {
  params.push(u.id);
  const p = `$${params.length}::uuid`;
  // docs/25: a technician who handed the work over keeps reading the job (their entries stay theirs).
  return `(${jobAlias}.assignee_user_id = ${p} or exists (select 1 from work_results wr where wr.job_id = ${jobAlias}.id and wr.performer_user_id = ${p}) or exists (select 1 from job_handovers jh where jh.job_id = ${jobAlias}.id and jh.from_user_id = ${p}))`;
}

/** Whether the caller may read this job (the same rule as loadJob). */
export async function canReadJob(q: Queryable, u: CurrentUser, jobId: string): Promise<boolean> {
  if (!isProvider(u)) return false;
  const [j] = await q.query<{ client_org_id: string; assignee_user_id: string | null }>('select client_org_id, assignee_user_id from service_jobs where id = $1', [jobId]);
  if (!j || !inScope(u, j)) return false;
  if (has(u, 'jobs.read_all') || j.assignee_user_id === u.id) return true;
  const [perf] = await q.query('select 1 from work_results where job_id = $1 and performer_user_id = $2', [jobId, u.id]);
  return Boolean(perf);
}

/** Whether the caller may open this client unit: office staff, or a technician with a job on it. */
export async function canReadEquipment(q: Queryable, u: CurrentUser, equipmentId: string): Promise<boolean> {
  if (canReadOffice(u)) return true;
  if (!isProvider(u) || !has(u, 'jobs.work')) return false;
  const params: unknown[] = [equipmentId];
  const [row] = await q.query(`select 1 from service_jobs j where j.equipment_id = $1 and ${ownJobsSql(u, params)} limit 1`, params);
  return Boolean(row);
}
