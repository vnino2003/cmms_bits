import { Hono } from 'hono';
import { z } from 'zod';
import { QUANTITY_KEYS, SERVICE_TYPES, serviceProfile, unitsOf } from '@bsp/shared';
import { has, isProvider, requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { notify, providerUsersWith } from '../core/notify';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';
import { unitKind } from '../core/procedures';

/**
 * Procedures and their checklists are controlled technical content (docs/21). The Technical reviewer prepares a
 * revision as a draft and publishes it; a published revision is never edited. Everyone else uses them and may
 * ask the reviewer for a new procedure or a change, with the reason.
 */
const checklistItem = z.object({ key: z.string().trim().min(1).max(100).regex(/^[a-z0-9_]+$/), label: reqText(300), kind: z.enum(['check', 'reading', 'text']), unit: text(50).optional(), required: z.boolean() });
/** A measurement the template asks for (docs/24). The value is entered once, on the job's measurements. */
const measurementPoint = z.object({
  key: z.string().trim().min(1).max(100).regex(/^[a-z0-9_]+$/),
  label: reqText(300),
  quantity: z.enum(QUANTITY_KEYS as [string, ...string[]]),
  unit: text(30),
  nominal: text(100).default(''),
  limit_text: text(200).default(''),
  required: z.boolean(),
});
const content = z.object({
  title: reqText(300),
  service_type: z.enum(SERVICE_TYPES),
  body: text(20000).default(''),
  decision_rule: text(2000).default(''),
  equipment_category: text(100).default(''),
  model_id: uuid.nullable().default(null),
  checklist: z.array(checklistItem).max(200).default([]),
  measurement_points: z.array(measurementPoint).max(200).default([]),
  change_note: text(2000).default(''),
  // Only when the approved company process requires the analyzer's own file; otherwise it is optional evidence.
  requires_original_output: z.boolean().default(false),
});
type Content = z.infer<typeof content>;

async function normalize(q: Queryable, input: Content) {
  if (new Set(input.checklist.map((i) => i.key)).size !== input.checklist.length) throw invalid('Checklist keys must be unique');
  if (new Set(input.measurement_points.map((i) => i.key)).size !== input.measurement_points.length) throw invalid('Measurement point keys must be unique');
  for (const p of input.measurement_points) {
    if (p.quantity !== 'other' && !unitsOf(p.quantity).includes(p.unit)) throw invalid(`Measurement point "${p.label}": ${p.unit || '(no unit)'} is not a unit of ${p.quantity.replace(/_/g, ' ')}`);
  }
  // A checklist item of kind "reading" would record the same value twice: measurements belong in measurement points.
  if (input.checklist.some((i) => i.kind === 'reading') && input.measurement_points.length) throw invalid('Put measured values in the measurement points, not as checklist items');
  if (serviceProfile(input.service_type).kind !== 'check' && input.measurement_points.some((p) => p.quantity === 'other')) {
    throw invalid('Measurement points of a calibration or safety test need a measured quantity, so the instrument can be checked');
  }
  let category = input.equipment_category.trim();
  if (input.model_id) {
    const [m] = await q.query<{ category: string }>('select category from models where id = $1', [input.model_id]);
    if (!m) throw invalid('Unknown equipment model');
    category = m.category;
  }
  return { ...input, equipment_category: category };
}

const SAME_UNITS = `n.service_type = o.service_type and n.equipment_category = o.equipment_category and n.model_id is not distinct from o.model_id`;

export const procedureRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const st = c.req.query('service_type') ?? '';
    return tx(c, async (q) =>
      c.json({
        items: await q.query(
          `select p.*, m.name as model_name, cu.full_name as created_by_name, pu.full_name as published_by_name,
                  (select count(*)::int from service_jobs j where j.procedure_id = p.id and j.status not in ('closed','closed_with_exception','cancelled')) as open_jobs,
                  (select count(*)::int from service_jobs j where j.procedure_id = p.id) as all_jobs
             from procedures p left join models m on m.id = p.model_id left join users cu on cu.id = p.created_by left join users pu on pu.id = p.published_by
            where ($1 = '' or p.service_type = $1) and (p.status <> 'draft' or $2)
            order by p.code, p.revision desc`,
          [st, has(u, 'procedures.manage')],
        ),
        categories: (await q.query<{ category: string }>(`select distinct category from models where category <> '' order by category`)).map((r) => r.category),
        models: await q.query(`select m.id, m.name, m.category, f.name as manufacturer from models m left join manufacturers f on f.id = m.manufacturer_id order by m.category, f.name, m.name`),
        requests: await q.query(
          `select r.*, ru.full_name as requested_by_name, xu.full_name as resolved_by_name, p.code as procedure_code, p.revision as procedure_revision,
                  j.number as job_number, m.name as model_name, rp.code as result_code, rp.revision as result_revision
             from procedure_requests r join users ru on ru.id = r.requested_by left join users xu on xu.id = r.resolved_by
             left join procedures p on p.id = r.procedure_id left join service_jobs j on j.id = r.job_id left join models m on m.id = r.model_id
             left join procedures rp on rp.id = r.result_procedure_id
            where r.status = 'open' or r.resolved_at > now() - interval '30 days' order by (r.status = 'open') desc, r.created_at desc limit 200`,
        ),
        can_manage: has(u, 'procedures.manage'),
      }),
    );
  })
  /** A new procedure, or the next revision of one, as a DRAFT: nothing uses it until it is published. */
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'procedures.manage');
    const raw = await body(c, content.extend({ code: z.string().trim().min(2).max(50) }));
    return tx(c, async (q) => {
      const input = { ...(await normalize(q, raw)), code: raw.code };
      const [draft] = await q.query<{ id: string }>(`select id from procedures where code = $1 and status = 'draft'`, [input.code]);
      if (draft) throw conflict('This checklist already has a draft version: edit it instead');
      const [{ rev }] = (await q.query<{ rev: number }>('select coalesce(max(revision), 0) + 1 as rev from procedures where code = $1', [input.code])) as [{ rev: number }];
      const [row] = await q.query<{ id: string }>(
        `insert into procedures (code, revision, title, service_type, body, decision_rule, checklist, created_by, equipment_category, model_id, change_note, requires_original_output, measurement_points, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft') returning id`,
        [input.code, rev, input.title, input.service_type, input.body, input.decision_rule, JSON.stringify(input.checklist), u.id, input.equipment_category, input.model_id, input.change_note, input.requires_original_output, JSON.stringify(input.measurement_points)],
      );
      await audit(q, u.id, 'procedure.drafted', 'procedure', row!.id, null, { code: input.code, revision: rev }, clientIp(c));
      return c.json({ id: row!.id, revision: rev, status: 'draft' }, 201);
    });
  })
  .put('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'procedures.manage');
    const id = param(c, 'id');
    const raw = await body(c, content);
    return tx(c, async (q) => {
      const [p] = await q.query<{ status: string }>('select status from procedures where id = $1 for update', [id]);
      if (!p) throw notFound('Procedure');
      if (p.status !== 'draft') throw conflict('A published version is never edited: start a new version');
      const input = await normalize(q, raw);
      await q.query(
        `update procedures set title = $2, service_type = $3, body = $4, decision_rule = $5, checklist = $6, equipment_category = $7, model_id = $8, change_note = $9, requires_original_output = $10, measurement_points = $11 where id = $1`,
        [id, input.title, input.service_type, input.body, input.decision_rule, JSON.stringify(input.checklist), input.equipment_category, input.model_id, input.change_note, input.requires_original_output, JSON.stringify(input.measurement_points)],
      );
      await audit(q, u.id, 'procedure.draft_edited', 'procedure', id, null, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Publishing makes the draft the current revision. The previous revision is retired. Lines and jobs that have
   * not started move to it when it covers the same units; started or finished work keeps the revision it used.
   */
  .post('/:id/publish', async (c) => {
    const u = me(c);
    requirePerm(u, 'procedures.manage');
    const id = param(c, 'id');
    const { change_note, resolves } = await body(c, z.object({ change_note: text(2000).default(''), resolves: z.array(uuid).max(50).default([]) }));
    return tx(c, async (q) => {
      const [p] = await q.query<{ code: string; revision: number; status: string; checklist: unknown[]; change_note: string }>('select * from procedures where id = $1 for update', [id]);
      if (!p) throw notFound('Procedure');
      if (p.status !== 'draft') throw conflict('Only a draft can be published');
      const note = change_note.trim() || p.change_note;
      if (p.revision > 1 && !note) throw invalid('Say what changed in this version');
      const prev = await q.query<{ id: string }>(`update procedures set status = 'retired' where code = $1 and status = 'active' returning id`, [p.code]);
      await q.query(`update procedures set status = 'active', published_by = $2, published_at = now(), change_note = $3 where id = $1`, [id, u.id, note]);
      const old = prev.map((x) => x.id);
      let lines = 0;
      let jobs: { id: string; client_org_id: string }[] = [];
      if (old.length) {
        lines = (await q.query(`update request_lines l set procedure_id = $2 from procedures o, procedures n where o.id = l.procedure_id and n.id = $2 and l.procedure_id = any($1::uuid[]) and l.status = 'pending' and ${SAME_UNITS} returning l.id`, [old, id])).length;
        jobs = await q.query(
          `update service_jobs j set procedure_id = $2, version = j.version + 1 from procedures o, procedures n
            where o.id = j.procedure_id and n.id = $2 and j.procedure_id = any($1::uuid[]) and j.status in ('ready_to_schedule','scheduled') and ${SAME_UNITS} returning j.id, j.client_org_id`,
          [old, id],
        );
        for (const j of jobs) await audit(q, u.id, 'job.procedure_revised', 'job', j.id, j.client_org_id, { from: old, to: id, reason: `${p.code} v${p.revision} published before the work started` }, clientIp(c));
      }
      for (const rid of resolves) {
        const [r] = await q.query<{ requested_by: string }>(
          `update procedure_requests set status = 'resolved', resolved_by = $2, resolved_at = now(), resolution_note = $3, result_procedure_id = $4 where id = $1 and status = 'open' returning requested_by`,
          [rid, u.id, `Published ${p.code} v${p.revision}`, id],
        );
        if (r) await notify(q, [r.requested_by], `Checklist request answered: ${p.code} v${p.revision} published`, '/procedures', 'procedure', id, null);
      }
      await audit(q, u.id, 'procedure.published', 'procedure', id, null, { code: p.code, revision: p.revision, retired: old, moved_lines: lines, moved_jobs: jobs.length, change_note: note }, clientIp(c));
      return c.json({ ok: true, moved_lines: lines, moved_jobs: jobs.length });
    });
  })
  /** Ask the Technical reviewer for a missing procedure, a revision, or report a problem found on a job. */
  .post('/requests', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const input = await body(
      c,
      z.object({
        kind: z.enum(['new', 'revision', 'job_issue']),
        reason: reqText(4000),
        procedure_id: uuid.nullable().default(null),
        job_id: uuid.nullable().default(null),
        request_line_id: uuid.nullable().default(null),
        service_type: z.enum(SERVICE_TYPES).nullable().default(null),
        equipment_category: text(100).default(''),
        model_id: uuid.nullable().default(null),
      }),
    );
    return tx(c, async (q) => {
      let { service_type, equipment_category, model_id, procedure_id } = input;
      let org: string | null = null;
      if (input.job_id) {
        const [j] = await q.query<{ service_type: string; equipment_id: string; procedure_id: string | null; assignee_user_id: string | null; client_org_id: string; number: string }>('select * from service_jobs where id = $1', [input.job_id]);
        if (!j) throw notFound('Job');
        if (j.assignee_user_id !== u.id && !has(u, 'jobs.read_all')) throw forbidden('Only the assigned technician or the office reports on this job');
        const k = await unitKind(q, j.equipment_id);
        service_type = j.service_type as typeof service_type;
        equipment_category = k.category ?? '';
        model_id = k.model_id;
        procedure_id ??= j.procedure_id;
        org = j.client_org_id;
      } else if (input.request_line_id) {
        const [l] = await q.query<{ service_type: string; equipment_id: string | null; client_org_id: string }>('select l.service_type, l.equipment_id, r.client_org_id from request_lines l join service_requests r on r.id = l.request_id where l.id = $1', [input.request_line_id]);
        if (!l) throw notFound('Request line');
        if (!has(u, 'requests.manage') && !has(u, 'jobs.assign')) throw forbidden('The office asks for procedures for request lines');
        const k = await unitKind(q, l.equipment_id);
        service_type = l.service_type as typeof service_type;
        equipment_category = k.category ?? '';
        model_id = k.model_id;
        org = l.client_org_id;
      }
      if (procedure_id) {
        const [p] = await q.query<{ service_type: string; status: string }>('select service_type, status from procedures where id = $1', [procedure_id]);
        if (!p) throw notFound('Procedure');
        service_type ??= p.service_type as (typeof SERVICE_TYPES)[number];
      }
      if (input.kind === 'revision' && !procedure_id) throw invalid('Say which checklist should change');
      if (input.kind === 'job_issue' && !input.job_id) throw invalid('A problem found on a job names the job');
      if (!service_type) throw invalid('Say which service the checklist is for');
      const [dup] = await q.query<{ id: string }>(
        `select id from procedure_requests where status = 'open' and kind = $1 and coalesce(job_id::text,'') = coalesce($2::text,'') and coalesce(request_line_id::text,'') = coalesce($3::text,'')
            and coalesce(procedure_id::text,'') = coalesce($4::text,'') and requested_by = $5`,
        [input.kind, input.job_id, input.request_line_id, procedure_id, u.id],
      );
      if (dup) throw conflict('You already asked for this; the Technical reviewer has it');
      const [row] = await q.query<{ id: string }>(
        `insert into procedure_requests (kind, service_type, equipment_category, model_id, procedure_id, job_id, request_line_id, reason, requested_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [input.kind, service_type, equipment_category.trim(), model_id, procedure_id, input.job_id, input.request_line_id, input.reason, u.id],
      );
      const title = input.kind === 'job_issue' ? 'Problem reported with the service checklist on a job' : input.kind === 'revision' ? 'Service checklist change requested' : 'Service checklist needed';
      const to = await providerUsersWith(q, 'procedures.manage', null);
      if (input.kind === 'job_issue') to.push(...(await providerUsersWith(q, 'jobs.assign', org)));
      await notify(q, to.filter((x) => x !== u.id), title, input.job_id && input.kind === 'job_issue' ? `/jobs/${input.job_id}` : '/procedures', 'procedure_request', row!.id, null);
      await audit(q, u.id, `procedure.request_${input.kind}`, 'procedure_request', row!.id, org, { reason: input.reason, job_id: input.job_id, procedure_id }, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/requests/:rid/resolve', async (c) => {
    const u = me(c);
    const rid = param(c, 'rid');
    const { decision, note, result_procedure_id } = await body(c, z.object({ decision: z.enum(['resolved', 'declined']), note: reqText(2000), result_procedure_id: uuid.nullable().default(null) }));
    return tx(c, async (q) => {
      const [r] = await q.query<{ kind: string; status: string; requested_by: string; job_id: string | null }>('select * from procedure_requests where id = $1 for update', [rid]);
      if (!r) throw notFound('Procedure request');
      // The reviewer answers every request; the office may close a job problem it fixed (another procedure attached).
      if (!has(u, 'procedures.manage') && !(r.kind === 'job_issue' && has(u, 'jobs.assign'))) throw forbidden('The Technical reviewer answers checklist requests');
      if (r.status !== 'open') throw conflict('Already answered');
      await q.query(`update procedure_requests set status = $2, resolved_by = $3, resolved_at = now(), resolution_note = $4, result_procedure_id = $5 where id = $1`, [rid, decision, u.id, note, result_procedure_id]);
      await notify(q, [r.requested_by], `Checklist request ${decision === 'resolved' ? 'done' : 'answered'}: ${note.slice(0, 80)}`, r.job_id ? `/jobs/${r.job_id}` : '/procedures', 'procedure_request', rid, null);
      await audit(q, u.id, `procedure.request_${decision}`, 'procedure_request', rid, null, { note, result_procedure_id }, clientIp(c));
      return c.json({ ok: true });
    });
  });
