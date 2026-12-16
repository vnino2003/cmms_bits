import { manilaDate } from '@bsp/shared';
import type { Queryable } from '../db/types';

/*
 * docs/35 — visit readiness, shared by the Service Sheet, the start of on-site work and the planning workspace.
 *   select jobs → assign technician → confirm visit → prepare / print Service Sheet → (on or after the visit date) start.
 * A visit is TENTATIVE until an authorized person confirms it (visits.confirmed_at). Cancelled visits never qualify.
 * Jobs never start by themselves when the date arrives; the assigned technician starts each job.
 */

export interface VisitInfo {
  id: string;
  number: string;
  status: 'planned' | 'done' | 'cancelled';
  planned_date: string;
  planned_time: string | null;
  confirmed_at: Date | null;
  confirmation_basis: string | null;
  client_contact_name: string | null;
  early_start_allowed_at: Date | null;
  early_start_reason: string | null;
}

export async function visitInfo(q: Queryable, visitId: string | null | undefined): Promise<VisitInfo | null> {
  if (!visitId) return null;
  const [v] = await q.query<VisitInfo>(
    `select id, number, status, to_char(planned_date, 'YYYY-MM-DD') as planned_date, planned_time, confirmed_at, confirmation_basis, client_contact_name,
            early_start_allowed_at, early_start_reason
       from visits where id = $1`,
    [visitId],
  );
  return v ?? null;
}

export const isConfirmed = (v: VisitInfo | null) => Boolean(v && v.status !== 'cancelled' && v.confirmed_at);

/** Human label of the visit state (used in lists and explanations). */
export function visitStateLabel(v: VisitInfo | null): string {
  if (!v) return 'Not scheduled';
  if (v.status === 'cancelled') return 'Cancelled';
  if (v.status === 'done') return 'Done';
  return v.confirmed_at ? 'Confirmed' : 'Tentative';
}

type PlanJob = { id: string; number: string; service_location: string; assignee_user_id: string | null; visit_id: string | null };

/**
 * Why a Service Sheet cannot be prepared for these on-site jobs yet (one entry per job with problems).
 * On site: an assigned technician and ONE confirmed visit (a tentative date, a cancelled visit or several jobs with no
 * visit do not qualify). Workshop jobs follow their own evidence rules and are not forced into a visit.
 */
export async function sheetPlanningProblems(q: Queryable, jobs: PlanJob[]): Promise<{ job_id: string; number: string; problems: string[] }[]> {
  const out: { job_id: string; number: string; problems: string[] }[] = [];
  const cache = new Map<string, VisitInfo | null>();
  for (const j of jobs) {
    if (j.service_location !== 'on_site') continue;
    const problems: string[] = [];
    if (!j.assignee_user_id) problems.push('No technician assigned: assign one first');
    if (!j.visit_id) problems.push('Not on a visit: schedule and confirm a visit first');
    else {
      if (!cache.has(j.visit_id)) cache.set(j.visit_id, await visitInfo(q, j.visit_id));
      const v = cache.get(j.visit_id)!;
      if (!v || v.status === 'cancelled') problems.push(`Visit ${v?.number ?? ''} was cancelled: schedule a new visit`.replace('  ', ' '));
      else if (!v.confirmed_at) problems.push(`Visit ${v.number} on ${v.planned_date} is tentative: confirm the visit first`);
    }
    if (problems.length) out.push({ job_id: j.id, number: j.number, problems });
  }
  return out;
}

/** Readiness gaps about the visit itself (no date check). Added to the job's readiness for on-site work. */
export async function visitReadinessGaps(q: Queryable, job: { service_location?: string; visit_id?: string | null }): Promise<string[]> {
  if (job.service_location !== 'on_site') return [];
  const v = await visitInfo(q, job.visit_id ?? null);
  if (!v) return ['Not on a visit yet'];
  if (v.status === 'cancelled') return [`Visit ${v.number} was cancelled`];
  if (!v.confirmed_at) return [`Visit ${v.number} is tentative (not confirmed)`];
  return [];
}

/**
 * The start window of on-site work: not before the confirmed visit date unless an authorized person allowed an early
 * start (with a reason) on that visit. A late start (after the date) is allowed: the work simply happens later.
 */
