import { renderDoc } from '../core/docTemplates';
import { defaultProcedure, procedureFits, proceduresFor } from '../core/procedures';
import type { UnitKind } from '../core/procedures';
import { Hono } from 'hono';
import { z } from 'zod';
import { ASSESSMENT_ARRANGEMENTS, DECISION_CHANNELS, ENCODED_CHANNELS, SERVICE_LOCATIONS, SERVICE_TYPES, manilaDate } from '@bsp/shared';
import { assertInScope, authorityFor, canReadRequests, has, hasAuthority, isProvider, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { buildRequestRecordModel } from '../core/printouts';
import { pdfResponse } from '../pdf/render';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { resolveModel } from './equipment';
import { attachNewJobToUnit, canSeeMovements, requestMovements } from './movements';

const lineSchema = z
  .object({
    equipment_id: uuid.nullable().default(null),
    unknown_equipment: z
      .object({ manufacturer: text(200).default(''), model: text(200).default(''), serial_no: text(100).default(''), description: reqText(500) })
      .nullable()
      .default(null),
    service_type: z.enum(SERVICE_TYPES),
    problem: text(2000).default(''),
    service_location: z.enum(SERVICE_LOCATIONS).default('on_site'),
  })
  .refine((l) => l.equipment_id || l.unknown_equipment, 'Choose a registered unit or describe the unknown unit');

export interface RequestRow {
  id: string;
  number: string;
  client_org_id: string;
  site_id: string;
  status: string;
  channel: string;
  requested_by_user_id: string | null;
}

export async function loadRequest(q: Queryable, u: CurrentUser, id: string, lock = false): Promise<RequestRow> {
  const [r] = await q.query<RequestRow>(`select * from service_requests where id = $1${lock ? ' for update' : ''}`, [id]);
  return assertInScope(u, r, 'Request');
}

async function validateLines(q: Queryable, u: CurrentUser, orgId: string, lines: z.infer<typeof lineSchema>[]) {
  for (const l of lines) {
    if (!l.equipment_id) continue;
    const [e] = await q.query<{ client_org_id: string; site_id: string; status: string }>('select client_org_id, site_id, status from client_equipment where id = $1', [l.equipment_id]);
    // Another client's unit (or an unknown id) is refused without disclosing whether it exists.
    if (!e || e.client_org_id !== orgId) throw invalid('One of the selected units was not found for this organization');
    assertInScope(u, e, 'Equipment');
    if (e.status === 'inactive') throw invalid('One of the selected units is inactive');
  }
}

export const ASSESSMENT_NOT_CONNECTED =
  'Diagnosis / assessment is not part of the hospital connection (integration-v1): record it on a request received directly (phone, e-mail, walk-in), not on a connected case';

/** Authorized lines become one service job each (one unit × one service). */
export async function createJobsForLines(
  q: Queryable,
  actor: string,
  lineIds: string[],
  basis: { kind: 'quotation'; quotation_revision_id: string } | { kind: 'contract'; contract_id: string } | { kind: 'assessment_consent' },
): Promise<string[]> {
  const jobIds: string[] = [];
  for (const lid of lineIds) {
    const [l] = await q.query<{ id: string; request_id: string; client_org_id: string; equipment_id: string | null; service_type: string; service_location: string; status: string; site_id: string; procedure_id: string | null; category: string | null; model_id: string | null }>(
      `select l.*, r.site_id, m.category, e.model_id from request_lines l join service_requests r on r.id = l.request_id
         left join client_equipment e on e.id = l.equipment_id left join models m on m.id = e.model_id where l.id = $1 for update of l`,
      [lid],
    );
    if (!l) throw notFound('Request line');
    if (l.status !== 'pending') throw conflict('A line is already authorized or cancelled');
    if (!l.equipment_id) throw invalid('Every line must be linked to a registered unit before it can be authorized');
    // Diagnosis / assessment (docs/23): the authorization must match the arrangement agreed at intake. A free
    // assessment is authorized by recorded consent; a diagnostic fee by the accepted quotation; an agreement by
    // its contract. Consent never authorizes anything but an assessment.
    const terms = (l as { assessment_terms?: { arrangement?: string } | null }).assessment_terms;
    if (l.service_type === 'assessment') {
      if (!terms?.arrangement) throw invalid('Record the assessment arrangement and authorized scope on the line first');
      const want = { quotation: 'diagnostic_fee', contract: 'service_agreement', assessment_consent: 'free' }[basis.kind];
      if (terms.arrangement !== want) throw invalid(`This assessment was agreed as "${terms.arrangement.replace(/_/g, ' ')}"; it cannot be authorized by ${basis.kind.replace(/_/g, ' ')}`);
    } else if (basis.kind === 'assessment_consent') throw invalid('Consent to assess authorizes an assessment only, never repair or other work');
    await q.query(`update request_lines set status = 'authorized', authorization_basis = $2, quotation_revision_id = $3, contract_id = $4 where id = $1`, [
      lid,
      basis.kind,
      basis.kind === 'quotation' ? basis.quotation_revision_id : null,
      basis.kind === 'contract' ? basis.contract_id : null,
    ]);
    const number = await nextNumber(q, 'job', new Date());
    const [j] = await q.query<{ id: string }>(
      `insert into service_jobs (number, client_org_id, site_id, request_id, request_line_id, equipment_id, service_type, service_location, authorization_basis, quotation_revision_id, contract_id, procedure_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [
        number,
        l.client_org_id,
        l.site_id,
        l.request_id,
        lid,
        l.equipment_id,
        l.service_type,
        l.service_location,
        basis.kind,
        basis.kind === 'quotation' ? basis.quotation_revision_id : null,
        basis.kind === 'contract' ? basis.contract_id : null,
        // The procedure chosen on the request (docs/21), else the one obvious published procedure for the unit;
        // never a guess: with several or none, the job waits for the office (or the Technical reviewer).
        l.procedure_id ?? (await defaultProcedure(q, l.service_type, { category: l.category, model_id: l.model_id })).id,
      ],
    );
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, to_status, client_visible, data) values ($1,$2,$3,'created','ready_to_schedule',true,$4)`, [
      j!.id,
      l.client_org_id,
      actor,
      JSON.stringify(basis),
    ]);
    await q.query(`update service_requests set status = 'in_delivery', updated_at = now() where id = $1 and status in ('submitted','needs_clarification','scoped')`, [l.request_id]);
    // docs/25 §7: a workshop job for a unit already at the workshop (or on its way) joins that custody episode or pickup.
    await attachNewJobToUnit(q, actor, j!.id);
    jobIds.push(j!.id);
  }
  return jobIds;
}

/** Request completion is derived, never set by hand: every line cancelled or its job finished. */
export async function refreshRequestStatus(q: Queryable, requestId: string) {
  const [s] = await q.query<{ open_lines: number; open_jobs: number; jobs: number }>(
    `select (select count(*) from request_lines where request_id = $1 and status = 'pending') as open_lines,
            (select count(*) from service_jobs where request_id = $1 and status not in ('closed','closed_with_exception','cancelled')) as open_jobs,
            (select count(*) from service_jobs where request_id = $1) as jobs`,
    [requestId],
  );
  if (s && s.open_lines === 0 && s.open_jobs === 0 && s.jobs > 0) {
    await q.query(`update service_requests set status = 'completed', updated_at = now() where id = $1 and status = 'in_delivery'`, [requestId]);
  }
}

export const requestRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    requireRead(canReadRequests(u));
    const status = c.req.query('status') ?? '';
    const org = c.req.query('client_org_id') ?? '';
    const unit = c.req.query('equipment_id') ?? '';
    if ((org && !uuid.safeParse(org).success) || (unit && !uuid.safeParse(unit).success)) throw invalid('Unknown filter');
    return tx(c, async (q) => {
      const params: unknown[] = [status, org, unit];
      const rows = await q.query(
        `select r.id, r.number, r.client_org_id, o.name as client_name, s.name as site_name, r.requester_name, r.channel, r.status, r.description, r.created_at, r.updated_at,
                (select count(*) from request_lines l where l.request_id = r.id) as line_count
           from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id
          where ($1 = '' or r.status = $1) and ($2 = '' or r.client_org_id = nullif($2,'')::uuid)
            and ($3 = '' or exists (select 1 from request_lines l where l.request_id = r.id and l.equipment_id = nullif($3,'')::uuid))
            and ${scopeClause(u, params, 'r.client_org_id', 'r.site_id')}
          order by r.created_at desc limit 300`,
        params,
      );
      // Counts per status under the same scope and filters (except status), for the view tabs.
      const cp: unknown[] = [org, unit];
      const counts = Object.fromEntries(
        (
          await q.query<{ status: string; n: number }>(
            `select r.status, count(*)::int as n from service_requests r
              where ($1 = '' or r.client_org_id = nullif($1,'')::uuid)
                and ($2 = '' or exists (select 1 from request_lines l where l.request_id = r.id and l.equipment_id = nullif($2,'')::uuid))
                and ${scopeClause(u, cp, 'r.client_org_id', 'r.site_id')} group by r.status`,
            cp,
          )
        ).map((x) => [x.status, x.n]),
      );
      return c.json({ items: rows, counts });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    const input = await body(
      c,
      z.object({
        client_org_id: uuid.optional(),
        site_id: uuid,
        description: reqText(4000),
        preferred_schedule: text(500).default(''),
        idempotency_key: text(100).optional(),
        channel: z.enum(ENCODED_CHANNELS).optional(),
        channel_evidence: text(1000).default(''),
        requester_name: text(200).optional(),
        requested_by_user_id: uuid.nullable().optional(),
        lines: z.array(lineSchema).min(1).max(200),
      }),
    );
    return tx(c, async (q) => {
      let orgId: string;
      let requesterName: string;
      let requestedBy: string | null;
      let channel: string;
      if (isProvider(u)) {
        // Encoded on behalf of a named client contact: actual requester and encoder are kept apart.
        requirePerm(u, 'requests.manage');
        if (!input.client_org_id) throw invalid('Choose the client');
        if (!input.channel) throw invalid('State how the request was received (phone, email, walk-in or contract schedule)');
        if (!input.requester_name?.trim()) throw invalid('Enter the name of the person who made the request', { requester_name: 'Required' });
        if (input.channel !== 'contract_schedule' && !input.channel_evidence.trim()) throw invalid('Record the call/email reference or other evidence of the request', { channel_evidence: 'Required' });
        orgId = input.client_org_id;
        assertInScope(u, { client_org_id: orgId }, 'Client');
        requesterName = input.requester_name.trim();
        requestedBy = input.requested_by_user_id ?? null;
        if (requestedBy) {
          const [cu] = await q.query('select 1 from users where id = $1 and client_org_id = $2', [requestedBy, orgId]);
          if (!cu) throw invalid('The named requester does not belong to this client');
        }
        channel = input.channel;
      } else {
        // Hospital people are contacts without a login: requests are encoded by staff (or arrive through a
        // paired hospital CMMS, integration-v1, which uses its own path).
        throw forbidden('Requests are recorded by provider staff');
      }
      const [site] = await q.query('select 1 from sites where id = $1 and client_org_id = $2 and is_active', [input.site_id, orgId]);
      if (!site) throw invalid('The site was not found for this organization');
      await validateLines(q, u, orgId, input.lines);
      if (input.idempotency_key) {
        const [dup] = await q.query<{ id: string; number: string }>('select id, number from service_requests where idempotency_key = $1 and client_org_id = $2', [`${u.id}:${input.idempotency_key}`, orgId]);
        if (dup) return c.json({ id: dup.id, number: dup.number, duplicate: true }, 200);
      }
      const number = await nextNumber(q, 'request', svc(c).now());
      const [r] = await q.query<{ id: string }>(
        `insert into service_requests (number, client_org_id, site_id, requested_by_user_id, requester_name, encoded_by_user_id, channel, channel_evidence, description, preferred_schedule, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [number, orgId, input.site_id, requestedBy, requesterName, u.id, channel, input.channel_evidence, input.description, input.preferred_schedule, input.idempotency_key ? `${u.id}:${input.idempotency_key}` : null],
      );
      for (const l of input.lines) {
        await q.query(`insert into request_lines (request_id, client_org_id, equipment_id, unknown_equipment, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6,$7)`, [
          r!.id,
          orgId,
          l.equipment_id,
          l.unknown_equipment ? JSON.stringify(l.unknown_equipment) : null,
          l.service_type,
          l.problem,
          l.service_location,
        ]);
      }
      await notify(q, await providerUsersWith(q, 'requests.manage', orgId), `New service request ${number}`, `/requests/${r!.id}`, 'request', r!.id, orgId);
      await audit(q, u.id, 'request.submitted', 'request', r!.id, orgId, { number, channel, requester_name: requesterName, lines: input.lines.length }, clientIp(c));
      return c.json({ id: r!.id, number }, 201);
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    requireRead(canReadRequests(u));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id);
      const [detail] = await q.query(
        `select r.*, o.name as client_name, s.name as site_name, eu.full_name as encoded_by_name, i.reference as inquiry_reference,
                coalesce(ru.email, i.contact_email) as requester_email
           from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id join users eu on eu.id = r.encoded_by_user_id
           left join inquiries i on i.id = r.inquiry_id left join users ru on ru.id = r.requested_by_user_id where r.id = $1`,
        [r.id],
      );
      const lines = await q.query(
        `select l.*, e.serial_no, e.asset_tag, e.model_id, m.name as model, m.category, f.name as manufacturer, j.id as job_id, j.number as job_number, j.status as job_status, j.standing_outcome,
                coalesce(l.procedure_id, j.procedure_id) as procedure_id, p.code as procedure_code, p.revision as procedure_revision, p.title as procedure_title,
                (select pr.id from procedure_requests pr where pr.request_line_id = l.id and pr.status = 'open' order by pr.created_at desc limit 1) as procedure_request_id,
                oj.number as origin_job_number,
                (select row_to_json(x) from (select ac.arrangement, ac.given_by_name, ac.channel, ac.consent_date, ac.created_at, ru.full_name as recorded_by_name from assessment_consents ac join users ru on ru.id = ac.recorded_by where ac.request_line_id = l.id) x) as assessment_consent
           from request_lines l left join client_equipment e on e.id = l.equipment_id left join models m on m.id = e.model_id left join manufacturers f on f.id = m.manufacturer_id
           left join service_jobs j on j.request_line_id = l.id left join procedures p on p.id = coalesce(l.procedure_id, j.procedure_id) left join service_jobs oj on oj.id = l.origin_job_id
          where l.request_id = $1 order by l.created_at, l.id`,
        [r.id],
      );
      // Procedures the office can choose for each pending line, and where the line stands (docs/21 §2):
      // set · preselected (the only one that applies) · choose (several apply) · none (the reviewer prepares one).
      if (has(u, 'requests.manage') || has(u, 'jobs.assign')) {
        for (const l of lines as any[]) {
          if (l.status !== 'pending' || !l.equipment_id) continue;
          const { options, best } = await proceduresFor(q, l.service_type, { category: l.category, model_id: l.model_id });
          l.procedure_options = options;
          if (!l.procedure_id && best.length === 1) l.procedure_suggested = best[0]!.id;
          l.procedure_state = l.procedure_id ? 'set' : best.length === 1 ? 'preselected' : best.length > 1 ? 'choose' : 'none';
        }
      }
      const messages = await q.query(
        `select m.id, m.body, m.visibility, m.created_at, u.full_name as author, u.kind as author_kind from request_messages m join users u on u.id = m.author_user_id
          where m.request_id = $1 ${isProvider(u) ? '' : `and m.visibility = 'client'`} order by m.created_at`,
        [r.id],
      );
      const quotations = await q.query(
        `select q.id, q.number, q.is_variation, qr.id as revision_id, qr.rev_no, qr.status, qr.total_cents, qr.valid_until,
                (select json_build_object('id', d.id, 'number', d.number, 'revision', d.revision, 'status', d.status) from documents d where d.quotation_revision_id = qr.id limit 1) as document
           from quotations q join quotation_revisions qr on qr.quotation_id = q.id
          where q.request_id = $1 ${isProvider(u) ? '' : `and qr.status not in ('draft','pending_internal_approval')`} order by q.created_at, qr.rev_no`,
        [r.id],
      );
      const files = await q.query(
        `select f.id, f.original_name, f.kind, f.visibility, f.size_bytes, f.sha256, f.created_at,
                ${isProvider(u) ? `(select json_agg(json_build_object('to', m.to_addresses, 'at', coalesce(o.sent_at, m.updated_at), 'status', m.status)) from correspondence m left join email_outbox o on o.id = m.outbox_id where f.id = any(m.file_ids) and m.status <> 'draft' and m.status <> 'cancelled')` : 'null'} as sent
           from files f where f.owner_kind = 'request' and f.owner_id = $1 and f.removed_at is null ${isProvider(u) ? '' : `and f.visibility = 'client'`}`,
        [r.id],
      );
      const movements = canSeeMovements(u) ? await requestMovements(q, r.id) : [];
      return c.json({ request: detail, lines, messages, quotations, files, movements });
    });
  })
  .get('/:id/request.pdf', async (c) => {
    // Record printout of the request as received (client and provider, same scope as the detail).
    const u = me(c);
    const id = param(c, 'id');
    requireRead(canReadRequests(u));
    const pdf = await tx(c, async (q) => {
      const r = await loadRequest(q, u, id);
      return renderDoc(q, await buildRequestRecordModel(q, r.id, svc(c).now()));
    });
    return pdfResponse(pdf, 'service-request.pdf');
  })
  .post('/:id/messages', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ body: reqText(4000), visibility: z.enum(['client', 'internal']).default('client') }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id);
      const visibility = isProvider(u) ? input.visibility : 'client';
      if (!isProvider(u) && !hasAuthority(u, 'requester', r.site_id) && !hasAuthority(u, 'approver', r.site_id) && !hasAuthority(u, 'admin')) throw forbidden();
      await q.query('insert into request_messages (request_id, client_org_id, author_user_id, visibility, body) values ($1,$2,$3,$4,$5)', [r.id, r.client_org_id, u.id, visibility, input.body]);
      if (visibility === 'client') {
        const recipients = isProvider(u) ? await clientUsersWith(q, r.client_org_id, 'requester', r.site_id) : await providerUsersWith(q, 'requests.manage', r.client_org_id);
        await notify(q, recipients.filter((x) => x !== u.id), `New message on ${r.number}`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      }
      return c.json({ ok: true }, 201);
    });
  })
  .post('/:id/clarification', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const { question } = await body(c, z.object({ question: reqText(4000) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (!['submitted', 'scoped'].includes(r.status)) throw conflict('Clarification can be asked while the request is being triaged');
      await q.query(`update service_requests set status = 'needs_clarification', updated_at = now() where id = $1`, [r.id]);
      await q.query(`insert into request_messages (request_id, client_org_id, author_user_id, visibility, body) values ($1,$2,$3,'client',$4)`, [r.id, r.client_org_id, u.id, `Clarification needed: ${question}`]);
      await notify(q, await clientUsersWith(q, r.client_org_id, 'requester', r.site_id), `Clarification needed on ${r.number}`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      await audit(q, u.id, 'request.clarification_asked', 'request', r.id, r.client_org_id, { question }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/respond', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { answer } = await body(c, z.object({ answer: reqText(4000) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (isProvider(u) || !hasAuthority(u, 'requester', r.site_id)) throw forbidden();
      if (r.status !== 'needs_clarification') throw conflict('No clarification is pending');
      await q.query(`update service_requests set status = 'submitted', updated_at = now() where id = $1`, [r.id]);
      await q.query(`insert into request_messages (request_id, client_org_id, author_user_id, visibility, body) values ($1,$2,$3,'client',$4)`, [r.id, r.client_org_id, u.id, answer]);
      await notify(q, await providerUsersWith(q, 'requests.manage', r.client_org_id), `Clarification answered on ${r.number}`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      return c.json({ ok: true });
    });
  })
  .post('/:id/lines', async (c) => {
    // Adding units: they start pending and need their own quotation/authorization.
    const u = me(c);
    const id = param(c, 'id');
    const { lines } = await body(c, z.object({ lines: z.array(lineSchema).min(1).max(200) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (isProvider(u)) requirePerm(u, 'requests.manage');
      else if (!hasAuthority(u, 'requester', r.site_id)) throw forbidden();
      if (!['submitted', 'needs_clarification', 'scoped', 'in_delivery'].includes(r.status)) throw conflict('Units cannot be added to a closed request');
      if (r.channel === 'hospital_integration' && lines.some((l) => l.service_type === 'assessment')) throw invalid(ASSESSMENT_NOT_CONNECTED);
      await validateLines(q, u, r.client_org_id, lines);
      for (const l of lines) {
        await q.query(`insert into request_lines (request_id, client_org_id, equipment_id, unknown_equipment, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6,$7)`, [
          r.id,
          r.client_org_id,
          l.equipment_id,
          l.unknown_equipment ? JSON.stringify(l.unknown_equipment) : null,
          l.service_type,
          l.problem,
          l.service_location,
        ]);
      }
      await audit(q, u.id, 'request.lines_added', 'request', r.id, r.client_org_id, { count: lines.length }, clientIp(c));
      return c.json({ ok: true }, 201);
    });
  })
  .post('/:id/lines/:lid/link', async (c) => {
    // Unknown equipment: the coordinator links an existing unit or registers it (adding a missing catalog entry, docs/18 §6).
    const u = me(c);
    requirePerm(u, 'equipment.manage');
    const id = param(c, 'id');
    const lid = param(c, 'lid');
    const input = await body(
      c,
      z.object({
        equipment_id: uuid.optional(),
        register: z
          .object({ model_id: uuid.nullable().default(null), manufacturer_name: text(200).optional(), model_name: text(200).optional(), category: text(100).optional(), confirm_new: z.boolean().default(false), serial_no: reqText(100), asset_tag: text(100).default(''), department_id: uuid.nullable().default(null) })
          .optional(),
      }),
    );
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id);
      const [l] = await q.query<{ status: string }>('select status from request_lines where id = $1 and request_id = $2 for update', [lid, r.id]);
      if (!l) throw notFound('Line');
      if (l.status !== 'pending') throw conflict('Only pending lines can be linked');
      let equipmentId = input.equipment_id ?? null;
      if (equipmentId) {
        const [e] = await q.query<{ client_org_id: string }>('select client_org_id from client_equipment where id = $1', [equipmentId]);
        if (!e || e.client_org_id !== r.client_org_id) throw invalid('The unit was not found for this client');
      } else if (input.register) {
        const m = await resolveModel(q, u, input.register);
        const [e] = await q.query<{ id: string }>(
          `insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag, status, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [r.client_org_id, r.site_id, input.register.department_id, m.model_id, input.register.serial_no, input.register.asset_tag, 'active', u.id],
        );
        equipmentId = e!.id;
      } else throw invalid('Choose a unit or register it');
      await q.query('update request_lines set equipment_id = $2 where id = $1', [lid, equipmentId]);
      await audit(q, u.id, 'request.line_linked', 'request_line', lid, r.client_org_id, { equipment_id: equipmentId }, clientIp(c));
      return c.json({ ok: true, equipment_id: equipmentId });
    });
  })
  .post('/:id/lines/:lid/cancel', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const lid = param(c, 'lid');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (isProvider(u)) requirePerm(u, 'requests.manage');
      else if (!hasAuthority(u, 'requester', r.site_id)) throw forbidden();
      const [l] = await q.query<{ status: string }>('select status from request_lines where id = $1 and request_id = $2 for update', [lid, r.id]);
      if (!l) throw notFound('Line');
      if (l.status !== 'pending') throw conflict('An authorized line is cancelled through its job, not here');
      await q.query(`update request_lines set status = 'cancelled', status_reason = $2 where id = $1`, [lid, reason]);
      await audit(q, u.id, 'request.line_cancelled', 'request_line', lid, r.client_org_id, { reason }, clientIp(c));
      await refreshRequestStatus(q, r.id);
      return c.json({ ok: true });
    });
  })
  /** The office chooses the procedure (worklist) for a line while it is pending (docs/19 §2). */
  .put('/:id/lines/:lid/procedure', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage', 'jobs.assign');
    const id = param(c, 'id');
    const lid = param(c, 'lid');
    const { procedure_id } = await body(c, z.object({ procedure_id: z.string().uuid().nullable() }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      const [l] = await q.query<{ status: string; service_type: string } & UnitKind>(
        `select l.status, l.service_type, m.category, e.model_id from request_lines l left join client_equipment e on e.id = l.equipment_id left join models m on m.id = e.model_id where l.id = $1 and l.request_id = $2`,
        [lid, r.id],
      );
      if (!l) throw notFound('Request line');
      if (l.status !== 'pending') throw conflict('The checklist of an authorized line is changed on its job');
      if (procedure_id) {
        const why = await procedureFits(q, procedure_id, l.service_type, l);
        if (why) throw invalid(why);
      }
      await q.query('update request_lines set procedure_id = $2 where id = $1', [lid, procedure_id]);
      await audit(q, u.id, 'request.line_procedure_set', 'request', r.id, r.client_org_id, { line_id: lid, procedure_id }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/scope', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (r.status !== 'submitted') throw conflict('Only a submitted request can be scoped');
      const [unlinked] = await q.query<{ n: number }>(`select count(*) as n from request_lines where request_id = $1 and status = 'pending' and equipment_id is null`, [r.id]);
      if (unlinked!.n > 0) throw invalid('Link or register every unknown unit (or cancel its line) before accepting the scope');
      // The procedure is decided by the office, not by the technician on site (docs/21 §2). The one obvious
      // procedure is filled in; lines with several or none are reported, and their jobs cannot start until set.
      const pending = await q.query<{ id: string; service_type: string; procedure_id: string | null; category: string | null; model_id: string | null; unit: string }>(
        `select l.id, l.service_type, l.procedure_id, m.category, e.model_id, coalesce(f.name || ' ', '') || coalesce(m.name, '') || ' SN ' || coalesce(e.serial_no, '') as unit
           from request_lines l join client_equipment e on e.id = l.equipment_id left join models m on m.id = e.model_id left join manufacturers f on f.id = m.manufacturer_id
          where l.request_id = $1 and l.status = 'pending' order by l.created_at, l.id`,
        [r.id],
      );
      const gaps: string[] = [];
      for (const l of pending) {
        if (l.procedure_id) continue;
        const d = await defaultProcedure(q, l.service_type, l);
        if (d.id) await q.query('update request_lines set procedure_id = $2 where id = $1', [l.id, d.id]);
        else gaps.push(d.choices > 1 ? `${l.unit}: ${d.choices} service checklists apply; choose one` : `${l.unit}: no published service checklist applies; ask the Technical reviewer`);
      }
      await q.query(`update service_requests set status = 'scoped', updated_at = now() where id = $1`, [r.id]);
      await audit(q, u.id, 'request.scoped', 'request', r.id, r.client_org_id, { procedure_gaps: gaps }, clientIp(c));
      return c.json({ ok: true, procedure_gaps: gaps });
    });
  })
  .post('/:id/decline', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      const [auth] = await q.query<{ n: number }>(`select count(*) as n from request_lines where request_id = $1 and status = 'authorized'`, [r.id]);
      if (auth!.n > 0 || !['submitted', 'needs_clarification', 'scoped'].includes(r.status)) throw conflict('A request with authorized work cannot be declined');
      await q.query(`update service_requests set status = 'declined', status_reason = $2, updated_at = now() where id = $1`, [r.id, reason]);
      await q.query(`update request_lines set status = 'cancelled', status_reason = 'Request declined' where request_id = $1 and status = 'pending'`, [r.id]);
      await q.query(`insert into request_messages (request_id, client_org_id, author_user_id, visibility, body) values ($1,$2,$3,'client',$4)`, [r.id, r.client_org_id, u.id, `Request declined: ${reason}`]);
      await notify(q, await clientUsersWith(q, r.client_org_id, 'requester', r.site_id), `Request ${r.number} was declined`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      await audit(q, u.id, 'request.declined', 'request', r.id, r.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/withdraw', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (isProvider(u) || !hasAuthority(u, 'requester', r.site_id)) throw forbidden();
      const [auth] = await q.query<{ n: number }>(`select count(*) as n from request_lines where request_id = $1 and status = 'authorized'`, [r.id]);
      if (auth!.n > 0 || !['submitted', 'needs_clarification', 'scoped'].includes(r.status)) throw conflict('Work is already authorized; ask the provider to cancel specific jobs');
      await q.query(`update service_requests set status = 'withdrawn', status_reason = $2, updated_at = now() where id = $1`, [r.id, reason]);
      await q.query(`update request_lines set status = 'cancelled', status_reason = 'Request withdrawn' where request_id = $1 and status = 'pending'`, [r.id]);
      await q.query(`update quotation_revisions set status = 'superseded' where quotation_id in (select id from quotations where request_id = $1) and status in ('draft','pending_internal_approval','issued','revision_requested')`, [r.id]);
      await notify(q, await providerUsersWith(q, 'requests.manage', r.client_org_id), `Request ${r.number} was withdrawn`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      await audit(q, u.id, 'request.withdrawn', 'request', r.id, r.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Diagnosis / assessment terms agreed at intake (docs/23): the arrangement and the authorized diagnostic scope. */
  .put('/:id/lines/:lid/assessment-terms', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const lid = param(c, 'lid');
    const input = await body(c, z.object({ arrangement: z.enum(ASSESSMENT_ARRANGEMENTS), scope_conditions: reqText(2000), disassembly_allowed: z.boolean().default(false) }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (r.channel === 'hospital_integration') throw invalid(ASSESSMENT_NOT_CONNECTED);
      const [l] = await q.query<{ status: string; service_type: string }>('select status, service_type from request_lines where id = $1 and request_id = $2 for update', [lid, r.id]);
      if (!l) throw notFound('Line');
      if (l.service_type !== 'assessment') throw invalid('Assessment terms apply to a diagnosis / assessment line only');
      if (l.status !== 'pending') throw conflict('The assessment is already authorized; its terms are part of the record');
      await q.query('update request_lines set assessment_terms = $2 where id = $1', [lid, JSON.stringify(input)]);
      await audit(q, u.id, 'request.assessment_terms_set', 'request', r.id, r.client_org_id, { line_id: lid, ...input }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * The client's permission to assess, recorded on their behalf (docs/23). Authorizes the assessment only: a free
   * assessment by this consent, one under a service agreement by its contract. A diagnostic fee is chargeable and
   * is authorized by the accepted quotation instead. Never repair, parts or further charges.
   */
  .post('/:id/lines/:lid/assessment-consent', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const lid = param(c, 'lid');
    const input = await body(
      c,
      z.object({
        authority_id: uuid.nullable().default(null),
        given_by_name: text(200).default(''),
        channel: z.enum(DECISION_CHANNELS),
        consent_date: isoDate,
        evidence_file_id: uuid.nullable().default(null),
        contract_id: uuid.nullable().default(null),
        note: text(2000).default(''),
      }),
    );
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      if (r.channel === 'hospital_integration') throw invalid(ASSESSMENT_NOT_CONNECTED);
      const [l] = await q.query<{ status: string; service_type: string; assessment_terms: { arrangement: string; scope_conditions: string; disassembly_allowed: boolean } | null }>(
        'select status, service_type, assessment_terms from request_lines where id = $1 and request_id = $2 for update',
        [lid, r.id],
      );
      if (!l) throw notFound('Line');
      if (l.service_type !== 'assessment') throw invalid('Consent to assess applies to a diagnosis / assessment line only');
      if (l.status !== 'pending') throw conflict('This assessment is already authorized (or cancelled)');
      const terms = l.assessment_terms;
      if (!terms) throw invalid('Record the arrangement and the authorized scope first');
      if (terms.arrangement === 'diagnostic_fee') throw invalid('A diagnostic fee is chargeable: quote it; the client’s acceptance of the quotation authorizes the assessment');
      if (input.consent_date > manilaDate(svc(c).now())) throw invalid('The consent date cannot be in the future', { consent_date: 'Future date' });
      let givenBy = input.given_by_name.trim();
      if (input.authority_id) {
        const [a] = await q.query<{ full_name: string; site_id: string | null }>(
          `select u.full_name, a.site_id from client_authorities a join users u on u.id = a.user_id where a.id = $1 and a.client_org_id = $2 and a.revoked_at is null
             and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3)`,
          [input.authority_id, r.client_org_id, input.consent_date],
        );
        if (!a || (a.site_id && a.site_id !== r.site_id)) throw invalid('The named contact held no designation for this site on the consent date');
        givenBy = a.full_name;
      }
      if (!givenBy) throw invalid('Name the client person who gave permission to assess', { given_by_name: 'Required' });
      if (input.evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'request' and owner_id = $2 and removed_at is null`, [input.evidence_file_id, r.id]);
        if (!f) throw invalid('The evidence must be a file of this request');
      }
      let jobIds: string[];
      let contractRef: string | null = null;
      if (terms.arrangement === 'service_agreement') {
        if (!input.contract_id) throw invalid('Choose the service agreement that covers the assessment', { contract_id: 'Required' });
        const [ct] = await q.query<{ client_org_id: string; service_types: string[]; site_id: string | null; start_date: string; end_date: string; ref_no: string }>('select * from contracts where id = $1', [input.contract_id]);
        if (!ct || ct.client_org_id !== r.client_org_id) throw invalid('The contract does not belong to this client');
        const today = manilaDate(svc(c).now());
        if (today < ct.start_date || today > ct.end_date) throw invalid(`Contract ${ct.ref_no} is not in force today`);
        if (ct.site_id && ct.site_id !== r.site_id) throw invalid(`Contract ${ct.ref_no} does not cover this site`);
        if (!ct.service_types.includes('assessment')) throw invalid(`Contract ${ct.ref_no} does not cover diagnosis / assessment; quote a diagnostic fee or record a free assessment`);
        contractRef = ct.ref_no;
        jobIds = await createJobsForLines(q, u.id, [lid], { kind: 'contract', contract_id: input.contract_id });
      } else {
        jobIds = await createJobsForLines(q, u.id, [lid], { kind: 'assessment_consent' });
      }
      await q.query(
        `insert into assessment_consents (request_line_id, job_id, client_org_id, arrangement, contract_id, given_by_name, authority_id, channel, consent_date, evidence_file_id, scope_conditions, disassembly_allowed, note, recorded_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [lid, jobIds[0], r.client_org_id, terms.arrangement, terms.arrangement === 'service_agreement' ? input.contract_id : null, givenBy, input.authority_id, input.channel, input.consent_date, input.evidence_file_id, terms.scope_conditions, terms.disassembly_allowed, input.note, u.id],
      );
      await audit(q, u.id, 'request.assessment_consent_recorded', 'request', r.id, r.client_org_id, { line_id: lid, job_id: jobIds[0], arrangement: terms.arrangement, contract: contractRef, given_by: givenBy, channel: input.channel, consent_date: input.consent_date }, clientIp(c));
      await notify(q, await providerUsersWith(q, 'jobs.assign', r.client_org_id), `Assessment authorized on ${r.number}: assign a technician`, `/jobs/${jobIds[0]}`, 'job', jobIds[0]!, r.client_org_id);
      return c.json({ ok: true, job_ids: jobIds }, 201);
    });
  })
  .post('/:id/authorize-by-contract', async (c) => {
    // Contract-covered work: authorization basis is the recorded contract, never an implied bypass.
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const { line_ids, contract_id } = await body(c, z.object({ line_ids: z.array(uuid).min(1), contract_id: uuid }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, id, true);
      const [ct] = await q.query<{ client_org_id: string; service_types: string[]; site_id: string | null; start_date: string; end_date: string; ref_no: string }>('select * from contracts where id = $1', [contract_id]);
      if (!ct || ct.client_org_id !== r.client_org_id) throw invalid('The contract does not belong to this client');
      const today = manilaDate(svc(c).now());
      if (today < ct.start_date || today > ct.end_date) throw invalid(`Contract ${ct.ref_no} is not in force today`);
      if (ct.site_id && ct.site_id !== r.site_id) throw invalid(`Contract ${ct.ref_no} does not cover this site`);
      const lines = await q.query<{ id: string; service_type: string }>(`select id, service_type from request_lines where request_id = $1 and id = any($2::uuid[])`, [r.id, line_ids]);
      if (lines.length !== line_ids.length) throw notFound('Line');
      const uncovered = lines.filter((l) => !ct.service_types.includes(l.service_type));
      if (uncovered.length) throw invalid(`Contract ${ct.ref_no} does not cover: ${[...new Set(uncovered.map((l) => l.service_type))].join(', ')}. Issue a quotation instead.`);
      const jobs = await createJobsForLines(q, u.id, line_ids, { kind: 'contract', contract_id });
      await audit(q, u.id, 'request.authorized_by_contract', 'request', r.id, r.client_org_id, { contract: ct.ref_no, lines: line_ids }, clientIp(c));
      await notify(q, await clientUsersWith(q, r.client_org_id, 'requester', r.site_id), `Work on ${r.number} is authorized under contract ${ct.ref_no}`, `/requests/${r.id}`, 'request', r.id, r.client_org_id);
      return c.json({ ok: true, job_ids: jobs });
    });
  });

