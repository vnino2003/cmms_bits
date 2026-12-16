import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { AT_WORKSHOP_CUSTODY, TERMINAL_JOB, manilaDate, type JobStatus } from '@bsp/shared';
import { has, isProvider, requirePerm, requireProvider, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { issueReceivingSlip } from '../core/documents';
import { nextNumber } from '../core/numbering';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import { getSettings } from '../core/settings';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { loadJob, type JobRow } from './jobs';
import { HHMM, recordCustodyEvent, unitCustody } from './operations';
import { dayWarnings } from './schedule';

/*
 * docs/25 §7 — pickup and return logistics for client units. A movement is a task, not technical work:
 *  - it never carries readings, a checklist or a result, and its collector gains no right on the service job;
 *  - planned (date, time, collector), what happened at the client (collection / delivery) and what happened at the
 *    workshop (receiving / dispatch) are separate facts with their own actors and times;
 *  - physical custody at the workshop stays in custody_events: receiving a pickup writes the intake on every linked
 *    job (one slip), dispatch and delivery write dispatched_to_client and returned_to_client;
 *  - one open movement per unit (database index), whatever the number of jobs.
 * Nothing here is sent over the hospital connection.
 */

export const DISCREPANCY_KINDS = ['serial_mismatch', 'missing_accessories', 'damage', 'missing_handover_info', 'other'] as const;
const OPEN = ['to_schedule', 'scheduled', 'collected', 'dispatched', 'returning'];
const atWorkshop = (k: string | null) => (AT_WORKSHOP_CUSTODY as readonly string[]).includes(k ?? '');
const ACTIVE_WORK: JobStatus[] = ['in_progress', 'awaiting_review', 'returned_for_correction'];
const DONE: JobStatus[] = ['reviewed', 'closed', 'closed_with_exception', 'cancelled'];
const COLLECTOR_ROLES = ['technician', 'service_manager', 'coordinator', 'ops_manager', 'custody'];

type Mv = {
  id: string; number: string; direction: 'pickup' | 'delivery'; status: string; equipment_id: string; client_org_id: string; site_id: string; request_id: string | null;
  collector_user_id: string | null; planned_date: string | null; planned_time: string | null; handover_at: Date | null; handover_by: string | null; updated_at: Date;
  discrepancy_status: string; discrepancy_owner_user_id: string | null; serial_no?: string | null;
};

const manages = (u: CurrentUser) => has(u, 'custody.manage') || has(u, 'jobs.assign');

async function loadMovement(q: Queryable, u: CurrentUser, id: string, lock = false): Promise<Mv> {
  const p: unknown[] = [id];
  const [m] = await q.query<Mv>(
    `select m.*, to_char(m.planned_date, 'YYYY-MM-DD') as planned_date from unit_movements m where m.id = $1 and ${scopeClause(u, p, 'm.client_org_id', 'm.site_id')}${lock ? ' for update' : ''}`,
    p,
  );
  // Office staff who manage movements, the assigned collector, and staff who read every job may open it.
  if (!m || !(manages(u) || has(u, 'jobs.read_all') || m.collector_user_id === u.id)) throw notFound('Movement');
  return m;
}

/** The job row for a custody write made through a movement (access already checked on the movement). */
async function jobRow(q: Queryable, id: string) {
  const [j] = await q.query<JobRow & { site_id: string }>('select * from service_jobs where id = $1 for update', [id]);
  return j!;
}

async function event(q: Queryable, u: CurrentUser, m: { id: string }, kind: string, from: string | null, to: string | null, note = '', data: Record<string, unknown> = {}) {
  await q.query('insert into unit_movement_events (movement_id, kind, from_status, to_status, actor_user_id, note, data) values ($1,$2,$3,$4,$5,$6,$7)', [m.id, kind, from, to, u.id, note, JSON.stringify(data)]);
}

async function setStatus(q: Queryable, m: Mv, to: string, extra: Record<string, unknown> = {}) {
  const cols = Object.keys(extra);
  const sets = cols.map((k, i) => `${k} = $${i + 3}`).join(', ');
  const r = await q.query(`update unit_movements set status = $2, updated_at = now()${sets ? ', ' + sets : ''} where id = $1 and status = '${m.status}' returning id`, [m.id, to, ...cols.map((k) => extra[k])]);
  // A concurrent change won the race: refuse rather than record the step twice.
  if (!r.length) throw conflict('This task was changed by someone else just now: reload it');
}

async function assertCollector(q: Queryable, userId: string, clientOrgId: string) {
  const [x] = await q.query<{ ok: boolean }>(
    `select exists(select 1 from users u join user_roles r on r.user_id = u.id where u.id = $1 and u.is_active and u.kind = 'provider' and r.role = any($3)
       and (not exists (select 1 from user_client_scope s where s.user_id = u.id) or exists (select 1 from user_client_scope s where s.user_id = u.id and s.client_org_id = $2))) as ok`,
    [userId, clientOrgId, COLLECTOR_ROLES],
  );
  if (!x?.ok) throw invalid('Choose an active staff member who covers this client (technician, Service manager or coordinator)');
}

async function linkedJobs(q: Queryable, movementId: string) {
  return q.query<{ id: string; number: string; status: JobStatus; service_type: string; service_location: string; assignee_user_id: string | null; last_kind: string | null }>(
    `select j.id, j.number, j.status, j.service_type, j.service_location, j.assignee_user_id,
            (select c.kind from custody_events c where c.job_id = j.id order by c.at desc, c.created_at desc limit 1) as last_kind
       from unit_movement_jobs mj join service_jobs j on j.id = mj.job_id where mj.movement_id = $1 order by j.number`,
    [movementId],
  );
}

/** How the physical pull-out was authorized, from the jobs' own records (never typed again). */
async function releaseBasis(q: Queryable, jobIds: string[]) {
  const rows = await q.query<{ number: string; basis: string }>(
    `select j.number, coalesce(
        (select 'pull-out authorized by ' || a.authorized_by_name || ' (' || a.channel || ', ' || a.decision_date::text || ')' from job_arrangement_changes a where a.job_id = j.id and a.to_location = 'provider_workshop' order by a.created_at desc limit 1),
        case j.authorization_basis when 'quotation' then 'workshop service in accepted quotation ' || qt.number || ' Rev ' || qr.rev_no
                                   when 'contract' then 'workshop service under agreement ' || ct.ref_no
                                   else 'client permission to assess at the workshop' end) as basis
       from service_jobs j left join quotation_revisions qr on qr.id = j.quotation_revision_id left join quotations qt on qt.id = qr.quotation_id left join contracts ct on ct.id = j.contract_id
      where j.id = any($1::uuid[]) order by j.number`,
    [jobIds],
  );
  return rows.map((r) => `${r.number}: ${r.basis}`).join('; ');
}

/** Called when a job is created: a workshop job for a unit already with us, or already on its way, joins that episode. */
export async function attachNewJobToUnit(q: Queryable, actorId: string, jobId: string) {
  const [j] = await q.query<{ id: string; equipment_id: string; client_org_id: string; service_location: string; number: string }>('select id, equipment_id, client_org_id, service_location, number from service_jobs where id = $1', [jobId]);
  if (!j || j.service_location !== 'provider_workshop') return;
  const [open] = await q.query<{ id: string }>(`select id from unit_movements where equipment_id = $1 and direction = 'pickup' and status in ('to_schedule','scheduled','collected')`, [j.equipment_id]);
  if (open) {
    await q.query('insert into unit_movement_jobs (movement_id, job_id) values ($1,$2) on conflict do nothing', [open.id, j.id]);
    await q.query(`insert into unit_movement_events (movement_id, kind, actor_user_id, note) values ($1,'job_linked',$2,$3)`, [open.id, actorId, `${j.number} added: same unit, same pickup`]);
    return;
  }
  const [last] = await q.query<{ id: string; kind: string; at: Date; counterparty_name: string; condition: string; accessories: string; movement_id: string | null }>(
    `select c.id, c.kind, c.at, c.counterparty_name, c.condition, c.accessories, c.movement_id from custody_events c where c.equipment_id = $1 order by c.at desc, c.created_at desc limit 1`,
    [j.equipment_id],
  );
  if (last && atWorkshop(last.kind)) {
    // Already at the workshop: linked to the intake that brought it in. No second arrival, no new slip.
    await q.query(
      `insert into custody_events (job_id, client_org_id, equipment_id, kind, at, accessories, condition, counterparty_name, notes, recorded_by, movement_id) values ($1,$2,$3,'received_from_client',$4,$5,$6,$7,$8,$9,$10)`,
      [j.id, j.client_org_id, j.equipment_id, last.at, last.accessories, last.condition, last.counterparty_name, `Already at the workshop (intake of ${last.at.toISOString().slice(0, 10)}); linked, no new hand-over`, actorId, last.movement_id ?? last.id],
    );
    await q.query('update service_jobs set received_at = coalesce(received_at, $2) where id = $1', [j.id, last.at]);
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'custody_linked',$4,true)`, [j.id, j.client_org_id, actorId, 'Unit already at the workshop: linked to its existing intake']);
  }
}

/** Movement summary for a job page and a request page. */
export async function movementsFor(q: Queryable, where: { jobId?: string; requestId?: string; equipmentId?: string }) {
  const p: unknown[] = [];
  const cond: string[] = [];
  if (where.jobId) cond.push(`exists (select 1 from unit_movement_jobs mj where mj.movement_id = m.id and mj.job_id = $${p.push(where.jobId)})`);
  if (where.requestId) cond.push(`(m.request_id = $${p.push(where.requestId)} or exists (select 1 from unit_movement_jobs mj join service_jobs j on j.id = mj.job_id where mj.movement_id = m.id and j.request_id = $${p.length}))`);
  if (where.equipmentId) cond.push(`m.equipment_id = $${p.push(where.equipmentId)}`);
  return q.query(
    `select m.id, m.number, m.direction, m.status, to_char(m.planned_date, 'YYYY-MM-DD') as planned_date, m.planned_time, m.handover_at, m.workshop_at, m.attempts,
            m.discrepancy_status, m.discrepancy_kinds, cu.full_name as collector_name, m.created_at,
            (select json_agg(json_build_object('id', j.id, 'number', j.number, 'status', j.status) order by j.number) from unit_movement_jobs mj join service_jobs j on j.id = mj.job_id where mj.movement_id = m.id) as jobs
       from unit_movements m left join users cu on cu.id = m.collector_user_id where ${cond.join(' or ') || 'false'} order by m.created_at desc`,
    p,
  );
}

function actionsOf(u: CurrentUser, m: Mv, independent: boolean) {
  const a: string[] = [];
  const office = manages(u);
  const mine = m.collector_user_id === u.id;
  if (office && ['to_schedule', 'scheduled'].includes(m.status)) a.push('schedule', 'cancel');
  if (office && m.direction === 'pickup' && ['to_schedule', 'scheduled', 'collected'].includes(m.status)) a.push('link_job');
  if (m.direction === 'pickup') {
    if (m.status === 'scheduled' && mine) a.push('collect');
    if (m.status === 'scheduled' && (mine || office)) a.push('not_collected');
    if (m.status === 'collected' && has(u, 'custody.manage') && !(independent && m.handover_by === u.id)) a.push('receive');
  } else {
    if (m.status === 'scheduled' && has(u, 'custody.manage') && m.collector_user_id) a.push('dispatch');
    if (m.status === 'dispatched' && mine) a.push('deliver');
    if (m.status === 'dispatched' && (mine || has(u, 'custody.manage'))) a.push('not_delivered');
    // docs/27 §5: arrival back at the workshop is confirmed by receiving staff (same-person rule as pickups).
    if (m.status === 'returning' && has(u, 'custody.manage') && !(independent && m.collector_user_id === u.id)) a.push('back_at_workshop');
  }
  if (m.discrepancy_status === 'open' && (m.discrepancy_owner_user_id === u.id || has(u, 'custody.manage'))) a.push('resolve_discrepancy');
  return a;
}

const plan = {
  collector_user_id: uuid.nullable().optional(),
  planned_date: isoDate.nullable().optional(),
  planned_time: HHMM.nullable().optional().or(z.literal('').transform(() => null)),
  location: text(500).default(''),
  contact_name: text(200).default(''),
  contact_phone: text(100).default(''),
  instructions: text(2000).default(''),
};
const atTime = z.string().datetime({ offset: true });

export const movementRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requireProvider(me(c));
    await next();
  })
  /** Office: every movement in scope (filters); others: the tasks assigned to them. */
  .get('/', async (c) => {
    const u = me(c);
    const p: unknown[] = [];
    const where = [scopeClause(u, p, 'm.client_org_id', 'm.site_id')];
    if (c.req.query('mine') || !(manages(u) || has(u, 'jobs.read_all'))) where.push(`m.collector_user_id = $${p.push(u.id)}`);
    if (c.req.query('open')) where.push(`m.status in ('to_schedule','scheduled','collected','dispatched','returning')`);
    const from = c.req.query('from');
    if (from && isoDate.safeParse(from).success) where.push(`m.planned_date >= $${p.push(from)}::date`);
    return tx(c, async (q) => {
      const items = await q.query(
        `select m.id, m.number, m.direction, m.status, to_char(m.planned_date, 'YYYY-MM-DD') as planned_date, m.planned_time, m.location, m.contact_name, m.handover_at, m.workshop_at,
                m.discrepancy_status, m.attempts, m.equipment_id, cu.full_name as collector_name, m.collector_user_id, o.name as client_name, s.name as site_name,
                f.name || ' ' || md.name as unit, e.serial_no, e.asset_tag,
                (select json_agg(json_build_object('id', j.id, 'number', j.number, 'status', j.status, 'service_type', j.service_type) order by j.number) from unit_movement_jobs mj join service_jobs j on j.id = mj.job_id where mj.movement_id = m.id) as jobs
           from unit_movements m join client_orgs o on o.id = m.client_org_id join sites s on s.id = m.site_id join client_equipment e on e.id = m.equipment_id
           join models md on md.id = e.model_id join manufacturers f on f.id = md.manufacturer_id left join users cu on cu.id = m.collector_user_id
          where ${where.join(' and ')}
          order by case m.status when 'collected' then 0 when 'dispatched' then 1 when 'scheduled' then 2 when 'to_schedule' then 3 else 4 end, m.planned_date nulls last, m.created_at desc
          limit 300`,
        p,
      );
      return c.json({ items });
    });
  })
  /** Staff who may be sent to collect or deliver a unit for this client (active, covering the client). */
  .get('/collectors', async (c) => {
    const u = me(c);
    if (!manages(u)) throw forbidden();
    const org = c.req.query('client_org_id') ?? '';
    if (!uuid.safeParse(org).success) throw invalid('client_org_id is required');
    return tx(c, async (q) => {
      const items = await q.query(
        `select distinct u.id, u.full_name, u.position_title from users u join user_roles r on r.user_id = u.id where u.is_active and u.kind = 'provider' and r.role = any($2)
            and (not exists (select 1 from user_client_scope s where s.user_id = u.id) or exists (select 1 from user_client_scope s where s.user_id = u.id and s.client_org_id = $1)) order by u.full_name`,
        [org, COLLECTOR_ROLES],
      );
      return c.json({ items, independent_receiving_required: (await getSettings(q)).pickup_independent_receiving_required });
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'));
      const settings = await getSettings(q);
      const [detail] = await q.query<Record<string, any>>(
        `select m.*, to_char(m.planned_date, 'YYYY-MM-DD') as planned_date, o.name as client_name, s.name as site_name, s.address as site_address, r.number as request_number,
                f.name as manufacturer, md.name as model, e.serial_no, e.asset_tag, cu.full_name as collector_name, hu.full_name as handover_by_name, wu.full_name as workshop_by_name,
                du.full_name as discrepancy_owner_name, ru.full_name as discrepancy_resolved_by_name, cb.full_name as created_by_name
           from unit_movements m join client_orgs o on o.id = m.client_org_id join sites s on s.id = m.site_id left join service_requests r on r.id = m.request_id
           join client_equipment e on e.id = m.equipment_id join models md on md.id = e.model_id join manufacturers f on f.id = md.manufacturer_id
           left join users cu on cu.id = m.collector_user_id left join users hu on hu.id = m.handover_by left join users wu on wu.id = m.workshop_by
           left join users du on du.id = m.discrepancy_owner_user_id left join users ru on ru.id = m.discrepancy_resolved_by join users cb on cb.id = m.created_by
          where m.id = $1`,
        [m.id],
      );
      const jobs = await linkedJobs(q, m.id);
      const events = await q.query(
        `select ev.id, ev.kind, ev.from_status, ev.to_status, ev.at, ev.note, ev.data, au.full_name as actor from unit_movement_events ev join users au on au.id = ev.actor_user_id where ev.movement_id = $1 order by ev.at, ev.id`,
        [m.id],
      );
      const files = await q.query(`select id, original_name, kind, created_at from files where owner_kind = 'unit_movement' and owner_id = $1 and removed_at is null order by created_at`, [m.id]);
      // Slips issued by this task (receiving or return), from its own events.
      const slipIds = events.map((e: any) => e.data?.slip_id).filter(Boolean);
      const slips = slipIds.length ? await q.query('select id, number, file_id from documents where id = any($1::uuid[])', [slipIds]) : [];
      // Technicians who are only the collector see the logistics, not the job's technical content.
      return c.json({ movement: detail, jobs: jobs.map((j) => ({ ...j, open: manages(u) || has(u, 'jobs.read_all') || j.assignee_user_id === u.id })), events, files, slips, actions: actionsOf(u, m, settings.pickup_independent_receiving_required), policy: { independent_receiving_required: settings.pickup_independent_receiving_required } });
    });
  })
  /**
   * Arrange a pickup (unit to the workshop) or a delivery (unit back to the client). One open movement per unit.
   * A repeated submission for the same unit returns the movement already open.
   */
  .post('/', async (c) => {
    const u = me(c);
    if (!manages(u)) throw forbidden();
    const input = await body(
      c,
      z.object({
        direction: z.enum(['pickup', 'delivery']),
        equipment_id: uuid,
        job_ids: z.array(uuid).max(20).default([]),
        confirm_unfinished_job_ids: z.array(uuid).max(20).default([]),
        reason: text(2000).default(''),
        ...plan,
      }),
    );
    return tx(c, async (q) => {
      const now = svc(c).now();
      const cust = await unitCustody(q, input.equipment_id);
      const [open] = await q.query<{ id: string; direction: string; number: string }>(`select id, direction, number from unit_movements where equipment_id = $1 and status = any($2) for update`, [input.equipment_id, OPEN]);
      if (open) {
        if (open.direction === input.direction) return c.json({ id: open.id, number: open.number, existing: true });
        throw conflict(`${open.number} is already open for this unit`);
      }
      let jobs: JobRow[] = [];
      if (input.direction === 'pickup') {
        if (cust.in_custody) throw conflict(`The unit is already at the workshop (since ${cust.last!.at.toISOString().slice(0, 10)}): link the job to that intake instead`);
        if (!input.job_ids.length) throw invalid('Choose the jobs this pickup is for');
        for (const id of input.job_ids) {
          const j = await loadJob(q, u, id, true);
          if (j.equipment_id !== input.equipment_id) throw invalid('Every job must be for this unit');
          if (j.service_location !== 'provider_workshop') throw invalid(`${(j as any).number} is on-site work: record the pull-out arrangement with the client's authorization first`);
          if (TERMINAL_JOB.includes(j.status)) throw conflict(`${(j as any).number} has ended`);
          jobs.push(j);
        }
      } else {
        if (!cust.in_custody) throw conflict('The unit is not at the workshop');
        const held = await q.query<{ id: string; number: string; status: JobStatus }>(
          `select j.id, j.number, j.status from service_jobs j where j.equipment_id = $1
              and (select c.kind from custody_events c where c.job_id = j.id order by c.at desc, c.created_at desc limit 1) in ('received_from_client','returned_to_workshop') for update`,
          [input.equipment_id],
        );
        const busy = held.filter((h) => ACTIVE_WORK.includes(h.status));
        if (busy.length) throw conflict(`Work on ${busy.map((b) => b.number).join(', ')} is in progress or in review: the unit cannot leave yet`);
        const unfinished = held.filter((h) => !DONE.includes(h.status));
        // Another job still needs the unit: returning it must be a deliberate decision, job by job, with a reason.
        if (unfinished.some((h) => !input.confirm_unfinished_job_ids.includes(h.id)) || (unfinished.length && !input.reason.trim()))
          throw invalid(`${unfinished.map((h) => h.number).join(', ')} still ${unfinished.length === 1 ? 'needs' : 'need'} the unit: confirm each one and give the reason it goes back now`);
        for (const h of held) jobs.push(await jobRow(q, h.id));
      }
      const first = jobs[0]!;
      if (input.collector_user_id) await assertCollector(q, input.collector_user_id, first.client_org_id);
      if (input.planned_date && input.planned_date < manilaDate(now)) throw invalid('The date is in the past (dates are Philippine time)');
      const status = input.collector_user_id && input.planned_date ? 'scheduled' : 'to_schedule';
      const number = await nextNumber(q, 'unit_movement', now);
      const basis = input.direction === 'pickup' ? await releaseBasis(q, jobs.map((j) => j.id)) : null;
      const [m] = await q.query<{ id: string }>(
        `insert into unit_movements (number, direction, status, equipment_id, client_org_id, site_id, request_id, collector_user_id, planned_date, planned_time, location, contact_name, contact_phone, instructions, created_by, release_basis)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [number, input.direction, status, input.equipment_id, first.client_org_id, first.site_id, (first as any).request_id ?? null, input.collector_user_id ?? null, input.planned_date ?? null, input.planned_time ?? null, input.location, input.contact_name, input.contact_phone, input.instructions, u.id, basis],
      );
      for (const j of jobs) {
        await q.query('insert into unit_movement_jobs (movement_id, job_id) values ($1,$2)', [m!.id, j.id]);
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note) values ($1,$2,$3,$4,$5)`, [j.id, j.client_org_id, u.id, `${input.direction}_arranged`, `${input.direction === 'pickup' ? 'Pickup' : 'Return delivery'} ${number} arranged`]);
      }
      await event(q, u, m!, 'created', null, status, input.reason || (basis ? `Authorized: ${basis}` : ''), { confirm_unfinished: input.confirm_unfinished_job_ids });
      if (input.collector_user_id) await notify(q, [input.collector_user_id], `${input.direction === 'pickup' ? 'Pickup' : 'Delivery'} ${number} assigned to you${input.planned_date ? ' for ' + input.planned_date : ''}`, `/movements/${m!.id}`, 'unit_movement', m!.id, first.client_org_id);
      await audit(q, u.id, `movement.${input.direction}_arranged`, 'unit_movement', m!.id, first.client_org_id, { ...input }, clientIp(c));
      return c.json({ id: m!.id, number, status }, 201);
    });
  })
  /** Plan or re-plan: collector, date and time, place and contact. A date already agreed changes only with a reason. */
  .post('/:id/schedule', async (c) => {
    const u = me(c);
    if (!manages(u)) throw forbidden();
    const input = await body(c, z.object({ ...plan, collector_user_id: uuid, planned_date: isoDate, reason: text(2000).default('') }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (!['to_schedule', 'scheduled'].includes(m.status)) throw conflict('Only a task not yet under way can be rescheduled');
      if (input.planned_date < manilaDate(svc(c).now())) throw invalid('The date is in the past (dates are Philippine time)');
      await assertCollector(q, input.collector_user_id, m.client_org_id);
      const moved = m.status === 'scheduled' && (m.planned_date !== input.planned_date || (m.planned_time ?? null) !== (input.planned_time ?? null) || m.collector_user_id !== input.collector_user_id);
      if (moved && !input.reason.trim()) throw invalid('Say why the agreed pickup or delivery changes');
      await setStatus(q, m, 'scheduled', {
        collector_user_id: input.collector_user_id, planned_date: input.planned_date, planned_time: input.planned_time ?? null,
        location: input.location, contact_name: input.contact_name, contact_phone: input.contact_phone, instructions: input.instructions,
      });
      await event(q, u, m, m.status === 'scheduled' ? 'rescheduled' : 'scheduled', m.status, 'scheduled', input.reason, { from: { date: m.planned_date, time: m.planned_time, collector: m.collector_user_id }, to: { date: input.planned_date, time: input.planned_time, collector: input.collector_user_id } });
      const who = [...new Set([input.collector_user_id, m.collector_user_id].filter(Boolean) as string[])];
      await notify(q, who, `${m.number}: ${m.direction === 'pickup' ? 'pickup' : 'delivery'} ${moved ? 'changed' : 'planned'} for ${input.planned_date}${input.planned_time ? ' ' + input.planned_time : ''}`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.scheduled', 'unit_movement', m.id, m.client_org_id, input, clientIp(c));
      // docs/27 §4: the same person elsewhere that day is a warning, not a block.
      const { warnings } = await dayWarnings(q, u, [input.collector_user_id], input.planned_date, { site_id: m.site_id, time: input.planned_time ?? null, exclude: m.id });
      return c.json({ ok: true, warnings });
    });
  })
  .post('/:id/cancel', async (c) => {
    const u = me(c);
    if (!manages(u)) throw forbidden();
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.status === 'cancelled') return c.json({ ok: true, existing: true });
      if (!['to_schedule', 'scheduled'].includes(m.status)) throw conflict('The unit is already moving: record what happened instead of cancelling');
      await setStatus(q, m, 'cancelled', { cancel_reason: reason });
      await event(q, u, m, 'cancelled', m.status, 'cancelled', reason);
      if (m.collector_user_id) await notify(q, [m.collector_user_id], `${m.number} cancelled`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.cancelled', 'unit_movement', m.id, m.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** A further workshop job for the same unit joins the pickup already arranged: one trip, one arrival. */
  .post('/:id/jobs', async (c) => {
    const u = me(c);
    if (!manages(u)) throw forbidden();
    const { job_id } = await body(c, z.object({ job_id: uuid }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'pickup' || !['to_schedule', 'scheduled', 'collected'].includes(m.status)) throw conflict('Jobs can be added to an open pickup only');
      const j = await loadJob(q, u, job_id, true);
      if (j.equipment_id !== m.equipment_id) throw invalid('The job is for another unit');
      if (j.service_location !== 'provider_workshop') throw invalid('Record the pull-out arrangement for this job first');
      if (TERMINAL_JOB.includes(j.status)) throw conflict('The job has ended');
      const r = await q.query('insert into unit_movement_jobs (movement_id, job_id) values ($1,$2) on conflict do nothing returning job_id', [m.id, j.id]);
      if (r.length) await event(q, u, m, 'job_linked', null, null, `${(j as any).number} added`);
      return c.json({ ok: true, existing: !r.length });
    });
  })
  /** At the client: the assigned collector records what they actually took. The unit is now in transit, not at the workshop. */
  .post('/:id/collect', async (c) => {
    const u = me(c);
    const input = await body(
      c,
      z.object({
        at: atTime, client_person: reqText(200), serial_seen: text(200).default(''), serial_matches: z.boolean(),
        condition: text(2000).default(''), accessories: text(2000).default(''), evidence_file_id: uuid.nullable().optional(), notes: text(2000).default(''),
      }),
    );
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'pickup') throw invalid('This is a delivery');
      if (m.status === 'collected' && m.handover_by === u.id) return c.json({ ok: true, existing: true });
      if (m.collector_user_id !== u.id) throw forbidden('Only the assigned collector records the collection');
      if (m.status !== 'scheduled') throw conflict(`The pickup is ${m.status.replace(/_/g, ' ')}`);
      const now = svc(c).now();
      const at = new Date(input.at);
      if (at.getTime() > now.getTime() + 5 * 60_000) throw invalid('The time cannot be in the future');
      if (input.evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'unit_movement' and owner_id = $2 and removed_at is null`, [input.evidence_file_id, m.id]);
        if (!f) throw invalid('Attach the signed hand-over to this task first');
      }
      const kinds: string[] = [];
      if (!input.serial_matches) kinds.push('serial_mismatch');
      if (!input.evidence_file_id && !input.client_person.trim()) kinds.push('missing_handover_info');
      await setStatus(q, m, 'collected', {
        handover_at: at, handover_by: u.id, client_person: input.client_person, serial_seen: input.serial_seen || null, handover_condition: input.condition,
        handover_accessories: input.accessories, handover_evidence_file_id: input.evidence_file_id ?? null, handover_notes: input.notes,
        ...(kinds.length ? { discrepancy_kinds: kinds, discrepancy_status: 'open', discrepancy_note: `At collection: ${input.serial_matches ? '' : `serial seen "${input.serial_seen}" differs from the record. `}${input.notes}`.trim() } : {}),
      });
      await event(q, u, m, 'collected', 'scheduled', 'collected', input.notes, { client_person: input.client_person, serial_matches: input.serial_matches });
      await notify(q, await providerUsersWith(q, 'custody.manage', m.client_org_id), `${m.number}: unit collected, on its way to the workshop${kinds.length ? ' (check on arrival: ' + kinds.join(', ').replace(/_/g, ' ') + ')' : ''}`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.collected', 'unit_movement', m.id, m.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** The pickup did not happen (unit in use, contact absent, wrong unit at the site…): back to be re-planned. */
  .post('/:id/not-collected', async (c) => {
    const u = me(c);
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'pickup' || m.status !== 'scheduled') throw conflict('Only a scheduled pickup can be recorded as not collected');
      if (m.collector_user_id !== u.id && !manages(u)) throw forbidden();
      await q.query('update unit_movements set attempts = attempts + 1 where id = $1', [m.id]);
      await setStatus(q, m, 'to_schedule');
      await event(q, u, m, 'not_collected', 'scheduled', 'to_schedule', reason);
      await notify(q, await providerUsersWith(q, 'custody.manage', m.client_org_id), `${m.number}: unit not collected — ${reason}`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.not_collected', 'unit_movement', m.id, m.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * At the workshop: receiving staff check the unit against the collection record and confirm actual receipt. This is the
   * physical intake (custody event on every linked job, one slip), never a technical review. The receiver is always the
   * signed-in person; when they also collected it, the policy decides and the reason is recorded.
   */
  .post('/:id/receive', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const input = await body(
      c,
      z.object({
        at: atTime, location: reqText(200), serial_matches: z.boolean(), condition: text(2000).default(''), accessories: text(2000).default(''),
        discrepancy_kinds: z.array(z.enum(DISCREPANCY_KINDS)).max(5).default([]), discrepancy_note: text(2000).default(''), discrepancy_owner_user_id: uuid.nullable().optional(),
        same_person_reason: text(500).default(''), notes: text(2000).default(''),
      }),
    );
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'pickup') throw invalid('This is a delivery');
      if (m.status === 'received') return c.json({ ok: true, existing: true });
      if (m.status !== 'collected') throw conflict('Record the collection first: the unit must be in transit before it is received');
      const settings = await getSettings(q);
      if (m.handover_by === u.id) {
        if (settings.pickup_independent_receiving_required) throw forbidden('Company policy: the person who collected the unit cannot also receive it. Ask another receiving staff member.');
        if (!input.same_person_reason.trim()) throw invalid('You collected this unit yourself: say why no one else can receive it');
      }
      const now = svc(c).now();
      const at = new Date(input.at);
      if (at.getTime() > now.getTime() + 5 * 60_000) throw invalid('The time cannot be in the future');
      if (m.handover_at && at.getTime() < new Date(m.handover_at).getTime()) throw invalid('The unit cannot arrive before it was collected');
      const kinds = new Set<string>([...((m as any).discrepancy_kinds ?? []), ...input.discrepancy_kinds]);
      if (!input.serial_matches) kinds.add('serial_mismatch');
      if (input.discrepancy_kinds.length && !input.discrepancy_note.trim()) throw invalid('Describe the discrepancy');
      if (input.discrepancy_owner_user_id) {
        const [ok] = await q.query(`select 1 from users where id = $1 and is_active and kind = 'provider'`, [input.discrepancy_owner_user_id]);
        if (!ok) throw invalid('Choose an active staff member to follow the discrepancy up');
      }
      const jobs = (await linkedJobs(q, m.id)).filter((j) => !TERMINAL_JOB.includes(j.status) && j.service_location === 'provider_workshop');
      if (!jobs.length) throw conflict('Every linked job has ended: nothing to receive the unit for. Arrange a return with the client instead.');
      const cust = await unitCustody(q, m.equipment_id);
      if (cust.in_custody) throw conflict(`The unit is already recorded at the workshop (job ${cust.last!.number})`);
      const movementId = randomUUID();
      const [mv] = await q.query<{ client_person: string; collector: string }>(`select m.client_person, cu.full_name as collector from unit_movements m left join users cu on cu.id = m.handover_by where m.id = $1`, [m.id]);
      const disc = kinds.size ? ` Discrepancy: ${[...kinds].join(', ').replace(/_/g, ' ')}${input.discrepancy_note ? ' — ' + input.discrepancy_note : ''}.` : '';
      let slip: { id: string; number: string } | null = null;
      for (const lj of jobs) {
        const j = await jobRow(q, lj.id);
        const r = await recordCustodyEvent(
          q,
          { uploadDir: svc(c).config.uploadDir, now, ip: clientIp(c) },
          u,
          j as any,
          { kind: 'received_from_client', at: at.toISOString(), counterparty_name: mv!.client_person, condition: input.condition, accessories: input.accessories, notes: `Pickup ${m.number}: collected by ${mv!.collector} on ${new Date(m.handover_at!).toISOString().slice(0, 16).replace('T', ' ')} UTC; received at ${input.location}.${disc} ${input.notes}`.trim(), evidence_file_id: null },
          { movementId, slip },
        );
        slip = slip ?? r.slip;
      }
      const open = kinds.size > 0;
      await setStatus(q, m, 'received', {
        workshop_at: at, workshop_by: u.id, workshop_location: input.location, workshop_condition: input.condition, workshop_accessories: input.accessories, workshop_notes: input.notes,
        same_person_reason: m.handover_by === u.id ? input.same_person_reason : null, custody_movement_id: movementId,
        discrepancy_kinds: [...kinds], discrepancy_status: open ? 'open' : 'none',
        discrepancy_note: open ? [((m as any).discrepancy_note ?? ''), input.discrepancy_note ? `On arrival: ${input.discrepancy_note}` : ''].filter(Boolean).join(' · ') : null,
        discrepancy_owner_user_id: open ? (input.discrepancy_owner_user_id ?? u.id) : null,
      });
      await event(q, u, m, 'received', 'collected', 'received', input.notes, { discrepancy: [...kinds], same_person: m.handover_by === u.id, slip: slip?.number ?? null, slip_id: slip?.id ?? null });
      const techs = [...new Set(jobs.map((j) => j.assignee_user_id).filter(Boolean) as string[])];
      await notify(q, techs, `Unit arrived at the workshop (${jobs.map((j) => j.number).join(', ')})${open ? ' — with a discrepancy' : ''}`, `/jobs/${jobs[0]!.id}`, 'job', jobs[0]!.id, m.client_org_id);
      if (open && (input.discrepancy_owner_user_id ?? u.id) !== u.id) await notify(q, [input.discrepancy_owner_user_id!], `${m.number}: receiving discrepancy to follow up`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.received', 'unit_movement', m.id, m.client_org_id, { ...input, slip: slip?.number ?? null }, clientIp(c));
      return c.json({ ok: true, slip });
    });
  })
  .post('/:id/resolve-discrepancy', async (c) => {
    const u = me(c);
    const { resolution } = await body(c, z.object({ resolution: reqText(2000) }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.discrepancy_status !== 'open') throw conflict('No open discrepancy');
      if (m.discrepancy_owner_user_id !== u.id && !has(u, 'custody.manage')) throw forbidden();
      await q.query(`update unit_movements set discrepancy_status = 'resolved', discrepancy_resolution = $2, discrepancy_resolved_by = $3, discrepancy_resolved_at = now(), updated_at = now() where id = $1`, [m.id, resolution, u.id]);
      await event(q, u, m, 'discrepancy_resolved', null, null, resolution);
      await audit(q, u.id, 'movement.discrepancy_resolved', 'unit_movement', m.id, m.client_org_id, { resolution }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Delivery: the unit leaves the workshop with the collector (still the provider's responsibility until handed over). */
  .post('/:id/dispatch', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const input = await body(c, z.object({ at: atTime, condition: text(2000).default(''), accessories: text(2000).default(''), notes: text(2000).default('') }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'delivery') throw invalid('This is a pickup');
      if (m.status === 'dispatched') return c.json({ ok: true, existing: true });
      if (m.status !== 'scheduled' || !m.collector_user_id) throw conflict('Schedule the delivery with a collector first');
      const held = (await linkedJobs(q, m.id)).filter((j) => atWorkshop(j.last_kind));
      const busy = held.filter((h) => ACTIVE_WORK.includes(h.status));
      if (busy.length) throw conflict(`Work on ${busy.map((b) => b.number).join(', ')} restarted: the unit cannot leave`);
      const [col] = await q.query<{ full_name: string }>('select full_name from users where id = $1', [m.collector_user_id]);
      const movementId = randomUUID();
      for (const h of held) {
        const j = await jobRow(q, h.id);
        await recordCustodyEvent(q, { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) }, u, j as any, { kind: 'dispatched_to_client', at: input.at, counterparty_name: col!.full_name, condition: input.condition, accessories: input.accessories, notes: `Delivery ${m.number}. ${input.notes}`.trim(), evidence_file_id: null }, { movementId });
      }
      await setStatus(q, m, 'dispatched', { workshop_at: new Date(input.at), workshop_by: u.id, workshop_condition: input.condition, workshop_accessories: input.accessories, workshop_notes: input.notes, custody_movement_id: movementId });
      await event(q, u, m, 'dispatched', 'scheduled', 'dispatched', input.notes);
      await notify(q, [m.collector_user_id], `${m.number}: unit handed to you for delivery`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.dispatched', 'unit_movement', m.id, m.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** At the client: the collector hands the unit over. One return slip; the client-signed hand-over attached here acknowledges the unit. */
  .post('/:id/deliver', async (c) => {
    const u = me(c);
    const input = await body(c, z.object({ at: atTime, client_person: reqText(200), condition: text(2000).default(''), evidence_file_id: uuid.nullable().optional(), notes: text(2000).default('') }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction !== 'delivery') throw invalid('This is a pickup');
      if (m.status === 'delivered' && m.handover_by === u.id) return c.json({ ok: true, existing: true });
      if (m.collector_user_id !== u.id) throw forbidden('Only the assigned collector records the delivery');
      if (m.status !== 'dispatched') throw conflict('The unit has not left the workshop');
      if (input.evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'unit_movement' and owner_id = $2 and removed_at is null`, [input.evidence_file_id, m.id]);
        if (!f) throw invalid('Attach the signed hand-over to this task first');
      }
      const held = (await linkedJobs(q, m.id)).filter((j) => j.last_kind === 'dispatched_to_client');
      const movementId = randomUUID();
      let slip: { id: string; number: string } | null = null;
      for (const h of held) {
        const j = await jobRow(q, h.id);
        const r = await recordCustodyEvent(q, { uploadDir: svc(c).config.uploadDir, now: svc(c).now(), ip: clientIp(c) }, u, j as any, { kind: 'returned_to_client', at: input.at, counterparty_name: input.client_person, condition: input.condition, accessories: '', notes: `Delivery ${m.number}. ${input.notes}`.trim(), evidence_file_id: null }, { movementId, slip });
        slip = slip ?? r.slip;
      }
      await setStatus(q, m, 'delivered', { handover_at: new Date(input.at), handover_by: u.id, client_person: input.client_person, handover_condition: input.condition, handover_evidence_file_id: input.evidence_file_id ?? null, handover_notes: input.notes });
      await event(q, u, m, 'delivered', 'dispatched', 'delivered', input.notes, { client_person: input.client_person, slip: slip?.number ?? null, slip_id: slip?.id ?? null });
      if (held[0]) await notify(q, await clientUsersWith(q, m.client_org_id, 'receiver', m.site_id), `Unit returned (${held.map((h) => h.number).join(', ')}): nothing to confirm unless something is wrong (raise a concern from the job)`, `/jobs/${held[0].id}`, 'job', held[0].id, m.client_org_id);
      await notify(q, await providerUsersWith(q, 'custody.manage', m.client_org_id), `${m.number}: unit delivered to ${input.client_person}`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      await audit(q, u.id, 'movement.delivered', 'unit_movement', m.id, m.client_org_id, input, clientIp(c));
      return c.json({ ok: true, slip });
    });
  })
  /**
   * docs/27 §5: the delivery attempt failed. That alone proves only that the client did not receive the unit: it is
   * still with the collector (custody stays "left the workshop", the provider's responsibility) and on its way back.
   * Arrival at the workshop is a separate fact, confirmed by receiving staff (back-at-workshop). Receiving staff who
   * already have the unit in hand may record both in one step (`back_at_workshop`).
   */
  .post('/:id/not-delivered', async (c) => {
    const u = me(c);
    const input = await body(c, z.object({ reason: reqText(2000), at: atTime, back_at_workshop: z.object({ at: atTime, condition: text(2000).default(''), accessories: text(2000).default(''), notes: text(2000).default('') }).optional() }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction === 'delivery' && m.status === 'returning') return c.json({ ok: true, existing: true, status: 'returning' });
      if (m.direction !== 'delivery' || m.status !== 'dispatched') throw conflict('Only a delivery on its way to the client can be recorded as not delivered');
      if (m.collector_user_id !== u.id && !has(u, 'custody.manage')) throw forbidden();
      const at = new Date(input.at);
      if (at.getTime() > svc(c).now().getTime() + 5 * 60_000) throw invalid('The time cannot be in the future');
      await q.query('update unit_movements set attempts = attempts + 1 where id = $1', [m.id]);
      await setStatus(q, m, 'returning');
      await event(q, u, m, 'not_delivered', 'dispatched', 'returning', input.reason, { attempt_at: input.at });
      await audit(q, u.id, 'movement.not_delivered', 'unit_movement', m.id, m.client_org_id, { reason: input.reason, at: input.at }, clientIp(c));
      if (input.back_at_workshop) {
        await backAtWorkshop(q, c, u, { ...m, status: 'returning' }, input.back_at_workshop);
        return c.json({ ok: true, status: 'to_schedule' });
      }
      await notify(q, (await providerUsersWith(q, 'custody.manage', m.client_org_id)).filter((x) => x !== u.id), `${m.number}: not delivered, unit on its way back to the workshop`, `/movements/${m.id}`, 'unit_movement', m.id, m.client_org_id);
      return c.json({ ok: true, status: 'returning' });
    });
  })
  /** Receiving staff confirm the unit of a failed delivery is physically back at the workshop; the return is arranged again. */
  .post('/:id/back-at-workshop', async (c) => {
    const u = me(c);
    requirePerm(u, 'custody.manage');
    const input = await body(c, z.object({ at: atTime, condition: text(2000).default(''), accessories: text(2000).default(''), notes: text(2000).default('') }));
    return tx(c, async (q) => {
      const m = await loadMovement(q, u, param(c, 'id'), true);
      if (m.direction === 'delivery' && m.status === 'to_schedule' && (await q.query(`select 1 from unit_movement_events where movement_id = $1 and kind = 'back_at_workshop' and actor_user_id = $2 and at > now() - interval '10 minutes'`, [m.id, u.id])).length)
        return c.json({ ok: true, existing: true });
      if (m.direction !== 'delivery' || m.status !== 'returning') throw conflict('Only a delivery that was not completed can come back to the workshop');
      await backAtWorkshop(q, c, u, m, input);
      return c.json({ ok: true });
    });
  });