export async function startWindowProblem(q: Queryable, job: { service_location?: string; visit_id?: string | null }, now: Date): Promise<string | null> {
  if (job.service_location !== 'on_site') return null;
  const v = await visitInfo(q, job.visit_id ?? null);
  if (!v || v.status === 'cancelled' || !v.confirmed_at) return null; // reported by visitReadinessGaps
  const today = manilaDate(now);
  if (today < v.planned_date && !v.early_start_allowed_at) {
    return `Visit ${v.number} is planned for ${v.planned_date}: the work starts on that day. To start earlier, the office allows an early start (with a reason) or reschedules the visit`;
  }
  return null;
}

/** Records a visit event (each job also keeps its own history). */
export async function visitEvent(q: Queryable, visitId: string, clientOrgId: string, actor: string | null, kind: string, note: string | null, data: Record<string, unknown> = {}) {
  await q.query('insert into visit_events (visit_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,$4,$5,$6)', [visitId, clientOrgId, actor, kind, note, JSON.stringify(data)]);
}

export interface SheetFreshness {
  /** current: matches the plan; outdated: unsigned and the plan changed (prepare a new one); signed: kept as signed. */
  state: 'current' | 'outdated' | 'signed' | 'void';
  reasons: string[];
  /** Jobs now on the same visit that this sheet does not cover (they need their own sheet; a signature never transfers). */
  uncovered: string[];
}

/**
 * Compares a prepared Service Sheet with the current plan: its visit (date, time, cancelled, confirmation), the jobs
 * still on that visit, and their technicians. Unsigned sheets that no longer match are OUTDATED (prepare a new one;
 * the old version is kept and voided only when replaced). Signed sheets are never rewritten.
 */
export async function sheetFreshness(q: Queryable, formId: string): Promise<SheetFreshness> {
  const [f] = await q.query<{ status: string; visit_id: string | null; content: any; signed: boolean }>(
    `select f.status, f.visit_id, f.content,
            exists (select 1 from completion_evidence e where e.form_id = f.id and e.status in ('submitted','accepted')) as signed
       from completion_forms f where f.id = $1`,
    [formId],
  );
  if (!f) return { state: 'void', reasons: [], uncovered: [] };
  if (f.status === 'void') return { state: 'void', reasons: [], uncovered: [] };
  const content = typeof f.content === 'string' ? JSON.parse(f.content) : f.content;
  const listed: { job_id: string; job_number: string; technician?: string }[] = content?.jobs ?? [];
  const reasons: string[] = [];
  const v = await visitInfo(q, f.visit_id);
  if (f.visit_id && v) {
    if (v.status === 'cancelled') reasons.push(`Visit ${v.number} was cancelled`);
    if (content?.visit?.planned_date && content.visit.planned_date !== v.planned_date) reasons.push(`Visit moved from ${content.visit.planned_date} to ${v.planned_date}`);
    if (v.status === 'planned' && !v.confirmed_at) reasons.push(`Visit ${v.number} is no longer confirmed`);
  }
  const now = await q.query<{ id: string; number: string; visit_id: string | null; technician: string | null; status: string }>(
    `select j.id, j.number, j.visit_id, au.full_name as technician, j.status from service_jobs j left join users au on au.id = j.assignee_user_id where j.id = any($1::uuid[])`,
    [listed.map((l) => l.job_id)],
  );
  for (const l of listed) {
    const j = now.find((x) => x.id === l.job_id);
    if (!j) continue;
    if (j.status === 'cancelled') reasons.push(`${l.job_number} was cancelled`);
    else if ((j.visit_id ?? null) !== (f.visit_id ?? null)) reasons.push(`${l.job_number} is no longer on this visit`);
    if (l.technician !== undefined && (l.technician || null) !== (j.technician || null)) reasons.push(`${l.job_number}: technician changed${j.technician ? ` to ${j.technician}` : ''}`);
  }
  const uncovered = f.visit_id
    ? (await q.query<{ number: string }>(
        `select j.number from service_jobs j where j.visit_id = $1 and j.status not in ('closed','closed_with_exception','cancelled') and j.service_location = 'on_site'
            and not (j.id = any($2::uuid[])) order by j.number`,
        [f.visit_id, listed.map((l) => l.job_id)],
      )).map((r) => r.number)
    : [];
  if (f.signed) return { state: 'signed', reasons, uncovered };
  return { state: reasons.length ? 'outdated' : 'current', reasons, uncovered };
}
