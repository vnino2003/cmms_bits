import { Hono } from 'hono';
import { z } from 'zod';
import { SERVICE_TYPE_LABEL, jobLifecycle, jobTransition, jobWorkStarted, manilaDate, type JobAction, type JobStatus, type ServiceType } from '@bsp/shared';
import { assertInScope, canReadRequests, has, isProvider, requirePerm, requireRead } from '../core/access';
import { audit } from '../core/audit';
import { notify } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { jobReadiness, procedureFits, proceduresFor, unitKind } from '../core/procedures';
import { isConfirmed, sheetFreshness, sheetPlanningProblems, startWindowProblem, visitEvent, visitInfo, visitStateLabel, type VisitInfo } from '../core/visitPlanning';
import type { Queryable } from '../db/types';
import { conflict, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { HHMM } from './operations';
import { dayWarnings } from './schedule';

/*
 * docs/35 — planning a Service Request and its jobs.
 *   A Service Request is the parent; each job is one unit / service task with its own assignee, checklist, results,
 *   review, documents and status; a visit groups on-site work done together. Grouping never starts, completes or
 *   closes jobs together.
 *   GET  /planning/requests/:id   the SR workspace (every linked job, readiness, visit, sheet, next action, counts)
 *   POST /planning/preview        per-job eligibility for a bulk action, explained (nothing is changed)
 *   POST /visits/:id/confirm | /unconfirm | /early-start | /cancel | /split ; GET /visits/:id/events
 * Bulk actions are applied with the existing per-record endpoints (assign, checklist, visit), each of which checks
 * again on the server: the preview explains, the record decides.
 */

const ENDED = ['closed', 'closed_with_exception', 'cancelled'];
const PLANNING_PERMS = ['jobs.assign', 'requests.manage', 'jobs.close', 'custody.manage'] as const;

type Job = {
  id: string; number: string; status: JobStatus; status_before_hold: string | null; service_type: string; service_location: string; client_org_id: string; site_id: string;
  request_id: string; equipment_id: string; assignee_user_id: string | null; assignee_name: string | null; visit_id: string | null; procedure_id: string | null;
  procedure_label: string | null; procedure_status: string | null; unit: string; serial_no: string; asset_tag: string | null; department: string | null; site_name: string;
  issued: boolean; latest_outcome: string | null; hold_reason: string | null; needs_reassignment: boolean;
};

async function requestJobs(q: Queryable, requestId: string, jobIds?: string[]): Promise<Job[]> {
  return q.query<Job>(
    `select j.id, j.number, j.status, j.status_before_hold, j.service_type, j.service_location, j.client_org_id, j.site_id, j.request_id, j.equipment_id,
            j.assignee_user_id, au.full_name as assignee_name, j.visit_id, j.procedure_id, p.code || ' v' || p.revision || ' — ' || p.title as procedure_label, p.status as procedure_status,
            f.name || ' ' || m.name as unit, e.serial_no, e.asset_tag, dp.name as department, s.name as site_name, j.hold_reason, j.needs_reassignment,
            exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as issued,
            (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as latest_outcome
       from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
       join sites s on s.id = j.site_id left join departments dp on dp.id = e.department_id left join users au on au.id = j.assignee_user_id left join procedures p on p.id = j.procedure_id
      where j.request_id = $1 ${jobIds ? 'and j.id = any($2::uuid[])' : ''} order by j.number`,
    jobIds ? [requestId, jobIds] : [requestId],
  );
}

async function latestSheet(q: Queryable, jobId: string) {
  const [f] = await q.query<{ id: string; number: string; file_id: string | null; visit_id: string | null; generated_at: Date }>(
    `select f.id, f.number, f.file_id, f.visit_id, f.generated_at from completion_forms f join completion_form_jobs fj on fj.form_id = f.id
      where fj.job_id = $1 and f.kind = 'service_sheet' and f.status <> 'void' order by f.generated_at desc limit 1`,
    [jobId],
  );
  if (!f) return null;
  return { ...f, ...(await sheetFreshness(q, f.id)) };
}

type Next = { action: string; owner: string; mine: boolean; key: string };
/** One next action per job, derived from its records; `mine` follows the viewer's real permissions. */
function nextAction(u: CurrentUser, j: Job, gaps: string[], visit: VisitInfo | null, sheet: Awaited<ReturnType<typeof latestSheet>>, today: string): Next {
  const office = has(u, 'jobs.assign');
  const tech = j.assignee_user_id === u.id && has(u, 'jobs.work');
  const started = jobWorkStarted(j.status, j.status_before_hold);
  if (ENDED.includes(j.status)) return { key: 'none', action: j.status === 'cancelled' ? 'Cancelled' : 'Closed', owner: '—', mine: false };
  if (j.status === 'on_hold') return { key: 'hold', action: 'Resolve the hold', owner: 'Service manager', mine: has(u, 'jobs.assign') };
  if (!started) {
    if (!j.assignee_user_id) return { key: 'assign', action: 'Assign a technician', owner: 'Coordinator', mine: office };
    if (gaps.some((g) => /checklist/i.test(g))) return { key: 'checklist', action: 'Attach a published checklist', owner: 'Coordinator', mine: office };
    if (gaps.some((g) => /received at the workshop/.test(g))) return { key: 'receive', action: 'Receive the unit at the workshop', owner: 'Coordinator', mine: has(u, 'custody.manage') };
    if (j.service_location === 'on_site') {
      if (!visit || visit.status === 'cancelled') return { key: 'schedule', action: 'Schedule a visit', owner: 'Coordinator', mine: office };
      if (!visit.confirmed_at) return { key: 'confirm', action: `Confirm visit ${visit.number}`, owner: 'Coordinator', mine: office };
      if (!sheet || sheet.state === 'outdated') return { key: 'sheet', action: sheet ? 'Prepare a new Service Sheet' : 'Prepare the Service Sheet', owner: 'Coordinator or technician', mine: office || tech };
      if (today < visit.planned_date && !visit.early_start_allowed_at) return { key: 'wait', action: `Visit on ${visit.planned_date}`, owner: j.assignee_name ?? 'Technician', mine: false };
    }
    if (gaps.length) return { key: 'gap', action: gaps[0]!, owner: 'Coordinator', mine: office };
    return { key: 'start', action: 'Start the work', owner: j.assignee_name ?? 'Technician', mine: tech };
  }
  switch (j.status) {
    case 'in_progress': return { key: 'work', action: 'Perform and submit', owner: j.assignee_name ?? 'Technician', mine: tech };
    case 'returned_for_correction': return { key: 'correct', action: 'Correct and resubmit', owner: j.assignee_name ?? 'Technician', mine: tech };
    case 'awaiting_review': return { key: 'review', action: 'Technical review', owner: 'Technical reviewer', mine: has(u, 'jobs.review') && j.assignee_user_id !== u.id };
    case 'reviewed':
      return j.issued
        ? { key: 'close', action: 'Send documents, then close', owner: 'Coordinator · Service manager', mine: has(u, 'jobs.close') || has(u, 'custody.manage') }
        : { key: 'issue', action: 'Release the report', owner: 'Authorized signatory', mine: has(u, 'documents.issue') };
    default: return { key: 'other', action: '—', owner: '—', mine: false };
  }
}

/** Counting bucket of a job (several stages side by side; no single linear bar for the request). */
function bucket(j: Job, n: Next): string {
  if (j.status === 'cancelled') return 'cancelled';
  if (ENDED.includes(j.status)) return 'closed';
  if (['assign', 'checklist', 'schedule', 'receive', 'gap', 'hold'].includes(n.key)) return 'to_plan';
  if (n.key === 'confirm') return 'tentative';
  if (n.key === 'sheet') return 'sheet';
  if (['wait', 'start'].includes(n.key)) return 'ready';
  if (['work', 'correct'].includes(n.key)) return 'in_work';
  if (n.key === 'review') return 'review';
  return 'release';
}

async function assignableTechnicians(q: Queryable, clientOrgId: string) {
  return q.query<{ id: string; name: string; roles: string[] }>(
    `select u.id, u.full_name as name, array_agg(distinct r.role) as roles from users u join user_roles r on r.user_id = u.id
      where u.is_active and u.kind = 'provider' and r.role in ('technician', 'service_manager')
        and (not exists (select 1 from user_client_scope s where s.user_id = u.id) or exists (select 1 from user_client_scope s where s.user_id = u.id and s.client_org_id = $1))
      group by u.id, u.full_name order by u.full_name`,
    [clientOrgId],
  );
}

async function moveJob(q: Queryable, u: CurrentUser, j: { id: string; client_org_id: string; status: JobStatus; status_before_hold: string | null }, action: JobAction, note: string, extra: Record<string, unknown>) {
  const to = jobTransition(action, j.status);
  if (!to) throw conflict(`Cannot ${action} a job that is ${j.status.replace(/_/g, ' ')}`);
  const target = to === 'previous' ? (j.status_before_hold ?? 'ready_to_schedule') : to;
  await q.query('update service_jobs set status = $2, version = version + 1, updated_at = now() where id = $1', [j.id, target]);
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, from_status, to_status, note, client_visible, data) values ($1,$2,$3,$4,$5,$6,$7,true,$8)`, [j.id, j.client_org_id, u.id, action, j.status, target, note, JSON.stringify(extra)]);
}

async function lockVisit(q: Queryable, u: CurrentUser, id: string) {
  const [v] = await q.query<{ id: string; number: string; client_org_id: string; site_id: string; status: string; planned_date: string; planned_time: string | null; confirmed_at: Date | null }>(
    `select id, number, client_org_id, site_id, status, to_char(planned_date, 'YYYY-MM-DD') as planned_date, planned_time, confirmed_at from visits where id = $1 for update`,
    [id],
  );
  assertInScope(u, v, 'Visit');
  return v!;
}

async function jobsOfVisit(q: Queryable, visitId: string) {
  return q.query<{ id: string; number: string; client_org_id: string; status: JobStatus; status_before_hold: string | null; assignee_user_id: string | null }>(
    'select id, number, client_org_id, status, status_before_hold, assignee_user_id from service_jobs where visit_id = $1 order by number',
    [visitId],
  );
}

async function jobNote(q: Queryable, u: CurrentUser, jobs: { id: string; client_org_id: string }[], kind: string, note: string, data: Record<string, unknown> = {}) {
  for (const j of jobs) await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,$4,$5,false,$6)`, [j.id, j.client_org_id, u.id, kind, note, JSON.stringify(data)]);
}

