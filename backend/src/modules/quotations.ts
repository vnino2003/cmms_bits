import { Hono } from 'hono';
import { z } from 'zod';
import { ASSESSMENT_CONCLUSION_LABEL, DECISION_CHANNELS, SERVICE_TYPE_LABEL, computeQuoteTotals, manilaDate, quoteAcceptable, type AssessmentConclusion, type AssessmentFindings, type ServiceType } from '@bsp/shared';
import { assertInScope, assertNotConnectedCase, authorityFor, canReadQuotations, isProvider, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { issueQuotationDocument } from '../core/documents';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { getSettings, type Settings } from '../core/settings';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { createJobsForLines, loadRequest, refreshRequestStatus } from './requests';

interface RevRow {
  id: string;
  quotation_id: string;
  client_org_id: string;
  rev_no: number;
  status: string;
  valid_until: string;
  prepared_by: string | null;
  internal_approved_by: string | null;
  request_id: string;
  site_id: string;
  number: string;
  is_variation: boolean;
  variation_job_id: string | null;
  total_cents: number;
}

async function loadRev(q: Queryable, u: CurrentUser, id: string, lock = false): Promise<RevRow> {
  const [r] = await q.query<RevRow>(
    `select qr.*, qt.request_id, qt.number, qt.is_variation, qt.variation_job_id, sr.site_id from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id
       join service_requests sr on sr.id = qt.request_id where qr.id = $1${lock ? ' for update of qr' : ''}`,
    [id],
  );
  assertInScope(u, r, 'Quotation');
  if (!isProvider(u) && ['draft', 'pending_internal_approval'].includes(r!.status)) throw notFound('Quotation');
  return r!;
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

async function newDraft(q: Queryable, u: CurrentUser, quotationId: string, orgId: string, revNo: number, lines: { request_line_id: string | null; description: string; qty: number; unit_price_cents: number }[], now: Date, copyFrom?: Record<string, any>) {
  const s = await getSettings(q);
  const [rev] = await q.query<{ id: string }>(
    `insert into quotation_revisions (quotation_id, client_org_id, rev_no, valid_until, vat_rate_bp, prepared_by, terms, scope_notes, exclusions, turnaround, internal_notes, discount_cents)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [
      quotationId,
      orgId,
      revNo,
      addDays(manilaDate(now), s.quotation_validity_days),
      s.vat_rate_bp,
      u.id,
      copyFrom?.terms ?? '',
      copyFrom?.scope_notes ?? '',
      copyFrom?.exclusions ?? '',
      copyFrom?.turnaround ?? '',
      copyFrom?.internal_notes ?? '',
      copyFrom?.discount_cents ?? 0,
    ],
  );
  let pos = 0;
  for (const l of lines) {
    await q.query('insert into quote_lines (revision_id, request_line_id, description, qty, unit_price_cents, line_total_cents, position) values ($1,$2,$3,$4,$5,$6,$7)', [
      rev!.id,
      l.request_line_id,
      l.description,
      l.qty,
      l.unit_price_cents,
      l.qty * l.unit_price_cents,
      pos++,
    ]);
  }
  await recompute(q, rev!.id);
  return rev!.id;
}

/** Why this revision needs a Service manager's pricing approval before issue (null: it may be issued directly). */
export function approvalReason(s: Settings, rev: { subtotal_cents: number | string; discount_cents: number | string; total_cents: number | string }): string | null {
  if (s.quotation_internal_approval_required) return 'Company policy: every quotation is approved before issue';
  const sub = Number(rev.subtotal_cents), disc = Number(rev.discount_cents), total = Number(rev.total_cents);
  if (s.quotation_approval_discount_pct > 0 && sub > 0 && disc * 100 > sub * s.quotation_approval_discount_pct) return `Discount above ${s.quotation_approval_discount_pct}% of the subtotal`;
  if (s.quotation_approval_total_cents > 0 && total >= s.quotation_approval_total_cents) return `Total at or above ₱${(s.quotation_approval_total_cents / 100).toLocaleString('en-PH')}`;
  return null;
}

async function recompute(q: Queryable, revId: string) {
  const [rev] = await q.query<{ discount_cents: number; vat_rate_bp: number }>('select discount_cents, vat_rate_bp from quotation_revisions where id = $1', [revId]);
  const lines = await q.query<{ qty: number; unit_price_cents: number }>('select qty, unit_price_cents from quote_lines where revision_id = $1', [revId]);
  let t;
  try {
    t = computeQuoteTotals(lines.map((l) => ({ qty: Number(l.qty), unit_price_cents: Number(l.unit_price_cents) })), Number(rev!.discount_cents), rev!.vat_rate_bp);
  } catch (e) {
    throw invalid((e as Error).message);
  }
  await q.query('update quotation_revisions set subtotal_cents = $2, vat_cents = $3, total_cents = $4 where id = $1', [revId, t.subtotal_cents, t.vat_cents, t.total_cents]);
  return t;
}

/** Accepting binds the exact revision: its request lines become authorized jobs; a variation releases its job. */
async function applyAcceptance(q: Queryable, actor: string, rev: RevRow) {
  await q.query(`update quotation_revisions set status = 'superseded' where quotation_id = $1 and id <> $2 and status in ('draft','pending_internal_approval','issued','revision_requested')`, [rev.quotation_id, rev.id]);
  await q.query(`insert into billing_records (client_org_id, quotation_revision_id) values ($1,$2) on conflict do nothing`, [rev.client_org_id, rev.id]);
  if (rev.is_variation && rev.variation_job_id) {
    const [j] = await q.query<{ status: string; status_before_hold: string | null; hold_reason: string | null }>('select status, status_before_hold, hold_reason from service_jobs where id = $1 for update', [rev.variation_job_id]);
    if (j?.status === 'on_hold' && j.hold_reason === 'waiting_client_authorization') {
      await q.query(`update service_jobs set status = coalesce(status_before_hold, 'in_progress'), hold_reason = null, hold_note = null, status_before_hold = null, version = version + 1, updated_at = now() where id = $1`, [rev.variation_job_id]);
    }
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'variation_authorized',$4,true,$5)`, [
      rev.variation_job_id,
      rev.client_org_id,
      actor,
      `Variation ${rev.number} Rev ${rev.rev_no} authorized`,
      JSON.stringify({ quotation_revision_id: rev.id }),
    ]);
    return [];
  }
  const lineIds = (await q.query<{ request_line_id: string }>(`select distinct request_line_id from quote_lines where revision_id = $1 and request_line_id is not null`, [rev.id])).map((r) => r.request_line_id);
  const pending = (await q.query<{ id: string }>(`select id from request_lines where id = any($1::uuid[]) and status = 'pending'`, [lineIds])).map((r) => r.id);
  return createJobsForLines(q, actor, pending, { kind: 'quotation', quotation_revision_id: rev.id });
}

const linesSchema = z.array(z.object({ request_line_id: uuid.nullable().default(null), description: reqText(1000), qty: z.number().int().positive().max(100000), unit_price_cents: z.number().int().min(0).max(10_000_000_000) })).min(1).max(500);

export const quotationRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    requireRead(canReadQuotations(u));
    const org = c.req.query('client_org_id') ?? '';
    if (org && !uuid.safeParse(org).success) throw invalid('Unknown filter');
    return tx(c, async (q) => {
      const params: unknown[] = [org];
      const rows = await q.query(
        `select qt.id, qt.number, qt.is_variation, qt.client_org_id, o.name as client_name, r.number as request_number, qr.id as revision_id, qr.rev_no, qr.status, qr.total_cents, qr.valid_until, qr.issued_at
           from quotations qt join client_orgs o on o.id = qt.client_org_id join service_requests r on r.id = qt.request_id
           join lateral (select * from quotation_revisions x where x.quotation_id = qt.id ${isProvider(u) ? '' : `and x.status not in ('draft','pending_internal_approval')`} order by x.rev_no desc limit 1) qr on true
          where ($1 = '' or qt.client_org_id = nullif($1,'')::uuid) and ${scopeClause(u, params, 'qt.client_org_id', 'r.site_id')} order by qt.created_at desc limit 300`,
        params,
      );
      return c.json({ items: rows });
    });
  })
  .post('/from-request/:rid', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const rid = param(c, 'rid');
    const { line_ids } = await body(c, z.object({ line_ids: z.array(uuid).optional() }));
    return tx(c, async (q) => {
      const r = await loadRequest(q, u, rid, true);
      if (!['scoped', 'in_delivery'].includes(r.status)) throw conflict('Accept the request scope before quoting');
      const params: unknown[] = [r.id];
      let filter = '';
      if (line_ids?.length) {
        params.push(line_ids);
        filter = ' and l.id = any($2::uuid[])';
      }
      const found = await q.query<{ id: string; service_type: string; serial_no: string; model: string; manufacturer: string; equipment_id: string | null; assessment_terms: { arrangement: string; scope_conditions: string } | null }>(
        `select l.id, l.service_type, l.equipment_id, l.assessment_terms, e.serial_no, m.name as model, f.name as manufacturer from request_lines l join client_equipment e on e.id = l.equipment_id
           join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where l.request_id = $1 and l.status = 'pending'${filter} order by l.created_at`,
        params,
      );
      // Without a selection, assessments authorized by consent or agreement are simply not part of the quotation.
      const lines = line_ids?.length ? found : found.filter((l) => l.service_type !== 'assessment' || l.assessment_terms?.arrangement === 'diagnostic_fee');
      if (!lines.length) throw invalid('There are no pending, linked lines to quote');
      // A free assessment or one under an agreement is never quoted at zero just to create a job (docs/23).
      const notFee = lines.filter((l) => l.service_type === 'assessment' && l.assessment_terms?.arrangement !== 'diagnostic_fee');
      if (notFee.length) throw invalid('An assessment is quoted only when a diagnostic fee was agreed: record the consent for a free assessment, or use the service agreement');
      const [open] = await q.query<{ n: number }>(
        `select count(*) as n from quote_lines ql join quotation_revisions qr on qr.id = ql.revision_id where ql.request_line_id = any($1::uuid[]) and qr.status in ('draft','pending_internal_approval','issued')`,
        [lines.map((l) => l.id)],
      );
      if (open!.n > 0) throw conflict('Some of these lines are already on an open quotation; revise that quotation instead');
      const now = svc(c).now();
      const number = await nextNumber(q, 'quotation', now);
      const [qt] = await q.query<{ id: string }>('insert into quotations (number, client_org_id, request_id, created_by) values ($1,$2,$3,$4) returning id', [number, r.client_org_id, r.id, u.id]);
      const revId = await newDraft(
        q,
        u,
        qt!.id,
        r.client_org_id,
        0,
        lines.map((l) => ({
          request_line_id: l.id,
          description:
            l.service_type === 'assessment'
              ? `Diagnostic fee — diagnosis / assessment of ${l.manufacturer} ${l.model}, S/N ${l.serial_no} (inspect and test only: ${l.assessment_terms?.scope_conditions ?? ''}). Repair, parts and other work are not included.`
              : `${SERVICE_TYPE_LABEL[l.service_type as ServiceType]} — ${l.manufacturer} ${l.model}, S/N ${l.serial_no}`,
          qty: 1,
          unit_price_cents: 0,
        })),
        now,
      );
      await audit(q, u.id, 'quotation.created', 'quotation', qt!.id, r.client_org_id, { number, lines: lines.length }, clientIp(c));
      return c.json({ id: qt!.id, number, revision_id: revId }, 201);
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    requireRead(canReadQuotations(u));
    return tx(c, async (q) => {
      const [qt] = await q.query<{ client_org_id: string; site_id: string; id: string }>(
        `select qt.*, o.name as client_name, r.number as request_number, r.site_id, j.number as variation_job_number from quotations qt join client_orgs o on o.id = qt.client_org_id
           join service_requests r on r.id = qt.request_id left join service_jobs j on j.id = qt.variation_job_id where qt.id = $1`,
        [id],
      );
      assertInScope(u, qt, 'Quotation');
      const revisions = await q.query<Record<string, any>>(
        `select qr.*, pu.full_name as prepared_by_name, au.full_name as internal_approved_by_name, iu.full_name as issued_by_name, du.full_name as decided_by_name, ru.full_name as recorded_by_name,
                (select d.id from documents d where d.quotation_revision_id = qr.id limit 1) as document_id,
                (select d.file_id from documents d where d.quotation_revision_id = qr.id limit 1) as document_file_id,
                (select json_build_object('id', d.id, 'number', d.number, 'revision', d.revision, 'status', d.status) from documents d where d.quotation_revision_id = qr.id limit 1) as document
           from quotation_revisions qr left join users pu on pu.id = qr.prepared_by left join users au on au.id = qr.internal_approved_by left join users iu on iu.id = qr.issued_by
           left join users du on du.id = qr.decided_by_user_id left join users ru on ru.id = qr.recorded_by
          where qr.quotation_id = $1 ${isProvider(u) ? '' : `and qr.status not in ('draft','pending_internal_approval')`} order by qr.rev_no`,
        [id],
      );
      const st = await getSettings(q);
      for (const r of revisions) {
        r.approval_reason = ['draft', 'pending_internal_approval'].includes(r.status) ? approvalReason(st, r as any) : null;
        r.lines = await q.query('select id, request_line_id, description, qty, unit_price_cents, line_total_cents from quote_lines where revision_id = $1 order by position, id', [r.id]);
        if (!isProvider(u)) delete r.internal_notes;
      }
      const today = manilaDate(svc(c).now());
      const [rq] = await q.query<{ channel: string }>('select channel from service_requests where id = (select request_id from quotations where id = $1)', [id]);
      const connected = rq?.channel === 'hospital_integration';
      const canDecide = !isProvider(u) && !connected && Boolean(authorityFor(u, 'approver', qt!.site_id));
      return c.json({ quotation: qt, revisions, today, can_decide: canDecide, connected_case: connected });
    });
  })
  .put('/revisions/:rid', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const rid = param(c, 'rid');
    const input = await body(
      c,
      z.object({
        valid_until: isoDate,
        terms: text(8000).default(''),
        scope_notes: text(8000).default(''),
        exclusions: text(4000).default(''),
        turnaround: text(1000).default(''),
        internal_notes: text(4000).default(''),
        discount_cents: z.number().int().min(0),
        lines: linesSchema,
      }),
    );
    return tx(c, async (q) => {
      const rev = await loadRev(q, u, rid, true);
      if (rev.status !== 'draft') throw conflict('Only a draft revision can be edited; create a new revision');
      if (input.valid_until < manilaDate(svc(c).now())) throw invalid('Valid-until date is in the past');
      // Lines may only point at this request's pending lines.
      const ids = input.lines.map((l) => l.request_line_id).filter((x): x is string => Boolean(x));
      if (ids.length) {
        const ok = await q.query(`select id from request_lines where request_id = $1 and id = any($2::uuid[])`, [rev.request_id, ids]);
        if (ok.length !== new Set(ids).size) throw invalid('A line refers to a unit outside this request');
      }
      await q.query('delete from quote_lines where revision_id = $1', [rid]);
      let pos = 0;
      for (const l of input.lines) {
        await q.query('insert into quote_lines (revision_id, request_line_id, description, qty, unit_price_cents, line_total_cents, position) values ($1,$2,$3,$4,$5,$6,$7)', [
          rid,
          l.request_line_id,
          l.description,
          l.qty,
          l.unit_price_cents,
          l.qty * l.unit_price_cents,
          pos++,
        ]);
      }
      await q.query(
        'update quotation_revisions set valid_until = $2, terms = $3, scope_notes = $4, exclusions = $5, turnaround = $6, internal_notes = $7, discount_cents = $8 where id = $1',
        [rid, input.valid_until, input.terms, input.scope_notes, input.exclusions, input.turnaround, input.internal_notes, input.discount_cents],
      );
      const totals = await recompute(q, rid);
      return c.json({ ok: true, totals });
    });
  })
  .post('/revisions/:rid/submit-internal', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const rid = param(c, 'rid');
    return tx(c, async (q) => {
      const rev = await loadRev(q, u, rid, true);
      if (rev.status !== 'draft') throw conflict('Only a draft can be submitted');
      await q.query(`update quotation_revisions set status = 'pending_internal_approval' where id = $1`, [rid]);
      await notify(q, await providerUsersWith(q, 'quotations.approve_internal', rev.client_org_id), `Quotation ${rev.number} Rev ${rev.rev_no} awaits pricing approval`, `/quotations/${rev.quotation_id}`, 'quotation', rev.quotation_id, rev.client_org_id);
      await audit(q, u.id, 'quotation.submitted_internal', 'quotation_revision', rid, rev.client_org_id, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/revisions/:rid/internal-decision', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.approve_internal');
    const rid = param(c, 'rid');
    const { decision, note } = await body(c, z.object({ decision: z.enum(['approve', 'return']), note: text(2000).default('') }));
    return tx(c, async (q) => {
      const rev = await loadRev(q, u, rid, true);
      if (rev.status !== 'pending_internal_approval') throw conflict('Nothing awaits approval');
      if (rev.prepared_by === u.id) throw forbidden('The person who prepared the quotation cannot approve its pricing');
      if (decision === 'approve') await q.query(`update quotation_revisions set internal_approved_by = $2, internal_approved_at = now() where id = $1`, [rid, u.id]);
      else {
        if (!note) throw invalid('Give the reason for returning it');
        await q.query(`update quotation_revisions set status = 'draft', internal_notes = internal_notes || E'\\n[Returned] ' || $2 where id = $1`, [rid, note]);
      }
      await audit(q, u.id, `quotation.internal_${decision}`, 'quotation_revision', rid, rev.client_org_id, { note }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/revisions/:rid/issue', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const rid = param(c, 'rid');
    return tx(c, async (q) => {
      const rev = await loadRev(q, u, rid, true);
      const s = await getSettings(q);
      if (!['draft', 'pending_internal_approval'].includes(rev.status)) throw conflict('Already issued');
      // Ordinary quotations are issued directly; an exception (policy, discount, amount, or the
      // coordinator's own request) waits for a Service manager's approval (docs/18 §4).
      const [cur] = await q.query<{ subtotal_cents: number; discount_cents: number; total_cents: number }>('select subtotal_cents, discount_cents, total_cents from quotation_revisions where id = $1', [rid]);
      const why = approvalReason(s, cur!);
      if (rev.status === 'pending_internal_approval' && !rev.internal_approved_by) throw conflict('This quotation is waiting for the Service manager’s pricing approval');
      if (why && !rev.internal_approved_by) throw conflict(`Needs the Service manager’s pricing approval before issue: ${why}`);
      const lines = await q.query<{ unit_price_cents: number }>('select unit_price_cents from quote_lines where revision_id = $1', [rid]);
      if (!lines.length) throw invalid('Add at least one line');
      if (rev.valid_until < manilaDate(svc(c).now())) throw invalid('Valid-until date is in the past');
      const now = svc(c).now();
      await q.query(`update quotation_revisions set status = 'issued', issued_by = $2, issued_at = $3 where id = $1`, [rid, u.id, now]);
      // Earlier undecided revisions no longer stand; an accepted one can never be replaced.
      await q.query(`update quotation_revisions set status = 'superseded' where quotation_id = $1 and id <> $2 and status in ('issued','revision_requested','draft','pending_internal_approval')`, [rev.quotation_id, rid]);
      const doc = await issueQuotationDocument(q, svc(c).config.uploadDir, u, rid, now);
      await notify(q, await clientUsersWith(q, rev.client_org_id, 'approver', rev.site_id), `Quotation ${rev.number} Rev ${rev.rev_no} awaits your decision`, `/quotations/${rev.quotation_id}`, 'quotation', rev.quotation_id, rev.client_org_id);
      await audit(q, u.id, 'quotation.issued', 'quotation_revision', rid, rev.client_org_id, { number: rev.number, rev: rev.rev_no, document_id: doc.id, sha256: doc.sha256 }, clientIp(c));
      return c.json({ ok: true, document_id: doc.id });
    });
  })
  .post('/:id/revise', async (c) => {
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [qt] = await q.query<{ client_org_id: string; id: string }>('select * from quotations where id = $1 for update', [id]);
      assertInScope(u, qt, 'Quotation');
      const revs = await q.query<Record<string, any>>('select * from quotation_revisions where quotation_id = $1 order by rev_no desc', [id]);
      if (revs.some((r) => r.status === 'accepted')) throw conflict('An accepted quotation cannot be revised; additional work needs a variation');
      if (revs.some((r) => ['draft', 'pending_internal_approval'].includes(r.status))) throw conflict('A draft revision already exists');
      const latest = revs[0]!;
      const lines = await q.query<{ request_line_id: string | null; description: string; qty: number; unit_price_cents: number }>('select request_line_id, description, qty, unit_price_cents from quote_lines where revision_id = $1 order by position', [latest.id]);
      const revId = await newDraft(q, u, id, qt!.client_org_id, latest.rev_no + 1, lines.map((l) => ({ ...l, qty: Number(l.qty), unit_price_cents: Number(l.unit_price_cents) })), svc(c).now(), latest);
      await audit(q, u.id, 'quotation.revision_started', 'quotation', id, qt!.client_org_id, { rev_no: latest.rev_no + 1 }, clientIp(c));
      return c.json({ revision_id: revId }, 201);
    });
  })
  .post('/revisions/:rid/record-client-authorization', async (c) => {
    // Recorded ON BEHALF OF the client (docs/09 §3): the provider records the client's actual decision,
    // never a client click and never the provider approving its own offer. Sending the quotation by
    // e-mail never accepts it. Acceptance needs the named approver (designation in force on the decision
    // date), the channel, the date and supporting evidence (PO, signed quotation or written approval).
    const u = me(c);
    requirePerm(u, 'quotations.manage');
    const rid = param(c, 'rid');
    const input = await body(
      c,
      z.object({
        decision: z.enum(['accept', 'decline', 'request_revision']).default('accept'),
        method: z.enum(['purchase_order', 'signed_quotation', 'written_approval']).optional(),
        authority_id: uuid.nullable().default(null),
        contact_name: text(200).default(''),
        channel: z.enum(DECISION_CHANNELS),
        decision_date: isoDate,
        po_number: text(100).default(''),
        evidence_file_id: uuid.nullable().default(null),
        note: text(2000).default(''),
        confirm_total_cents: z.number().int().optional(),
      }),
    );
    return tx(c, async (q) => {
      const rev = await loadRev(q, u, rid, true);
      await assertNotConnectedCase(q, rev.request_id, 'The client authorization');
      const today = manilaDate(svc(c).now());
      if (input.decision_date > today) throw invalid('The decision date cannot be in the future', { decision_date: 'Future date' });
      const [iss] = await q.query<{ d: string | null }>('select issued_at::date::text as d from quotation_revisions where id = $1', [rid]);
      if (iss?.d && input.decision_date < iss.d) throw invalid('The decision date is before this revision was issued', { decision_date: 'Before issue' });
      if (input.confirm_total_cents !== undefined && input.confirm_total_cents !== Number(rev.total_cents)) throw conflict('The quotation changed since you opened it; reload and review again');
      let contactUser: string | null = null;
      let contactName = input.contact_name;
      if (input.authority_id) {
        const [a] = await q.query<{ user_id: string; site_id: string | null; full_name: string }>(
          `select a.user_id, a.site_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.id = $1 and a.client_org_id = $2 and a.kind = 'approver' and a.revoked_at is null
             and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3)`,
          [input.authority_id, rev.client_org_id, input.decision_date],
        );
        if (!a || (a.site_id && a.site_id !== rev.site_id)) throw invalid('The named contact held no approver designation for this site on the decision date');
        contactUser = a.user_id;
        contactName = a.full_name;
      }
      if (input.evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'quotation_revision' and owner_id = $2 and removed_at is null and client_org_id = $3`, [input.evidence_file_id, rid, rev.client_org_id]);
        if (!f) throw invalid('The evidence must be an active file uploaded to this revision');
      }
      if (input.decision === 'accept') {
        const ok = quoteAcceptable({ status: rev.status as never, valid_until: rev.valid_until }, input.decision_date);
        if (!ok.ok) throw conflict(ok.reason!);
        if (!input.method) throw invalid('State the authorization evidence (PO, signed quotation or written approval)', { method: 'Required' });
        if (!input.authority_id) throw invalid('Choose the client contact designated to approve quotations', { authority_id: 'Required' });
        if (input.method === 'purchase_order' && !input.po_number) throw invalid('Enter the purchase order number', { po_number: 'Required' });
        if (!input.evidence_file_id) throw invalid('Upload the PO, signed quotation or written approval to this revision first', { evidence_file_id: 'Required' });
      } else {
        if (rev.status !== 'issued') throw conflict('This revision is not awaiting a decision');
        if (!contactName.trim()) throw invalid('Name the client contact who gave this decision', { contact_name: 'Required' });
        if (!input.note.trim()) throw invalid('Record the reason the client gave', { note: 'Required' });
      }
      const status = input.decision === 'accept' ? 'accepted' : input.decision === 'decline' ? 'declined' : 'revision_requested';
      const method = input.decision === 'accept' ? input.method! : input.decision === 'decline' ? 'recorded_decline' : 'recorded_revision_request';
      await q.query(
        `update quotation_revisions set status = $2, decided_by_user_id = $3, decided_authority_id = $4, decided_at = now(), decision_note = $5, decision_method = $6, po_number = nullif($7,''),
                evidence_file_id = $8, recorded_by = $9, decision_channel = $10, decision_date = $11, decided_contact_name = $12 where id = $1`,
        [rid, status, contactUser, input.authority_id, input.note, method, input.po_number, input.evidence_file_id, u.id, input.channel, input.decision_date, contactName],
      );
      const jobs = input.decision === 'accept' ? await applyAcceptance(q, u.id, rev) : [];
      await assessmentFollowUpDecision(q, u.id, rev, status, contactName, input.note);
      await audit(q, u.id, `quotation.${status}_recorded`, 'quotation_revision', rid, rev.client_org_id, { ...input, contact_name: contactName, recorded_on_behalf: true, jobs }, clientIp(c));
      await notify(q, await providerUsersWith(q, 'quotations.manage', rev.client_org_id), `Quotation ${rev.number} Rev ${rev.rev_no}: client decision recorded (${status.replace('_', ' ')})`, `/quotations/${rev.quotation_id}`, 'quotation', rev.quotation_id, rev.client_org_id);
      if (jobs.length) await notify(q, await providerUsersWith(q, 'jobs.assign', rev.client_org_id), `${jobs.length} job(s) authorized under ${rev.number}`, `/requests/${rev.request_id}`, 'request', rev.request_id, rev.client_org_id);
      return c.json({ ok: true, status, job_ids: jobs });
    });
  });

/** Variation for additional parts/services found during a job: its own quotation; the job waits. */
export async function createVariation(q: Queryable, u: CurrentUser, jobId: string, lines: z.infer<typeof linesSchema>, reason: string, now: Date) {
  const [j] = await q.query<{ client_org_id: string; request_id: string; status: string; number: string }>('select client_org_id, request_id, status, number from service_jobs where id = $1 for update', [jobId]);
  assertInScope(u, j, 'Job');
  if (!['scheduled', 'in_progress', 'returned_for_correction', 'on_hold'].includes(j!.status)) throw conflict('A variation can only be raised on active work');
  const [st] = await q.query<{ service_type: string }>('select service_type from service_jobs where id = $1', [jobId]);
  if (st?.service_type === 'assessment') throw invalid('An assessment does not extend into repair on the spot: record the recommended work in the findings; the repair is quoted after technical review');
  const number = await nextNumber(q, 'quotation', now);
  const [qt] = await q.query<{ id: string }>('insert into quotations (number, client_org_id, request_id, is_variation, variation_job_id, created_by) values ($1,$2,$3,true,$4,$5) returning id', [
    number,
    j!.client_org_id,
    j!.request_id,
    jobId,
    u.id,
  ]);
  const revId = await newDraft(q, u, qt!.id, j!.client_org_id, 0, lines.map((l) => ({ ...l, request_line_id: null })), now, { scope_notes: `Additional work on job ${j!.number}: ${reason}` });
  if (j!.status !== 'on_hold') {
    await q.query(`update service_jobs set status_before_hold = status, status = 'on_hold', hold_reason = 'waiting_client_authorization', hold_note = $2, version = version + 1, updated_at = now() where id = $1`, [jobId, `Variation ${number}`]);
  }
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'variation_raised',$4,true)`, [jobId, j!.client_org_id, u.id, `Variation ${number}: ${reason}`]);
  await notify(q, await providerUsersWith(q, 'quotations.manage', j!.client_org_id), `Variation ${number} needs pricing`, `/quotations/${qt!.id}`, 'quotation', qt!.id, j!.client_org_id);
  return { quotation_id: qt!.id, revision_id: revId, number };
}
export { linesSchema };

/**
 * The client's decision on a repair quotation proposed from an assessment (docs/23). Accepting creates the linked
 * repair job (applyAcceptance); declining cancels the proposed repair line, so the assessment can be completed and
 * the unit's open finding stays visible; a revision request keeps it pending. Recorded on the assessment job too.
 */
async function assessmentFollowUpDecision(q: Queryable, actor: string, rev: RevRow, status: string, contact: string, note: string) {
  const lines = await q.query<{ id: string; origin_job_id: string; status: string; job_number: string; client_org_id: string; request_id: string }>(
    `select l.id, l.origin_job_id, l.status, oj.number as job_number, l.client_org_id, l.request_id from quote_lines ql join request_lines l on l.id = ql.request_line_id
       join service_jobs oj on oj.id = l.origin_job_id where ql.revision_id = $1`,
    [rev.id],
  );
  for (const l of lines) {
    const ref = `${rev.number} Rev ${rev.rev_no}`;
    if (status === 'declined' && l.status === 'pending') {
      await q.query(`update request_lines set status = 'cancelled', status_reason = $2 where id = $1`, [l.id, `Client declined the repair (${ref})`]);
    }
    const [rj] = status === 'accepted' ? await q.query<{ number: string }>('select number from service_jobs where request_line_id = $1', [l.id]) : [];
    const text =
      status === 'accepted'
        ? `Repair quotation ${ref} accepted by ${contact}: repair job ${rj?.number ?? ''} created`
        : status === 'declined'
          ? `Repair quotation ${ref} declined by ${contact}${note ? ': ' + note : ''}. The unit is NOT repaired; complete the assessment report and return.`
          : `Client asked for a revised repair quotation (${ref})${note ? ': ' + note : ''}`;
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,$4,$5,true,$6)`, [
      l.origin_job_id,
      l.client_org_id,
      actor,
      status === 'accepted' ? 'repair_authorized' : status === 'declined' ? 'repair_declined' : 'repair_quote_revision_requested',
      text,
      JSON.stringify({ quotation_revision_id: rev.id, request_line_id: l.id }),
    ]);
    if (status === 'declined') await refreshRequestStatus(q, l.request_id);
  }
}

/**
 * Prepare the repair quotation from a REVIEWED assessment (docs/23): a new pending repair line on the same request,
 * linked to the assessment job, and a draft quotation prefilled from the reviewed findings (recommended work, parts
 * needed, limitations), for the coordinator to price. The findings are never the client's approval: the repair
 * job exists only after the client accepts. Retrying returns the proposal that already exists.
 */
export async function createRepairProposal(q: Queryable, u: CurrentUser, jobId: string, now: Date) {
  const [j] = await q.query<{ id: string; number: string; status: string; service_type: string; client_org_id: string; site_id: string; request_id: string; request_line_id: string; equipment_id: string; service_location: string; serial_no: string; model: string; manufacturer: string }>(
    `select j.*, e.serial_no, m.name as model, f.name as manufacturer from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id
       join manufacturers f on f.id = m.manufacturer_id where j.id = $1 for update of j`,
    [jobId],
  );
  assertInScope(u, j, 'Job');
  if (j!.service_type !== 'assessment') throw invalid('A repair proposal is prepared from a diagnosis / assessment job');
  await assertNotConnectedCase(q, j!.request_id, 'A repair quotation');
  const [existing] = await q.query<{ id: string; quotation_id: string | null; number: string | null }>(
    `select l.id, qt.id as quotation_id, qt.number from request_lines l left join quote_lines ql on ql.request_line_id = l.id left join quotation_revisions qr on qr.id = ql.revision_id
       left join quotations qt on qt.id = qr.quotation_id where l.origin_job_id = $1 and l.status <> 'cancelled' order by qr.rev_no desc nulls last limit 1`,
    [jobId],
  );
  if (existing) return { quotation_id: existing.quotation_id, number: existing.number, request_line_id: existing.id, existing: true };
  if (!['reviewed', 'closed'].includes(j!.status)) throw conflict('The findings must be approved by the Technical reviewer before they become the basis of a repair quotation');
  const [w] = await q.query<{ id: string; version: number; findings: string; assessment: AssessmentFindings | null }>(
    `select id, version, findings, assessment from work_results where job_id = $1 and status = 'approved' order by version desc limit 1`,
    [jobId],
  );
  if (!w?.assessment) throw conflict('No reviewed assessment findings on this job');
  if (!w.assessment.recommended_work.trim()) throw invalid('The reviewed findings recommend no work to quote');
  const [r] = await q.query<{ status: string }>('select status from service_requests where id = $1 for update', [j!.request_id]);
  if (!['scoped', 'in_delivery'].includes(r!.status)) throw conflict('The request is no longer open: record the repair on a new request');
  const [line] = await q.query<{ id: string }>(
    `insert into request_lines (request_id, client_org_id, equipment_id, service_type, problem, service_location, origin_job_id) values ($1,$2,$3,'repair',$4,$5,$6) returning id`,
    [j!.request_id, j!.client_org_id, j!.equipment_id, `Per assessment ${j!.number}: ${w.assessment.recommended_work}`, j!.service_location, jobId],
  );
  const number = await nextNumber(q, 'quotation', now);
  const [qt] = await q.query<{ id: string }>('insert into quotations (number, client_org_id, request_id, created_by) values ($1,$2,$3,$4) returning id', [number, j!.client_org_id, j!.request_id, u.id]);
  const lines = [
    { request_line_id: line!.id, description: `Repair — ${j!.manufacturer} ${j!.model}, S/N ${j!.serial_no}: ${w.assessment.recommended_work}`, qty: 1, unit_price_cents: 0 },
    ...w.assessment.parts_needed.map((p) => ({ request_line_id: null, description: `Part: ${p.description}`, qty: p.qty, unit_price_cents: 0 })),
  ];
  const scope = [
    `Based on the reviewed diagnosis / assessment ${j!.number} (result v${w.version}).`,
    `Conclusion: ${ASSESSMENT_CONCLUSION_LABEL[w.assessment.conclusion as AssessmentConclusion]}.`,
    `Findings: ${w.findings}`,
    w.assessment.limitations.trim() ? `Limitations of the assessment: ${w.assessment.limitations}` : '',
  ].filter(Boolean).join('\n');
  const revId = await newDraft(q, u, qt!.id, j!.client_org_id, 0, lines, now, { scope_notes: scope });
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'repair_proposed',$4,false,$5)`, [
    jobId,
    j!.client_org_id,
    u.id,
    `Repair quotation ${number} prepared from the reviewed findings`,
    JSON.stringify({ quotation_id: qt!.id, request_line_id: line!.id }),
  ]);
  return { quotation_id: qt!.id, number, revision_id: revId, request_line_id: line!.id, existing: false };
}