async function backAtWorkshop(q: Queryable, c: any, u: CurrentUser, m: Mv, input: { at: string; condition: string; accessories: string; notes: string }) {
  const s = await getSettings(q);
  if (s.pickup_independent_receiving_required && m.collector_user_id === u.id) throw forbidden('Policy: another receiving staff member confirms the unit is back');
  const at = new Date(input.at);
  if (at.getTime() > svc(c).now().getTime() + 5 * 60_000) throw invalid('The time cannot be in the future');
  const [attempt] = await q.query<{ created_at: Date }>(`select at as created_at from unit_movement_events where movement_id = $1 and kind = 'not_delivered' order by at desc limit 1`, [m.id]);
  const [mv] = await q.query<{ workshop_at: Date | null }>('select workshop_at from unit_movements where id = $1', [m.id]);
  if (mv?.workshop_at && at < new Date(mv.workshop_at)) throw invalid('The unit cannot be back before it left the workshop');
  const held = (await linkedJobs(q, m.id)).filter((j) => j.last_kind === 'dispatched_to_client');
  const custodyId = randomUUID();
  for (const h of held) {
    const [j] = await q.query<{ client_org_id: string; equipment_id: string }>('select client_org_id, equipment_id from service_jobs where id = $1', [h.id]);
    // Not a hand-over from the client and not a new intake: no slip, its own kind (AT_WORKSHOP_CUSTODY).
    await q.query(
      `insert into custody_events (job_id, client_org_id, equipment_id, kind, at, accessories, condition, counterparty_name, notes, recorded_by, movement_id) values ($1,$2,$3,'returned_to_workshop',$4,$5,$6,$7,$8,$9,$10)`,
      [h.id, j!.client_org_id, j!.equipment_id, at, input.accessories, input.condition, 'Provider (delivery not completed)', `Back at the workshop: delivery ${m.number} was not completed. ${input.notes}`.trim(), u.id, custodyId],
    );
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'custody_returned_to_workshop',$4,false)`, [h.id, j!.client_org_id, u.id, `Back at the workshop after delivery ${m.number} was not completed`]);
  }
  await setStatus(q, m, 'to_schedule', { workshop_at: null, workshop_by: null, custody_movement_id: null });
  await event(q, u, m, 'back_at_workshop', 'returning', 'to_schedule', input.notes, { at: input.at, condition: input.condition, accessories: input.accessories, attempt_recorded_at: attempt?.created_at ?? null });
  await audit(q, u.id, 'movement.back_at_workshop', 'unit_movement', m.id, m.client_org_id, input, clientIp(c));
}

/** Movements a request shows (by the request or by its jobs). */
export async function requestMovements(q: Queryable, requestId: string) {
  return movementsFor(q, { requestId });
}

export function canSeeMovements(u: CurrentUser) {
  return isProvider(u) && (manages(u) || has(u, 'jobs.read_all'));
}
