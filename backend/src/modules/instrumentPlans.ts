import { Hono } from 'hono';
import { z } from 'zod';
import { checkCertificateOn, manilaDate } from '@bsp/shared';
import { has } from '../core/access';
import { audit } from '../core/audit';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { loadJob } from './jobs';

/*
 * docs/26 §4 — planned versus actual reference instruments.
 *  - plan (service_jobs.planned_instrument_ids): tentative, the office's intention; no claim on the instrument;
 *  - reservation (instrument_reservations): the instrument is held for this job on a date; a second confirmed reservation
 *    of the same instrument on the same date for another visit is refused unless the overlap is deliberate (reason);
 *  - actual use: only what the technician confirms on the submitted result (result_reference_uses), with the reason when
 *    it differs from the plan. A plan or a reservation never appears as use.
 * Availability is what the records show for that date (technical status, certificate valid on the date, other confirmed
 * reservations): never a promise that the instrument is physically free.
 */

const ACTIVE = ['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction'];

/** What the records say about one instrument on a date, for one job. */
export async function instrumentOnDate(q: Queryable, instrumentId: string, date: string, jobId: string) {
  const [i] = await q.query<{ id: string; tag: string; description: string; status: string; status_reason: string | null }>('select id, tag, description, status, status_reason from reference_instruments where id = $1', [instrumentId]);
  if (!i) return null;
  const [cert] = await q.query<{ id: string; cert_no: string; calibration_date: string; valid_until_stated: string | null; provider_due_date: string | null; status: 'active' | 'superseded' | 'invalidated' }>(
    `select id, cert_no, calibration_date::text, valid_until_stated::text, provider_due_date::text, status from instrument_certificates where instrument_id = $1 and calibration_date <= $2 and status <> 'invalidated' order by calibration_date desc limit 1`,
    [instrumentId, date],
  );
  const check = cert ? checkCertificateOn(cert, date) : { ok: false, reason: 'no_certificate', due: null };
  const problems: string[] = [];
  if (i.status !== 'in_service') problems.push(`Instrument ${i.status.replace(/_/g, ' ')}${i.status_reason ? ': ' + i.status_reason : ''}`);
  if (!check.ok) problems.push(cert ? `Certificate ${cert.cert_no} not valid on ${date}` : `No certificate valid on ${date}`);
  const others = await q.query<{ job_id: string; number: string; visit_id: string | null }>(
    `select j.id as job_id, j.number, j.visit_id from instrument_reservations r join service_jobs j on j.id = r.job_id
      where r.instrument_id = $1 and r.status = 'confirmed' and r.reserved_for = $2 and r.job_id <> $3 and j.status = any($4)`,
    [instrumentId, date, jobId, ACTIVE],
  );
  const [mine] = await q.query<{ visit_id: string | null }>('select visit_id from service_jobs where id = $1', [jobId]);
  // Jobs on the same visit share the instrument on that day: not a clash.
  const clashes = others.filter((o) => !(o.visit_id && o.visit_id === mine?.visit_id));
  return { ...i, certificate: cert ? { id: cert.id, cert_no: cert.cert_no, ok: check.ok } : null, usable: problems.length === 0, problems, clashes: clashes.map((c) => ({ job_id: c.job_id, number: c.number })) };
}

/** The job page's planned instruments: plan, reservation, and what the records show for the planned date. */
export async function plannedInstruments(q: Queryable, job: { id: string; planned_instrument_ids: string[] | null; visit_id: string | null }, today: Date) {
  const ids = job.planned_instrument_ids ?? [];
  if (!ids.length) return [];
  const [v] = job.visit_id ? await q.query<{ planned_date: string }>(`select to_char(planned_date, 'YYYY-MM-DD') as planned_date from visits where id = $1`, [job.visit_id]) : [];
  const date = v?.planned_date ?? manilaDate(today);
  const out = [];
  for (const id of ids) {
    const info = await instrumentOnDate(q, id, date, job.id);
    if (!info) continue;
    const [r] = await q.query<{ id: string; reserved_for: string; override_reason: string | null; created_by_name: string }>(
      `select r.id, to_char(r.reserved_for, 'YYYY-MM-DD') as reserved_for, r.override_reason, u.full_name as created_by_name from instrument_reservations r join users u on u.id = r.created_by where r.job_id = $1 and r.instrument_id = $2 and r.status = 'confirmed'`,
      [job.id, id],
    );
    out.push({ ...info, checked_for: date, date_is_visit: Boolean(v), reservation: r ? { ...r, stale: Boolean(v) && r.reserved_for !== v!.planned_date } : null });
  }
  return out.sort((a, b) => a.tag.localeCompare(b.tag));
}