const BASIS_LABEL: Record<string, string> = {
  provider_schedule: 'Confirmed on the provider schedule (not a client confirmation)',
  client_phone: 'Client agreed by phone',
  client_email: 'Client agreed by e-mail',
  client_in_person: 'Client agreed in person',
  client_letter: 'Client agreed in writing',
};

export const planningRoutes = new Hono<AppEnv>()
  /** The SR workspace: every job of the request with what it needs next. Office staff only (no technician SR page). */
  .get('/requests/:id', async (c) => {
    const u = me(c);
    requireRead(canReadRequests(u) && has(u, 'jobs.read_all'));
    const id = param(c, 'id');
    const now = svc(c).now();
    const today = manilaDate(now);
    return tx(c, async (q) => {
      const [r] = await q.query<{ id: string; number: string; client_org_id: string; site_id: string; client_name: string; site_name: string; status: string }>(
        `select r.id, r.number, r.client_org_id, r.site_id, o.name as client_name, s.name as site_name, r.status from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id where r.id = $1`,
        [id],
      );
      assertInScope(u, r, 'Request');
      const jobs = await requestJobs(q, id);
      const visits = new Map<string, VisitInfo | null>();
      const items = [];
      for (const j of jobs) {
        if (j.visit_id && !visits.has(j.visit_id)) visits.set(j.visit_id, await visitInfo(q, j.visit_id));
        const visit = j.visit_id ? visits.get(j.visit_id)! : null;
        const started = jobWorkStarted(j.status, j.status_before_hold);
        const gaps = !started && !ENDED.includes(j.status) ? (await jobReadiness(q, j)) : [];
        const sheet = j.service_location === 'on_site' ? await latestSheet(q, j.id) : null;
        const next = nextAction(u, j, gaps, visit, sheet, today);
        const unit = await unitKind(q, j.equipment_id);
        const checklistProblem = j.procedure_id ? await procedureFits(q, j.procedure_id, j.service_type, unit) : null;
        items.push({
          ...j,
          service_label: SERVICE_TYPE_LABEL[j.service_type as ServiceType] ?? j.service_type,
          lifecycle: jobLifecycle(j.status, { issued: j.issued, outcome: j.latest_outcome }),
          visit: visit ? { ...visit, state: visitStateLabel(visit) } : null,
          readiness: gaps,
          start_note: !started && !ENDED.includes(j.status) ? await startWindowProblem(q, j, now) : null,
          checklist_problem: checklistProblem,
          sheet,
          next,
          bucket: bucket(j, next),
        });
      }
      const counts: Record<string, number> = {};
      for (const i of items) counts[i.bucket] = (counts[i.bucket] ?? 0) + 1;
      const visitList = [];
      for (const [vid, v] of visits) {
        if (!v) continue;
        const [x] = await q.query<{ site_name: string; notes: string; confirmed_by_name: string | null }>(
          'select s.name as site_name, v.notes, cu.full_name as confirmed_by_name from visits v join sites s on s.id = v.site_id left join users cu on cu.id = v.confirmed_by where v.id = $1',
          [vid],
        );
        visitList.push({ ...v, ...x, state: visitStateLabel(v), basis_label: v.confirmation_basis ? BASIS_LABEL[v.confirmation_basis] : null, jobs: items.filter((i) => i.visit_id === vid).map((i) => i.number) });
      }
      visitList.sort((a, b) => a.planned_date.localeCompare(b.planned_date));
      // Checklists that fit at least one open job, with the jobs each one fits (bulk attach never guesses).
      const checklists = new Map<string, { id: string; code: string; revision: number; title: string; service_type: string; fits: string[] }>();
      if (has(u, 'jobs.assign')) {
        for (const j of jobs.filter((x) => !ENDED.includes(x.status) && !['awaiting_review', 'reviewed'].includes(x.status))) {
          const { options } = await proceduresFor(q, j.service_type, await unitKind(q, j.equipment_id));
          for (const p of options) {
            const k = checklists.get(p.id) ?? { id: p.id, code: p.code, revision: p.revision, title: p.title, service_type: j.service_type, fits: [] };
            k.fits.push(j.id);
            checklists.set(p.id, k);
          }
        }
      }
      return c.json({
        request: r,
        today,
        items,
        counts,
        visits: visitList,
        technicians: has(u, 'jobs.assign') ? await assignableTechnicians(q, r!.client_org_id) : [],
        checklists: [...checklists.values()],
        can: { plan: has(u, 'jobs.assign'), sheet: has(u, 'jobs.assign') || has(u, 'custody.manage') || has(u, 'jobs.close'), confirm: has(u, 'jobs.assign') },
      });
    });
  })
  /** Per-job eligibility for a bulk action, with the reason for every job that cannot take it. Changes nothing. */
  .post('/preview', async (c) => {
    const u = me(c);
    requirePerm(u, ...PLANNING_PERMS);
    const input = await body(c, z.object({
      request_id: uuid,
      job_ids: z.array(uuid).min(1).max(60),
      action: z.enum(['assign', 'checklist', 'schedule', 'move', 'sheet']),
      assignee_user_id: uuid.optional(),
      procedure_id: uuid.optional(),
      visit_id: uuid.optional(),
      planned_date: isoDate.optional(),
      planned_time: HHMM.nullable().optional(),
    }));
    return tx(c, async (q) => {
      const [r] = await q.query<{ client_org_id: string; site_id: string }>('select client_org_id, site_id from service_requests where id = $1', [input.request_id]);
      assertInScope(u, r, 'Request');
      const jobs = await requestJobs(q, input.request_id, input.job_ids);
      if (jobs.length !== new Set(input.job_ids).size) throw invalid('Some selected jobs do not belong to this request');
      const items: { job_id: string; number: string; eligible: boolean; problems: string[]; note?: string }[] = [];
      const warnings: string[] = [];
      const target = input.visit_id ? await visitInfo(q, input.visit_id) : null;
      if (input.visit_id && !target) throw notFound('Visit');
      const sheetProblems = input.action === 'sheet' ? await sheetPlanningProblems(q, jobs) : [];
      const sites = new Set(jobs.map((j) => j.site_id));
      const visitsSel = new Set(jobs.map((j) => j.visit_id ?? ''));
      for (const j of jobs) {
        const problems: string[] = [];
        let note: string | undefined;
        const started = jobWorkStarted(j.status, j.status_before_hold);
        if (ENDED.includes(j.status)) problems.push(`Already ${j.status.replace(/_/g, ' ')}`);
        if (input.action === 'assign') {
          if (!has(u, 'jobs.assign')) problems.push('Assigning is done by the coordinator or Service manager');
          if (started) problems.push('The work has started: a handover by the Service manager changes hands');
          if (['awaiting_review', 'reviewed'].includes(j.status)) problems.push('Past the technician’s part');
          if (input.assignee_user_id && j.assignee_user_id === input.assignee_user_id) note = 'Already assigned to this person';
          else if (j.assignee_user_id) note = `Replaces ${j.assignee_name}`;
        }
        if (input.action === 'checklist') {
          if (!has(u, 'jobs.assign')) problems.push('Checklists are attached by the coordinator or Service manager');
          if (!input.procedure_id) problems.push('Choose a checklist');
          else {
            const why = await procedureFits(q, input.procedure_id, j.service_type, await unitKind(q, j.equipment_id));
            if (why) problems.push(why);
          }
          if (started && !['in_progress', 'on_hold', 'returned_for_correction'].includes(j.status)) problems.push('The checklist cannot change after the result was submitted');
          else if (started) problems.push('The work has started: change it on the job, with a reason');
          if (j.procedure_id === input.procedure_id) note = 'Already attached';
        }
        if (input.action === 'schedule' || input.action === 'move') {
          if (!has(u, 'jobs.assign')) problems.push('Visits are planned by the coordinator or Service manager');
          if (j.service_location !== 'on_site') problems.push('Workshop job: planned through intake, not a client visit');
          if (started) problems.push('The work has started: the job keeps its visit');
          if (j.status === 'on_hold') problems.push('On hold: resume it first');
          if (sites.size > 1) problems.push('The selection spans several sites: one visit is for one site');
          if (target) {
            if (target.status !== 'planned') problems.push(`Visit ${target.number} is ${target.status}`);
            if (j.visit_id === target.id) note = `Already in ${target.number}`;
          }
          if (input.action === 'schedule' && j.visit_id && j.visit_id !== input.visit_id) {
            const v = await visitInfo(q, j.visit_id);
            if (v?.status === 'planned') problems.push(`Already in visit ${v.number} on ${v.planned_date}: use “Move to another visit”`);
          }
          if (input.action === 'move' && !j.visit_id) problems.push('Not on a visit yet: use “Schedule visit”');
        }
        if (input.action === 'sheet') {
          if (j.service_location !== 'on_site') problems.push('Workshop job: a Service Sheet is optional and prepared from the job');
          problems.push(...(sheetProblems.find((x) => x.job_id === j.id)?.problems ?? []));
          if (visitsSel.size > 1) problems.push('The selection spans several visits: one sheet per visit');
          const s = await latestSheet(q, j.id);
          if (s?.state === 'signed') note = `${s.number} is signed: a new sheet needs a reason (for example a second visit)`;
          else if (s?.state === 'current') note = `${s.number} is current: a new sheet replaces it`;
          else if (s?.state === 'outdated') note = `${s.number} is outdated (${s.reasons.join('; ')}): a new sheet replaces it`;
        }
        items.push({ job_id: j.id, number: j.number, eligible: !problems.length, problems, note });
      }
      // Technician availability for the chosen date (warnings, never blocking).
      const date = input.planned_date ?? target?.planned_date;
      if ((input.action === 'schedule' || input.action === 'move' || input.action === 'assign') && date) {
        const techs = input.action === 'assign' && input.assignee_user_id ? [input.assignee_user_id] : [...new Set(jobs.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x)))];
        if (techs.length) warnings.push(...(await dayWarnings(q, u, techs, date, { site_id: jobs[0]!.site_id, time: input.planned_time ?? target?.planned_time ?? null, exclude: input.visit_id })).warnings);
      }
      const eligible = items.filter((i) => i.eligible).length;
      return c.json({ items, eligible, total: items.length, warnings });
    });
  });

