import { renderDoc } from '../core/docTemplates';
import { jobReadiness, procedureFits, proceduresFor, unitKind } from '../core/procedures';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  CUSTODY_KINDS,
  HOLD_REASONS,
  OUTCOMES,
  RESOLVED_RECEIPT_STATUSES,
  SERVICE_LOCATIONS,
  VERIFICATION_SERVICE_TYPES,
  VERIFICATION_STATUSES,
  checkCertificateOn,
  instrumentSuitability,
  jobTransition,
  jobWorkStarted,
  JOB_PAST_HANDOVER,
  QUANTITY_KEYS,
  serviceProfile,
  MEASUREMENT_KINDS,
  type InstrumentCapability,
  type MeasurementPoint,
  manilaDate,
  validateResult,
  type ChecklistItem,
  type JobAction,
  type JobStatus,
  type ReceiptStatus,
  type Reading,
} from '@bsp/shared';
import { assertInScope, has, isProvider, ownJobsSql, requirePerm, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { buildJobDocModel, issueJobDocument, issueReceivingSlip, issueVisitSummary, jobDocKind, loadJobDocData } from '../core/documents';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { getSettings } from '../core/settings';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { buildWorksheetModel } from '../core/printouts';
import { pdfResponse } from '../pdf/render';
import { createRepairProposal, createVariation, linesSchema } from './quotations';
import { ASSESSMENT_CONCLUSIONS, type AssessmentFindings } from '@bsp/shared';
import { deliveryHistory, deliveryInfo } from './deliveries';
import { closureGaps, completionForJob, completionState, jobProgress, myAction as completionAction, receiptClosureGaps, submissionSheetGap, unitReturnInfo } from './completion';
import { refreshRequestStatus } from './requests';
import { plannedInstruments, releaseUnplanned } from './instrumentPlans';
import { HHMM, assertAssignable, custodyInput, operationsInfo, recordCustodyEvent, resolveOpenRequest, unitCustody } from './operations';
import { startWindowProblem, visitEvent, visitInfo } from '../core/visitPlanning';
import { dayWarnings } from './schedule';

export interface JobRow {
  id: string;
  number: string;
  client_org_id: string;
  site_id: string;
  request_id: string;
  equipment_id: string;
  service_type: string;
  service_location: string;
  status: JobStatus;
  status_before_hold: JobStatus | null;
  assignee_user_id: string | null;
  visit_id: string | null;
  procedure_id: string | null;
  version: number;
}

/** Technicians without jobs.read_all see only work assigned to them (or work they performed). */
export async function loadJob(q: Queryable, u: CurrentUser, id: string, lock = false): Promise<JobRow> {
  const [j] = await q.query<JobRow>(`select * from service_jobs where id = $1${lock ? ' for update' : ''}`, [id]);
  assertInScope(u, j, 'Job');
  if (isProvider(u) && !has(u, 'jobs.read_all') && j!.assignee_user_id !== u.id) {
    const [perf] = await q.query('select 1 from work_results where job_id = $1 and performer_user_id = $2 union all select 1 from job_handovers where job_id = $1 and from_user_id = $2 limit 1', [id, u.id]);
    if (!perf) throw notFound('Job');
  }
  return j!;
}

async function move(q: Queryable, u: CurrentUser, j: JobRow, action: JobAction, note: string | null, extra: Record<string, unknown> = {}, clientVisible = true) {
  const to = jobTransition(action, j.status);
  if (!to) throw conflict(`Cannot ${action.replace(/_/g, ' ')} a job that is ${j.status.replace(/_/g, ' ')}`);
  const target = to === 'previous' ? (j.status_before_hold ?? 'ready_to_schedule') : to;
  await q.query(`update service_jobs set status = $2, version = version + 1, updated_at = now() where id = $1`, [j.id, target]);
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, from_status, to_status, note, client_visible, data) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
    j.id,
    j.client_org_id,
    u.id,
    action,
    j.status,
    target,
    note,
    clientVisible,
    JSON.stringify(extra),
  ]);
  return target;
}

/** The job's main controlled document kinds (one of these per job). */
const MAIN_DOC_KINDS = ['calibration_certificate', 'test_report', 'service_report'];

function allowedActions(u: CurrentUser, j: JobRow & Record<string, any>, ctx: { canIssue: boolean; settingsSelfReview: boolean; lastPerformer: string | null; mainIssued?: boolean }) {
  const a: string[] = [];
  if (!isProvider(u)) return a;
  const assignee = j.assignee_user_id === u.id && has(u, 'jobs.work');
  const can = (action: JobAction) => jobTransition(action, j.status) !== null;
  const started = jobWorkStarted(j.status, j.status_before_hold);
  const pastHandover = JOB_PAST_HANDOVER.includes(j.status);
  // docs/25: before the work starts the office assigns normally; after it the Service manager hands the work over.
  if (has(u, 'jobs.assign') && !pastHandover && !started) a.push('assign');
  if (has(u, 'jobs.handover') && !pastHandover && started) a.push('handover');
  if (!pastHandover && (assignee || (has(u, 'jobs.assign') && started && !has(u, 'jobs.handover')))) a.push('request_reassignment');
  if (has(u, 'jobs.handover') && !pastHandover) a.push('decide_reassignment');
  if (has(u, 'jobs.assign') && !pastHandover && !started) a.push('schedule');
  if (has(u, 'jobs.assign') && !pastHandover) a.push('arrangement');
  if (assignee && can('start')) a.push('start');
  if ((assignee || has(u, 'jobs.assign')) && can('hold')) a.push('hold');
  if ((assignee || has(u, 'jobs.assign')) && can('resume')) a.push('resume');
  if (assignee && can('submit')) a.push('submit');
  if ((assignee || has(u, 'jobs.assign')) && ['scheduled', 'in_progress', 'returned_for_correction', 'on_hold'].includes(j.status)) a.push('variation');
  if (has(u, 'jobs.review') && can('approve') && (ctx.lastPerformer !== u.id || ctx.settingsSelfReview)) a.push('review');
  if (ctx.canIssue && ['reviewed', 'closed'].includes(j.status)) a.push('issue_document');
  if ((has(u, 'jobs.review') || ctx.canIssue) && can('reopen') && !ctx.mainIssued) a.push('reopen');
  if (has(u, 'custody.manage') || assignee) a.push('custody');
  if (has(u, 'jobs.close') && can('close')) a.push('close');
  if (has(u, 'jobs.close') && can('close_with_exception')) a.push('close_with_exception');
  if (has(u, 'jobs.assign') && can('cancel')) a.push('cancel');
  return a;
}

const resultSchema = z.object({
  service_date: isoDate,
  backdate_reason: text(1000).default(''),
  procedure_id: uuid.nullable().default(null),
  findings: text(8000),
  work_performed: text(8000).default(''),
  parts: z.array(z.object({ description: reqText(300), qty: z.number().int().positive() })).max(100).default([]),
  checklist_answers: z.array(z.object({ key: reqText(100), value: text(500) })).max(500).default([]),
  readings: z
    .array(
      z.object({
        parameter: text(200),
        unit: text(50),
        nominal: text(100).optional(),
        as_found: text(100).optional(),
        as_left: text(100).optional(),
        uncertainty: text(100).optional(),
        limit_text: text(200).optional(),
        result: z.enum(['pass', 'fail', 'na']).optional(),
        scope_item_id: uuid.nullable().optional(),
        // docs/24: how it is recorded, what it measures, the template point it answers and the instrument used.
        kind: z.enum(MEASUREMENT_KINDS).optional(),
        quantity: text(40).nullable().optional(),
        point_key: text(100).nullable().optional(),
        na_reason: text(500).optional(),
        instrument_id: uuid.nullable().optional(),
      }),
    )
    .max(500)
    .default([]),
  outcome: z.enum(OUTCOMES),
  decision_rule: text(1000).default(''),
  environment: text(500).default(''),
  recommendation: text(2000).default(''),
  limitations: text(4000).default(''),
  safety_concern: text(2000).default(''),
  verification: z.object({ status: z.enum(VERIFICATION_STATUSES), method: text(500).default(''), summary: text(4000).default(''), reason: text(1000).default('') }).nullable().default(null),
  // docs/26: replacement_reason when an instrument other than the planned one was used.
  references: z.array(z.object({ instrument_id: uuid, certificate_id: uuid, replacement_reason: text(500).default('') })).max(20).default([]),
  // Diagnosis / assessment only (docs/23): where the findings point, the work recommended, parts needed, limits.
  assessment: z
    .object({
      conclusion: z.enum(ASSESSMENT_CONCLUSIONS),
      recommended_work: text(4000).default(''),
      parts_needed: z.array(z.object({ description: reqText(300), qty: z.number().int().positive().max(10000) })).max(100).default([]),
      limitations: text(4000).default(''),
    })
    .nullable()
    .default(null),
});

/**
 * R5 / PC7: closure needs EVERY receipt set of the job resolved, not only the latest one. Returns one
 * line per unresolved set ("Unit return receipt (slip …)", "Receipt of CAL-… Rev 0").
 */
export { receiptClosureGaps };

const CLIENT_HIDDEN_JOB_FIELDS = ['assignee_user_id', 'assignee_name', 'needs_reassignment', 'status_before_hold', 'hold_note', 'procedure_id', 'closed_by', 'arrangements', 'planned_instrument_ids', 'procedure_body', 'procedure_status', 'procedure_change_note', 'procedure_newer', 'procedure_requires_output', 'latest_outcome'];