export const instrumentPlanRoutes = new Hono<AppEnv>()
  /** Hold a planned instrument for the job's date. Refused when the records show it unusable; a clash needs a reason. */
  .post('/:id/instrument-reservations', async (c) => {
    const u = me(c);
    if (!has(u, 'jobs.assign') && !has(u, 'instruments.manage')) throw forbidden('Instruments are reserved by the office');
    const id = param(c, 'id');
    const input = await body(c, z.object({ instrument_id: uuid, reserved_for: isoDate.optional(), override_reason: text(500).default('') }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id, true);
      if (!ACTIVE.includes(j.status)) throw conflict('The job is past the work stage');
      const [v] = (j as any).visit_id ? await q.query<{ planned_date: string }>(`select to_char(planned_date, 'YYYY-MM-DD') as planned_date from visits where id = $1`, [(j as any).visit_id]) : [];
      const date = input.reserved_for ?? v?.planned_date;
      if (!date) throw invalid('Agree the visit date first, or give the date to reserve it for');
      if (date < manilaDate(svc(c).now())) throw invalid('The date is in the past (dates are Philippine time)');
      const info = await instrumentOnDate(q, input.instrument_id, date, id);
      if (!info) throw notFound('Instrument');
      if (!info.usable) throw conflict(`${info.tag} cannot be reserved for ${date}: ${info.problems.join('; ')}`);
      if (info.clashes.length && !input.override_reason.trim()) throw conflict(`${info.tag} is already reserved on ${date} for ${info.clashes.map((x) => x.number).join(', ')}. Choose another instrument, or give the reason both can use it that day.`);
      const [have] = await q.query<{ id: string }>(`select id from instrument_reservations where job_id = $1 and instrument_id = $2 and status = 'confirmed' for update`, [id, input.instrument_id]);
      if (have) await q.query(`update instrument_reservations set status = 'released', released_by = $2, released_at = now(), release_reason = 'Re-confirmed for another date' where id = $1`, [have.id, u.id]);
      const [r] = await q.query<{ id: string }>(
        `insert into instrument_reservations (instrument_id, job_id, reserved_for, override_reason, created_by) values ($1,$2,$3,$4,$5) returning id`,
        [input.instrument_id, id, date, input.override_reason || null, u.id],
      );
      // A reservation is for a planned instrument: add it to the plan when it was not there.
      await q.query('update service_jobs set planned_instrument_ids = array(select distinct unnest(planned_instrument_ids || $2::uuid)) where id = $1', [id, input.instrument_id]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note) values ($1,$2,$3,'instrument_reserved',$4)`, [id, j.client_org_id, u.id, `${info.tag} reserved for ${date}${input.override_reason ? ' (overlap: ' + input.override_reason + ')' : ''}`]);
      await audit(q, u.id, 'job.instrument_reserved', 'job', id, j.client_org_id, { ...input, reserved_for: date, clashes: info.clashes.map((x) => x.number) }, clientIp(c));
      return c.json({ id: r!.id, reserved_for: date }, 201);
    });
  })
  .post('/:id/instrument-reservations/:rid/release', async (c) => {
    const u = me(c);
    if (!has(u, 'jobs.assign') && !has(u, 'instruments.manage')) throw forbidden();
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const j = await loadJob(q, u, id);
      const r = await q.query<{ instrument_id: string }>(
        `update instrument_reservations set status = 'released', released_by = $3, released_at = now(), release_reason = $4 where id = $1 and job_id = $2 and status = 'confirmed' returning instrument_id`,
        [param(c, 'rid'), id, u.id, reason],
      );
      if (!r.length) return c.json({ ok: true, existing: true });
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note) values ($1,$2,$3,'instrument_released',$4)`, [id, j.client_org_id, u.id, `Instrument reservation released: ${reason}`]);
      await audit(q, u.id, 'job.instrument_released', 'job', id, j.client_org_id, { reservation_id: param(c, 'rid'), reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/** Releases the reservations of instruments taken off the plan. */
export async function releaseUnplanned(q: Queryable, jobId: string, keep: string[], actor: string) {
  await q.query(
    `update instrument_reservations set status = 'released', released_by = $3, released_at = now(), release_reason = 'Removed from the plan' where job_id = $1 and status = 'confirmed' and not (instrument_id = any($2::uuid[]))`,
    [jobId, keep, actor],
  );
}
