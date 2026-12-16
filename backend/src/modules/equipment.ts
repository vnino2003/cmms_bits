import { Hono } from 'hono';
import { z } from 'zod';
import { assertInScope, canReadEquipment, canReadOffice, canReadReceipts, has, isProvider, ownJobsSql, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import type { Queryable } from '../db/types';
import { ApiError, invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';
import { likeEscape } from '../db/query';
import { resolveModel } from './catalog';
import { movementsFor } from './movements';

export { resolveModel } from './catalog';

/** Filters accepted by the equipment register (server-side, paginated). Unknown values are refused. */
const listQuery = z.object({
  q: z.string().trim().max(200).default(''),
  client_org_id: uuid.optional(),
  site_id: uuid.optional(),
  department_id: uuid.optional(),
  category: z.string().trim().max(100).optional(),
  manufacturer_id: uuid.optional(),
  model_id: uuid.optional(),
  status: z.enum(['active', 'inactive']).optional(),
  /** Service views: units with an open job, units at the workshop now, units with no recorded service. */
  view: z.enum(['open_job', 'in_lab', 'no_service']).optional(),
  sort: z.enum(['client', 'serial', 'asset_tag', 'model', 'last_service', 'recent']).default('client'),
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
});

/** Facts each service view selects on (the same rules the job and custody modules use). */
const VIEW_SQL: Record<'open_job' | 'in_lab' | 'no_service', string> = {
  open_job: "exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))",
  // At the workshop: the unit's latest custody event (any job) is not its return to the client (unitCustody()).
  in_lab: "coalesce((select c.kind from custody_events c where c.equipment_id = e.id order by c.at desc, c.created_at desc limit 1), 'returned_to_client') <> 'returned_to_client'",
  no_service: 'not exists (select 1 from work_results w join service_jobs j on j.id = w.job_id where j.equipment_id = e.id)',
};

const SORTS: Record<string, { sql: string; dir: 'asc' | 'desc' }> = {
  client: { sql: 'o.name {d}, s.name {d}, f.name, m.name, e.serial_no', dir: 'asc' },
  serial: { sql: 'lower(e.serial_no) {d}', dir: 'asc' },
  asset_tag: { sql: "nullif(e.asset_tag, '') {d} nulls last, lower(e.serial_no)", dir: 'asc' },
  model: { sql: 'f.name {d}, m.name {d}, e.serial_no', dir: 'asc' },
  // Last service date = the latest recorded work result on the unit (not a due date).
  last_service: { sql: 'last_service_date {d} nulls last, e.serial_no', dir: 'desc' },
  recent: { sql: 'e.created_at {d}', dir: 'desc' },
};

/**
 * Checks that the submitted client, site and department belong together. A mismatch is refused, so a
 * unit can never be filed under another hospital's site or department.
 */
async function assertPlacement(q: Queryable, orgId: string, siteId: string, departmentId: string | null) {
  const [site] = await q.query('select 1 from sites where id = $1 and client_org_id = $2', [siteId, orgId]);
  if (!site) throw invalid('The site does not belong to this client', { site_id: 'Not a site of this client' });
  if (departmentId) {
    const [d] = await q.query('select 1 from departments where id = $1 and client_org_id = $2 and site_id = $3', [departmentId, orgId, siteId]);
    if (!d) throw invalid('The department does not belong to this site', { department_id: 'Not a department of this site' });
  }
}

export const equipmentRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const parsed = listQuery.safeParse(c.req.query());
    if (!parsed.success) throw invalid('Unknown filter value', Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? 'query'), i.message])));
    const f = parsed.data;
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const where: string[] = [scopeClause(u, params, 'e.client_org_id', 'e.site_id')];
      // Office staff browse the register; a technician sees only units of their own jobs.
      if (!canReadOffice(u)) where.push(`exists (select 1 from service_jobs j where j.equipment_id = e.id and ${ownJobsSql(u, params)})`);
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (f.q) add(`(e.serial_no || ' ' || e.asset_tag || ' ' || f.name || ' ' || m.name || ' ' || m.category || ' ' || e.description) ilike '%' || ? || '%'`, likeEscape(f.q));
      if (f.client_org_id) add('e.client_org_id = ?::uuid', f.client_org_id);
      if (f.site_id) add('e.site_id = ?::uuid', f.site_id);
      if (f.department_id) add('e.department_id = ?::uuid', f.department_id);
      if (f.category) add('lower(m.category) = lower(?)', f.category);
      if (f.manufacturer_id) add('f.id = ?::uuid', f.manufacturer_id);
      if (f.model_id) add('m.id = ?::uuid', f.model_id);
      if (f.status) add('e.status = ?', f.status);
      const join = `from client_equipment e join client_orgs o on o.id = e.client_org_id join sites s on s.id = e.site_id
           left join departments d on d.id = e.department_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id`;
      // Counts per service view under the same filters (for the view tabs), then the chosen view.
      const base = where.join(' and ');
      const [counts] = (await q.query<{ all: number; open_job: number; in_lab: number; no_service: number }>(
        `select count(*)::int as "all", count(*) filter (where ${VIEW_SQL.open_job})::int as open_job, count(*) filter (where ${VIEW_SQL.in_lab})::int as in_lab,
                count(*) filter (where ${VIEW_SQL.no_service})::int as no_service ${join} where ${base}`,
        params,
      )) as [{ all: number; open_job: number; in_lab: number; no_service: number }];
      if (f.view) where.push(VIEW_SQL[f.view]);
      const from = `${join} where ${where.join(' and ')}`;
      const [{ n }] = (await q.query<{ n: number }>(`select count(*)::int as n ${from}`, params)) as [{ n: number }];
      const sort = SORTS[f.sort]!;
      const dir = f.dir ?? sort.dir;
      const offset = (f.page - 1) * f.page_size;
      const rows = await q.query(
        `select e.id, e.client_org_id, o.name as client_name, e.site_id, s.name as site_name, e.department_id, d.name as department_name, e.serial_no, e.asset_tag, e.description, e.status,
                m.id as model_id, m.name as model, m.category, f.id as manufacturer_id, f.name as manufacturer, m.status as model_status, e.created_at,
                (select max(w.service_date) from work_results w join service_jobs j on j.id = w.job_id where j.equipment_id = e.id) as last_service_date,
                (select count(*)::int from service_jobs j where j.equipment_id = e.id) as job_count,
                (select count(*)::int from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled')) as open_jobs
           ${from} order by ${sort.sql.replaceAll('{d}', dir)}, e.id limit ${f.page_size} offset ${offset}`,
        params,
      );
      return c.json({ items: rows, total: n, page: f.page, page_size: f.page_size, pages: Math.max(1, Math.ceil(n / f.page_size)), view_counts: counts });
    });
  })
  /** Filter choices from the units the caller may see (optionally within one client). */
  .get('/facets', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const org = c.req.query('client_org_id');
    if (org && !uuid.safeParse(org).success) throw invalid('Unknown filter');
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const where: string[] = [scopeClause(u, params, 'e.client_org_id', 'e.site_id')];
      if (!canReadOffice(u)) where.push(`exists (select 1 from service_jobs j where j.equipment_id = e.id and ${ownJobsSql(u, params)})`);
      if (org) {
        params.push(org);
        where.push(`e.client_org_id = $${params.length}::uuid`);
      }
      const w = where.join(' and ');
      const base = `from client_equipment e join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where ${w}`;
      const clients = await q.query(`select distinct o.id, o.name from client_equipment e join client_orgs o on o.id = e.client_org_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where ${w} order by o.name`, params);
      const sites = await q.query(`select distinct s.id, s.name, s.client_org_id from client_equipment e join sites s on s.id = e.site_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where ${w} order by s.name`, params);
      const departments = await q.query(
        `select distinct d.id, d.name, d.site_id from client_equipment e join departments d on d.id = e.department_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where ${w} order by d.name`,
        params,
      );
      const categories = (await q.query<{ category: string }>(`select distinct m.category ${base} and m.category <> '' order by m.category`, params)).map((r) => r.category);
      const manufacturers = await q.query(`select distinct f.id, f.name ${base} order by f.name`, params);
      const models = await q.query(`select distinct m.id, m.name, f.id as manufacturer_id ${base} order by m.name`, params);
      return c.json({ clients, sites, departments, categories, manufacturers, models, statuses: ['active', 'inactive'] });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'equipment.manage');
    const input = await body(
      c,
      z.object({
        client_org_id: uuid,
        site_id: uuid,
        department_id: uuid.nullable().default(null),
        model_id: uuid.nullable().default(null),
        manufacturer_name: text(200).optional(),
        model_name: text(200).optional(),
        category: text(100).optional(),
        /** A similar catalog name was shown and the person confirmed this is a different entry. */
        confirm_new: z.boolean().default(false),
        serial_no: reqText(100),
        asset_tag: text(100).default(''),
        description: text(500).default(''),
        /** The same model and serial is registered under ANOTHER client: the user confirmed it is a different (or transferred) unit. */
        confirm_other_client: z.boolean().default(false),
      }),
    );
    return tx(c, async (q) => {
      assertInScope(u, { client_org_id: input.client_org_id }, 'Client');
      await assertPlacement(q, input.client_org_id, input.site_id, input.department_id);
      const model = await resolveModel(q, u, input);
      // Duplicate prevention: one record per client, model and serial (also a database rule).
      const [dup] = await q.query<{ id: string }>('select id from client_equipment where client_org_id = $1 and model_id = $2 and lower(serial_no) = lower($3)', [input.client_org_id, model.model_id, input.serial_no]);
      if (dup) throw new ApiError(409, 'duplicate_unit', 'This unit (same model and serial number) is already registered for this client', { equipment_id: dup.id });
      const [other] = await q.query<{ n: number }>('select count(*)::int as n from client_equipment where client_org_id <> $1 and model_id = $2 and lower(serial_no) = lower($3)', [input.client_org_id, model.model_id, input.serial_no]);
      if (other!.n > 0 && !input.confirm_other_client) {
        throw new ApiError(409, 'serial_at_other_client', 'A unit with this model and serial number is registered under another client. Check the serial; confirm only if this is a different or transferred unit.');
      }
      const [row] = await q.query<{ id: string }>(
        `insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag, description, status, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [input.client_org_id, input.site_id, input.department_id, model.model_id, input.serial_no, input.asset_tag, input.description, 'active', u.id],
      );
      await audit(q, u.id, 'equipment.registered', 'equipment', row!.id, input.client_org_id, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [e] = await q.query<{ client_org_id: string; site_id: string }>(
        `select e.*, o.name as client_name, s.name as site_name, d.name as department_name, m.name as model, m.category, m.status as model_status, f.name as manufacturer, cu.full_name as created_by_name
           from client_equipment e join client_orgs o on o.id = e.client_org_id join sites s on s.id = e.site_id left join departments d on d.id = e.department_id
           join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id left join users cu on cu.id = e.created_by where e.id = $1`,
        [id],
      );
      assertInScope(u, e, 'Equipment');
      // A unit outside the reader's work answers 404 (its existence is not disclosed).
      if (!(await canReadEquipment(q, u, id))) throw notFound('Equipment');
      const readAll = has(u, 'jobs.read_all');
      const ownParams: unknown[] = [id];
      const own = readAll ? 'true' : ownJobsSql(u, ownParams);
      // Every job on THIS unit, newest first. A technician sees the unit's earlier service history; jobs they
      // may not open are listed without a link (`can_open`).
      const jobs = await q.query<Record<string, any>>(
        `select j.id, j.number, j.service_type, j.service_location, j.status, j.standing_outcome, j.created_at, j.closed_at, j.close_reason, j.request_id, r.number as request_number,
                au.full_name as assignee_name, v.planned_date, ${own} as can_open,
                (select max(w.service_date) from work_results w where w.job_id = j.id) as service_date,
                (select string_agg(distinct pu.full_name, ', ') from work_results w join users pu on pu.id = w.performer_user_id where w.job_id = j.id) as performed_by
           from service_jobs j join service_requests r on r.id = j.request_id left join users au on au.id = j.assignee_user_id left join visits v on v.id = j.visit_id
          where j.equipment_id = $1 order by coalesce((select max(w.service_date) from work_results w where w.job_id = j.id), j.created_at::date) desc, j.created_at desc`,
        ownParams,
      );
      // Every result version is kept: a later passing result never hides an earlier failure.
      const results = await q.query<Record<string, any>>(
        `select w.id, w.job_id, j.number as job_number, j.service_type, w.version, w.status, w.service_date, w.outcome, w.findings, w.work_performed, w.parts, w.readings, w.verification, w.assessment,
                w.decision_rule, w.procedure_label, w.submitted_at, pu.full_name as performer_name,
                coalesce((select json_agg(json_build_object('tag', x.instrument_tag, 'label', x.instrument_label, 'cert_no', x.cert_no, 'due', x.effective_due) order by x.instrument_tag) from result_reference_uses x where x.result_id = w.id), '[]') as references,
                coalesce((select json_agg(json_build_object('decision', t.decision, 'reason', t.reason, 'reviewer', ru.full_name, 'at', t.at) order by t.at) from technical_reviews t join users ru on ru.id = t.reviewer_user_id where t.result_id = w.id), '[]') as reviews
           from work_results w join service_jobs j on j.id = w.job_id join users pu on pu.id = w.performer_user_id
          where j.equipment_id = $1 order by w.service_date desc, j.number desc, w.version desc`,
        [id],
      );
      const documents = await q.query(
        `select d.id, d.number, d.revision, d.kind, d.status, d.status_reason, d.amendment_reason, d.issued_at, d.file_id, d.job_id, j.number as job_number, iu.full_name as issued_by_name
           from documents d join service_jobs j on j.id = d.job_id left join users iu on iu.id = d.issued_by where j.equipment_id = $1 order by d.issued_at desc`,
        [id],
      );
      const custody = await q.query(
        `select c.id, c.kind, c.at, c.counterparty_name, c.accessories, c.condition, c.job_id, c.movement_id, j.number as job_number, ru.full_name as recorded_by_name
           from custody_events c join service_jobs j on j.id = c.job_id join users ru on ru.id = c.recorded_by where c.equipment_id = $1 order by c.at desc`,
        [id],
      );
      // Signed completion evidence: only for staff who handle receipts/closure.
      const completion =
        canReadReceipts(u) || readAll
          ? await q.query(
              `select f.id, f.number, f.status, f.accepted_at, f.generated_at, string_agg(j.number, ', ' order by j.number) as job_number,
                      (select e2.status from completion_evidence e2 where e2.form_id = f.id order by e2.uploaded_at desc limit 1) as evidence_status,
                      (select e2.signer_name from completion_evidence e2 where e2.form_id = f.id order by e2.uploaded_at desc limit 1) as signer_name,
                      (select e2.signed_date from completion_evidence e2 where e2.form_id = f.id order by e2.uploaded_at desc limit 1) as signed_date
                 from completion_forms f join completion_form_jobs fj on fj.form_id = f.id join service_jobs j on j.id = fj.job_id where j.equipment_id = $1 group by f.id order by f.generated_at desc`,
              [id],
            )
          : null;
      // Registry activity on the unit itself (registration, moves, status). Work activity is in the jobs.
      const activity = canReadOffice(u)
        ? await q.query(
            `select a.action, a.at, a.data, au.full_name as actor_name from audit_logs a left join users au on au.id = a.actor_user_id
              where a.record_kind = 'equipment' and a.record_id = $1 order by a.at desc limit 50`,
            [id],
          )
        : [];
      // Open findings (docs/23): an assessment that recommended work which has not been done. A closed assessment
      // never reads as "repaired"; the finding stays until a linked repair job is closed.
      const open_findings = await q.query(
        `select j.id as job_id, j.number as job_number, j.status as job_status, w.service_date, w.assessment->>'conclusion' as conclusion, w.assessment->>'recommended_work' as recommended_work,
                fl.status as follow_status, fl.status_reason as follow_reason, rj.id as repair_job_id, rj.number as repair_job_number, rj.status as repair_job_status
           from service_jobs j
           join lateral (select * from work_results w where w.job_id = j.id and w.status = 'approved' order by w.version desc limit 1) w on true
           left join lateral (select l.* from request_lines l where l.origin_job_id = j.id order by l.created_at desc limit 1) fl on true
           left join service_jobs rj on rj.request_line_id = fl.id
          where j.equipment_id = $1 and j.service_type = 'assessment' and w.assessment->>'conclusion' <> 'no_fault_found'
            and (rj.id is null or rj.status not in ('closed', 'closed_with_exception'))
          order by w.service_date desc`,
        [id],
      );
      // docs/25 §7: pickups and return deliveries (logistics), for staff who handle the unit's movements.
      const movements = has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.read_all') ? await movementsFor(q, { equipmentId: id }) : [];
      return c.json({ equipment: e, jobs, results, documents, custody, movements, completion, activity, open_findings, may: { edit: has(u, 'equipment.manage'), request: has(u, 'requests.manage') } });
    });
  })
  .patch('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'equipment.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({ site_id: uuid.optional(), department_id: uuid.nullable().optional(), asset_tag: text(100).optional(), description: text(500).optional(), status: z.enum(['active', 'inactive']).optional(), reason: reqText(500) }),
    );
    return tx(c, async (q) => {
      const [e] = await q.query<{ client_org_id: string; site_id: string; department_id: string | null }>('select client_org_id, site_id, department_id from client_equipment where id = $1 for update', [id]);
      assertInScope(u, e, 'Equipment');
      const site = input.site_id ?? e!.site_id;
      // Moving to another site clears a department of the old site unless a new one is given.
      const dept = input.department_id !== undefined ? input.department_id : input.site_id && input.site_id !== e!.site_id ? null : e!.department_id;
      await assertPlacement(q, e!.client_org_id, site, dept);
      await q.query(
        `update client_equipment set site_id = $2, department_id = $3, asset_tag = coalesce($4, asset_tag), description = coalesce($5, description), status = coalesce($6, status), updated_at = now() where id = $1`,
        [id, site, dept, input.asset_tag ?? null, input.description ?? null, input.status ?? null],
      );
      // Moving a unit between sites never strands open work: jobs keep their own site and the
      // request stays visible to the organization's users who cover the request's site.
      await audit(q, u.id, 'equipment.updated', 'equipment', id, e!.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  });
