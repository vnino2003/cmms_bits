import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { CUSTODY_KINDS, JOB_PAST_HANDOVER, REASSIGNMENT_REASONS, SERVICE_LOCATIONS, TERMINAL_JOB, jobTransition, jobWorkStarted, manilaDate, type JobAction, type JobStatus } from '@bsp/shared';
import { assertInScope, has, isProvider, requirePerm, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { issueReceivingSlip } from '../core/documents';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { loadJob, type JobRow } from './jobs';
import { movementsFor } from './movements';

/*
 * docs/25 — operations around a job that are not the technician's result:
 *  - reassignment requests (technician or office asks; the Service manager decides) and handovers of started work;
 *  - scheduling from the job (one visit model shared with the Visits page);
 *  - equipment intake and return per physical unit (custody events per job, grouped by a movement id);
 *  - on-site ⇄ workshop arrangement changes with the client's authorization.
 * Nothing here touches the hospital-integration contract: no event is sent for any of these.
 */

export const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const ACTIVE_WORK: JobStatus[] = ['in_progress', 'awaiting_review', 'returned_for_correction'];

/** An active technician or Service manager covering the client (the rule the assign route always used). */
export async function assertAssignable(q: Queryable, userId: string, clientOrgId: string) {
  const [t] = await q.query<{ ok: boolean }>(
    `select exists(select 1 from users u join user_roles r on r.user_id = u.id where u.id = $1 and u.is_active and u.kind = 'provider' and r.role in ('technician', 'service_manager')
       and (not exists (select 1 from user_client_scope s where s.user_id = u.id) or exists (select 1 from user_client_scope s where s.user_id = u.id and s.client_org_id = $2))) as ok`,
    [userId, clientOrgId],
  );
  if (!t?.ok) throw invalid('Choose an active technician or Service manager who covers this client');
}

async function jobEvent(q: Queryable, u: CurrentUser, j: { id: string; client_org_id: string }, kind: string, note: string | null, data: Record<string, unknown> = {}, clientVisible = false) {
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,$4,$5,$6,$7)`, [j.id, j.client_org_id, u.id, kind, note, clientVisible, JSON.stringify(data)]);
}

async function moveJob(q: Queryable, u: CurrentUser, j: JobRow, action: JobAction, note: string | null, extra: Record<string, unknown> = {}) {
  const to = jobTransition(action, j.status);
  if (!to || to === 'previous') throw conflict(`Cannot ${action.replace(/_/g, ' ')} a job that is ${j.status.replace(/_/g, ' ')}`);
  await q.query('update service_jobs set status = $2, version = version + 1, updated_at = now() where id = $1', [j.id, to]);
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, from_status, to_status, note, client_visible, data) values ($1,$2,$3,$4,$5,$6,$7,true,$8)`, [
    j.id, j.client_org_id, u.id, action, j.status, to, note, JSON.stringify(extra),
  ]);
}

/** Resolves an open reassignment request when the technician is changed (assign or handover). */
export async function resolveOpenRequest(q: Queryable, u: CurrentUser, j: { id: string; number: string; client_org_id: string }, note: string, handoverId: string | null) {
  const rows = await q.query<{ id: string; requested_by: string }>(
    `update job_reassignment_requests set status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, handover_id = $4 where job_id = $1 and status = 'open' returning id, requested_by`,
    [j.id, u.id, note, handoverId],
  );
  for (const r of rows) await notify(q, [r.requested_by], `Reassignment of ${j.number} approved`, `/jobs/${j.id}`, 'job', j.id, j.client_org_id);
  return rows[0]?.id ?? null;
}

/* ------------------------------------------------------------------ custody (one event per job, grouped per movement) */

export const custodyInput = z.object({
  kind: z.enum(CUSTODY_KINDS),
  at: z.string().datetime({ offset: true }),
  accessories: text(2000).default(''),
  condition: text(2000).default(''),
  counterparty_name: reqText(200),
  notes: text(2000).default(''),
  evidence_file_id: uuid.nullable().optional(),
});
export type CustodyInput = z.infer<typeof custodyInput>;

/** Where the unit physically is, across all of its jobs: the latest custody event of any job. */
export async function unitCustody(q: Queryable, equipmentId: string) {
  const [last] = await q.query<{ kind: string; at: Date; job_id: string; number: string; movement_id: string | null; counterparty_name: string }>(
    `select c.kind, c.at, c.job_id, j.number, c.movement_id, c.counterparty_name from custody_events c join service_jobs j on j.id = c.job_id
      where c.equipment_id = $1 order by c.at desc, c.created_at desc limit 1`,
    [equipmentId],
  );
  const inCustody = Boolean(last && last.kind !== 'returned_to_client');
  return { in_custody: inCustody, last: last ?? null };
}

/**
 * Records one custody event for one job (the per-job rule kept from the start) and, unless a slip of the same movement
 * is given, issues its slip. A return creates the job's own unit_return receipt set, referring to the movement's slip.
 */