export const jobRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    const queue = c.req.query('queue') ?? 'all';
    const requestId = c.req.query('request_id');
    const org = c.req.query('client_org_id');
    const unit = c.req.query('equipment_id');
    for (const v of [requestId, org, unit]) if (v && !uuid.safeParse(v).success) throw invalid('Unknown filter');
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const where: string[] = [scopeClause(u, params, 'j.client_org_id', 'j.site_id')];
      if (isProvider(u) && !has(u, 'jobs.read_all')) where.push(ownJobsSql(u, params));
      for (const [col, v] of [['request_id', requestId], ['client_org_id', org], ['equipment_id', unit]] as const) {
        if (!v) continue;
        params.push(v);
        where.push(`j.${col} = $${params.length}::uuid`);
      }
      const queues: Record<string, string> = {
        mine: `j.assignee_user_id = '${u.id}' and j.status not in ('closed','closed_with_exception','cancelled')`,
        unassigned: `j.assignee_user_id is null and j.status in ('ready_to_schedule','scheduled','on_hold')`,
        prepare: `j.status in ('ready_to_schedule','scheduled') and (j.assignee_user_id is null or j.procedure_id is null or exists (select 1 from procedures px where px.id = j.procedure_id and px.status <> 'active')
           or exists (select 1 from procedure_requests pr where pr.job_id = j.id and pr.status = 'open' and pr.kind = 'job_issue') or (j.service_location = 'on_site' and not exists (select 1 from visits vv where vv.id = j.visit_id and vv.status = 'planned' and vv.confirmed_at is not null)))`,
        reassignment: `(j.needs_reassignment and j.assignee_user_id is null) or exists (select 1 from job_reassignment_requests rr where rr.job_id = j.id and rr.status = 'open')`,
        review: `j.status = 'awaiting_review'`,
        corrections: `j.status = 'returned_for_correction'`,
        issuance: `j.status = 'reviewed' and not exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report'))`,
        holds: `j.status = 'on_hold'`,
        closable: `j.status = 'reviewed'`,
        open: `j.status not in ('closed','closed_with_exception','cancelled')`,
        all: 'true',
      };
      // Live queue counts under the same scope and filters as the list (never wider than what the caller may read).
      const [counts] = await q.query<Record<string, number>>(
        `select ${Object.entries(queues).map(([k, v]) => `count(*) filter (where ${v})::int as "${k}"`).join(', ')} from service_jobs j where ${where.join(' and ')}`,
        params,
      );
      where.push(queues[queue] ?? 'true');
      const rows = await q.query(
        `select j.id, j.number, j.client_org_id, j.site_id, j.visit_id, o.name as client_name, s.name as site_name, j.service_type, j.service_location, j.status, j.hold_reason, j.standing_outcome, j.needs_reassignment,
                j.created_at, j.updated_at, e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer, au.full_name as assignee_name, v.number as visit_number, v.planned_date, v.planned_time, v.confirmed_at as visit_confirmed_at, v.status as visit_status, r.number as request_number,
                dp.name as department_name, coalesce(nullif(rl.problem, ''), r.description) as scope_text, j.equipment_id, j.closed_at,
                (select max(w.service_date) from work_results w where w.job_id = j.id) as service_date,
                -- docs/28: the job's life stage is derived from these (technician's part versus report release and closure).
                exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as issued,
                (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as latest_outcome
           from service_jobs j join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join client_equipment e on e.id = j.equipment_id
           join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join service_requests r on r.id = j.request_id
           left join users au on au.id = j.assignee_user_id left join visits v on v.id = j.visit_id
           left join request_lines rl on rl.id = j.request_line_id left join departments dp on dp.id = e.department_id
          where ${where.join(' and ')} order by j.created_at desc limit 500`,
        params,
      );
      // Work orders are internal: clients see progress, not who is assigned or internal routing flags.
      if (!isProvider(u)) for (const r of rows as Record<string, unknown>[]) for (const k of CLIENT_HIDDEN_JOB_FIELDS) delete r[k];
      return c.json({ items: rows, counts });
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      const [detail] = await q.query<Record<string, any>>(
        `select j.*, o.name as client_name, s.name as site_name, e.serial_no, e.asset_tag, e.description as equipment_description, m.name as model, m.category, f.name as manufacturer,
                r.number as request_number, r.status as request_status, r.channel as request_channel, au.full_name as assignee_name, v.number as visit_number, v.planned_date, v.planned_time, v.confirmed_at as visit_confirmed_at, v.early_start_allowed_at as visit_early_start_at, v.status as visit_status, p.code as procedure_code, p.revision as procedure_revision, p.title as procedure_title,
                p.checklist as procedure_checklist, p.decision_rule as procedure_decision_rule, p.body as procedure_body, p.status as procedure_status, p.requires_original_output as procedure_requires_output, p.change_note as procedure_change_note, p.measurement_points as procedure_points,
                (select json_build_object('id', n.id, 'revision', n.revision) from procedures n where n.code = p.code and n.status = 'active' and n.id <> p.id) as procedure_newer, e.model_id, ct.ref_no as contract_ref, qt.number as quotation_number, qr.rev_no as quotation_rev,
                dp.name as department_name, coalesce(nullif(rl.problem, ''), r.description) as scope_text, r.preferred_schedule
           from service_jobs j join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join client_equipment e on e.id = j.equipment_id
           join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join service_requests r on r.id = j.request_id
           left join users au on au.id = j.assignee_user_id left join visits v on v.id = j.visit_id left join procedures p on p.id = j.procedure_id
           left join contracts ct on ct.id = j.contract_id left join quotation_revisions qr on qr.id = j.quotation_revision_id left join quotations qt on qt.id = qr.quotation_id
           left join request_lines rl on rl.id = j.request_line_id left join departments dp on dp.id = e.department_id
          where j.id = $1`,
        [id],
      );
      // Clients see reviewed outcomes only, never draft/unreviewed technical data or internal events.
      const results = isProvider(u)
        ? await q.query<Record<string, any>>(
            `select w.*, u.full_name as performer_name,
                    coalesce((select json_agg(r order by r.instrument_tag) from result_reference_uses r where r.result_id = w.id), '[]') as references,
                    coalesce((select json_agg(json_build_object('decision', t.decision, 'reason', t.reason, 'reviewer', ru.full_name, 'at', t.at, 'self_review_exception', t.self_review_exception, 'instrument_confirmation', t.instrument_confirmation) order by t.at)
                              from technical_reviews t join users ru on ru.id = t.reviewer_user_id where t.result_id = w.id), '[]') as reviews
               from work_results w join users u on u.id = w.performer_user_id where w.job_id = $1 order by w.version`,
            [id],
          )
        : [];
      const events = await q.query(
        `select e.kind, e.from_status, e.to_status, e.note, e.at, u.full_name as actor from job_events e left join users u on u.id = e.actor_user_id
          where e.job_id = $1 ${isProvider(u) ? '' : 'and e.client_visible'} order by e.id`,
        [id],
      );
      const custody = await q.query(`select c.*, u.full_name as recorded_by_name from custody_events c join users u on u.id = c.recorded_by where c.job_id = $1 order by c.at`, [id]);
      const documents = await q.query(
        `select d.id, d.number, d.revision, d.kind, d.status, d.issued_at, d.sha256, d.file_id, d.amendment_reason, d.status_reason, u.full_name as issued_by_name,
                (select array_agg(distinct j2.number) from job_events e2 join service_jobs j2 on j2.id = e2.job_id where e2.kind = 'slip_issued' and (e2.data->>'document_id')::uuid = d.id and e2.job_id <> $1) as shared_with
           from documents d join users u on u.id = d.issued_by
          where d.job_id = $1 or d.id in (select (data->>'document_id')::uuid from job_events where job_id = $1 and kind = 'slip_issued') order by d.issued_at`,
        [id],
      );
      const receipts = await q.query(
        `select r.id, r.set_kind, r.status, r.status_reason, r.requested_at, r.decided_at, r.method, r.late, r.exception_reason, r.exception_at, r.concern_text, r.replaced_by_id, r.reminder_count,
                u.full_name as acknowledged_by_name, eu.full_name as exception_by_name, (select count(*)::int from receipt_evidence ev where ev.receipt_id = r.id) as evidence_count,
                (select json_agg(json_build_object('id', d.id, 'number', d.number, 'revision', d.revision, 'kind', d.kind, 'status', d.status) order by d.number) from documents d where d.id = any(r.document_ids)) as documents
           from receipts r left join users u on u.id = r.acknowledged_by_user_id left join users eu on eu.id = r.exception_by where r.job_id = $1 order by r.requested_at`,
        [id],
      );
      const closure_gaps = isProvider(u) ? await closureGaps(q, id) : [];
      // docs/30: how each current report/certificate reached the client, and every attempt (e-mails and recorded deliveries).
      const document_delivery = isProvider(u)
        ? Object.fromEntries(await Promise.all((documents as any[]).filter((x) => x.status === 'issued' && MAIN_DOC_KINDS.includes(x.kind)).map(async (x) => [x.id, await deliveryInfo(q, x.id)])))
        : {};
      const delivery_history = isProvider(u) ? await deliveryHistory(q, (documents as any[]).map((x) => x.id)) : [];
      const completion_state = isProvider(u) ? await completionState(q, id) : null;
      const completion_my_action = completion_state ? completionAction(u, detail as { assignee_user_id: string | null }, completion_state) : null;
      const completion = isProvider(u) ? await completionForJob(q, id) : [];
      // docs/28: the job's derived progress (one source for every screen) and what still stops the technician's submit.
      const progress = completion_state ? await jobProgress(q, id, completion_state, closure_gaps) : [];
      if (completion_state) (completion_state as typeof completion_state & { progress: unknown }).progress = progress;
      const submit_blockers = isProvider(u) ? [await submissionSheetGap(q, id)].filter((x): x is string => Boolean(x)) : [];
      // The work page reads what still stops the submit from the job itself.
      if (detail) detail.submit_blockers = submit_blockers;
      const files = await q.query(
        `select f.id, f.original_name, f.kind, f.visibility, f.size_bytes, f.sha256, f.created_at,
                ${isProvider(u) ? `(select json_agg(json_build_object('to', m.to_addresses, 'at', coalesce(o.sent_at, m.updated_at), 'status', m.status)) from correspondence m left join email_outbox o on o.id = m.outbox_id where f.id = any(m.file_ids) and m.status <> 'draft' and m.status <> 'cancelled')` : 'null'} as sent
           from files f where f.owner_kind = 'job' and f.owner_id = $1 and f.removed_at is null ${isProvider(u) ? '' : `and f.visibility = 'client'`} order by f.created_at`,
        [id],
      );
      const s = await getSettings(q);
      const [sig] = await q.query(`select 1 from signatory_scopes where user_id = $1 and doc_kind = $2 and revoked_at is null`, [u.id, jobDocKind(j.service_type)]);
      const last = results[results.length - 1];
      // Readiness, the checklists the office may attach, open checklist requests and planned instruments (docs/21).
      let prep: Record<string, unknown> = {};
      if (isProvider(u) && detail) {
        const unit = { category: detail.category ?? null, model_id: detail.model_id ?? null };
        const { options, best } = has(u, 'jobs.assign') ? await proceduresFor(q, j.service_type, unit) : { options: [], best: [] };
        prep = {
          readiness: ['ready_to_schedule', 'scheduled'].includes(j.status) ? await jobReadiness(q, j) : [],
          procedure_options: options,
          procedure_best: best.map((p) => p.id),
          procedure_requests: await q.query(
            `select r.id, r.kind, r.status, r.reason, r.created_at, r.resolution_note, r.resolved_at, ru.full_name as requested_by_name, xu.full_name as resolved_by_name
               from procedure_requests r join users ru on ru.id = r.requested_by left join users xu on xu.id = r.resolved_by
              where r.job_id = $1 or (r.request_line_id = $2 and r.request_line_id is not null) order by r.created_at desc`,
            [id, detail.request_line_id],
          ),
          planned_instruments: await plannedInstruments(q, detail as any, svc(c).now()),
          // Technical reviewer's recorded instrument exceptions for this job (docs/24).
          instrument_exceptions: await q.query(
            `select x.id, x.instrument_id, i.tag, x.quantity, x.reason, x.authorized_at, au.full_name as authorized_by_name, x.revoked_at, x.revoke_reason, ru.full_name as revoked_by_name
               from instrument_suitability_exceptions x join reference_instruments i on i.id = x.instrument_id join users au on au.id = x.authorized_by left join users ru on ru.id = x.revoked_by
              where x.job_id = $1 order by x.authorized_at`,
            [id],
          ),
        };
      }
      if (!isProvider(u) && detail) {
        delete detail.procedure_checklist;
        delete detail.procedure_points;
        delete detail.procedure_decision_rule;
        delete detail.version;
        for (const k of CLIENT_HIDDEN_JOB_FIELDS) delete detail[k];
      }
      const assessment = isProvider(u) && detail ? await assessmentInfo(q, detail) : null;
      const ops = detail ? await operationsInfo(q, u, detail) : {};
      return c.json({
        job: detail,
        ...prep,
        ...ops,
        assessment,
        results,
        events,
        custody,
        unit_return: isProvider(u) && j.service_location !== 'on_site' ? await unitReturnInfo(q, id) : null,
        documents,
        receipts,
        closure_gaps,
        completion_state,
        completion_my_action,
        completion,
        progress,
        submit_blockers,
        document_delivery,
        delivery_history,
        files,
        actions: allowedActions(u, detail as JobRow, { canIssue: Boolean(sig) && has(u, 'documents.issue'), settingsSelfReview: s.allow_self_review_exception, lastPerformer: last?.performer_user_id ?? null, mainIssued: (documents as any[]).some((d) => d.status === 'issued' && MAIN_DOC_KINDS.includes(d.kind)) }),
      });
    });
  })
  .post('/:id/assign', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { assignee_user_id, note, expected_assignee_user_id } = await body(c, z.object({ assignee_user_id: uuid, note: text(1000).default(''), expected_assignee_user_id: uuid.nullable().optional() }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (JOB_PAST_HANDOVER.includes(j.status)) throw conflict('This job cannot be reassigned now: corrections follow the review and amendment controls');
      // docs/25: started work changes hands only by a handover authorized by the Service manager.
      if (jobWorkStarted(j.status, j.status_before_hold)) throw conflict('The work has started: the Service manager hands it over, with the reason and the remaining work');
      if (j.assignee_user_id === assignee_user_id) return c.json({ ok: true, existing: true });
      if (expected_assignee_user_id !== undefined && expected_assignee_user_id !== j.assignee_user_id) throw conflict('The assignment changed meanwhile: reload the job');
      // Qualification is managed by the company outside this application (docs/18 §5): no competency gate.
      // A Service manager may take a job personally; review and issue separation still apply to them.
      await assertAssignable(q, assignee_user_id, j.client_org_id);
      await resolveOpenRequest(q, u, j, note || 'Reassigned before the work started', null);
      await q.query('update service_jobs set assignee_user_id = $2, needs_reassignment = false, version = version + 1, updated_at = now() where id = $1', [id, assignee_user_id]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,'assigned',$4,$5)`, [
        id,
        j.client_org_id,
        u.id,
        note || null,
        JSON.stringify({ assignee_user_id, previous: j.assignee_user_id }),
      ]);
      await notify(q, [assignee_user_id], `Job ${j.number} assigned to you`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.assigned', 'job', id, j.client_org_id, { assignee_user_id }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/start', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.assignee_user_id !== u.id || !has(u, 'jobs.work')) throw forbidden('Only the assigned technician can start the job');
      // Ready for execution: a published service checklist is attached, and no reported problem is open (docs/21 §3).
      const gaps = (await jobReadiness(q, j)).filter((g) => g !== 'No technician assigned');
      if (gaps.length) throw invalid(`Not ready to start: ${gaps.join('; ')}. The office completes the preparation.`, undefined, gaps);
      // docs/35: not before the confirmed visit date, unless the office allowed an early start with a reason.
      const early = await startWindowProblem(q, j, svc(c).now());
      if (early) throw conflict(early, 'before_visit_window');
      const v = await visitInfo(q, j.visit_id);
      const earlyStart = Boolean(v?.early_start_allowed_at && manilaDate(svc(c).now()) < v.planned_date);
      await move(q, u, j, 'start', earlyStart ? `Early start allowed on visit ${v!.number}: ${v!.early_start_reason}` : null, earlyStart ? { early_start: true, visit_id: v!.id } : {});
      return c.json({ ok: true });
    });
  })
  .post('/:id/hold', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { reason, note } = await body(c, z.object({ reason: z.enum(HOLD_REASONS), note: reqText(1000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!(j.assignee_user_id === u.id || has(u, 'jobs.assign'))) throw forbidden();
      await move(q, u, j, 'hold', note, { reason });
      await q.query('update service_jobs set status_before_hold = $2, hold_reason = $3, hold_note = $4 where id = $1', [id, j.status, reason, note]);
      if (['unit_in_use', 'unit_not_found', 'waiting_client_access'].includes(reason)) {
        await notify(q, await clientUsersWith(q, j.client_org_id, 'requester', j.site_id), `Job ${j.number} is waiting on your side`, `/jobs/${id}`, 'job', id, j.client_org_id);
      }
      return c.json({ ok: true });
    });
  })
  .post('/:id/resume', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { note } = await body(c, z.object({ note: text(1000).default('') }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!(j.assignee_user_id === u.id || has(u, 'jobs.assign'))) throw forbidden();
      const [h] = await q.query<{ hold_reason: string }>('select hold_reason from service_jobs where id = $1', [id]);
      if (h?.hold_reason === 'waiting_client_authorization') throw conflict('This job waits for the client to authorize a variation');
      await move(q, u, j, 'resume', note || null);
      await q.query('update service_jobs set hold_reason = null, hold_note = null, status_before_hold = null where id = $1', [id]);
      return c.json({ ok: true });
    });
  })
  /**
   * The office attaches the service checklist (internally a "procedure") before the work starts (docs/21 §3).
   * Once the work has started, a change needs a reason; it is recorded on the job and in the audit log.
   */
  .post('/:id/procedure', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { procedure_id, client_agreed_interval, reason } = await body(c, z.object({ procedure_id: uuid, client_agreed_interval: text(200).nullable().default(null), reason: text(1000).default('') }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!has(u, 'jobs.assign')) throw forbidden('The service checklist is attached by the office (coordinator or Service manager)');
      if (!['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction'].includes(j.status)) throw conflict('The checklist cannot change after the result was submitted');
      const started = !['ready_to_schedule', 'scheduled'].includes(j.status);
      if (started && j.procedure_id !== procedure_id && !reason.trim()) throw invalid('The work has started: say why the checklist changes');
      const why = await procedureFits(q, procedure_id, j.service_type, await unitKind(q, j.equipment_id));
      if (why) throw invalid(why);
      await q.query('update service_jobs set procedure_id = $2, client_agreed_interval = $3, version = version + 1 where id = $1', [id, procedure_id, client_agreed_interval]);
      if (j.procedure_id !== procedure_id) {
        const [p] = await q.query<{ code: string; revision: number }>('select code, revision from procedures where id = $1', [procedure_id]);
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,'checklist_changed',$4,$5)`, [
          id, j.client_org_id, u.id, `Checklist ${p!.code} v${p!.revision} attached${reason.trim() ? `: ${reason.trim()}` : ''}`, JSON.stringify({ before: j.procedure_id ?? null, after: procedure_id, started }),
        ]);
        // A problem the technician reported is answered by attaching the right checklist.
        await q.query(`update procedure_requests set status = 'resolved', resolved_by = $2, resolved_at = now(), resolution_note = $3, result_procedure_id = $4 where job_id = $1 and kind = 'job_issue' and status = 'open'`, [id, u.id, reason.trim() || 'Another checklist attached by the office', procedure_id]);
      }
      await audit(q, u.id, 'job.procedure_set', 'job', id, j.client_org_id, { procedure_id, before: j.procedure_id ?? null, started, reason: reason.trim() || null }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Operational arrangements from the office (contact, access, where to go): never part of the checklist. */
  .put('/:id/arrangements', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { arrangements } = await body(c, z.object({ arrangements: text(4000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!has(u, 'jobs.assign')) throw forbidden('Arrangements are kept by the office');
      if (['closed', 'closed_with_exception', 'cancelled'].includes(j.status)) throw conflict('The job is finished');
      await q.query('update service_jobs set arrangements = $2 where id = $1', [id, arrangements.trim()]);
      await audit(q, u.id, 'job.arrangements_set', 'job', id, j.client_org_id, { arrangements: arrangements.trim() }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Reference instruments the office plans for the job; the technician confirms what was actually used. */
  .put('/:id/planned-instruments', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { instrument_ids } = await body(c, z.object({ instrument_ids: z.array(uuid).max(20) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!has(u, 'jobs.assign') && !has(u, 'instruments.manage')) throw forbidden('Instruments are planned by the office');
      if (!['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction'].includes(j.status)) throw conflict('The result was already submitted');
      const ok = await q.query<{ id: string }>(`select id from reference_instruments where id = any($1::uuid[]) and status not in ('withdrawn','retired')`, [instrument_ids]);
      if (ok.length !== new Set(instrument_ids).size) throw invalid('Plan only instruments that are in service');
      await q.query('update service_jobs set planned_instrument_ids = $2 where id = $1', [id, [...new Set(instrument_ids)]]);
      await releaseUnplanned(q, id, [...new Set(instrument_ids)], u.id);
      await audit(q, u.id, 'job.instruments_planned', 'job', id, j.client_org_id, { instrument_ids }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** The assigned technician's work in progress, saved on the server (never offline, never a result). */
  .get('/:id/draft', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      await loadJob(q, u, id);
      const [d] = await q.query<{ payload: unknown; saved_at: Date }>('select payload, saved_at from work_result_drafts where job_id = $1 and user_id = $2', [id, u.id]);
      return c.json({ draft: d ?? null });
    });
  })
  .put('/:id/draft', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const raw = await c.req.json().catch(() => null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('The draft is not readable');
    const size = JSON.stringify(raw).length;
    if (size > 512_000) throw invalid('The draft is too large to save');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.assignee_user_id !== u.id || !has(u, 'jobs.work')) throw forbidden('Only the assigned technician saves work in progress');
      // ready_to_schedule / scheduled: preparation (procedure and reference instruments chosen before starting, docs/18 §7).
      if (!['ready_to_schedule', 'scheduled', 'in_progress', 'returned_for_correction', 'on_hold'].includes(j.status)) throw conflict(`Work cannot be saved on a job that is ${j.status.replace(/_/g, ' ')}`);
      const [row] = await q.query<{ saved_at: Date }>(
        `insert into work_result_drafts (job_id, user_id, payload, saved_at) values ($1,$2,$3,now())
         on conflict (job_id, user_id) do update set payload = excluded.payload, saved_at = now() returning saved_at`,
        [id, u.id, JSON.stringify(raw)],
      );
      return c.json({ ok: true, saved_at: row!.saved_at });
    });
  })
  .post('/:id/submit', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, resultSchema);
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.assignee_user_id !== u.id || !has(u, 'jobs.work')) throw forbidden('Only the assigned technician submits the actual work');
      if (!jobTransition('submit', j.status)) throw conflict(`Cannot submit a job that is ${j.status.replace(/_/g, ' ')}`);
      const now = svc(c).now();
      const today = manilaDate(now);
      if (input.service_date > today) throw invalid('The service date cannot be in the future');
      const ageDays = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${input.service_date}T00:00:00Z`)) / 86400000;
      if (ageDays > 2 && !input.backdate_reason.trim()) throw invalid('Work dated more than 2 days ago needs a reason (it will be checked against historical evidence)', { backdate_reason: 'Required' });
      // The result follows the service checklist the office attached to the job (docs/21).
      if (input.procedure_id && input.procedure_id !== j.procedure_id) throw invalid('The result must follow the checklist attached to the job; ask the office to change it');
      const procedureId = j.procedure_id;
      let checklist: ChecklistItem[] = [];
      let points: MeasurementPoint[] = [];
      let procLabel = '';
      let procRule = '';
      if (procedureId) {
        const [p] = await q.query<{ code: string; revision: number; title: string; checklist: ChecklistItem[]; measurement_points: MeasurementPoint[]; service_type: string; decision_rule: string; requires_original_output: boolean }>('select * from procedures where id = $1', [procedureId]);
        if (!p) throw invalid('Service checklist not found');
        // The version attached when the work started stays the one used, even if a newer one was published since.
        const misfit = await procedureFits(q, procedureId, j.service_type, await unitKind(q, j.equipment_id), { anyStatus: true });
        if (misfit) throw invalid(`${misfit}: ask the office to attach the right checklist`);
        checklist = p.checklist ?? [];
        points = p.measurement_points ?? [];
        procLabel = `${p.code} v${p.revision} — ${p.title}`;
        // Analyzer output is optional evidence; only an approved checklist that requires it makes it mandatory.
        if (p.requires_original_output) {
          const [out] = await q.query(`select 1 from files where owner_kind = 'job' and owner_id = $1 and kind = 'instrument_output' and removed_at is null`, [id]);
          if (!out) throw invalid(`Checklist ${p.code} v${p.revision} requires the analyzer's original output: attach the exported file (no need to print or scan it)`);
        }
        procRule = p.decision_rule;
      } else if (j.service_type === 'calibration') throw invalid('Calibration needs the service checklist that was used: ask the office to attach it');
      // Answers to items that are not on this checklist (e.g. a draft kept from another checklist) are refused.
      const unknownKeys = input.checklist_answers.filter((a) => a.value.trim() && !checklist.some((i) => i.key === a.key));
      if (unknownKeys.length) throw invalid(`${unknownKeys.length} answer(s) do not belong to the attached checklist: review the entries set aside from an earlier draft`);
      // Reference instruments: the exact certificate, valid ON THE SERVICE DATE, not merely today.
      const refs: { instrument_id: string; certificate_id: string; tag: string; label: string; cert_no: string; issuer: string; calibration_date: string; due: string; capabilities: InstrumentCapability[] | null; covered: string[] | null; was_planned: boolean | null; replacement_reason: string | null }[] = [];
      // The plan is kept as it was; what was actually used is recorded as such, with the reason when it differs.
      const plan: string[] = (j as any).planned_instrument_ids ?? [];
      const planTags = plan.length ? (await q.query<{ tag: string }>('select tag from reference_instruments where id = any($1::uuid[]) order by tag', [plan])).map((x) => x.tag) : [];
      for (const r of input.references) {
        const [ct] = await q.query<{ instrument_id: string; cert_no: string; issuer: string; calibration_date: string; valid_until_stated: string | null; provider_due_date: string | null; status: 'active' | 'superseded' | 'invalidated'; tag: string; description: string; instrument_status: string; capabilities: InstrumentCapability[] | null; covered_quantities: string[] | null }>(
          `select ic.*, i.tag, i.description, i.status as instrument_status, i.capabilities from instrument_certificates ic join reference_instruments i on i.id = ic.instrument_id where ic.id = $1`,
          [r.certificate_id],
        );
        if (!ct || ct.instrument_id !== r.instrument_id) throw invalid('A selected certificate does not belong to the selected instrument');
        if (['withdrawn', 'retired'].includes(ct.instrument_status)) throw invalid(`Instrument ${ct.tag} is ${ct.instrument_status} and cannot be used`);
        const chk = checkCertificateOn(ct, input.service_date);
        if (!chk.ok) throw invalid(`Certificate ${ct.cert_no} of ${ct.tag} was not valid on ${input.service_date} (${chk.reason.replace(/_/g, ' ')})`);
        // A newer certificate covering the date would be the one to use: never a later renewal for earlier work.
        // A newer certificate covering the service date must be used, not an older one.
        const [newer] = await q.query<{ cert_no: string }>(
          `select cert_no from instrument_certificates where instrument_id = $1 and id <> $2 and status <> 'invalidated' and calibration_date > $3 and calibration_date <= $4 limit 1`,
          [r.instrument_id, r.certificate_id, ct.calibration_date, input.service_date],
        );
        if (newer) throw invalid(`${ct.tag}: use certificate ${newer.cert_no}, the one in force on ${input.service_date}`);
        const wasPlanned = plan.length ? plan.includes(r.instrument_id) : null;
        if (wasPlanned === false && !r.replacement_reason.trim()) throw invalid(`${ct.tag} was not the planned instrument (${planTags.join(', ')}): say why it was used instead`);
        refs.push({ instrument_id: r.instrument_id, certificate_id: r.certificate_id, tag: ct.tag, label: ct.description, cert_no: ct.cert_no, issuer: ct.issuer, calibration_date: ct.calibration_date, due: chk.due!, capabilities: ct.capabilities, covered: ct.covered_quantities, was_planned: wasPlanned, replacement_reason: wasPlanned === false ? r.replacement_reason : null });
      }
      if (new Set(refs.map((r) => r.instrument_id)).size !== refs.length) throw invalid('An instrument is listed twice');
      // Measurements (docs/24). Template points come from the checklist, never from the browser: an optional point
      // left empty is dropped; a required one must be measured or marked not applicable with the reason.
      const profile = serviceProfile(j.service_type);
      const pointByKey = new Map(points.map((p) => [p.key, p]));
      const given = input.readings.filter((r) => {
        const p = r.point_key ? pointByKey.get(r.point_key) : null;
        if (r.point_key && !p) throw invalid(`"${r.parameter}" answers a measurement point that is not in the attached checklist`);
        return !(p && !p.required && !String(r.as_found ?? '').trim() && !r.result);
      });
      for (const p of points) {
        if (p.required && !given.some((r) => r.point_key === p.key) && input.outcome !== 'not_performed') throw invalid(`"${p.label}" is required by the checklist: record it, or mark it not applicable with the reason`);
      }
      const live = await q.query<{ id: string; instrument_id: string; quantity: string; reason: string }>('select id, instrument_id, quantity, reason from instrument_suitability_exceptions where job_id = $1 and revoked_at is null', [id]);
      const unsuitable: string[] = [];
      const shaped = given.map((r) => {
        const p = r.point_key ? pointByKey.get(r.point_key)! : null;
        const kind = r.kind ?? profile.kind;
        // One reference used for the whole job: its measurements were taken with it (no guess between several).
        let instrumentId = r.instrument_id ?? null;
        if (!instrumentId && kind !== 'check' && refs.length === 1) instrumentId = refs[0]!.instrument_id;
        const ref = instrumentId ? refs.find((x) => x.instrument_id === instrumentId) : null;
        if (instrumentId && !ref) throw invalid(`"${r.parameter}": the instrument must be one of the instruments you confirmed using`);
        const quantity = p?.quantity ?? r.quantity ?? null;
        let suitability: Reading['suitability'] = null;
        if (ref) {
          const s = instrumentSuitability({ instrument: { tag: ref.tag, capabilities: ref.capabilities ?? [] }, coveredQuantities: ref.covered, measurement: { quantity, unit: r.unit, value: r.as_found ?? null } });
          const x = live.find((e) => e.instrument_id === ref.instrument_id && e.quantity === (quantity ?? 'other'));
          if (s.status === 'unsuitable' && !x) unsuitable.push(`"${r.parameter}": ${s.reasons.join('; ')}`);
          suitability = { ...s, exception: x ? x.reason : null };
        }
        return { ...r, kind, quantity, point_key: p?.key ?? null, required: p?.required ?? false, instrument_id: instrumentId, instrument_tag: ref?.tag, suitability, ...(p ? { parameter: r.parameter || p.label } : {}) };
      });
      if (unsuitable.length) throw invalid('An instrument is not suitable for a measurement it is used for: choose another instrument, or ask the Technical reviewer to record an exception', undefined, unsuitable);
      // D3: a reading may claim accreditation only through a scope item of THIS service type that was
      // valid on the service date. The item's parameter and range are snapshotted onto the reading.
      const readings: Reading[] = [];
      for (const r of shaped) {
        if (!r.scope_item_id) {
          readings.push({ ...r, scope_item_id: null });
          continue;
        }
        const [it] = await q.query<{ parameter: string; range_text: string; cmc_text: string; body: string; certificate_no: string }>(
          `select i.parameter, i.range_text, i.cmc_text, s.body, s.certificate_no from accreditation_scope_items i join accreditation_scopes s on s.id = i.scope_id
            where i.id = $1 and i.revoked_at is null and s.revoked_at is null and s.service_type = $2 and s.valid_from <= $3 and s.valid_until >= $3`,
          [r.scope_item_id, j.service_type, input.service_date],
        );
        if (!it) throw invalid(`Reading "${r.parameter}": the selected accreditation scope item does not cover this service on ${input.service_date}`);
        readings.push({ ...r, scope_item_label: `${it.parameter}, ${it.range_text} (${it.body} ${it.certificate_no})` });
      }
      const verification = VERIFICATION_SERVICE_TYPES.includes(j.service_type as (typeof VERIFICATION_SERVICE_TYPES)[number]) ? input.verification : null;
      const decisionRule = input.decision_rule.trim() || procRule;
      const labelled = input.checklist_answers.map((a) => ({ ...a, label: checklist.find((i) => i.key === a.key)?.label ?? a.key }));
      const errors = validateResult({
        service_type: j.service_type,
        outcome: input.outcome,
        checklist_items: checklist,
        answers: input.checklist_answers,
        readings: readings,
        references_count: refs.length,
        decision_rule: decisionRule,
        findings: input.findings,
        verification,
        assessment: j.service_type === 'assessment' ? input.assessment : null,
      });
      // docs/28 §2a: on a standalone on-site job the client-signed Service Sheet is uploaded first (draft saving is not gated).
      const sheetGap = await submissionSheetGap(q, id);
      if (sheetGap) errors.push(sheetGap);
      if (errors.length) throw invalid(sheetGap && errors.length === 1 ? sheetGap : 'The result is incomplete', undefined, errors);
      const [{ v }] = (await q.query<{ v: number }>('select coalesce(max(version), 0) + 1 as v from work_results where job_id = $1', [id])) as [{ v: number }];
      const [w] = await q.query<{ id: string }>(
        `insert into work_results (job_id, client_org_id, version, performer_user_id, service_date, backdate_reason, procedure_id, procedure_label, findings, work_performed, parts, checklist_answers, readings, outcome, decision_rule, environment, recommendation, safety_concern, verification, assessment, limitations)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning id`,
        [
          id,
          j.client_org_id,
          v,
          u.id,
          input.service_date,
          input.backdate_reason || null,
          procedureId,
          procLabel,
          input.findings,
          input.work_performed,
          JSON.stringify(input.parts),
          JSON.stringify(labelled),
          JSON.stringify(readings),
          input.outcome,
          decisionRule,
          input.environment,
          input.recommendation,
          input.safety_concern,
          verification ? JSON.stringify(verification) : null,
          j.service_type === 'assessment' && input.assessment ? JSON.stringify(input.assessment) : null,
          j.service_type === 'assessment' ? '' : input.limitations,
        ],
      );
      for (const r of refs) {
        await q.query(
          `insert into result_reference_uses (result_id, instrument_id, certificate_id, instrument_tag, instrument_label, cert_no, issuer, calibration_date, effective_due, was_planned, replacement_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [w!.id, r.instrument_id, r.certificate_id, r.tag, r.label, r.cert_no, r.issuer, r.calibration_date, r.due, r.was_planned, r.replacement_reason],
        );
      }
      await q.query('update work_results set planned_instrument_ids = $2 where id = $1', [w!.id, plan]);
      await move(q, u, j, 'submit', `Result v${v} submitted for technical review`, { result_id: w!.id, outcome: input.outcome }, true);
      // The draft was only a working copy; the submitted result is the record.
      await q.query('delete from work_result_drafts where job_id = $1', [id]);
      if (procedureId && procedureId !== j.procedure_id) await q.query('update service_jobs set procedure_id = $2 where id = $1', [id, procedureId]);
      const s = await getSettings(q);
      await q.query('update service_jobs set report_due_at = $2 where id = $1 and report_due_at is null', [id, new Date(now.getTime() + s.report_due_hours * 3600_000)]);
      await notify(q, await providerUsersWith(q, 'jobs.review', j.client_org_id), `Job ${j.number} awaits technical review`, `/jobs/${id}`, 'job', id, j.client_org_id);
      if (input.safety_concern.trim()) {
        // Explicit communication of a safety concern; the decision about use stays with the client.
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'safety_concern',$4,true)`, [id, j.client_org_id, u.id, input.safety_concern]);
        const recipients = [...(await clientUsersWith(q, j.client_org_id, 'requester', j.site_id)), ...(await clientUsersWith(q, j.client_org_id, 'receiver', j.site_id)), ...(await providerUsersWith(q, 'jobs.assign', j.client_org_id))];
        await notify(q, recipients, `Safety concern reported on job ${j.number}`, `/jobs/${id}`, 'job', id, j.client_org_id);
      }
      await audit(q, u.id, 'job.result_submitted', 'job', id, j.client_org_id, { version: v, outcome: input.outcome, references: refs.map((r) => r.cert_no) }, clientIp(c));
      return c.json({ ok: true, result_id: w!.id, version: v });
    });
  })
  .post('/:id/reopen-for-correction', async (c) => {
    // Correction BEFORE issue: an approved result goes back to the technician for a corrected version.
    // Nothing is edited in place: the approved version is kept (status returned) with this decision
    // in the review trail. Once a report/certificate is issued, corrections go through an amendment.
    const u = me(c);
    requirePerm(u, 'jobs.review', 'documents.issue');
    const id = param(c, 'id');
    const input = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.status !== 'reviewed') throw conflict('Only a reviewed job whose document is not yet issued can be returned for correction');
      const [issued] = await q.query(`select number, revision from documents where job_id = $1 and status = 'issued' and kind = any($2::text[]) limit 1`, [id, MAIN_DOC_KINDS]);
      if (issued) throw conflict(`${issued.number} Rev ${issued.revision} is already issued: correct it with an amendment instead`);
      const [w] = await q.query<{ id: string; version: number }>(`select id, version from work_results where job_id = $1 and status = 'approved' order by version desc limit 1 for update`, [id]);
      if (!w) throw conflict('No approved result');
      await q.query('insert into technical_reviews (result_id, job_id, reviewer_user_id, decision, reason, self_review_exception) values ($1,$2,$3,$4,$5,null)', [w.id, id, u.id, 'return', `Returned before issue: ${input.reason}`]);
      await q.query(`update work_results set status = 'returned' where id = $1`, [w.id]);
      // Standing outcome = latest still-approved result (an earlier version, or none).
      const [prev] = await q.query<{ outcome: string }>(`select outcome from work_results where job_id = $1 and status = 'approved' order by version desc limit 1`, [id]);
      await q.query('update service_jobs set standing_outcome = $2 where id = $1', [id, prev?.outcome ?? null]);
      await move(q, u, j, 'reopen', input.reason, { result_id: w.id }, false);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} returned for correction before issue`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.reopened_before_issue', 'job', id, j.client_org_id, { result_id: w.id, version: w.version, reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/review', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.review');
    const id = param(c, 'id');
    const input = await body(c, z.object({ decision: z.enum(['approve', 'return']), reason: text(2000).default(''), self_review_exception: text(1000).default(''), instrument_confirmation: text(2000).default('') }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.status !== 'awaiting_review') throw conflict('Nothing awaits review on this job');
      const [w] = await q.query<{ id: string; performer_user_id: string; outcome: string; version: number }>(`select id, performer_user_id, outcome, version from work_results where job_id = $1 and status = 'submitted' order by version desc limit 1 for update`, [id]);
      if (!w) throw conflict('No submitted result');
      if (w.performer_user_id === u.id) {
        const s = await getSettings(q);
        if (!s.allow_self_review_exception) throw forbidden('You cannot review your own work');
        if (!input.self_review_exception.trim()) throw invalid('Same-person review needs the recorded exception reason', { self_review_exception: 'Required' });
      }
      if (input.decision === 'return' && !input.reason.trim()) throw invalid('Give the correction needed', { reason: 'Required' });
      // docs/24: what the records could not show about an instrument is confirmed by the reviewer, in words.
      const [rr] = await q.query<{ readings: Reading[] }>('select readings from work_results where id = $1', [w.id]);
      const toConfirm = (rr?.readings ?? []).filter((r) => r.suitability && (r.suitability.status !== 'suitable' || r.suitability.exception));
      if (input.decision === 'approve' && toConfirm.length && !input.instrument_confirmation.trim()) {
        throw invalid('Confirm the instruments whose suitability the records could not show (or that were used under an exception)', { instrument_confirmation: 'Required' }, toConfirm.map((r) => `${r.parameter} · ${r.instrument_tag}: ${r.suitability!.exception ? 'exception: ' + r.suitability!.exception : r.suitability!.reasons.join('; ')}`));
      }
      await q.query('insert into technical_reviews (result_id, job_id, reviewer_user_id, decision, reason, self_review_exception, instrument_confirmation) values ($1,$2,$3,$4,$5,$6,$7)', [
        w.id,
        id,
        u.id,
        input.decision,
        input.reason,
        w.performer_user_id === u.id ? input.self_review_exception : null,
        input.decision === 'approve' && toConfirm.length ? input.instrument_confirmation : null,
      ]);
      if (input.decision === 'return') {
        await q.query(`update work_results set status = 'returned' where id = $1`, [w.id]);
        await move(q, u, j, 'return', input.reason, { result_id: w.id }, false);
        if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} returned for correction`, `/jobs/${id}`, 'job', id, j.client_org_id);
      } else {
        await q.query(`update work_results set status = 'approved' where id = $1`, [w.id]);
        await move(q, u, j, 'approve', input.reason || null, { result_id: w.id, outcome: w.outcome }, true);
        // Standing outcome = latest REVIEWED result; an unreviewed pass never masks a reviewed fail.
        await q.query('update service_jobs set standing_outcome = $2 where id = $1', [id, w.outcome]);
        if (w.outcome === 'fail') {
          // Failed work stays failed. Corrective/retest work is proposed as a NEW pending line, which
          // still needs authorization (quotation or contract): no silent chargeable work.
          const [line] = await q.query<{ request_id: string; equipment_id: string; service_location: string }>('select request_id, equipment_id, service_location from service_jobs where id = $1', [id]);
          await q.query(
            `insert into request_lines (request_id, client_org_id, equipment_id, service_type, problem, service_location) values ($1,$2,$3,'repair',$4,$5)`,
            [line!.request_id, j.client_org_id, line!.equipment_id, `Follow-up of failed ${j.service_type} on job ${j.number}`, line!.service_location],
          );
          await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'follow_up_proposed',$4,true)`, [
            id,
            j.client_org_id,
            u.id,
            'Reviewed result: FAIL. A corrective/retest line was added to the request for authorization.',
          ]);
          const recipients = [...(await clientUsersWith(q, j.client_org_id, 'requester', j.site_id)), ...(await providerUsersWith(q, 'requests.manage', j.client_org_id))];
          await notify(q, recipients, `Job ${j.number}: reviewed result is FAIL`, `/jobs/${id}`, 'job', id, j.client_org_id);
        }
        await notify(q, await providerUsersWith(q, 'documents.issue', j.client_org_id), `Job ${j.number} is ready for document issuance`, `/jobs/${id}`, 'job', id, j.client_org_id);
        if (j.service_type === 'assessment') {
          // Reviewed findings become the basis of the repair recommendation: the coordinator prepares the quotation.
          const [a] = await q.query<{ assessment: AssessmentFindings | null }>('select assessment from work_results where id = $1', [w.id]);
          const repair = a?.assessment?.conclusion === 'repair_recommended';
          const office = [...new Set([...(await providerUsersWith(q, 'quotations.manage', j.client_org_id)), ...(await providerUsersWith(q, 'requests.manage', j.client_org_id))])];
          await notify(q, office, repair ? `Assessment ${j.number} reviewed: prepare the repair quotation` : `Assessment ${j.number} reviewed: no repair recommended`, `/jobs/${id}`, 'job', id, j.client_org_id);
        }
      }
      await audit(q, u.id, `job.review_${input.decision}`, 'job', id, j.client_org_id, { result_id: w.id, version: w.version, reason: input.reason, self_review: w.performer_user_id === u.id }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Instrument suitability exception (docs/24): the Technical reviewer allows one instrument for one quantity on
   * this job although its recorded capability, range or certificate coverage says otherwise, with the reason.
   * Never for an invalid or expired certificate or a withdrawn instrument (those stay hard rules), never by the
   * technician doing the work, and always shown on the result and in the review.
   */
  .post('/:id/instrument-exceptions', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.review');
    const id = param(c, 'id');
    const input = await body(c, z.object({ instrument_id: uuid, quantity: z.enum(QUANTITY_KEYS as [string, ...string[]]), reason: reqText(2000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (j.assignee_user_id === u.id) throw forbidden('The technician doing the work cannot authorize an exception for it');
      if (!['ready_to_schedule', 'scheduled', 'in_progress', 'returned_for_correction', 'on_hold'].includes(j.status)) throw conflict('Exceptions are recorded before the result is submitted');
      const [i] = await q.query<{ tag: string; status: string }>('select tag, status from reference_instruments where id = $1', [input.instrument_id]);
      if (!i) throw notFound('Instrument');
      if (i.status !== 'in_service') throw conflict(`${i.tag} is ${i.status.replace(/_/g, ' ')}: an exception never allows it`);
      const [dup] = await q.query('select 1 from instrument_suitability_exceptions where job_id = $1 and instrument_id = $2 and quantity = $3 and revoked_at is null', [id, input.instrument_id, input.quantity]);
      if (dup) throw conflict('This exception is already recorded');
      const [row] = await q.query<{ id: string }>('insert into instrument_suitability_exceptions (job_id, instrument_id, quantity, reason, authorized_by) values ($1,$2,$3,$4,$5) returning id', [id, input.instrument_id, input.quantity, input.reason, u.id]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,'instrument_exception',$4,$5)`, [id, j.client_org_id, u.id, `${i.tag} allowed for ${input.quantity.replace(/_/g, ' ')}: ${input.reason}`, JSON.stringify({ exception_id: row!.id })]);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number}: ${i.tag} allowed by the Technical reviewer`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.instrument_exception_recorded', 'job', id, j.client_org_id, { instrument: i.tag, ...input }, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/:id/instrument-exceptions/:eid/revoke', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.review');
    const id = param(c, 'id');
    const eid = param(c, 'eid');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const [x] = await q.query<{ id: string }>('select id from instrument_suitability_exceptions where id = $1 and job_id = $2 and revoked_at is null for update', [eid, id]);
      if (!x) throw notFound('Exception');
      await q.query('update instrument_suitability_exceptions set revoked_at = now(), revoked_by = $2, revoke_reason = $3 where id = $1', [eid, u.id, reason]);
      await audit(q, u.id, 'job.instrument_exception_revoked', 'job', id, j.client_org_id, { exception_id: eid, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Prepare the repair quotation from the reviewed assessment findings (docs/23). Retrying returns the existing one. */
  .post('/:id/propose-repair', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const p = await createRepairProposal(q, u, id, svc(c).now());
      if (!p.existing) await audit(q, u.id, 'job.repair_proposed', 'job', id, j.client_org_id, { quotation: p.number, request_line_id: p.request_line_id }, clientIp(c));
      return c.json(p, p.existing ? 200 : 201);
    });
  })
  .post('/:id/variation', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ reason: reqText(2000), lines: linesSchema }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!(j.assignee_user_id === u.id || has(u, 'jobs.assign'))) throw forbidden();
      const v = await createVariation(q, u, id, input.lines, input.reason, svc(c).now());
      await audit(q, u.id, 'job.variation_raised', 'job', id, j.client_org_id, { ...v, reason: input.reason }, clientIp(c));
      return c.json(v, 201);
    });
  })
  .post('/:id/custody', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, custodyInput);
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!(has(u, 'custody.manage') || (j.assignee_user_id === u.id && has(u, 'jobs.work')))) throw forbidden();
      // docs/25: physical custody belongs to the unit. A unit already with us for another job is linked, not received twice.
      if (input.kind === 'received_from_client') {
        const cust = await unitCustody(q, j.equipment_id);
        if (cust.in_custody && cust.last!.job_id !== id) throw conflict(`The unit is already in provider custody for job ${cust.last!.number}: link this job to that intake (Equipment intake & return)`);
      }
      const r = await recordCustodyEvent(q, { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) }, u, j, input);
      if (input.kind === 'returned_to_client') await notify(q, await clientUsersWith(q, j.client_org_id, 'receiver', j.site_id), `Unit for job ${j.number} was returned to you (signed return slip on file): nothing to confirm unless something is wrong (raise a concern from the job)`, `/jobs/${id}`, 'job', id, j.client_org_id);
      return c.json({ ok: true, slip: r.slip }, 201);
    });
  })
  .get('/:id/draft.pdf', async (c) => {
    // Draft preview (watermarked, never stored, never client-visible).
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const id = param(c, 'id');
    const pdf = await tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      const data = await loadJobDocData(q, j.id);
      return renderDoc(q, await buildJobDocModel(q, data, { number: 'DRAFT', revision: 0, draft: true, issuedAt: null, signatory: null }));
    });
    return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="draft.pdf"', 'content-security-policy': "default-src 'none'" } });
  })
  .get('/:id/worksheet.pdf', async (c) => {
    // Job order / service worksheet: provider-internal working copy, never stored or client-visible.
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const id = param(c, 'id');
    const pdf = await tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      return renderDoc(q, await buildWorksheetModel(q, j.id, svc(c).now()));
    });
    return pdfResponse(pdf, 'worksheet.pdf');
  })
  .post('/:id/issue-document', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { amendment_reason } = await body(c, z.object({ amendment_reason: text(2000).nullable().default(null) }));
    return tx(c, async (q) => {
      await loadJob(q, u, id);
      const doc = await issueJobDocument(q, svc(c).config.uploadDir, u, id, svc(c).now(), amendment_reason?.trim() || null);
      return c.json(doc, 201);
    });
  })
  .post('/:id/close', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const missing: string[] = [];
      if (j.status !== 'reviewed') missing.push('Technical review approval');
      const [doc] = await q.query(`select 1 from documents where job_id = $1 and status = 'issued' and kind in ('calibration_certificate','test_report','service_report')`, [id]);
      if (!doc) missing.push('Issued report/certificate');
      if (j.service_location === 'provider_workshop') {
        const [last] = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [id]);
        if (last?.kind !== 'returned_to_client') missing.push('Unit returned to the client');
      }
      // Normal closure (docs/28, docs/34): the reviewed signed Service Sheet (on site), the recorded sending/hand-over of
      // the issued documents, the signed return form (workshop) and, for connected cases, the hospital's receipt.
      missing.push(...(await closureGaps(q, id)));
      if (missing.length) throw invalid('The job cannot be closed yet', undefined, missing.map((m) => `Missing: ${m}`));
      await move(q, u, j, 'close', null);
      await q.query('update service_jobs set closed_at = now(), closed_by = $2 where id = $1', [id, u.id]);
      await refreshRequestStatus(q, j.request_id);
      await audit(q, u.id, 'job.closed', 'job', id, j.client_org_id, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/close-with-exception', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    // Authorized exception outcome: closure WITHOUT client-signed completion evidence. Needs a real reason,
    // may carry supporting evidence, is audited, and is never shown as client-signed or accepted.
    const { reason, evidence_file_id } = await body(c, z.object({ reason: z.string().trim().min(20, 'Explain the exception (at least 20 characters)').max(2000), evidence_file_id: uuid.nullable().default(null) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'job' and owner_id = $2 and removed_at is null`, [evidence_file_id, id]);
        if (!f) throw invalid('The supporting evidence must be an active file attached to this job');
      }
      await move(q, u, j, 'close_with_exception', `Closed with an authorized exception (no client-signed completion evidence): ${reason}`);
      await q.query('update service_jobs set closed_at = now(), closed_by = $2, close_reason = $3, exception_evidence_file_id = $4 where id = $1', [id, u.id, reason, evidence_file_id]);
      await refreshRequestStatus(q, j.request_id);
      await notify(q, await clientUsersWith(q, j.client_org_id, 'requester', j.site_id), `Job ${j.number} was closed by the provider with an exception`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.closed_with_exception', 'job', id, j.client_org_id, { reason, evidence_file_id, client_signed: false }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/cancel', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      await move(q, u, j, 'cancel', reason);
      await q.query('update service_jobs set closed_at = now(), closed_by = $2, close_reason = $3 where id = $1', [id, u.id, reason]);
      await refreshRequestStatus(q, j.request_id);
      await audit(q, u.id, 'job.cancelled', 'job', id, j.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/* ------------------------------------------------------------------ visits */

export const visitRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const rows = await q.query(
        `select v.*, o.name as client_name, s.name as site_name, (select count(*) from service_jobs j where j.visit_id = v.id) as job_count,
                (select d.id from documents d where d.visit_id = v.id and d.status = 'issued' limit 1) as summary_document_id,
                (select d.file_id from documents d where d.visit_id = v.id and d.status = 'issued' limit 1) as summary_file_id
           from visits v join client_orgs o on o.id = v.client_org_id join sites s on s.id = v.site_id
          where ${scopeClause(u, params, 'v.client_org_id', 'v.site_id')}
            ${isProvider(u) && !has(u, 'jobs.read_all') ? `and exists (select 1 from service_jobs j where j.visit_id = v.id and ${ownJobsSql(u, params)})` : ''}
          order by v.planned_date desc limit 300`,
        params,
      );
      // Clients see the agreed visit (date, place, status, released summary), not internal planning notes.
      if (!isProvider(u)) for (const r of rows as Record<string, unknown>[]) for (const k of ['notes', 'created_by']) delete r[k];
      return c.json({ items: rows });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const input = await body(c, z.object({ client_org_id: uuid, site_id: uuid, planned_date: isoDate, planned_time: HHMM.nullable().default(null), location: z.enum(SERVICE_LOCATIONS).default('on_site'), notes: text(2000).default(''), job_ids: z.array(uuid).min(1) }));
    return tx(c, async (q) => {
      assertInScope(u, { client_org_id: input.client_org_id }, 'Client');
      if (input.planned_date < manilaDate(svc(c).now())) throw invalid('The visit date is in the past (dates are Philippine time)');
      const [site] = await q.query('select 1 from sites where id = $1 and client_org_id = $2', [input.site_id, input.client_org_id]);
      if (!site) throw invalid('The site does not belong to this client');
      const number = await nextNumber(q, 'visit', svc(c).now());
      const [v] = await q.query<{ id: string }>(
        'insert into visits (number, client_org_id, site_id, location, planned_date, original_planned_date, notes, created_by, planned_time) values ($1,$2,$3,$4,$5,$5,$6,$7,$8) returning id',
        [number, input.client_org_id, input.site_id, input.location, input.planned_date, input.notes, u.id, input.planned_time],
      );
      for (const jid of input.job_ids) {
        const j = await loadJob(q, u, jid, true);
        if (j.client_org_id !== input.client_org_id || j.site_id !== input.site_id) throw invalid('All jobs in a visit must belong to the same client site');
        // docs/25: one visit per job: never a second, conflicting date.
        if (j.visit_id) {
          const [other] = await q.query<{ number: string; status: string }>('select number, status from visits where id = $1', [j.visit_id]);
          if (other?.status === 'planned') throw conflict(`${j.number} is already in visit ${other.number}: reschedule that visit or take the job out of it`);
        }
        if (jobWorkStarted(j.status, j.status_before_hold)) throw conflict(`The work on ${j.number} has started`);
        await move(q, u, j, 'schedule', `Scheduled in visit ${number} for ${input.planned_date}${input.planned_time ? ' ' + input.planned_time : ''}`, { visit_id: v!.id });
        await q.query('update service_jobs set visit_id = $2 where id = $1', [jid, v!.id]);
        if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} scheduled: visit ${number} on ${input.planned_date}`, `/jobs/${jid}`, 'job', jid, j.client_org_id);
      }
      const recipients = await clientUsersWith(q, input.client_org_id, 'requester', input.site_id);
      await notify(q, recipients, `Visit ${number} scheduled for ${input.planned_date}`, `/visits`, 'visit', v!.id, input.client_org_id);
      await visitEvent(q, v!.id, input.client_org_id, u.id, 'created', input.notes || null, { planned_date: input.planned_date, planned_time: input.planned_time, jobs: input.job_ids.length });
      await audit(q, u.id, 'visit.created', 'visit', v!.id, input.client_org_id, input, clientIp(c));
      return c.json({ id: v!.id, number }, 201);
    });
  })
  .post('/:id/reschedule', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { planned_date, planned_time, reason } = await body(c, z.object({ planned_date: isoDate, planned_time: HHMM.nullable().optional(), reason: reqText(1000) }));
    return tx(c, async (q) => {
      const [v] = await q.query<{ client_org_id: string; site_id: string; planned_date: string; number: string; status: string; planned_time: string | null }>('select * from visits where id = $1 for update', [id]);
      assertInScope(u, v, 'Visit');
      if (v!.status !== 'planned') throw conflict('Only planned visits can be rescheduled');
      if (planned_date < manilaDate(svc(c).now())) throw invalid('The new date is in the past (dates are Philippine time)');
      // docs/25: once the work on a job of the visit has started, its visit date is the record of when it happened.
      const started = await q.query<{ number: string }>(`select number from service_jobs where visit_id = $1 and status not in ('ready_to_schedule','scheduled','on_hold','cancelled')`, [id]);
      if (started.length) throw conflict(`Work has started on ${started.map((x) => x.number).join(', ')}: the visit date cannot move. Record a hold, or take the other jobs into a new visit`);
      const newTime = planned_time === undefined ? v!.planned_time : planned_time;
      const oldDate = typeof v!.planned_date === 'string' ? String(v!.planned_date).slice(0, 10) : manilaDate(v!.planned_date as unknown as Date);
      const moved = oldDate !== planned_date || (v!.planned_time ?? null) !== (newTime ?? null);
      // docs/35: a confirmation was for the old date and time: the moved visit is tentative until confirmed again.
      await q.query(`update visits set planned_date = $2, planned_time = $3${moved ? ', confirmed_at = null, confirmed_by = null, confirmation_basis = null, client_contact_name = null, early_start_allowed_at = null, early_start_allowed_by = null, early_start_reason = null' : ''} where id = $1`, [id, planned_date, newTime]);
      await visitEvent(q, id, v!.client_org_id, u.id, 'rescheduled', reason, { from: v!.planned_date, to: planned_date, time: newTime, needs_confirmation: moved && Boolean((v as any).confirmed_at) });
      // Original commitment stays in original_planned_date and in each job's history.
      const jobs = await q.query<{ id: string }>('select id from service_jobs where visit_id = $1', [id]);
      for (const j of jobs) {
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'rescheduled',$4,true,$5)`, [
          j.id,
          v!.client_org_id,
          u.id,
          reason,
          JSON.stringify({ from: v!.planned_date, to: planned_date }),
        ]);
      }
      await notify(q, await clientUsersWith(q, v!.client_org_id, 'requester', v!.site_id), `Visit ${v!.number} moved to ${planned_date}`, `/visits`, 'visit', id, v!.client_org_id);
      await audit(q, u.id, 'visit.rescheduled', 'visit', id, v!.client_org_id, { from: v!.planned_date, to: planned_date, reason }, clientIp(c));
      const techs = (await q.query<{ id: string }>('select distinct assignee_user_id as id from service_jobs where visit_id = $1 and assignee_user_id is not null', [id])).map((t) => t.id);
      const { warnings } = techs.length ? await dayWarnings(q, u, techs, planned_date, { site_id: v!.site_id, time: planned_time ?? v!.planned_time ?? null, exclude: id }) : { warnings: [] };
      return c.json({ ok: true, warnings });
    });
  })
  .post('/:id/complete', async (c) => {
    // Marks the VISIT done; every job keeps its own status (a visit never completes maintenance).
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [v] = await q.query<{ client_org_id: string }>('select * from visits where id = $1 for update', [id]);
      assertInScope(u, v, 'Visit');
      await q.query(`update visits set status = 'done' where id = $1`, [id]);
      await audit(q, u.id, 'visit.done', 'visit', id, v!.client_org_id, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/issue-summary', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [v] = await q.query<{ client_org_id: string }>('select client_org_id from visits where id = $1', [id]);
      assertInScope(u, v, 'Visit');
      return c.json(await issueVisitSummary(q, svc(c).config.uploadDir, u, id, svc(c).now()), 201);
    });
  });

