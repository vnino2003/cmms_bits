import { Hono } from 'hono';
import { z } from 'zod';
import { checkCertificateOn, certificateEffectiveDue, manilaDate, QUANTITY_KEYS, unitsOf } from '@bsp/shared';
import { has, ownJobsSql, requirePerm, requireProvider, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { notify, providerUsersWith } from '../core/notify';
import { createAssetForInstrument } from '../core/assets';
import { forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv } from '../http/context';
import { body, isoDate, param, reqText, text } from '../http/validate';

/** One recorded capability: a quantity, the unit its range is stated in, and the range (either end may be open). */
const num = z.union([z.number(), z.null()]).default(null);
export const capability = z
  .object({ quantity: z.enum(QUANTITY_KEYS as [string, ...string[]]), unit: text(30), range_min: num, range_max: num })
  .superRefine((c, ctx) => {
    if (c.quantity !== 'other' && !unitsOf(c.quantity).includes(c.unit)) ctx.addIssue({ code: 'custom', message: `${c.unit || '(no unit)'} is not a unit of ${c.quantity.replace(/_/g, ' ')}` });
    if (c.range_min !== null && c.range_max !== null && c.range_min > c.range_max) ctx.addIssue({ code: 'custom', message: 'The range minimum is above the maximum' });
  });
/** null = coverage not recorded (kept for older certificates); [] would claim it covers nothing. */
export const coverage = z.array(z.enum(QUANTITY_KEYS as [string, ...string[]])).max(30).nullable().default(null);

/**
 * Provider-owned reference/test instruments and their calibration certificates. Client users never
 * reach these routes; client documents only carry the traceability summary frozen at job time.
 */
export const instrumentRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requireProvider(me(c));
    await next();
  })
  .get('/', async (c) => {
    const date = c.req.query('date') || manilaDate(svc(c).now());
    return tx(c, async (q) => {
      const items = await q.query<Record<string, unknown> & { id: string }>(
        `select i.*,
                (select row_to_json(x) from (select ic.id, ic.cert_no, ic.issuer, ic.calibration_date, ic.valid_until_stated, ic.provider_due_date, ic.status, ic.file_id, ic.scope_text, ic.covered_quantities
                   from instrument_certificates ic where ic.instrument_id = i.id and ic.status = 'active' order by ic.calibration_date desc limit 1) x) as current_certificate
           from reference_instruments i order by i.tag`,
      );
      for (const i of items) {
        const cert = i.current_certificate as Parameters<typeof checkCertificateOn>[0] | null;
        i.validity_on_date = cert ? checkCertificateOn(cert, date) : { ok: false, reason: 'no_certificate', due: null };
      }
      return c.json({ items, date });
    });
  })
  /** For the job workspace: instruments with the certificate that was valid ON the service date. */
  .get('/selectable', async (c) => {
    const date = c.req.query('service_date');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw invalid('service_date is required');
    return tx(c, async (q) => {
      const certs = await q.query<{ id: string; instrument_id: string; tag: string; description: string; manufacturer: string; model: string; serial_no: string; instrument_status: string; cert_no: string; issuer: string; calibration_date: string; valid_until_stated: string | null; provider_due_date: string | null; status: 'active' | 'superseded' | 'invalidated'; scope_text: string; file_id: string | null }>(
        `select ic.*, i.tag, i.description, i.manufacturer, i.model, i.serial_no, i.status as instrument_status, i.capabilities, i.capabilities_note
           from instrument_certificates ic join reference_instruments i on i.id = ic.instrument_id
          where ic.calibration_date <= $1 order by i.tag, ic.calibration_date desc`,
        [date],
      );
      const byInstrument = new Map<string, unknown>();
      for (const ct of certs) {
        if (byInstrument.has(ct.instrument_id)) continue;
        const check = checkCertificateOn(ct, date);
        const usable = check.ok && ['in_service'].includes(ct.instrument_status);
        byInstrument.set(ct.instrument_id, { ...ct, certificate_id: ct.id, check, usable, effective_due: certificateEffectiveDue(ct) });
      }
      return c.json({ items: [...byInstrument.values()], service_date: date });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'instruments.manage');
    const input = await body(c, z.object({ tag: reqText(50), description: reqText(200), manufacturer: text(100).default(''), model: text(100).default(''), serial_no: text(100).default('') }));
    return tx(c, async (q) => {
      const [row] = await q.query<{ id: string }>('insert into reference_instruments (tag, description, manufacturer, model, serial_no) values ($1,$2,$3,$4,$5) returning id', [
        input.tag,
        input.description,
        input.manufacturer,
        input.model,
        input.serial_no,
      ]);
      await audit(q, u.id, 'instrument.created', 'instrument', row!.id, null, input, clientIp(c));
      // docs/26: one asset identity: the instrument gets its company asset record at once (location, custodian).
      const assetId = await createAssetForInstrument(q, u, row!.id, svc(c).now());
      return c.json({ id: row!.id, asset_id: assetId }, 201);
    });
  })
  .get('/:id', async (c) => {
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const u = me(c);
      const [inst] = await q.query('select * from reference_instruments where id = $1', [id]);
      if (!inst) throw notFound('Instrument');
      // docs/26: the same analyzer as a company asset (location, custodian, temporary holder) — one identity.
      const [asset] = await q.query(
        `select i.id, i.asset_tag, i.location_id, l.name as location_name, i.location as location_text, i.custodian_user_id, cu.full_name as custodian_name, cu.is_active as custodian_active,
                i.holder_user_id, hu.full_name as holder_name, i.holder_since, i.holder_job_id, hj.number as holder_job_number, i.holder_note
           from inventory_items i left join company_locations l on l.id = i.location_id left join users cu on cu.id = i.custodian_user_id
           left join users hu on hu.id = i.holder_user_id left join service_jobs hj on hj.id = i.holder_job_id where i.instrument_id = $1`,
        [id],
      );
      const assetMoves = asset
        ? await q.query(
            `select e.id, e.kind, e.reason, e.at, a.full_name as actor_name, l.name as location_name, e.location, cu.full_name as custodian_name, hu.full_name as holder_name, j.number as job_number
               from inventory_status_events e join users a on a.id = e.actor_user_id left join company_locations l on l.id = e.location_id left join users cu on cu.id = e.custodian_user_id
               left join users hu on hu.id = e.holder_user_id left join service_jobs j on j.id = e.job_id where e.item_id = $1 order by e.at desc limit 50`,
            [(asset as any).id],
          )
        : [];
      // Planned and reserved work (a plan or a reservation is not use).
      const pp: unknown[] = [id];
      const planned = await q.query(
        `select j.id, j.number, j.status, j.service_type, o.name as client_name, to_char(v.planned_date, 'YYYY-MM-DD') as visit_date,
                (select json_build_object('id', r.id, 'reserved_for', to_char(r.reserved_for, 'YYYY-MM-DD'), 'override_reason', r.override_reason) from instrument_reservations r where r.job_id = j.id and r.instrument_id = $1 and r.status = 'confirmed' limit 1) as reservation
           from service_jobs j join client_orgs o on o.id = j.client_org_id left join visits v on v.id = j.visit_id
          where $1 = any(j.planned_instrument_ids) and j.status in ('ready_to_schedule','scheduled','in_progress','on_hold','returned_for_correction')
            and ${scopeClause(u, pp, 'j.client_org_id', 'j.site_id')} order by v.planned_date nulls last, j.number`,
        pp,
      );
      const certificates = await q.query(
        `select ic.*, u.full_name as created_by_name, f.original_name as file_name from instrument_certificates ic
           left join users u on u.id = ic.created_by left join files f on f.id = ic.file_id where ic.instrument_id = $1 order by ic.calibration_date desc`,
        [id],
      );
      // Confirmed technical use: what was recorded on a submitted result, with the certificate and performer of that time.
      // Only jobs in the viewer's client scope; a link only when they may open the job.
      const up: unknown[] = [id];
      const usage = await q.query(
        `select r.id as use_id, r.cert_no, r.certificate_id, r.issuer, r.effective_due, r.was_planned, r.replacement_reason, w.service_date, w.version, w.status as result_status,
                pu.full_name as performer_name, j.id as job_id, j.number as job_number, j.status as job_status, j.service_type, o.name as client_name,
                e.serial_no, m.name as model, f.name as manufacturer,
                (select tr.decision from technical_reviews tr where tr.result_id = w.id order by tr.at desc limit 1) as review_decision,
                ${has(u, 'jobs.read_all') ? 'true' : ownJobsSql(u, up)} as can_open
           from result_reference_uses r join work_results w on w.id = r.result_id join service_jobs j on j.id = w.job_id join client_orgs o on o.id = j.client_org_id
           join users pu on pu.id = w.performer_user_id join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
          where r.instrument_id = $1 and ${scopeClause(u, up, 'j.client_org_id', 'j.site_id')} order by w.service_date desc, j.number, w.version desc limit 200`,
        up,
      );
      return c.json({ instrument: inst, certificates, usage, asset: asset ?? null, asset_movements: assetMoves, planned, can_edit: has(u, 'instruments.manage'), can_capabilities: has(u, 'instruments.manage') || has(u, 'procedures.manage'), can_invalidate: has(u, 'instruments.invalidate') });
    });
  })
  .post('/:id/status', async (c) => {
    const u = me(c);
    requirePerm(u, 'instruments.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ status: z.enum(['in_service', 'out_for_calibration', 'withdrawn', 'retired']), reason: reqText(500) }));
    return tx(c, async (q) => {
      const [i] = await q.query('select id from reference_instruments where id = $1 for update', [id]);
      if (!i) throw notFound('Instrument');
      await q.query('update reference_instruments set status = $2, status_reason = $3 where id = $1', [id, input.status, input.reason]);
      await audit(q, u.id, 'instrument.status_changed', 'instrument', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/certificates', async (c) => {
    // Certificate metadata. The supporting file is uploaded through /files (owner instrument_certificate).
    const u = me(c);
    requirePerm(u, 'instruments.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        cert_no: reqText(100),
        issuer: reqText(200),
        calibration_date: isoDate,
        valid_until_stated: isoDate.nullable().default(null),
        provider_due_date: isoDate.nullable().default(null),
        scope_text: text(2000).default(''),
        covered_quantities: coverage,
      }),
    );
    if (!input.valid_until_stated && !input.provider_due_date) throw invalid('Enter the validity stated on the certificate or the provider-assigned due date (or both)');
    for (const d of [input.valid_until_stated, input.provider_due_date]) if (d && d <= input.calibration_date) throw invalid('Due/validity dates must be after the calibration date');
    return tx(c, async (q) => {
      const [i] = await q.query('select id from reference_instruments where id = $1', [id]);
      if (!i) throw notFound('Instrument');
      // A newer certificate supersedes older ACTIVE ones; history (and past job links) stays intact.
      await q.query(`update instrument_certificates set status = 'superseded' where instrument_id = $1 and status = 'active' and calibration_date <= $2`, [id, input.calibration_date]);
      const [row] = await q.query<{ id: string }>(
        `insert into instrument_certificates (instrument_id, cert_no, issuer, calibration_date, valid_until_stated, provider_due_date, scope_text, created_by, covered_quantities)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [id, input.cert_no, input.issuer, input.calibration_date, input.valid_until_stated, input.provider_due_date, input.scope_text, u.id, input.covered_quantities],
      );
      await audit(q, u.id, 'instrument.certificate_added', 'instrument_certificate', row!.id, null, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  /**
   * What the instrument measures (docs/24), from its specification and certificate. Recorded by the register
   * keeper or the Technical reviewer; every change is audited with the previous value. Results keep their own
   * snapshot, so a later change never rewrites past suitability.
   */
  .put('/:id/capabilities', async (c) => {
    const u = me(c);
    if (!has(u, 'instruments.manage') && !has(u, 'procedures.manage')) throw forbidden('Only the instrument register keeper or the Technical reviewer records capabilities');
    const id = param(c, 'id');
    const input = await body(c, z.object({ capabilities: z.array(capability).max(40), note: text(1000).default('') }));
    return tx(c, async (q) => {
      const [i] = await q.query<{ capabilities: unknown }>('select capabilities from reference_instruments where id = $1 for update', [id]);
      if (!i) throw notFound('Instrument');
      await q.query('update reference_instruments set capabilities = $2, capabilities_note = $3, capabilities_updated_by = $4, capabilities_updated_at = now() where id = $1', [id, JSON.stringify(input.capabilities), input.note, u.id]);
      await audit(q, u.id, 'instrument.capabilities_set', 'instrument', id, null, { before: i.capabilities, after: input.capabilities, note: input.note }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Record which quantities an existing certificate covers (older certificates have only free scope text). */
  .put('/certificates/:cid/coverage', async (c) => {
    const u = me(c);
    requirePerm(u, 'instruments.manage');
    const cid = param(c, 'cid');
    const input = await body(c, z.object({ covered_quantities: coverage }));
    return tx(c, async (q) => {
      const [ct] = await q.query<{ covered_quantities: string[] | null }>('select covered_quantities from instrument_certificates where id = $1 for update', [cid]);
      if (!ct) throw notFound('Certificate');
      await q.query('update instrument_certificates set covered_quantities = $2 where id = $1', [cid, input.covered_quantities]);
      await audit(q, u.id, 'instrument.certificate_coverage_set', 'instrument_certificate', cid, null, { before: ct.covered_quantities, after: input.covered_quantities }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Out-of-tolerance / invalid reference: the certificate is invalidated, the instrument withdrawn,
   * and every job result that relied on it is listed for technical review (containment).
   */
  .post('/certificates/:cid/invalidate', async (c) => {
    const u = me(c);
    requirePerm(u, 'instruments.invalidate');
    const cid = param(c, 'cid');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const [ct] = await q.query<{ id: string; instrument_id: string; status: string }>('select id, instrument_id, status from instrument_certificates where id = $1 for update', [cid]);
      if (!ct) throw notFound('Certificate');
      if (ct.status === 'invalidated') throw invalid('Already invalidated');
      await q.query(`update instrument_certificates set status = 'invalidated', invalidated_reason = $2, invalidated_at = now(), invalidated_by = $3 where id = $1`, [cid, reason, u.id]);
      await q.query(`update reference_instruments set status = 'withdrawn', status_reason = $2 where id = $1`, [ct.instrument_id, `Certificate invalidated: ${reason}`]);
      const affected = await q.query<{ job_id: string; number: string; client_org_id: string }>(
        `select distinct j.id as job_id, j.number, j.client_org_id from result_reference_uses r join work_results w on w.id = r.result_id join service_jobs j on j.id = w.job_id
          where r.certificate_id = $1`,
        [cid],
      );
      for (const a of affected) {
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, data) values ($1,$2,$3,'reference_invalidated',$4,$5)`, [
          a.job_id,
          a.client_org_id,
          u.id,
          `Reference certificate used in this job was invalidated: ${reason}. Technical review of the impact is required.`,
          JSON.stringify({ certificate_id: cid }),
        ]);
        await notify(q, await providerUsersWith(q, 'jobs.review', a.client_org_id), `Reference impact review needed for ${a.number}`, `/jobs/${a.job_id}`, 'job', a.job_id, a.client_org_id);
      }
      await audit(q, u.id, 'instrument.certificate_invalidated', 'instrument_certificate', cid, null, { reason, affected_jobs: affected.map((a) => a.number) }, clientIp(c));
      return c.json({ ok: true, affected_jobs: affected });
    });
  });