export async function recordCustodyEvent(
  q: Queryable,
  c: { uploadDir: string; now: Date; ip: string | undefined },
  u: CurrentUser,
  j: JobRow & { site_id: string },
  input: CustodyInput,
  opts: { movementId?: string | null; slip?: { id: string; number: string } | null; skipSlip?: boolean } = {},
) {
  if (j.service_location !== 'provider_workshop') throw invalid('Custody is recorded only for units pulled out to the provider workshop');
  const at = new Date(input.at);
  if (at.getTime() > c.now.getTime() + 5 * 60_000) throw invalid('The time cannot be in the future');
  const prev = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [j.id]);
  const last = prev[0]?.kind ?? null;
  if (input.kind === 'received_from_client' && last && last !== 'returned_to_client') throw conflict('The unit is already in provider custody');
  // 'returned_to_workshop' (docs/27 §5) is at the workshop exactly like an intake.
  const here = last === 'received_from_client' || last === 'returned_to_workshop';
  if (input.kind !== 'received_from_client' && !here && last !== 'dispatched_to_client') throw conflict('The unit is not in provider custody');
  if (input.kind === 'returned_to_client' && last !== 'dispatched_to_client' && !here) throw conflict('Record the dispatch first');
  const [ev] = await q.query<{ id: string }>(
    `insert into custody_events (job_id, client_org_id, equipment_id, kind, at, accessories, condition, counterparty_name, notes, recorded_by, movement_id, evidence_file_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [j.id, j.client_org_id, j.equipment_id, input.kind, at, input.accessories, input.condition, input.counterparty_name, input.notes, u.id, opts.movementId ?? null, input.evidence_file_id ?? null],
  );
  if (input.kind === 'received_from_client') await q.query('update service_jobs set received_at = coalesce(received_at, $2) where id = $1', [j.id, at]);
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,$4,$5,true)`, [j.id, j.client_org_id, u.id, `custody_${input.kind}`, `${input.kind.replace(/_/g, ' ')} — ${input.counterparty_name}`]);
  let slip: { id: string; number: string } | null = opts.slip ?? null;
  if (slip) {
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'slip_issued',$4,true,$5)`, [j.id, j.client_org_id, u.id, `Custody slip ${slip.number} (same hand-over)`, JSON.stringify({ document_id: slip.id })]);
  } else if (input.kind !== 'dispatched_to_client' && !opts.skipSlip) {
    const d = await issueReceivingSlip(q, c.uploadDir, u, ev!.id, j.client_org_id, j.site_id, j.id, c.now);
    slip = { id: d.id, number: d.number };
  }
  if (input.kind === 'returned_to_client' && slip) {
    // R2: the return gets its OWN unit_return set per job (membership: the return slip). Document sets are untouched.
    await q.query(`insert into receipts (job_id, client_org_id, document_ids, set_kind, custody_event_id) values ($1,$2,$3,'unit_return',$4)`, [j.id, j.client_org_id, [slip.id], ev!.id]);
  }
  await audit(q, u.id, 'job.custody', 'job', j.id, j.client_org_id, { ...input, movement_id: opts.movementId ?? null }, c.ip);
  return { event_id: ev!.id, slip };
}

/** Direct intake (client brings the unit) and direct return (client collects it) are refused while a pickup or delivery is open. */
async function refuseIfMoving(q: Queryable, equipmentId: string) {
  const [m] = await q.query<{ number: string; direction: string; status: string }>(`select number, direction, status from unit_movements where equipment_id = $1 and status in ('to_schedule','scheduled','collected','dispatched','returning')`, [equipmentId]);
  if (m) throw conflict(`${m.direction === 'pickup' ? 'Pickup' : 'Delivery'} ${m.number} is open (${m.status.replace(/_/g, ' ')}): record the movement there, or cancel it first if the client brings or collects the unit themselves`);
}

/* ------------------------------------------------------------------ job detail additions */

export async function operationsInfo(q: Queryable, u: CurrentUser, j: Record<string, any>) {
  if (!isProvider(u)) return {};
  const reassignment_requests = await q.query(
    `select r.id, r.origin, r.reason_kind, r.reason, r.status, r.created_at, r.decided_at, r.decision_note, r.handover_id, r.requested_by,
            ru.full_name as requested_by_name, au.full_name as assignee_name, du.full_name as decided_by_name
       from job_reassignment_requests r join users ru on ru.id = r.requested_by left join users au on au.id = r.assignee_user_id left join users du on du.id = r.decided_by
      where r.job_id = $1 order by r.created_at desc`,
    [j.id],
  );
  const handovers = await q.query(
    `select h.id, h.from_user_id, h.to_user_id, h.job_status, h.reason, h.remaining_work, h.outgoing_draft_saved_at, h.result_versions, h.created_at,
            fu.full_name as from_name, tu.full_name as to_name, bu.full_name as handed_over_by_name
       from job_handovers h left join users fu on fu.id = h.from_user_id join users tu on tu.id = h.to_user_id join users bu on bu.id = h.handed_over_by
      where h.job_id = $1 order by h.created_at desc`,
    [j.id],
  );
  const visit = j.visit_id
    ? (
        await q.query(
          `select v.id, v.number, v.planned_date, v.planned_time, v.original_planned_date, v.status, v.location, v.notes,
                  (select json_agg(json_build_object('id', x.id, 'number', x.number, 'status', x.status, 'service_type', x.service_type, 'serial_no', e.serial_no, 'model', m.name, 'assignee_name', au.full_name) order by x.number)
                     from service_jobs x join client_equipment e on e.id = x.equipment_id join models m on m.id = e.model_id left join users au on au.id = x.assignee_user_id where x.visit_id = v.id) as jobs
             from visits v where v.id = $1`,
          [j.visit_id],
        )
      )[0]
    : null;
  const arrangement_changes = await q.query(
    `select a.id, a.from_location, a.to_location, a.authorized_by_name, a.channel, a.decision_date, a.reason, a.created_at, ru.full_name as recorded_by_name
       from job_arrangement_changes a join users ru on ru.id = a.recorded_by where a.job_id = $1 order by a.created_at`,
    [j.id],
  );
  const unit = await unitCustody(q, j.equipment_id);
  const unit_jobs = await q.query(
    `select x.id, x.number, x.status, x.service_type, x.service_location from service_jobs x where x.equipment_id = $1 and x.id <> $2 and x.status not in ('closed','closed_with_exception','cancelled') order by x.number`,
    [j.equipment_id, j.id],
  );
  const movements = await movementsFor(q, { jobId: j.id });
  const [open_movement] = await q.query(
    `select m.id, m.number, m.direction, m.status from unit_movements m where m.equipment_id = $1 and m.status in ('to_schedule','scheduled','collected','dispatched','returning')`,
    [j.equipment_id],
  );
  return { reassignment_requests, handovers, visit, arrangement_changes, movements, open_movement: open_movement ?? null, unit_custody: { ...unit, other_open_jobs: unit_jobs } };
}

/* ------------------------------------------------------------------ routes under /jobs */

export const jobOperationRoutes = new Hono<AppEnv>()
  /** The assigned technician or the office asks for another technician. Nothing changes until the Service manager decides. */
  .post('/:id/reassignment-requests', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ reason_kind: z.enum(REASSIGNMENT_REASONS), reason: reqText(2000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const isAssignee = j.assignee_user_id === u.id && has(u, 'jobs.work');
      if (!isAssignee && !has(u, 'jobs.assign')) throw forbidden('Only the assigned technician or the office can ask for a reassignment');
      if (JOB_PAST_HANDOVER.includes(j.status)) throw conflict('The result is submitted or the job has ended: corrections follow the review and amendment controls, not reassignment');
      const [open] = await q.query<{ id: string; requested_by: string }>(`select id, requested_by from job_reassignment_requests where job_id = $1 and status = 'open'`, [id]);
      if (open) {
        if (open.requested_by === u.id) return c.json({ id: open.id, status: 'open', existing: true });
        throw conflict('A reassignment request is already open for this job');
      }
      const [r] = await q.query<{ id: string }>(
        `insert into job_reassignment_requests (job_id, client_org_id, origin, requested_by, assignee_user_id, reason_kind, reason) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [id, j.client_org_id, isAssignee ? 'technician' : 'office', u.id, j.assignee_user_id, input.reason_kind, input.reason],
      );
      await jobEvent(q, u, j, 'reassignment_requested', input.reason, { request_id: r!.id, reason_kind: input.reason_kind });
      const managers = (await providerUsersWith(q, 'jobs.handover', j.client_org_id)).filter((x) => x !== u.id);
      await notify(q, managers, `Reassignment requested for ${j.number}`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.reassignment_requested', 'job', id, j.client_org_id, { request_id: r!.id, ...input }, clientIp(c));
      return c.json({ id: r!.id, status: 'open' }, 201);
    });
  })
  .post('/:id/reassignment-requests/:rid/decline', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.handover');
    const id = param(c, 'id');
    const rid = param(c, 'rid');
    const { note } = await body(c, z.object({ note: reqText(2000) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const [r] = await q.query<{ status: string; requested_by: string; assignee_user_id: string | null }>('select * from job_reassignment_requests where id = $1 and job_id = $2 for update', [rid, id]);
      if (!r) throw notFound('Reassignment request');
      if (r.status !== 'open') throw conflict(`This request is already ${r.status}`);
      await q.query(`update job_reassignment_requests set status = 'declined', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1`, [rid, u.id, note]);
      await jobEvent(q, u, j, 'reassignment_declined', note, { request_id: rid });
      await notify(q, [r.requested_by, ...(r.assignee_user_id ? [r.assignee_user_id] : [])], `Reassignment of ${j.number} declined`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.reassignment_declined', 'job', id, j.client_org_id, { request_id: rid, note }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/reassignment-requests/:rid/withdraw', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const rid = param(c, 'rid');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      const [r] = await q.query<{ status: string; requested_by: string }>('select * from job_reassignment_requests where id = $1 and job_id = $2 for update', [rid, id]);
      if (!r) throw notFound('Reassignment request');
      if (r.requested_by !== u.id) throw forbidden('Only the person who asked can withdraw the request');
      if (r.status !== 'open') throw conflict(`This request is already ${r.status}`);
      await q.query(`update job_reassignment_requests set status = 'withdrawn', decided_at = now() where id = $1`, [rid]);
      await jobEvent(q, u, j, 'reassignment_withdrawn', null, { request_id: rid });
      await audit(q, u.id, 'job.reassignment_withdrawn', 'job', id, j.client_org_id, { request_id: rid }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Handover of started work (Service manager). The outgoing technician's submitted results, files, history and draft
   * stay theirs; the incoming technician becomes the assignee and may read the outgoing draft.
   */
  .post('/:id/handover', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.handover');
    const id = param(c, 'id');
    const input = await body(c, z.object({ to_user_id: uuid, reason: reqText(2000), remaining_work: text(4000).default(''), expected_assignee_user_id: uuid.nullable().optional() }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (JOB_PAST_HANDOVER.includes(j.status)) throw conflict('The result is submitted or the job has ended: corrections follow the review and amendment controls, not reassignment');
      if (!jobWorkStarted(j.status, j.status_before_hold)) throw conflict('The work has not started: assign or reassign the job normally');
      if (j.assignee_user_id === input.to_user_id) {
        // A retry of the same handover: answer with the handover already recorded.
        const [h] = await q.query<{ id: string }>('select id from job_handovers where job_id = $1 and to_user_id = $2 order by created_at desc limit 1', [id, input.to_user_id]);
        if (h) return c.json({ id: h.id, existing: true });
        throw invalid('This person is already the assigned technician');
      }
      if (input.expected_assignee_user_id !== undefined && input.expected_assignee_user_id !== j.assignee_user_id) throw conflict('The assignment changed meanwhile: reload the job');
      await assertAssignable(q, input.to_user_id, j.client_org_id);
      const [draft] = j.assignee_user_id ? await q.query<{ saved_at: Date }>('select saved_at from work_result_drafts where job_id = $1 and user_id = $2', [id, j.assignee_user_id]) : [];
      const [{ n }] = (await q.query<{ n: number }>('select count(*)::int as n from work_results where job_id = $1', [id])) as [{ n: number }];
      const [h] = await q.query<{ id: string }>(
        `insert into job_handovers (job_id, client_org_id, from_user_id, to_user_id, job_status, reason, remaining_work, outgoing_draft_saved_at, result_versions, handed_over_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [id, j.client_org_id, j.assignee_user_id, input.to_user_id, j.status, input.reason, input.remaining_work, draft?.saved_at ?? null, n, u.id],
      );
      await q.query('update service_jobs set assignee_user_id = $2, needs_reassignment = false, version = version + 1, updated_at = now() where id = $1', [id, input.to_user_id]);
      const reqId = await resolveOpenRequest(q, u, j, input.reason, h!.id);
      if (reqId) await q.query('update job_handovers set reassignment_request_id = $2 where id = $1', [h!.id, reqId]);
      await jobEvent(q, u, j, 'handed_over', input.reason, { handover_id: h!.id, from: j.assignee_user_id, to: input.to_user_id, remaining_work: input.remaining_work });
      await notify(q, [input.to_user_id], `Job ${j.number} handed over to you: read the handover first`, `/jobs/${id}`, 'job', id, j.client_org_id);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} handed over to another technician (your entries are kept)`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.handed_over', 'job', id, j.client_org_id, { handover_id: h!.id, from: j.assignee_user_id, to: input.to_user_id, reason: input.reason, remaining_work: input.remaining_work }, clientIp(c));
      return c.json({ id: h!.id }, 201);
    });
  })
  /** The outgoing technician's draft, read only: for the incoming technician, the outgoing one and the office. */
  .get('/:id/handovers/:hid/draft', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const hid = param(c, 'hid');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      const [h] = await q.query<{ from_user_id: string | null; to_user_id: string }>('select from_user_id, to_user_id from job_handovers where id = $1 and job_id = $2', [hid, id]);
      if (!h) throw notFound('Handover');
      const allowed = has(u, 'jobs.read_all') || u.id === h.from_user_id || (u.id === h.to_user_id && j.assignee_user_id === u.id);
      if (!allowed) throw forbidden();
      const [d] = h.from_user_id ? await q.query<{ payload: unknown; saved_at: Date }>('select payload, saved_at from work_result_drafts where job_id = $1 and user_id = $2', [id, h.from_user_id]) : [];
      return c.json({ draft: d ?? null, read_only: true });
    });
  })
  /** Everything needed to schedule this job without leaving it (the visit model of the Visits page). */
  .get('/:id/schedule-context', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      const today = manilaDate(svc(c).now());
      const [info] = await q.query<Record<string, any>>(
        `select o.name as client_name, s.name as site_name, s.address as site_address, r.preferred_schedule, r.number as request_number, au.full_name as assignee_name
           from service_jobs j join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join service_requests r on r.id = j.request_id left join users au on au.id = j.assignee_user_id where j.id = $1`,
        [id],
      );
      const open_visits = await q.query(
        `select v.id, v.number, v.planned_date, v.planned_time, v.location, (select count(*)::int from service_jobs x where x.visit_id = v.id) as job_count,
                (select string_agg(x.number, ', ' order by x.number) from service_jobs x where x.visit_id = v.id) as job_numbers
           from visits v where v.client_org_id = $1 and v.site_id = $2 and v.status = 'planned' and v.planned_date >= $3 and ($4::uuid is null or v.id <> $4) order by v.planned_date limit 20`,
        [j.client_org_id, j.site_id, today, j.visit_id],
      );
      const unscheduled = await q.query(
        `select x.id, x.number, x.service_type, x.service_location, e.serial_no, m.name as model, au.full_name as assignee_name
           from service_jobs x join client_equipment e on e.id = x.equipment_id join models m on m.id = e.model_id left join users au on au.id = x.assignee_user_id
          where x.client_org_id = $1 and x.site_id = $2 and x.status = 'ready_to_schedule' and x.visit_id is null and x.id <> $3 order by x.number limit 30`,
        [j.client_org_id, j.site_id, id],
      );
      // The assigned person's other planned visits (to see a clash). This is not an availability calendar.
      const assignee_visits = j.assignee_user_id
        ? await q.query(
            `select distinct v.id, v.number, v.planned_date, v.planned_time, s.name as site_name, o.name as client_name
               from visits v join service_jobs x on x.visit_id = v.id join sites s on s.id = v.site_id join client_orgs o on o.id = v.client_org_id
              where x.assignee_user_id = $1 and v.status = 'planned' and v.planned_date >= $2 and ($3::uuid is null or v.id <> $3) order by v.planned_date limit 30`,
            [j.assignee_user_id, today, j.visit_id],
          )
        : [];
      return c.json({ today, job: { id, number: (j as any).number, status: j.status, visit_id: j.visit_id, service_location: j.service_location, started: jobWorkStarted(j.status, j.status_before_hold) }, ...info, open_visits, unscheduled, assignee_visits });
    });
  })
  /** On site ⇄ workshop, recorded with the client's authorization (pull-out). */
  .post('/:id/arrangement-change', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({ to_location: z.enum(SERVICE_LOCATIONS), authority_id: uuid.nullable().default(null), channel: z.enum(['email', 'phone', 'in_person', 'letter', 'portal']), decision_date: isoDate, reason: reqText(2000), evidence_file_id: uuid.nullable().default(null) }),
    );
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (JOB_PAST_HANDOVER.includes(j.status)) throw conflict('The arrangement cannot change after the result is submitted');
      if (j.service_location === input.to_location) throw invalid('The job already has this arrangement');
      if (input.decision_date > manilaDate(svc(c).now())) throw invalid('The decision date cannot be in the future');
      let name = '';
      if (input.to_location === 'provider_workshop') {
        if (!input.authority_id) throw invalid('Pulling the unit out needs the client approver who authorized it');
        const [a] = await q.query<{ full_name: string }>(
          `select u.full_name from client_authorities a join users u on u.id = a.user_id where a.id = $1 and a.client_org_id = $2 and a.kind in ('approver','admin') and a.revoked_at is null
             and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4)`,
          [input.authority_id, j.client_org_id, input.decision_date, j.site_id],
        );
        if (!a) throw invalid('The chosen person is not a designated client approver for this site on that date');
        name = a.full_name;
      } else {
        const cust = await unitCustody(q, j.equipment_id);
        if (cust.in_custody) throw conflict('The unit is in provider custody: record its return before the work goes back on site');
        if (input.authority_id) {
          const [a] = await q.query<{ full_name: string }>('select u.full_name from client_authorities a join users u on u.id = a.user_id where a.id = $1 and a.client_org_id = $2', [input.authority_id, j.client_org_id]);
          name = a?.full_name ?? '';
        }
      }
      if (input.evidence_file_id) {
        const [f] = await q.query('select 1 from files where id = $1 and owner_kind = $2 and owner_id = $3 and removed_at is null', [input.evidence_file_id, 'job', id]);
        if (!f) throw invalid('The evidence must be a file of this job');
      }
      await q.query(
        `insert into job_arrangement_changes (job_id, client_org_id, from_location, to_location, authority_id, authorized_by_name, channel, decision_date, reason, evidence_file_id, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, j.client_org_id, j.service_location, input.to_location, input.authority_id, name || 'Recorded by the office', input.channel, input.decision_date, input.reason, input.evidence_file_id, u.id],
      );
      await q.query('update service_jobs set service_location = $2, version = version + 1, updated_at = now() where id = $1', [id, input.to_location]);
      await jobEvent(q, u, j, 'arrangement_changed', input.reason, { from: j.service_location, to: input.to_location, authorized_by: name }, true);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number}: ${input.to_location === 'provider_workshop' ? 'the unit is to be pulled out to the workshop' : 'the work is back on site'}`, `/jobs/${id}`, 'job', id, j.client_org_id);
      await audit(q, u.id, 'job.arrangement_changed', 'job', id, j.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  });