/**
 * Diagnosis / assessment context of a job (docs/23): for an assessment, its arrangement, the client's consent and
 * authorized scope, the reviewed findings and where the repair decision stands; for a repair, the assessment it
 * came from. The state never reads "repaired" from a closed assessment.
 */
async function assessmentInfo(q: Queryable, job: Record<string, any>) {
  const [line] = await q.query<{ assessment_terms: any; origin_job_id: string | null; origin_number: string | null; origin_status: string | null }>(
    'select l.assessment_terms, l.origin_job_id, oj.number as origin_number, oj.status as origin_status from request_lines l left join service_jobs oj on oj.id = l.origin_job_id where l.id = $1',
    [job.request_line_id],
  );
  const origin = line?.origin_job_id ? { id: line.origin_job_id, number: line.origin_number, status: line.origin_status } : null;
  if (job.service_type !== 'assessment') return origin ? { origin } : null;
  const [consent] = await q.query(
    `select ac.*, ru.full_name as recorded_by_name, ct.ref_no as contract_ref from assessment_consents ac join users ru on ru.id = ac.recorded_by left join contracts ct on ct.id = ac.contract_id where ac.request_line_id = $1`,
    [job.request_line_id],
  );
  const [fee] = job.quotation_revision_id
    ? await q.query<{ number: string; rev_no: number; decided_contact_name: string | null; decision_date: string | null }>(
        'select qt.number, qr.rev_no, qr.decided_contact_name, qr.decision_date::text from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id where qr.id = $1',
        [job.quotation_revision_id],
      )
    : [];
  const [reviewed] = await q.query<{ version: number; assessment: AssessmentFindings | null; findings: string }>(
    `select version, assessment, findings from work_results where job_id = $1 and status = 'approved' order by version desc limit 1`,
    [job.id],
  );
  const follow = await q.query<{ line_id: string; line_status: string; status_reason: string | null; quotation_id: string | null; quotation_number: string | null; rev_no: number | null; quote_status: string | null; repair_job_id: string | null; repair_job_number: string | null; repair_job_status: string | null }>(
    `select l.id as line_id, l.status as line_status, l.status_reason, qt.id as quotation_id, qt.number as quotation_number, qr.rev_no, qr.status as quote_status,
            rj.id as repair_job_id, rj.number as repair_job_number, rj.status as repair_job_status
       from request_lines l
       left join lateral (select qr.* from quote_lines ql join quotation_revisions qr on qr.id = ql.revision_id where ql.request_line_id = l.id order by qr.rev_no desc limit 1) qr on true
       left join quotations qt on qt.id = qr.quotation_id left join service_jobs rj on rj.request_line_id = l.id
      where l.origin_job_id = $1 order by l.created_at desc`,
    [job.id],
  );
  const f = follow[0] ?? null;
  const conclusion = reviewed?.assessment?.conclusion ?? null;
  const state = !reviewed
    ? 'findings_not_reviewed'
    : conclusion !== 'repair_recommended'
      ? 'no_repair_to_quote'
      : !f
        ? 'to_quote'
        : f.repair_job_id
          ? 'repair_authorized'
          : f.line_status === 'cancelled'
            ? 'repair_declined'
            : f.quote_status === 'issued'
              ? 'awaiting_client'
              : f.quote_status === 'revision_requested'
                ? 'revision_requested'
                : 'quotation_in_preparation';
  return {
    terms: line?.assessment_terms ?? null,
    consent: consent ?? null,
    fee_quotation: fee ?? null,
    reviewed: reviewed ? { version: reviewed.version, ...reviewed.assessment } : null,
    follow_up: f,
    state,
  };
}
