import { Hono } from 'hono';
import { manilaDate, type ClientAuthorityKind, type Permission } from '@bsp/shared';
import { has, hasAuthority, isProvider, scopeClause } from '../core/access';
import type { Queryable } from '../db/types';
import { completionWorkspace } from './completion';
import { deliveryQueue } from './deliveries';
import { me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';

/*
 * Role workspace: the next-action queues for the responsibilities the caller actually holds.
 * Every queue is a live query over real records, scoped exactly like the lists behind it
 * (scopeClause: client organization and, for hospital users, site). Nothing is estimated or
 * invented; a queue a person has no permission for is simply not returned.
 */

export interface QueueItem {
  id: string;
  to: string;
  title: string;
  sub: string;
  badge: string | null;
  at: string | null;
}
export interface Queue {
  key: string;
  group: string;
  title: string;
  next: string; // what the owner does next
  owner: string; // who owns the next step
  to: string; // the full list behind the queue
  tone: 'neutral' | 'warn' | 'bad' | 'info';
  total: number;
  items: QueueItem[];
  /**
   * docs/35: 'action' = the next step is this person's (from their real permissions); 'waiting' = they follow it, someone
   * else acts (waiting_for names who). Reference lists are never queues.
   */
  mode: 'action' | 'waiting';
  waiting_for?: string;
}
/** Counted once per record across queues, so a person with several roles is not told the same record twice. */
export interface WorkspaceSummary { action: number; waiting: number }

const LIMIT = 6;

async function rows(q: Queryable, sql: string, params: unknown[]): Promise<{ total: number; ids: string[]; items: Omit<QueueItem, 'to'>[] }> {
  const r = await q.query<Record<string, any>>(`select * from (${sql}) x limit ${LIMIT}`, params);
  // The ids (not just a count) let the summary count each record once across queues (docs/35).
  const all = await q.query<{ id: string }>(`select x.id from (${sql}) x limit 5000`, params);
  return {
    total: all.length,
    ids: all.map((x) => String(x.id)),
    items: r.map((x) => ({ id: String(x.id), title: String(x.title ?? ''), sub: String(x.sub ?? ''), badge: x.badge ?? null, at: x.at ? new Date(x.at).toISOString() : null })),
  };
}

type Def = Omit<Queue, 'total' | 'items' | 'mode'> & { mode?: Queue['mode']; link: (id: string) => string; build: (p: unknown[]) => string; show: boolean };

function jobScope(u: CurrentUser, p: unknown[]) {
  return scopeClause(u, p, 'j.client_org_id', 'j.site_id');
}
const UNIT = `(f.name || ' ' || m.name || coalesce(' · SN ' || e.serial_no, ''))`;
const JOB_JOINS = `join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id`;

function providerQueues(u: CurrentUser, today: string): Def[] {
  const can = (...p: Permission[]) => p.some((x) => has(u, x));
  const job = (extraWhere: string, sub = `o.name || ' · ' || s.name || ' · ' || ${UNIT}`, badge = 'j.status', at = 'j.updated_at') => (p: unknown[]) =>
    `select j.id, j.number || ' · ' || j.service_type as title, ${sub} as sub, ${badge} as badge, ${at} as at from service_jobs j ${JOB_JOINS}
      left join visits v on v.id = j.visit_id left join users au on au.id = j.assignee_user_id
      where ${extraWhere} and ${jobScope(u, p)} order by ${at} asc nulls last`;
  const uid = () => (p: unknown[]) => {
    p.push(u.id);
    return `$${p.length}`;
  };
  const todayP = (p: unknown[]) => {
    p.push(today);
    return `$${p.length}::date`;
  };
  return [
    /* ---------------- intake and clarification (coordinator) */
    {
      key: 'inquiries',
      group: 'Intake',
      title: 'Web inquiries to verify',
      next: 'Verify the organization and contact, clarify, then convert to a request or close with a reason',
      owner: 'Service coordinator',
      to: '/inquiries',
      tone: 'info',
      link: (id) => `/inquiries/${id}`,
      show: can('requests.manage'),
      build: () => `select i.id, i.reference || ' · ' || i.organization_name as title, i.contact_name || coalesce(' · ' || nullif(i.contact_position, ''), '') as sub, i.status as badge, i.created_at as at
                      from inquiries i where i.status in ('new','in_review','clarification') order by i.created_at`,
    },
    {
      key: 'requests_triage',
      group: 'Intake',
      title: 'Requests to triage or clarify',
      next: 'Confirm unit identity, service and location; ask the client, or scope the request',
      owner: 'Service coordinator',
      to: '/requests?status=submitted',
      tone: 'info',
      link: (id) => `/requests/${id}`,
      show: can('requests.manage'),
      build: (p) => `select r.id, r.number || ' · ' || o.name as title, s.name || ' · ' || r.channel || ' · ' || (select count(*) from request_lines l where l.request_id = r.id) || ' line(s)' as sub, r.status as badge, r.created_at as at
                       from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id
                      where r.status in ('submitted','needs_clarification') and ${scopeClause(u, p, 'r.client_org_id', 'r.site_id')} order by r.created_at`,
    },
    /* ---------------- commercial */
    {
      key: 'to_quote',
      group: 'Quotations',
      title: 'Scoped lines waiting for a quotation or contract basis',
      next: 'Prepare a quotation revision, or record verified contract coverage',
      owner: 'Service coordinator',
      to: '/requests?status=scoped',
      tone: 'warn',
      link: (id) => `/requests/${id}`,
      show: can('quotations.manage'),
      build: (p) => `select r.id, r.number || ' · ' || o.name as title, (select count(*) from request_lines l where l.request_id = r.id and l.status = 'pending') || ' pending line(s) · ' || s.name as sub, 'scoped' as badge, r.updated_at as at
                       from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id
                      where r.status in ('scoped','in_delivery') and exists (select 1 from request_lines l where l.request_id = r.id and l.status = 'pending')
                        and not exists (select 1 from quotations qt join quotation_revisions qr on qr.quotation_id = qt.id where qt.request_id = r.id and qr.status in ('draft','pending_internal_approval','issued'))
                        and ${scopeClause(u, p, 'r.client_org_id', 'r.site_id')} order by r.updated_at`,
    },
    {
      key: 'quote_internal',
      group: 'Quotations',
      title: 'Quotations awaiting internal approval',
      next: 'Check scope, prices and terms; approve or return to the preparer (not your own draft)',
      owner: 'Service manager',
      to: '/quotations?status=pending_internal_approval',
      tone: 'warn',
      link: (id) => `/quotations/${id}`,
      show: can('quotations.approve_internal'),
      build: (p) => `select qt.id, qt.number || ' Rev ' || qr.rev_no || ' · ' || o.name as title, 'Total ' || to_char(qr.total_cents / 100.0, 'FM999,999,990.00') || ' · prepared by ' || coalesce(pu.full_name, '—') as sub, qr.status as badge, qr.created_at as at
                       from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join client_orgs o on o.id = qr.client_org_id join service_requests r on r.id = qt.request_id left join users pu on pu.id = qr.prepared_by
                      where qr.status = 'pending_internal_approval' and ${scopeClause(u, p, 'qr.client_org_id', 'r.site_id')} order by qr.created_at`,
    },
    {
      key: 'quote_client',
      mode: 'waiting',
      waiting_for: 'Client',
      group: 'Quotations',
      title: 'Issued quotations awaiting the client',
      next: 'Follow up the designated approver before validity ends; record PO/signed evidence if given on paper',
      owner: 'Service coordinator',
      to: '/quotations?status=issued',
      tone: 'neutral',
      link: (id) => `/quotations/${id}`,
      show: can('quotations.manage'),
      build: (p) => `select qt.id, qt.number || ' Rev ' || qr.rev_no || ' · ' || o.name as title, 'Valid until ' || qr.valid_until::text || case when qr.valid_until <= ${todayP(p)} + 7 then ' · expires soon' else '' end as sub, qr.status as badge, qr.valid_until as at
                       from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join client_orgs o on o.id = qr.client_org_id join service_requests r on r.id = qt.request_id
                      where qr.status in ('issued','revision_requested') and ${scopeClause(u, p, 'qr.client_org_id', 'r.site_id')} order by qr.valid_until`,
    },
    /* ---------------- scheduling and operations */
    /* docs/25: one preparation queue (checklist, technician, visit date) instead of three overlapping ones. */
    {
      key: 'to_prepare',
      group: 'Operations',
      title: 'New jobs to prepare',
      next: 'Open the job: attach the checklist, assign a technician and agree the visit date, as each is missing',
      owner: 'Service coordinator · Service manager',
      to: '/jobs?queue=prepare',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign'),
      build: job(
        `j.status in ('ready_to_schedule','scheduled') and (j.assignee_user_id is null or j.procedure_id is null or exists (select 1 from procedures px where px.id = j.procedure_id and px.status <> 'active')
           or exists (select 1 from procedure_requests pr where pr.job_id = j.id and pr.status = 'open' and pr.kind = 'job_issue') or (j.service_location = 'on_site' and j.visit_id is null))`,
        `o.name || ' · ' || ${UNIT} || ' · missing: ' || concat_ws(', ',
            case when j.procedure_id is null or exists (select 1 from procedures px where px.id = j.procedure_id and px.status <> 'active') or exists (select 1 from procedure_requests pr where pr.job_id = j.id and pr.status = 'open' and pr.kind = 'job_issue') then 'checklist' end,
            case when j.assignee_user_id is null then 'technician' end,
            case when j.service_location = 'on_site' and j.visit_id is null then 'visit date' end)`,
        `case when j.service_location = 'provider_workshop' then 'workshop' else 'on_site' end`,
        'j.created_at',
      ),
    },
    /* docs/35: a visit is tentative until someone records its confirmation; no Service Sheet and no start before that. */
    {
      key: 'visits_to_confirm',
      group: 'Operations',
      title: 'Visits to confirm',
      next: 'Agree the date with the client (or confirm it on the provider schedule) and record the confirmation in the request',
      owner: 'Service coordinator',
      to: '/jobs?queue=open&vstate=tentative&group=visit',
      tone: 'warn',
      link: (id) => `/requests/${id}#planning`,
      show: can('jobs.assign'),
      build: (p) => `select r.id, r.number || ' · ' || count(distinct v.id) || ' tentative visit' || case when count(distinct v.id) > 1 then 's' else '' end as title,
                 o.name || ' · first ' || to_char(min(v.planned_date), 'YYYY-MM-DD') || ' · ' || count(*) || ' job' || case when count(*) > 1 then 's' else '' end as sub,
                 'tentative' as badge, min(v.created_at) as at
            from service_jobs j join visits v on v.id = j.visit_id join service_requests r on r.id = j.request_id join client_orgs o on o.id = j.client_org_id
           where v.status = 'planned' and v.confirmed_at is null and j.status = 'scheduled' and j.service_location = 'on_site' and ${jobScope(u, p)}
           group by r.id, r.number, o.name order by min(v.planned_date) asc`,
    },
    /* docs/35: "Waiting for …" — records this person follows while another role acts. Never counted as their action. */
    {
      key: 'waiting_technician',
      group: 'Waiting',
      mode: 'waiting',
      waiting_for: 'Technician',
      title: 'Ready on a confirmed visit: waiting for the technician',
      next: 'The assigned technician starts on the visit day; follow up if the day passed',
      owner: 'Technician',
      to: '/jobs?queue=open&vstate=confirmed&group=visit',
      tone: 'neutral',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign') && !has(u, 'jobs.work'),
      build: job(`j.status = 'scheduled' and v.status = 'planned' and v.confirmed_at is not null`, `o.name || ' · ' || coalesce(au.full_name, 'unassigned') || ' · ' || to_char(v.planned_date, 'YYYY-MM-DD')`, `'scheduled'`, 'v.planned_date'),
    },
    {
      key: 'waiting_review',
      group: 'Waiting',
      mode: 'waiting',
      waiting_for: 'Technical reviewer',
      title: 'Submitted results: waiting for technical review',
      next: 'A reviewer checks the submitted result',
      owner: 'Technical reviewer',
      to: '/jobs?queue=review',
      tone: 'neutral',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign', 'jobs.close') && !has(u, 'jobs.review'),
      build: job(`j.status = 'awaiting_review'`),
    },
    {
      key: 'waiting_issuance',
      group: 'Waiting',
      mode: 'waiting',
      waiting_for: 'Authorized signatory',
      title: 'Reviewed: waiting for the signatory to issue',
      next: 'The Authorized signatory issues the report or certificate',
      owner: 'Authorized signatory',
      to: '/jobs?queue=issuance',
      tone: 'neutral',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign', 'jobs.close', 'custody.manage') && !has(u, 'documents.issue'),
      build: job(`j.status = 'reviewed' and not exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report'))`),
    },
    {
      key: 'reassignment',
      group: 'Operations',
      title: 'Reassignment to decide',
      next: 'Read the reason; approve by assigning or handing over, or decline with an explanation',
      owner: 'Service manager',
      to: '/jobs?queue=reassignment',
      tone: 'bad',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.handover', 'jobs.assign'),
      build: job(
        `j.status not in ('closed','closed_with_exception','cancelled') and (j.needs_reassignment or exists (select 1 from job_reassignment_requests rr where rr.job_id = j.id and rr.status = 'open'))`,
        `coalesce((select ru.full_name || ': ' || rr.reason from job_reassignment_requests rr join users ru on ru.id = rr.requested_by where rr.job_id = j.id and rr.status = 'open' limit 1), 'Technician account deactivated') || ' · ' || o.name`,
        `case when j.needs_reassignment then 'needs_reassignment' else 'requested' end`,
        'j.updated_at',
      ),
    },
    {
      key: 'overdue',
      group: 'Operations',
      title: 'Overdue work',
      next: 'Reschedule with a reason, escalate, or record a hold',
      owner: 'Service manager',
      to: '/jobs?queue=open',
      tone: 'bad',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign'),
      build: (p) => {
        const t = todayP(p);
        return job(
          `((j.status in ('scheduled','in_progress') and v.planned_date < ${t}) or (j.status in ('awaiting_review','returned_for_correction') and j.report_due_at < now()))`,
          `o.name || ' · ' || coalesce(au.full_name, 'Unassigned') || coalesce(' · visit ' || v.planned_date::text, '') || case when j.report_due_at < now() then ' · report due ' || to_char(j.report_due_at, 'YYYY-MM-DD') else '' end`,
          'j.status',
          'coalesce(v.planned_date::timestamptz, j.report_due_at)',
        )(p);
      },
    },
    {
      key: 'holds',
      group: 'Operations',
      title: 'Jobs on hold',
      next: 'Resolve the hold cause (parts, client access, authorization) or cancel with a reason',
      owner: 'Service manager',
      to: '/jobs?queue=holds',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign'),
      build: job(`j.status = 'on_hold'`, `o.name || ' · ' || replace(coalesce(j.hold_reason, ''), '_', ' ') || coalesce(' · ' || nullif(j.hold_note, ''), '')`, 'j.status', 'j.updated_at'),
    },
    {
      key: 'evidence_review',
      group: 'Operations',
      title: 'Client receipt scans to review (optional)',
      next: 'A client receipt was uploaded as supporting history: check the complete page, right documents, named receiver; accept or return',
      owner: 'Service manager (not the uploader)',
      to: '/intake?state=acknowledge',
      tone: 'warn',
      // docs/34: each item opens its job (Documents & closure › Client receipts).
      link: (id) => `/jobs/${id}?tab=documents#receipt-sets`,
      show: can('jobs.close'),
      build: (p) => `select j.id, j.number || ' · ' || case r.set_kind when 'unit_return' then 'returned unit' else 'documents' end as title, ev.signer_name || ' · signed ' || ev.signed_date::text || ' · uploaded by ' || su.full_name as sub,
                            case when ev.submitted_by = ${uid()(p)} then 'your_upload' else 'submitted' end as badge, ev.submitted_at as at
                       from receipt_evidence ev join receipts r on r.id = ev.receipt_id join service_jobs j on j.id = r.job_id join users su on su.id = ev.submitted_by
                      where ev.status = 'submitted' and ${jobScope(u, p)} order by ev.submitted_at`,
    },
    {
      key: 'training_pending',
      group: 'Training',
      title: 'Training registrations to decide',
      next: 'Confirm (seats are checked), waitlist or cancel; the registrant is told by e-mail',
      owner: 'Service coordinator',
      to: '/training-desk',
      tone: 'info',
      show: can('training.manage'),
      link: (id) => `/training-desk/sessions/${id}`,
      build: () => `select s.id, b.reference || ' · ' || p.title as title, b.contact_name || coalesce(' · ' || nullif(b.organization_name, ''), '') || ' · ' ||
                            (select count(*) from training_participants tp where tp.booking_id = b.id and not tp.cancelled) || ' participant(s) · ' || s.starts_on::text as sub, b.status as badge, b.created_at as at
                       from training_bookings b join training_sessions s on s.id = b.session_id join training_programs p on p.id = s.program_id
                      where b.status = 'pending' and s.status in ('open','closed') order by b.created_at`,
    },
    {
      key: 'email_failed',
      group: 'Administration',
      title: 'E-mails that could not be sent',
      next: 'Read the error, fix the configuration or address, then retry or cancel',
      owner: 'System admin',
      to: '/settings/email',
      tone: 'bad',
      show: can('settings.manage'),
      link: () => '/settings/email',
      build: () => `select o.id, o.subject as title, array_to_string(o.to_addresses, ', ') || ' · ' || coalesce(o.last_error, '') as sub, o.status as badge, o.updated_at as at
                       from email_outbox o where o.status = 'failed' order by o.updated_at desc`,
    },
    /* ---------------- technician */
    {
      key: 'my_work',
      group: 'My work',
      title: 'My assigned jobs',
      next: 'Start on site or at the bench, record actual findings and the exact reference certificate, submit',
      owner: 'You (assigned)',
      to: '/jobs?queue=mine',
      tone: 'info',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.work'),
      build: (p) =>
        job(
          `j.assignee_user_id = ${uid()(p)} and j.status in ('scheduled','in_progress','on_hold','ready_to_schedule')`,
          `o.name || ' · ' || s.name || ' · ' || ${UNIT} || coalesce(' · visit ' || v.planned_date::text, '') || case when j.service_location = 'provider_workshop' then ' · workshop' else ' · on site' end`,
          'j.status',
          'v.planned_date',
        )(p),
    },
    {
      key: 'my_movements',
      group: 'My work',
      title: 'My pickups and deliveries',
      next: 'Go at the agreed time; record what you collected or handed over. No readings or checklist.',
      owner: 'You (collector)',
      // The full list of the collector's tasks is on My jobs (Pickups & deliveries).
      to: '/jobs?service=logistics',
      tone: 'info',
      link: (id) => `/movements/${id}`,
      show: isProvider(u),
      build: (p) => `select mv.id, case mv.direction when 'pickup' then 'Pickup ' else 'Delivery ' end || mv.number as title,
                            o.name || ' · ' || s.name || ' · ' || ${UNIT} || coalesce(' · ' || to_char(mv.planned_date, 'YYYY-MM-DD'), '') || coalesce(' ' || mv.planned_time, '') as sub,
                            mv.status as badge, mv.planned_date as at
                       from unit_movements mv join client_equipment e on e.id = mv.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
                       join client_orgs o on o.id = mv.client_org_id join sites s on s.id = mv.site_id
                      where mv.collector_user_id = ${uid()(p)} and mv.status in ('scheduled','dispatched','returning') order by mv.planned_date nulls last`,
    },
    {
      key: 'my_corrections',
      group: 'My work',
      title: 'Returned to me for correction',
      next: 'Read the reviewer’s reason, correct and resubmit (a new result version; history is kept)',
      owner: 'You (assigned)',
      to: '/jobs?queue=corrections',
      tone: 'bad',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.work'),
      build: (p) => job(`j.status = 'returned_for_correction' and j.assignee_user_id = ${uid()(p)}`)(p),
    },
    /* ---------------- service checklists (docs/21) */
    {
      // Started work whose checklist was withdrawn or questioned (not-started jobs are in "New jobs to prepare").
      key: 'checklist_missing',
      group: 'Operations',
      title: 'Started work: checklist problem reported',
      next: 'Attach the applicable checklist with a reason, or ask the Technical reviewer for a new version',
      owner: 'Service coordinator · Service manager',
      to: '/jobs?queue=open',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.assign'),
      build: job(
        `j.status in ('in_progress','on_hold','returned_for_correction') and (exists (select 1 from procedures px where px.id = j.procedure_id and px.status <> 'active')
           or exists (select 1 from procedure_requests pr where pr.job_id = j.id and pr.status = 'open' and pr.kind = 'job_issue'))`,
        undefined,
        `case when exists (select 1 from procedure_requests pr where pr.job_id = j.id and pr.status = 'open' and pr.kind = 'job_issue') then 'problem_reported' when j.procedure_id is null then 'no_checklist' else 'checklist_replaced' end`,
        'j.created_at',
      ),
    },
    /* ---------------- diagnosis / assessment first (docs/23) */
    {
      key: 'assessment_to_quote',
      group: 'Quotations',
      title: 'Reviewed assessments: prepare the repair quotation',
      next: 'Open the assessment and prepare the repair quotation from the reviewed findings; price it and send it to the client',
      owner: 'Service coordinator',
      to: '/jobs?queue=open',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('quotations.manage'),
      build: job(
        `j.service_type = 'assessment' and j.status in ('reviewed','closed')
           and exists (select 1 from work_results w where w.job_id = j.id and w.status = 'approved' and w.assessment->>'conclusion' = 'repair_recommended'
                        and w.version = (select max(w2.version) from work_results w2 where w2.job_id = j.id and w2.status = 'approved'))
           and not exists (select 1 from request_lines l where l.origin_job_id = j.id)`,
      ),
    },
    {
      key: 'assessment_awaiting_client',
      mode: 'waiting',
      waiting_for: 'Client',
      group: 'Quotations',
      title: 'Repair after assessment: awaiting the client’s decision',
      next: 'Follow up the repair quotation; record acceptance (creates the repair job), a revision request or a decline',
      owner: 'Service coordinator',
      to: '/quotations',
      tone: 'info',
      link: (id) => `/jobs/${id}`,
      show: can('quotations.manage'),
      build: job(
        `j.service_type = 'assessment' and exists (select 1 from request_lines l join quote_lines ql on ql.request_line_id = l.id join quotation_revisions qr on qr.id = ql.revision_id
                        where l.origin_job_id = j.id and l.status = 'pending' and qr.status in ('issued','revision_requested'))`,
      ),
    },
    {
      key: 'checklist_requests',
      group: 'Technical',
      title: 'Service checklist requests',
      next: 'Prepare or revise the checklist template, publish it, or answer with a reason',
      owner: 'Technical reviewer',
      to: '/procedures',
      tone: 'warn',
      link: () => '/procedures',
      show: can('procedures.manage'),
      build: () => `select r.id, case r.kind when 'new' then 'New checklist needed' when 'revision' then 'Change requested: ' || coalesce(p.code, '') else 'Problem on job ' || coalesce(j.number, '') end as title,
                           replace(r.service_type, '_', ' ') || coalesce(' · ' || nullif(r.equipment_category, ''), '') || ' · ' || u.full_name || ': ' || left(r.reason, 120) as sub, r.kind as badge, r.created_at as at
                      from procedure_requests r join users u on u.id = r.requested_by left join procedures p on p.id = r.procedure_id left join service_jobs j on j.id = r.job_id
                     where r.status = 'open' order by r.created_at`,
    },
    /* ---------------- technical review */
    {
      key: 'review',
      group: 'Technical',
      title: 'Awaiting technical review',
      next: 'Check work, readings, checklist version and reference certificates; approve or return',
      owner: 'Technical reviewer (not the performer)',
      to: '/jobs?queue=review',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('jobs.review'),
      build: (p) => {
        const me = uid()(p);
        return job(
          `j.status = 'awaiting_review'`,
          `o.name || ' · ' || ${UNIT} || ' · by ' || coalesce((select pu.full_name from work_results w join users pu on pu.id = w.performer_user_id where w.job_id = j.id order by w.version desc limit 1), '—')`,
          `case when (select w.performer_user_id from work_results w where w.job_id = j.id order by w.version desc limit 1) = ${me} then 'your_own_work' when j.report_due_at < now() then 'overdue' else 'awaiting_review' end`,
          'j.report_due_at',
        )(p);
      },
    },
    {
      key: 'failed',
      group: 'Technical',
      title: 'Failed or limited results with open follow-up',
      next: 'Confirm containment was recorded and the follow-up line awaits client authorization; no silent repair',
      owner: 'Service manager',
      to: '/jobs?queue=open',
      tone: 'bad',
      link: (id) => `/jobs/${id}`,
      show: can('quality.manage'),
      build: job(`j.standing_outcome in ('fail','pass_with_limitation') and j.status not in ('closed','closed_with_exception','cancelled')`, undefined, 'j.standing_outcome'),
    },
    /* ---------------- issuance */
    {
      key: 'issuance',
      group: 'Issuance',
      title: 'Reviewed work awaiting document issuance',
      next: 'Preview the draft, check required evidence, and issue within your signatory scope',
      owner: 'Authorized signatory (not the performer)',
      to: '/jobs?queue=issuance',
      tone: 'warn',
      link: (id) => `/jobs/${id}`,
      show: can('documents.issue'),
      build: (p) => {
        const me = uid()(p);
        return job(
          `j.status = 'reviewed' and not exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report'))`,
          `o.name || ' · ' || ${UNIT}`,
          `case when exists (select 1 from signatory_scopes ss where ss.user_id = ${me} and ss.revoked_at is null and ss.doc_kind = case when j.service_type = 'calibration' then 'calibration_certificate' when j.service_type = 'electrical_safety' then 'test_report' else 'service_report' end) then 'in_your_scope' else 'outside_your_scope' end`,
        )(p);
      },
    },
    /* ---------------- quality */
    {
      key: 'complaints',
      group: 'Quality',
      title: 'Open complaints and nonconforming work',
      next: 'Record containment and investigation; resolve, or open a linked follow-up line',
      owner: 'Service manager',
      to: '/complaints',
      tone: 'bad',
      link: () => `/complaints`,
      show: can('quality.manage'),
      build: (p) => `select c.id, c.number || ' · ' || o.name as title, left(c.description, 120) as sub, c.status as badge, c.created_at as at
                       from complaints c join client_orgs o on o.id = c.client_org_id where c.status <> 'resolved' and ${scopeClause(u, p, 'c.client_org_id')} order by c.created_at`,
    },
    {
      key: 'invalidated_refs',
      group: 'Quality',
      title: 'Work that used an invalidated reference certificate',
      next: 'Evaluate each affected job; amend, withdraw or record why the result still stands',
      owner: 'Service manager',
      to: '/instruments',
      tone: 'bad',
      link: (id) => `/jobs/${id}`,
      show: can('quality.manage', 'instruments.invalidate'),
      build: (p) => `select distinct on (j.id) j.id, j.number || ' · ' || ru.instrument_tag as title, o.name || ' · certificate ' || ru.cert_no || ' invalidated' as sub, 'affected' as badge, ic.invalidated_at as at
                       from result_reference_uses ru join instrument_certificates ic on ic.id = ru.certificate_id join work_results w on w.id = ru.result_id join service_jobs j on j.id = w.job_id join client_orgs o on o.id = j.client_org_id
                      where ic.status = 'invalidated' and ${jobScope(u, p)}`,
    },
    /* ---------------- custody and instruments */
    /* Equipment intake & return (docs/25 §6): per unit, linked to the page that records the movement. */
    {
      key: 'arrivals',
      group: 'Custody',
      title: 'Units to bring to the workshop',
      next: 'Arrange and schedule the pickup (or record the intake when the client brings the unit)',
      owner: 'Service coordinator',
      to: '/intake',
      tone: 'warn',
      link: (id) => (id.startsWith('mv:') ? `/movements/${id.slice(3)}` : '/intake'),
      show: can('custody.manage'),
      build: (p) => `select coalesce('mv:' || max(mv.id::text), 'eq:' || e.id::text) as id, ${UNIT} as title,
                            o.name || ' · ' || string_agg(j.number, ', ' order by j.number) || coalesce(' · ' || max(mv.number) || coalesce(' · ' || max(to_char(mv.planned_date, 'YYYY-MM-DD')), ''), '') as sub,
                            coalesce(max(mv.status), 'pickup_to_arrange') as badge, min(j.created_at) as at
                       from service_jobs j ${JOB_JOINS}
                       left join unit_movements mv on mv.equipment_id = j.equipment_id and mv.direction = 'pickup' and mv.status in ('to_schedule','scheduled')
                      where j.service_location = 'provider_workshop' and j.status not in ('closed','closed_with_exception','cancelled')
                        and not exists (select 1 from custody_events ce where ce.job_id = j.id)
                        and not exists (select 1 from unit_movements m2 where m2.equipment_id = j.equipment_id and m2.status = 'collected')
                        and not exists (select 1 from custody_events ce join service_jobs j2 on j2.id = ce.job_id where j2.equipment_id = j.equipment_id
                                          and ce.at = (select max(c3.at) from custody_events c3 join service_jobs j3 on j3.id = c3.job_id where j3.equipment_id = j.equipment_id) and ce.kind <> 'returned_to_client')
                        and ${jobScope(u, p)}
                      group by e.id, f.name, m.name, e.serial_no, o.name
                     having max(mv.status) is distinct from 'scheduled' or max(mv.planned_date) < ${todayP(p)}
                      order by min(j.created_at)`,
    },
    {
      key: 'in_transit',
      group: 'Custody',
      title: 'Units in transit: receive on arrival',
      next: 'Check identity, condition and accessories against the collection record, then confirm receipt',
      owner: 'Service coordinator (receiving)',
      to: '/intake?state=in_transit',
      tone: 'info',
      link: (id) => `/movements/${id}`,
      show: can('custody.manage'),
      build: (p) => `select mv.id, mv.number || ' · ' || ${UNIT} as title, o.name || ' · collected by ' || cu.full_name || ' ' || to_char(mv.handover_at at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as sub,
                            case when mv.discrepancy_status = 'open' then 'check_on_arrival' else 'collected' end as badge, mv.handover_at as at
                       from unit_movements mv join client_equipment e on e.id = mv.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
                       join client_orgs o on o.id = mv.client_org_id left join users cu on cu.id = mv.handover_by
                      where mv.direction = 'pickup' and mv.status = 'collected' and ${scopeClause(u, p, 'mv.client_org_id', 'mv.site_id')} order by mv.handover_at`,
    },
    {
      key: 'movement_discrepancies',
      group: 'Custody',
      title: 'Receiving discrepancies to follow up',
      next: 'Contact the client or the collector, then record how it was resolved',
      owner: 'The person named on the task',
      to: '/intake?state=in_custody',
      tone: 'bad',
      link: (id) => `/movements/${id}`,
      show: can('custody.manage', 'jobs.assign'),
      build: (p) => `select mv.id, mv.number || ' · ' || ${UNIT} as title, array_to_string(mv.discrepancy_kinds, ', ') || ' · ' || coalesce(du.full_name, '—') as sub, 'discrepancy' as badge, mv.workshop_at as at
                       from unit_movements mv join client_equipment e on e.id = mv.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
                       left join users du on du.id = mv.discrepancy_owner_user_id
                      where mv.discrepancy_status = 'open' and mv.status in ('received','delivered') and ${scopeClause(u, p, 'mv.client_org_id', 'mv.site_id')} order by mv.workshop_at`,
    },
    {
      key: 'ready_to_return',
      group: 'Custody',
      title: 'Units ready to return',
      next: 'Arrange the return with the client and record it: one hand-over for every job holding the unit',
      owner: 'Service coordinator',
      to: '/intake?state=ready_to_return',
      tone: 'warn',
      link: () => '/intake?state=ready_to_return',
      show: can('custody.manage'),
      build: (p) => `select e.id, ${UNIT} as title, o.name || ' · ' || string_agg(j.number, ', ' order by j.number) as sub, 'ready_to_return' as badge, max(lc.at) as at
                       from service_jobs j ${JOB_JOINS}
                       join lateral (select ce.kind, ce.at from custody_events ce where ce.job_id = j.id order by ce.at desc, ce.created_at desc limit 1) lc on true
                      where lc.kind <> 'returned_to_client' and ${jobScope(u, p)}
                      group by e.id, f.name, m.name, e.serial_no, o.name
                     having bool_and(j.status in ('reviewed','closed','closed_with_exception','cancelled')) order by max(lc.at)`,
    },
    {
      key: 'instruments_due',
      group: 'Company assets',
      title: 'Reference instruments: certificate expired or due in 30 days',
      next: 'Send for calibration, upload the new certificate, or withdraw from service',
      owner: 'Asset & instrument officer',
      to: '/instruments',
      tone: 'warn',
      link: () => `/instruments`,
      show: can('instruments.manage'),
      build: (p) => {
        const t = todayP(p);
        return `select i.id, i.tag || ' · ' || i.description as title, coalesce('due ' || c.due::text, 'no valid certificate') as sub, case when c.due is null or c.due < ${t} then 'expired' else 'due_soon' end as badge, c.due as at
                  from reference_instruments i left join lateral (
                    select least(coalesce(valid_until_stated, provider_due_date), coalesce(provider_due_date, valid_until_stated)) as due from instrument_certificates
                     where instrument_id = i.id and status = 'active' order by calibration_date desc limit 1) c on true
                 where i.status = 'in_service' and (c.due is null or c.due <= ${t} + 30) order by c.due nulls first`;
      },
    },
    {
      // docs/32: company items away from their place (on a job, at calibration, under repair, out of service).
      key: 'assets_out',
      group: 'Company assets',
      title: 'Company items out: on a job, at calibration or under repair',
      next: 'Confirm the return to its location, or follow up the calibration lab or repairer',
      owner: 'Asset & instrument officer',
      to: '/inventory',
      tone: 'neutral',
      link: (id: string) => `/inventory/${id}`,
      show: can('assets.manage'),
      build: () =>
        `select i.id, i.asset_tag || ' · ' || i.name as title,
                replace(i.status, '_', ' ') || coalesce(' · ' || j.number, '') || coalesce(' · ' || cu.full_name, '') as sub, i.status as badge, i.updated_at as at
           from inventory_items i left join service_jobs j on j.id = i.status_job_id left join users cu on cu.id = i.custodian_user_id
          where i.status in ('in_use_on_job','out_for_calibration','under_repair','out_of_service') order by i.updated_at`,
    },
    /* ---------------- billing */
    {
      key: 'billing',
      group: 'Billing',
      title: 'Accepted work not yet invoiced, or disputed',
      next: 'Enter the invoice number and date from the BIR-registered invoicing system; record payment status',
      owner: 'Service coordinator',
      to: '/billing',
      tone: 'neutral',
      link: () => `/billing`,
      show: can('billing.manage'),
      build: (p) => `select b.id, qt.number || ' Rev ' || qr.rev_no || ' · ' || o.name as title, 'Quoted ' || to_char(qr.total_cents / 100.0, 'FM999,999,990.00') ||
                            ' · ' || (select count(*) from service_jobs j where j.quotation_revision_id = qr.id and j.status in ('closed','closed_with_exception')) || ' of ' || (select count(*) from service_jobs j where j.quotation_revision_id = qr.id) || ' job(s) technically closed' as sub,
                            b.status as badge, b.updated_at as at
                       from billing_records b join quotation_revisions qr on qr.id = b.quotation_revision_id join quotations qt on qt.id = qr.quotation_id join client_orgs o on o.id = b.client_org_id
                      where b.status in ('not_invoiced','disputed') and ${scopeClause(u, p, 'b.client_org_id')} order by b.updated_at`,
    },
    /* ---------------- administration */
    {
      key: 'connections',
      group: 'Administration',
      title: 'Hospital connections needing attention',
      next: 'Verify pending proposals; review failed items; resolve suspended connections',
      owner: 'System admin',
      to: '/admin/integrations',
      tone: 'warn',
      link: (id) => `/admin/integrations/connections/${id}`,
      show: can('integrations.manage'),
      build: () => `select c.id, o.name || ' · ' || c.hospital_system_id as title,
                           case when c.status = 'suspended' then 'Suspended: ' || coalesce(c.status_reason, '') else (select count(*) from integration_failures f where f.connection_id = c.id and f.reviewed_at is null) || ' failed item(s) to review' end as sub,
                           c.status as badge, coalesce(c.last_seen_at, c.activated_at) as at
                      from integration_connections c join client_orgs o on o.id = c.client_org_id
                     where c.status = 'suspended' or (c.status = 'active' and exists (select 1 from integration_failures f where f.connection_id = c.id and f.reviewed_at is null))
                     union all
                    select p.id, p.organization_name || ' · ' || p.hospital_system_id as title, 'Pairing proposal to verify (release ' || p.contract_release || ')' as sub, p.state as badge, p.created_at as at
                      from integration_proposals p where p.state = 'pending_verification'`,
    },
  ];
}

function clientQueues(u: CurrentUser, today: string): Def[] {
  const auth = (k: ClientAuthorityKind) => hasAuthority(u, k);
  return [
    {
      key: 'c_clarify',
      group: 'Actions needed',
      title: 'Requests waiting for your answer',
      next: 'Answer the provider’s question so the request can be scoped',
      owner: 'Authorized requester',
      to: '/requests?status=needs_clarification',
      tone: 'warn',
      link: (id) => `/requests/${id}`,
      show: auth('requester'),
      build: (p) => `select r.id, r.number as title, s.name || ' · ' || left(r.description, 80) as sub, r.status as badge, r.updated_at as at
                       from service_requests r join sites s on s.id = r.site_id where r.status = 'needs_clarification' and ${scopeClause(u, p, 'r.client_org_id', 'r.site_id')} order by r.updated_at`,
    },
    {
      key: 'c_quotes',
      group: 'Actions needed',
      title: 'Quotations awaiting your decision',
      next: 'Review scope, price, validity and terms; accept, decline or ask for a revision',
      owner: 'Authorized approver',
      to: '/quotations',
      tone: 'warn',
      link: (id) => `/quotations/${id}`,
      show: auth('approver'),
      build: (p) => `select qt.id, qt.number || ' Rev ' || qr.rev_no as title, 'Total ' || to_char(qr.total_cents / 100.0, 'FM999,999,990.00') || ' · valid until ' || qr.valid_until::text ||
                            case when r.channel = 'hospital_integration' then ' · decide in your connected CMMS' else '' end as sub,
                            case when r.channel = 'hospital_integration' then 'connected_case' else qr.status end as badge, qr.valid_until as at
                       from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join service_requests r on r.id = qt.request_id
                      where qr.status = 'issued' and ${scopeClause(u, p, 'qr.client_org_id', 'r.site_id')} order by qr.valid_until`,
    },
    {
      key: 'c_units',
      group: 'Following',
      title: 'Returned units (confirmation optional)',
      next: 'The signed return slip already records the hand-over. Confirm here only if you wish, or raise a concern if something is wrong',
      owner: 'Authorized receiver',
      to: '/receipts?set_kind=unit_return',
      tone: 'neutral',
      link: () => `/receipts?set_kind=unit_return`,
      show: auth('receiver'),
      build: (p) => `select r.id, j.number || ' · ' || ${UNIT} as title, 'Returned ' || to_char(ce.at, 'YYYY-MM-DD') || coalesce(' · ' || nullif(ce.accessories, ''), '') as sub, r.status as badge, r.requested_at as at
                       from receipts r join service_jobs j on j.id = r.job_id join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
                       left join custody_events ce on ce.id = r.custody_event_id
                      where r.set_kind = 'unit_return' and r.status in ('pending','closed_without_receipt') and ${scopeClause(u, p, 'r.client_org_id', 'j.site_id')} order by r.requested_at`,
    },
    {
      key: 'c_docs',
      group: 'Following',
      title: 'Issued documents (confirmation optional)',
      next: 'Download the exact revisions. Confirming receipt is optional; raise a concern if something is wrong',
      owner: 'Authorized receiver',
      to: '/receipts?set_kind=documents',
      tone: 'neutral',
      link: () => `/receipts?set_kind=documents`,
      show: auth('receiver'),
      build: (p) => `select r.id, j.number || ' · ' || (select string_agg(d.number || ' Rev ' || d.revision, ', ') from documents d where d.id = any(r.document_ids)) as title, ${UNIT} as sub, r.status as badge, r.requested_at as at
                       from receipts r join service_jobs j on j.id = r.job_id join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
                      where r.set_kind <> 'unit_return' and r.status in ('pending','closed_without_receipt') and ${scopeClause(u, p, 'r.client_org_id', 'j.site_id')} order by r.requested_at`,
    },
    {
      key: 'c_progress',
      group: 'Following',
      title: 'Service in progress',
      next: 'No action needed from you; the provider updates progress here',
      owner: 'Provider',
      to: '/jobs',
      tone: 'neutral',
      link: (id) => `/jobs/${id}`,
      show: true,
      build: (p) => `select j.id, j.number || ' · ' || j.service_type as title, s.name || ' · ' || ${UNIT} as sub, case when j.standing_outcome = 'fail' then 'fail' else j.status end as badge, j.updated_at as at
                       from service_jobs j ${JOB_JOINS} where j.status not in ('closed','closed_with_exception','cancelled') and ${scopeClause(u, p, 'j.client_org_id', 'j.site_id')} order by j.updated_at desc`,
    },
    {
      key: 'c_visits',
      group: 'Following',
      title: 'Agreed visits ahead',
      next: 'Make the units and an escort available on the agreed date',
      owner: 'Your site contact',
      to: '/visits',
      tone: 'info',
      link: () => `/visits`,
      show: true,
      build: (p) => {
        p.push(today);
        const t = `$${p.length}::date`;
        return `select v.id, v.number || ' · ' || s.name as title, 'Planned ' || v.planned_date::text || case when v.planned_date <> v.original_planned_date then ' (moved from ' || v.original_planned_date::text || ')' else '' end as sub, v.status as badge, v.planned_date as at
                  from visits v join sites s on s.id = v.site_id where v.status = 'planned' and v.planned_date >= ${t} and ${scopeClause(u, p, 'v.client_org_id', 'v.site_id')} order by v.planned_date`;
      },
    },
    {
      key: 'c_released',
      group: 'Following',
      title: 'Recently released documents',
      next: 'Download the issued PDF; its number, revision and hash identify it exactly',
      owner: '—',
      to: '/documents',
      tone: 'neutral',
      link: () => `/documents`,
      show: true,
      build: (p) => `select d.id, d.number || ' Rev ' || d.revision as title, replace(d.kind, '_', ' ') || ' · issued ' || to_char(d.issued_at, 'YYYY-MM-DD') as sub, d.status as badge, d.issued_at as at
                       from documents d where d.kind <> 'quotation' and ${scopeClause(u, p, 'd.client_org_id', 'd.site_id')} order by d.issued_at desc`,
    },
  ];
}

export async function buildWorkspace(q: Queryable, u: CurrentUser, now: Date) {
  const today = manilaDate(now);
  const defs = (isProvider(u) ? providerQueues(u, today) : clientQueues(u, today)).filter((d) => d.show);
  const queues: Queue[] = [];
  const ids = new Map<string, string[]>();
  for (const d of defs) {
    const p: unknown[] = [];
    const sql = d.build(p);
    const r = await rows(q, sql, p);
    ids.set(d.key, r.ids);
    queues.push({ key: d.key, group: d.group, title: d.title, next: d.next, owner: d.owner, to: d.to, tone: d.tone, total: r.total, items: r.items.map((i) => ({ ...i, to: d.link(i.id) })), mode: d.mode ?? 'action', ...(d.waiting_for ? { waiting_for: d.waiting_for } : {}) });
  }
  // docs/27: completion queues come from the same derived stages as the Service completion page (one source).
  if (isProvider(u) && (has(u, 'jobs.close') || has(u, 'custody.manage') || has(u, 'jobs.work'))) for (const cq of completionQueues(u, await completionWorkspace(q, u, now))) {
      ids.set(cq.key, cq.ids);
      const { ids: _ids, ...rest } = cq;
      queues.push(rest);
    }
  // docs/30: issued reports/certificates still to send or hand over (the coordinator delivers; not awaiting the signatory).
  if (isProvider(u) && has(u, 'custody.manage')) {
    const pending = await deliveryQueue(q, u);
    ids.set('documents_to_deliver', pending.map((x) => String(x.id)));
    const KIND: Record<string, string> = { calibration_certificate: 'Calibration certificate', test_report: 'Test report', service_report: 'Service report' };
    queues.unshift({
      key: 'documents_to_deliver', mode: 'action', group: 'Completion', title: 'Reports to send / hand over', next: 'Already issued by the Authorized signatory: e-mail them from Messages, or record how they were handed over (printed copy, courier, other)', owner: 'Service coordinator', to: '/documents?status=to_deliver', tone: pending.some((p) => p.delivery.state === 'failed') ? 'bad' : 'warn', total: pending.length,
      items: pending.slice(0, LIMIT).map((p) => ({ id: p.id, to: `/jobs/${p.job_id}?tab=documents`, title: `${p.number} Rev ${p.revision} · ${KIND[p.kind] ?? p.kind}`, sub: `${p.client_name} · ${p.request_number} · ${p.job_number} · SN ${p.serial_no} · ${p.delivery.label}`, badge: p.delivery.state, at: new Date(p.issued_at).toISOString() })),
    });
  }
  // Recent activity the caller may see (clients: client-visible events only).
  const p: unknown[] = [];
  const activity = await q.query(
    `select e.id, e.at, e.note, e.kind, j.id as job_id, j.number as job_number, ${isProvider(u) ? 'au.full_name' : 'null'} as actor
       from job_events e join service_jobs j on j.id = e.job_id left join users au on au.id = e.actor_user_id
      where ${isProvider(u) ? 'true' : 'e.client_visible'} and ${scopeClause(u, p, 'j.client_org_id', 'j.site_id')} order by e.at desc limit 10`,
    p,
  );
  // docs/35: each record counted once per view, whatever number of queues (or roles) it appears in.
  const unique = (mode: Queue['mode']) => new Set(queues.filter((x) => x.mode === mode && x.key !== 'my_movements').flatMap((x) => ids.get(x.key) ?? x.items.map((i) => i.id))).size;
  const summary: WorkspaceSummary = { action: unique('action'), waiting: unique('waiting') };
  return { today, queues, activity, summary };
}

/** The viewer's own completion tasks, grouped by what they do; each links to the job's Documents & completion tab. */
function completionQueues(u: CurrentUser, w: Awaited<ReturnType<typeof completionWorkspace>>): (Queue & { ids: string[] })[] {
  const groups: { key: string; title: string; next: string; owner: string; stage: string; tone: Queue['tone']; group: string }[] = [
    { key: 'completion_mine', group: 'My work', title: 'Service sheets to get signed', next: 'The office printed the sheet: have the client representative sign it, then upload it in the job (step Signed service sheet)', owner: 'You (assigned technician)', stage: 'awaiting_signed_copy,returned,form_to_prepare', tone: 'info' },
    { key: 'completion_prepare', group: 'Completion', title: 'Service sheets to prepare', next: 'Prepare and print the Service Sheet before the visit; the technician is told', owner: 'Service coordinator', stage: 'form_to_prepare', tone: 'info' },
    { key: 'completion_follow_up', group: 'Completion', title: 'Documents to send or hand over', next: 'Send the issued report from Messages or record how it was handed over; attach a missing signed return form', owner: 'Service coordinator', stage: 'follow_up,returned', tone: 'warn' },
    { key: 'completion_review', group: 'Completion', title: 'Signed Service Sheet review', next: 'Compare the scan with the printed sheet: complete page, same number, jobs and equipment, signature, name and date; accept or return. Decide on results corrected after signing.', owner: 'Service manager (not the uploader)', stage: 'for_review,follow_up', tone: 'warn' },
    { key: 'to_close', group: 'Completion', title: 'Ready to close', next: 'Every required obligation is met: check and close the job', owner: 'Service manager', stage: 'ready_to_close', tone: 'neutral' },
  ];
  const out: (Queue & { ids: string[] })[] = [];
  const tech = !has(u, 'jobs.read_all');
  const applies: Record<string, boolean> = {
    completion_mine: tech && has(u, 'jobs.work'),
    completion_prepare: has(u, 'custody.manage'),
    completion_follow_up: has(u, 'custody.manage'),
    completion_review: has(u, 'jobs.close'),
    to_close: has(u, 'jobs.close'),
  };
  for (const g of groups) {
    if (!applies[g.key]) continue;
    const items = w.items.filter((i: any) => i.my_action && g.stage.split(',').includes(i.completion.stage));
    out.push({
      key: g.key, group: g.group, title: g.title, next: g.next, owner: g.owner, to: g.key === 'completion_mine' ? '/jobs' : `/jobs?queue=completion&stage=${g.stage.split(',')[0]}`, tone: g.tone, total: items.length, mode: 'action', ids: items.map((i: any) => String(i.id)),
      items: items.slice(0, LIMIT).map((i: any) => ({ id: i.id, to: g.key === 'completion_mine' ? `/jobs/${i.id}?step=sheet` : `/jobs/${i.id}?tab=documents`, title: `${i.number} · ${i.my_action}`, sub: `${i.client_name} · ${i.site_name} · ${i.unit} · SN ${i.serial_no}`, badge: i.completion.stage, at: null })),
    });
  }
  return out;
}

export const workspaceRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const u = me(c);
  return tx(c, async (q) => c.json(await buildWorkspace(q, u, svc(c).now())));
});