/* ------------------------------------------------------------------ routes under /visits (scheduling from the job) */

export const visitJobRoutes = new Hono<AppEnv>()
  /** Adds a job that is not started to a planned visit of the same client site. */
  .post('/:id/jobs', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const { job_id } = await body(c, z.object({ job_id: uuid }));
    return tx(c, async (q) => {
      const [v] = await q.query<{ id: string; number: string; client_org_id: string; site_id: string; status: string; planned_date: string; planned_time: string | null }>('select * from visits where id = $1 for update', [id]);
      assertInScope(u, v, 'Visit');
      if (v!.status !== 'planned') throw conflict('Jobs can be added only to a planned visit');
      const j = await loadJob(q, u, job_id, true);
      if (j.visit_id === id) return c.json({ ok: true, existing: true });
      if (j.client_org_id !== v!.client_org_id || j.site_id !== v!.site_id) throw invalid('All jobs in a visit must belong to the same client site');
      if (j.visit_id) {
        const [other] = await q.query<{ number: string; status: string }>('select number, status from visits where id = $1', [j.visit_id]);
        if (other?.status === 'planned') throw conflict(`This job is already in visit ${other.number}: take it out of that visit first`);
      }
      if (jobWorkStarted(j.status, j.status_before_hold)) throw conflict('The work has started: the job keeps its visit');
      const date = typeof v!.planned_date === 'string' ? v!.planned_date : manilaDate(v!.planned_date as unknown as Date);
      await moveJob(q, u, j, 'schedule', `Added to visit ${v!.number} for ${date}${v!.planned_time ? ' ' + v!.planned_time : ''}`, { visit_id: id });
      await q.query('update service_jobs set visit_id = $2 where id = $1', [job_id, id]);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} scheduled: visit ${v!.number} on ${date}`, `/jobs/${job_id}`, 'job', job_id, j.client_org_id);
      await audit(q, u.id, 'visit.job_added', 'visit', id, v!.client_org_id, { job_id }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Takes a job out of its visit before the work starts; the job is ready to schedule again. */
  .post('/:id/jobs/:jobId/remove', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.assign');
    const id = param(c, 'id');
    const jobId = param(c, 'jobId');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const [v] = await q.query<{ id: string; number: string; client_org_id: string; status: string }>('select * from visits where id = $1 for update', [id]);
      assertInScope(u, v, 'Visit');
      const j = await loadJob(q, u, jobId, true);
      if (j.visit_id !== id) throw conflict('This job is not in this visit');
      if (j.status !== 'scheduled') throw conflict(j.status === 'on_hold' ? 'Resume the job first, or keep it in the visit while on hold' : 'The work has started or ended: the job keeps its visit');
      await moveJob(q, u, j, 'unschedule', `Taken out of visit ${v!.number}: ${reason}`, { visit_id: id });
      await q.query('update service_jobs set visit_id = null where id = $1', [jobId]);
      const [{ left }] = (await q.query<{ left: number }>('select count(*)::int as left from service_jobs where visit_id = $1', [id])) as [{ left: number }];
      if (!left) await q.query(`update visits set status = 'cancelled' where id = $1`, [id]);
      if (j.assignee_user_id) await notify(q, [j.assignee_user_id], `Job ${j.number} taken out of visit ${v!.number}`, `/jobs/${jobId}`, 'job', jobId, j.client_org_id);
      await audit(q, u.id, 'visit.job_removed', 'visit', id, v!.client_org_id, { job_id: jobId, reason, visit_cancelled: !left }, clientIp(c));
      return c.json({ ok: true, visit_cancelled: !left });
    });
  });

/* ------------------------------------------------------------------ equipment intake and return, per unit */

type UnitJob = { id: string; number: string; status: JobStatus; service_type: string; service_location: string; equipment_id: string; site_id: string; client_org_id: string; last_kind: string | null; last_at: Date | null; movement_id: string | null; request_id: string; request_number: string };

export const custodyRoutes = new Hono<AppEnv>()
  /**
   * Units with workshop work, grouped by the physical unit: expected (workshop agreed, not received), with us,
   * ready to return (every job in custody has its result reviewed or has ended), returned (last 30 days).
   */
  .get('/units', async (c) => {
    const u = me(c);
    if (!has(u, 'custody.manage') && !has(u, 'jobs.read_all')) throw forbidden();
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const rows = await q.query<UnitJob & Record<string, any>>(
        `select j.id, j.number, j.status, j.service_type, j.service_location, j.equipment_id, j.site_id, j.client_org_id, j.request_id, r.number as request_number,
                lc.kind as last_kind, lc.at as last_at, lc.movement_id, lc.counterparty_name, lc.condition, lc.accessories,
                e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer, o.name as client_name, s.name as site_name, v.planned_date
           from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
           join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join service_requests r on r.id = j.request_id left join visits v on v.id = j.visit_id
           left join lateral (select c.kind, c.at, c.movement_id, c.counterparty_name, c.condition, c.accessories from custody_events c where c.job_id = j.id order by c.at desc, c.created_at desc limit 1) lc on true
          where ${scopeClause(u, params, 'j.client_org_id', 'j.site_id')}
            and (j.service_location = 'provider_workshop' or lc.kind is not null)
            and (j.status not in ('closed','closed_with_exception','cancelled') or (lc.kind is not null and lc.kind <> 'returned_to_client') or lc.at > now() - interval '30 days')
          order by j.number`,
        params,
      );
      const units = new Map<string, any>();
      for (const r of rows) {
        const x = units.get(r.equipment_id) ?? { equipment_id: r.equipment_id, client_org_id: r.client_org_id, serial_no: r.serial_no, asset_tag: r.asset_tag, model: r.model, manufacturer: r.manufacturer, client_name: r.client_name, site_id: r.site_id, site_name: r.site_name, jobs: [] as any[] };
        x.jobs.push({ id: r.id, number: r.number, status: r.status, service_type: r.service_type, service_location: r.service_location, last_kind: r.last_kind, last_at: r.last_at, request_id: r.request_id, request_number: r.request_number, planned_date: r.planned_date });
        units.set(r.equipment_id, x);
      }
      const out = [];
      for (const x of units.values()) {
        const cust = await unitCustody(q, x.equipment_id);
        const held = x.jobs.filter((jj: any) => jj.last_kind && jj.last_kind !== 'returned_to_client');
        const openWorkshop = x.jobs.filter((jj: any) => jj.service_location === 'provider_workshop' && !TERMINAL_JOB.includes(jj.status) && (!jj.last_kind || jj.last_kind === 'returned_to_client'));
        let state: string;
        // docs/25 §7: the open pickup or delivery for the unit (one at most). Collected or dispatched = on the road.
        const [mv] = await q.query<Record<string, any>>(
          `select m.id, m.number, m.direction, m.status, to_char(m.planned_date, 'YYYY-MM-DD') as planned_date, m.planned_time, m.handover_at, m.discrepancy_status, cu.full_name as collector_name
             from unit_movements m left join users cu on cu.id = m.collector_user_id where m.equipment_id = $1 and m.status in ('to_schedule','scheduled','collected','dispatched','returning')`,
          [x.equipment_id],
        );
        x.movement = mv ?? null;
        // Physical state comes from the unit's latest movement, never from a job's arrangement alone.
        if (mv && ['collected', 'dispatched', 'returning'].includes(mv.status)) state = 'in_transit';
        else if (cust.in_custody) state = held.every((jj: any) => ['reviewed', 'closed', 'closed_with_exception', 'cancelled'].includes(jj.status)) ? 'ready_to_return' : 'in_custody';
        else if (openWorkshop.some((jj: any) => !jj.last_kind)) state = 'expected';
        else state = 'returned';
        out.push({ ...x, state, last: cust.last, expected_jobs: cust.in_custody ? openWorkshop.filter((jj: any) => !jj.last_kind) : [] });
      }
      const state = c.req.query('state');
      return c.json({ items: state ? out.filter((x) => x.state === state) : out });
    });
  })
  /** The unit is physically received: one hand-over, one slip, an event on each chosen job. */
  .post('/units/:equipmentId/intake', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const equipmentId = param(c, 'equipmentId');
    const input = await body(c, custodyInput.omit({ kind: true }).extend({ job_ids: z.array(uuid).min(1).max(20) }));
    return tx(c, async (q) => {
      const cust = await unitCustody(q, equipmentId);
      if (cust.in_custody) throw conflict(`The unit is already in provider custody (since ${cust.last!.at.toISOString().slice(0, 10)}, job ${cust.last!.number}): link the other job to that intake instead`);
      await refuseIfMoving(q, equipmentId);
      const jobs = [];
      for (const jid of input.job_ids) {
        const j = await loadJob(q, u, jid, true);
        if (j.equipment_id !== equipmentId) throw invalid('Every job must be for this unit');
        if (TERMINAL_JOB.includes(j.status)) throw conflict(`Job ${(j as any).number} has ended`);
        jobs.push(j);
      }
      const movementId = randomUUID();
      let slip: { id: string; number: string } | null = null;
      for (const j of jobs) {
        const r = await recordCustodyEvent(q, { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) }, u, j as any, { ...input, kind: 'received_from_client' }, { movementId, slip });
        slip = slip ?? r.slip;
      }
      return c.json({ ok: true, movement_id: movementId, slip }, 201);
    });
  })
  /** A further job for a unit already with us: linked to the intake that brought it in (no second arrival). */
  .post('/units/:equipmentId/link', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const equipmentId = param(c, 'equipmentId');
    const { job_id } = await body(c, z.object({ job_id: uuid }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, job_id, true);
      if (j.equipment_id !== equipmentId) throw invalid('The job is not for this unit');
      if (j.service_location !== 'provider_workshop') throw invalid('Record the pull-out arrangement for this job first');
      const cust = await unitCustody(q, equipmentId);
      if (!cust.in_custody) throw conflict('The unit is not in provider custody: record the intake');
      const [have] = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [job_id]);
      if (have && have.kind !== 'returned_to_client') return c.json({ ok: true, existing: true });
      const [src] = await q.query<{ at: Date; counterparty_name: string; condition: string; accessories: string; movement_id: string | null; id: string }>(
        `select id, at, counterparty_name, condition, accessories, movement_id from custody_events where equipment_id = $1 and kind = 'received_from_client' order by at desc, created_at desc limit 1`,
        [equipmentId],
      );
      // custody_events are append-only: an older intake without a movement id is referred to by its own event id.
      const movementId = src!.movement_id ?? src!.id;
      await recordCustodyEvent(
        q,
        { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) },
        u,
        j as any,
        { kind: 'received_from_client', at: new Date(src!.at).toISOString(), counterparty_name: src!.counterparty_name, condition: src!.condition, accessories: src!.accessories, notes: `Already in provider custody (intake of ${new Date(src!.at).toISOString().slice(0, 10)}); no new hand-over` },
        { movementId, skipSlip: true },
      );
      return c.json({ ok: true, movement_id: movementId }, 201);
    });
  })
  /** The unit physically goes back: one hand-over for every job holding it. Work in progress or in review blocks it. */
  .post('/units/:equipmentId/return', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const equipmentId = param(c, 'equipmentId');
    const input = await body(c, custodyInput.omit({ kind: true }).extend({ confirm_unfinished_job_ids: z.array(uuid).max(20).default([]) }));
    return tx(c, async (q) => {
      await refuseIfMoving(q, equipmentId);
      const held = await q.query<{ id: string; number: string; status: JobStatus; last_kind: string }>(
        `select j.id, j.number, j.status, (select c.kind from custody_events c where c.job_id = j.id order by c.at desc, c.created_at desc limit 1) as last_kind
           from service_jobs j where j.equipment_id = $1 for update`,
        [equipmentId],
      );
      const inCustody = held.filter((h) => h.last_kind && h.last_kind !== 'returned_to_client');
      if (!inCustody.length) throw conflict('The unit is not in provider custody');
      const busy = inCustody.filter((h) => ACTIVE_WORK.includes(h.status));
      if (busy.length) throw conflict(`Work on ${busy.map((b) => b.number).join(', ')} is in progress or in review: finish it, or record a hold and agree the return with the client first`);
      const notStarted = inCustody.filter((h) => !['reviewed', 'closed', 'closed_with_exception', 'cancelled'].includes(h.status));
      if (notStarted.length && (!input.notes.trim() || notStarted.some((b) => !input.confirm_unfinished_job_ids.includes(b.id))))
        throw invalid(`${notStarted.map((b) => b.number).join(', ')} still ${notStarted.length === 1 ? 'needs' : 'need'} the unit: confirm each one and say in the notes why it goes back now`);
      if (input.evidence_file_id) {
        const [f] = await q.query('select 1 from files where id = $1 and owner_kind = $2 and owner_id = any($3::uuid[]) and removed_at is null', [input.evidence_file_id, 'job', inCustody.map((h) => h.id)]);
        if (!f) throw invalid('The evidence must be a file of one of these jobs');
      }
      const movementId = randomUUID();
      let slip: { id: string; number: string } | null = null;
      let first: JobRow | null = null;
      const { confirm_unfinished_job_ids: _c, ...ev } = input;
      for (const h of inCustody) {
        const j = await loadJob(q, u, h.id, true);
        first = first ?? j;
        const r = await recordCustodyEvent(q, { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) }, u, j as any, { ...ev, kind: 'returned_to_client' }, { movementId, slip });
        slip = slip ?? r.slip;
      }
      if (first) await notify(q, await clientUsersWith(q, first.client_org_id, 'receiver', first.site_id), `Unit returned (${inCustody.map((h) => h.number).join(', ')}): nothing to confirm unless something is wrong (raise a concern from the job)`, `/jobs/${first.id}`, 'job', first.id, first.client_org_id);
      return c.json({ ok: true, movement_id: movementId, slip, jobs: inCustody.map((h) => h.number) }, 201);
    });
  });