/** Visit actions (mounted under /visits next to the existing visit routes). */
export const visitPlanningRoutes = new Hono<AppEnv>()
  /**
   * Explicit, authorized confirmation. The basis says WHO agreed: the provider's own schedule, or the client (with the
   * channel and the contact's name). A client confirmation is never implied.
   */
  .post('/:id/confirm', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const input = await body(c, z.object({
      basis: z.enum(['provider_schedule', 'client_phone', 'client_email', 'client_in_person', 'client_letter']),
      client_contact_name: text(200).default(''),
      note: text(1000).default(''),
    }));
    if (input.basis !== 'provider_schedule' && !input.client_contact_name.trim()) throw invalid('Name the client contact who agreed to the visit');
    return tx(c, async (q) => {
      const v = await lockVisit(q, u, id);
      if (v.status !== 'planned') throw conflict(`Visit ${v.number} is ${v.status}`);
      if (v.planned_date < manilaDate(svc(c).now())) throw conflict('The visit date has passed: reschedule it first');
      const jobs = await jobsOfVisit(q, id);
      if (!jobs.some((j) => !ENDED.includes(j.status))) throw conflict('The visit has no open job');
      await q.query(`update visits set confirmed_at = now(), confirmed_by = $2, confirmation_basis = $3, client_contact_name = nullif($4, ''), confirmation_note = $5 where id = $1`, [id, u.id, input.basis, input.client_contact_name.trim(), input.note.trim()]);
      const what = `${BASIS_LABEL[input.basis]}${input.client_contact_name.trim() ? ` (${input.client_contact_name.trim()})` : ''}`;
      await visitEvent(q, id, v.client_org_id, u.id, 'confirmed', input.note.trim() || null, { basis: input.basis, client_contact_name: input.client_contact_name.trim() || null, date: v.planned_date, time: v.planned_time });
      await jobNote(q, u, jobs, 'visit_confirmed', `Visit ${v.number} on ${v.planned_date}${v.planned_time ? ' ' + v.planned_time : ''} confirmed: ${what}`, { visit_id: id });
      const techs = [...new Set(jobs.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x) && x !== u.id))];
      if (techs.length) await notify(q, techs, `Visit ${v.number} confirmed for ${v.planned_date}${v.planned_time ? ' ' + v.planned_time : ''}`, `/visits`, 'visit', id, v.client_org_id);
      await audit(q, u.id, 'visit.confirmed', 'visit', id, v.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Back to tentative (for example the client asked to hold the date). Prepared unsigned sheets become outdated. */
  .post('/:id/unconfirm', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const v = await lockVisit(q, u, id);
      if (v.status !== 'planned' || !v.confirmed_at) throw conflict('Only a confirmed planned visit can go back to tentative');
      const jobs = await jobsOfVisit(q, id);
      const started = jobs.filter((j) => jobWorkStarted(j.status, j.status_before_hold));
      if (started.length) throw conflict(`Work has started on ${started.map((j) => j.number).join(', ')}`);
      await q.query('update visits set confirmed_at = null, confirmed_by = null, confirmation_basis = null, client_contact_name = null, early_start_allowed_at = null, early_start_allowed_by = null, early_start_reason = null where id = $1', [id]);
      await visitEvent(q, id, v.client_org_id, u.id, 'unconfirmed', reason);
      await jobNote(q, u, jobs, 'visit_unconfirmed', `Visit ${v.number} is tentative again: ${reason}`, { visit_id: id });
      await audit(q, u.id, 'visit.unconfirmed', 'visit', id, v.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** An authorized early start (for example the team is on site a day early, or an urgent need): reason required. */
  .post('/:id/early-start', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(1000).refine((s) => s.trim().length >= 10, 'Give the reason (at least 10 characters)') }));
    return tx(c, async (q) => {
      const v = await lockVisit(q, u, id);
      if (v.status !== 'planned' || !v.confirmed_at) throw conflict('Confirm the visit first: an early start is allowed only on a confirmed visit');
      await q.query('update visits set early_start_allowed_at = now(), early_start_allowed_by = $2, early_start_reason = $3 where id = $1', [id, u.id, reason.trim()]);
      const jobs = await jobsOfVisit(q, id);
      await visitEvent(q, id, v.client_org_id, u.id, 'early_start_allowed', reason.trim(), { planned_date: v.planned_date });
      await jobNote(q, u, jobs, 'early_start_allowed', `Early start allowed before ${v.planned_date}: ${reason.trim()}`, { visit_id: id });
      const techs = [...new Set(jobs.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x)))];
      if (techs.length) await notify(q, techs, `Visit ${v.number}: you may start before ${v.planned_date}`, `/visits`, 'visit', id, v.client_org_id);
      await audit(q, u.id, 'visit.early_start_allowed', 'visit', id, v.client_org_id, { reason: reason.trim() }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Cancels a planned visit: its jobs that have not started go back to "ready to schedule". History stays. */
  .post('/:id/cancel', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const v = await lockVisit(q, u, id);
      if (v.status !== 'planned') throw conflict(`Visit ${v.number} is ${v.status}`);
      const jobs = await jobsOfVisit(q, id);
      const started = jobs.filter((j) => jobWorkStarted(j.status, j.status_before_hold));
      if (started.length) throw conflict(`Work has started on ${started.map((j) => j.number).join(', ')}: those jobs keep this visit. Move the other jobs instead`);
      for (const j of jobs.filter((x) => x.status === 'scheduled')) {
        await moveJob(q, u, j, 'unschedule', `Visit ${v.number} cancelled: ${reason}`, { visit_id: id });
        await q.query('update service_jobs set visit_id = null where id = $1', [j.id]);
      }
      await q.query(`update visits set status = 'cancelled', cancel_reason = $2 where id = $1`, [id, reason]);
      await visitEvent(q, id, v.client_org_id, u.id, 'cancelled', reason, { jobs: jobs.map((j) => j.number) });
      const techs = [...new Set(jobs.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x)))];
      if (techs.length) await notify(q, techs, `Visit ${v.number} on ${v.planned_date} was cancelled`, `/visits`, 'visit', id, v.client_org_id);
      await audit(q, u.id, 'visit.cancelled', 'visit', id, v.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Moves selected not-started jobs of this visit to another visit: a new one (date, time) or an existing planned visit
   * of the same site. The rest stay. A new visit starts tentative unless confirmed in the same step (with its basis).
   */
  .post('/:id/split', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const input = await body(c, z.object({
      job_ids: z.array(uuid).min(1).max(60),
      reason: reqText(1000),
      to_visit_id: uuid.optional(),
      planned_date: isoDate.optional(),
      planned_time: HHMM.nullable().default(null),
      confirm_basis: z.enum(['provider_schedule', 'client_phone', 'client_email', 'client_in_person', 'client_letter']).optional(),
      client_contact_name: text(200).default(''),
    }));
    if (!input.to_visit_id && !input.planned_date) throw invalid('Choose the other visit or a new date');
    if (input.confirm_basis && input.confirm_basis !== 'provider_schedule' && !input.client_contact_name.trim()) throw invalid('Name the client contact who agreed to the visit');
    const now = svc(c).now();
    return tx(c, async (q) => {
      const v = await lockVisit(q, u, id);
      if (v.status !== 'planned') throw conflict(`Visit ${v.number} is ${v.status}`);
      const all = await jobsOfVisit(q, id);
      const chosen = all.filter((j) => input.job_ids.includes(j.id));
      if (chosen.length !== new Set(input.job_ids).size) throw invalid('Some selected jobs are not on this visit');
      const bad = chosen.filter((j) => j.status !== 'scheduled');
      if (bad.length) throw conflict(`${bad.map((j) => `${j.number} (${j.status.replace(/_/g, ' ')})`).join(', ')}: only jobs not started can move`);
      let target: { id: string; number: string; planned_date: string; planned_time: string | null };
      if (input.to_visit_id) {
        if (input.to_visit_id === id) throw invalid('Choose a different visit');
        const t = await lockVisit(q, u, input.to_visit_id);
        if (t.status !== 'planned') throw conflict(`Visit ${t.number} is ${t.status}`);
        if (t.site_id !== v.site_id || t.client_org_id !== v.client_org_id) throw invalid('The other visit is for a different site');
        target = t;
      } else {
        if (input.planned_date! < manilaDate(now)) throw invalid('The new date is in the past (dates are Philippine time)');
        const number = await nextNumber(q, 'visit', now);
        const [n] = await q.query<{ id: string }>(
          `insert into visits (number, client_org_id, site_id, location, planned_date, original_planned_date, notes, created_by, planned_time) values ($1,$2,$3,'on_site',$4,$4,$5,$6,$7) returning id`,
          [number, v.client_org_id, v.site_id, input.planned_date, `Split from ${v.number}: ${input.reason}`, u.id, input.planned_time],
        );
        target = { id: n!.id, number, planned_date: input.planned_date!, planned_time: input.planned_time };
        await visitEvent(q, n!.id, v.client_org_id, u.id, 'created', `Split from ${v.number}: ${input.reason}`, { from_visit_id: id });
        if (input.confirm_basis) {
          await q.query(`update visits set confirmed_at = now(), confirmed_by = $2, confirmation_basis = $3, client_contact_name = nullif($4, '') where id = $1`, [n!.id, u.id, input.confirm_basis, input.client_contact_name.trim()]);
          await visitEvent(q, n!.id, v.client_org_id, u.id, 'confirmed', null, { basis: input.confirm_basis, client_contact_name: input.client_contact_name.trim() || null });
        }
      }
      for (const j of chosen) {
        await q.query('update service_jobs set visit_id = $2, version = version + 1, updated_at = now() where id = $1', [j.id, target.id]);
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'visit_changed',$4,true,$5)`, [
          j.id, j.client_org_id, u.id, `Moved from visit ${v.number} (${v.planned_date}) to ${target.number} (${target.planned_date}${target.planned_time ? ' ' + target.planned_time : ''}): ${input.reason}`, JSON.stringify({ from: id, to: target.id }),
        ]);
        if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} moved to visit ${target.number} on ${target.planned_date}`, `/jobs/${j.id}`, 'job', j.id, j.client_org_id);
      }
      await visitEvent(q, id, v.client_org_id, u.id, 'jobs_moved_out', input.reason, { to: target.id, jobs: chosen.map((j) => j.number) });
      if (input.to_visit_id) await visitEvent(q, target.id, v.client_org_id, u.id, 'jobs_moved_in', input.reason, { from: id, jobs: chosen.map((j) => j.number) });
      const left = all.length - chosen.length;
      if (!left) {
        await q.query(`update visits set status = 'cancelled', cancel_reason = $2 where id = $1`, [id, `All jobs moved to ${target.number}`]);
        await visitEvent(q, id, v.client_org_id, u.id, 'cancelled', `All jobs moved to ${target.number}`);
      }
      await audit(q, u.id, 'visit.split', 'visit', id, v.client_org_id, { ...input, to: target.id }, clientIp(c));
      const techs = [...new Set(chosen.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x)))];
      const { warnings } = techs.length ? await dayWarnings(q, u, techs, target.planned_date, { site_id: v.site_id, time: target.planned_time, exclude: target.id }) : { warnings: [] as string[] };
      return c.json({ ok: true, visit_id: target.id, number: target.number, source_cancelled: !left, warnings }, 201);
    });
  })
  .get('/:id/events', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound('Visit');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [v] = await q.query<{ client_org_id: string; site_id: string }>('select client_org_id, site_id from visits where id = $1', [id]);
      assertInScope(u, v, 'Visit');
      if (!has(u, 'jobs.read_all')) {
        const [own] = await q.query('select 1 from service_jobs where visit_id = $1 and assignee_user_id = $2 limit 1', [id, u.id]);
        if (!own) throw notFound('Visit');
      }
      const items = await q.query(`select e.kind, e.note, e.data, e.at, au.full_name as actor from visit_events e left join users au on au.id = e.actor_user_id where e.visit_id = $1 order by e.at`, [id]);
      return c.json({ items });
    });
  });

export { isConfirmed };
