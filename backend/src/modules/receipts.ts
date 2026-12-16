import { renderDoc } from '../core/docTemplates';
import { Hono } from 'hono';
import { z } from 'zod';
import { DECISION_CHANNELS, RECEIPT_SET_LABEL, RECEIPT_STATEMENT_DOCUMENTS, RECEIPT_STATEMENT_UNIT_RETURN, manilaDate, receiptStatement, type ReceiptSetKind } from '@bsp/shared';
import { sha256 } from '../auth/password';
import { assertInScope, assertNotConnectedCase, authorityFor, canReadComplaints, canReadJob, canReadReceipts, hasAuthority, isProvider, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { clientUsersWith, notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { getSettings } from '../core/settings';
import type { Db, Queryable } from '../db/types';
import { conflict, forbidden, invalid } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';


/*
 * Receipt sets: ONE operation for every channel (provider-recorded paper evidence today; a paired
 * hospital CMMS through the integration adapter). Agreed design (contract 1.0-rc3 C5, provider plan §3.7–§3.10):
 *  - a job may have several sets: one `documents` set per issued report/certificate and one
 *    `unit_return` set per return of a workshop unit (membership: the return slip);
 *  - acknowledging or raising a concern on one set never changes another set;
 *  - receipt is NOT technical acceptance, job closure or clinical release;
 *  - a set closed without receipt can still be acknowledged later (late receipt): the provider
 *    exception stays in history and nothing reopens (R9, L1/L2, PC15);
 *  - a decided, superseded or withdrawn set refuses another decision (S5, stale).
 */

interface ReceiptRow {
  id: string;
  job_id: string;
  client_org_id: string;
  site_id: string;
  request_id: string;
  status: string;
  set_kind: ReceiptSetKind;
  document_ids: string[];
  custody_event_id: string | null;
  requested_at: Date;
  reminder_count: number;
  exception_reason: string | null;
  job_number: string;
}

async function loadReceipt(q: Queryable, u: CurrentUser, id: string, lock = false): Promise<ReceiptRow> {
  const [r] = await q.query<ReceiptRow>(
    `select r.*, j.site_id, j.request_id, j.number as job_number from receipts r join service_jobs j on j.id = r.job_id where r.id = $1${lock ? ' for update of r' : ''}`,
    [id],
  );
  return assertInScope(u, r, 'Receipt');
}

/** pending, or closed without receipt (late receipt). Anything else is decided or no longer current. */
function assertDecidable(r: ReceiptRow) {
  if (r.status === 'superseded') throw conflict('This receipt set was replaced by a newer revision; open the current one', 'stale_revision');
  if (r.status === 'withdrawn') throw conflict('A document in this set was withdrawn; nothing is left to acknowledge', 'stale_revision');
  if (!['pending', 'closed_without_receipt'].includes(r.status)) throw conflict('This receipt set was already decided; raise a concern or complaint instead', 'stale_revision');
}

/** What exactly is acknowledged: document numbers, revisions and hashes (and, for a unit, the return record). */
async function receiptContent(q: Queryable, r: ReceiptRow) {
  const docs = await q.query<{ id: string; number: string; revision: number; sha256: string; status: string; kind: string }>(
    'select id, number, revision, sha256, status, kind from documents where id = any($1::uuid[]) order by number',
    [r.document_ids],
  );
  const [unit] = r.custody_event_id
    ? await q.query<{ at: Date; accessories: string; condition: string; counterparty_name: string }>('select at, accessories, condition, counterparty_name from custody_events where id = $1', [r.custody_event_id])
    : [];
  return {
    job: r.job_number,
    set_kind: r.set_kind,
    documents: docs.map((d) => ({ number: d.number, revision: d.revision, sha256: d.sha256, status: d.status, kind: d.kind })),
    unit_return: unit ? { at: unit.at, accessories: unit.accessories, condition: unit.condition, handed_to: unit.counterparty_name } : null,
  };
}

const setWhat = (r: { set_kind: string }) => (r.set_kind === 'unit_return' ? 'Unit return receipt' : r.set_kind === 'legacy_combined' ? 'Receipt (documents and unit)' : 'Document receipt');

/** Apply an acknowledgment to exactly one set (accepted paper evidence; older rows may carry method in_app). */
async function acknowledgeSet(
  q: Queryable,
  r: ReceiptRow,
  a: { method: 'in_app' | 'paper'; userId: string; authorityId: string; recordedBy: string | null; at: Date; extra?: Record<string, unknown> },
) {
  const content = await receiptContent(q, r);
  if (content.documents.some((d) => d.status !== 'issued')) throw conflict('A listed document is no longer the current issue; reload', 'stale_revision');
  const statement = receiptStatement(r.set_kind);
  const late = r.status === 'closed_without_receipt';
  const payload = JSON.stringify({ receipt: r.id, ...content, statement, method: a.method, by: a.userId, authority: a.authorityId, at: a.at.toISOString(), late, ...a.extra });
  const hash = sha256(payload);
  // exception_reason / exception_by / exception_at are never touched: a late receipt keeps the exception in history.
  await q.query(
    `update receipts set status = 'acknowledged', acknowledged_by_user_id = $2, authority_id = $3, method = $4, statement_text = $5, statement_hash = $6, decided_at = $7, recorded_by = $8, late = $9 where id = $1`,
    [r.id, a.userId, a.authorityId, a.method, statement, hash, a.at, a.recordedBy, late],
  );
  const note = `${setWhat(r)} acknowledged${a.method === 'paper' ? ' (signed paper form, evidence reviewed)' : ''}${late ? `; late receipt after exception: ${r.exception_reason ?? ''}` : ''}. Receipt only: not acceptance of the work and not a clinical release.`;
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'receipt_acknowledged',$4,true,$5)`, [r.job_id, r.client_org_id, a.recordedBy ?? a.userId, note, payload]);
  await notify(q, await providerUsersWith(q, 'jobs.close', r.client_org_id), `${setWhat(r)} confirmed for job ${r.job_number}${late ? ' (late)' : ''}`, `/jobs/${r.job_id}`, 'job', r.job_id, r.client_org_id);
  return { hash, late };
}

/**
 * Accepted signed completion form (docs/09 §5): acknowledge exactly the receipt sets whose whole
 * content was listed on that form. Sets not fully listed stay untouched (a return slip never
 * acknowledges documents that were not on it). Connected cases are never touched here.
 */
export async function acknowledgeFromCompletion(
  q: Queryable,
  receiptId: string,
  a: { contactId: string; authorityId: string; reviewerId: string; at: Date; formNumber: string; evidenceId: string },
): Promise<boolean> {
  const [r] = await q.query<ReceiptRow>(
    `select r.*, j.site_id, j.request_id, j.number as job_number from receipts r join service_jobs j on j.id = r.job_id where r.id = $1 for update of r`,
    [receiptId],
  );
  if (!r || !['pending', 'closed_without_receipt'].includes(r.status)) return false;
  const [ch] = await q.query<{ channel: string }>('select channel from service_requests where id = $1', [r.request_id]);
  if (ch?.channel === 'hospital_integration') return false;
  await acknowledgeSet(q, r, { method: 'paper', userId: a.contactId, authorityId: a.authorityId, recordedBy: a.reviewerId, at: a.at, extra: { completion_form: a.formNumber, completion_evidence_id: a.evidenceId } });
  return true;
}

export const receiptRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    const status = c.req.query('status') ?? '';
    const kind = c.req.query('set_kind') ?? '';
    const search = (c.req.query('q') ?? '').trim().toLowerCase();
    // Optional: one job's sets (shown on the job and on Equipment intake & return; docs/35).
    const jobId = c.req.query('job_id') ?? '';
    if (jobId && !/^[0-9a-f-]{36}$/i.test(jobId)) throw invalid('Unknown job');
    requireRead(canReadReceipts(u));
    return tx(c, async (q) => {
      const params: unknown[] = [status, kind, search, jobId];
      const rows = await q.query<Record<string, any>>(
        `select r.id, r.status, r.set_kind, r.status_reason, r.requested_at, r.decided_at, r.reminder_count, r.method, r.late, r.exception_reason, r.exception_at, r.concern_text,
                j.id as job_id, j.number as job_number, j.service_location, o.name as client_name, s.name as site_name, sr.channel,
                e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer, u.full_name as acknowledged_by_name, xu.full_name as exception_by_name,
                ce.at as returned_at, ce.accessories, ce.condition, ce.counterparty_name as handed_to,
                (select json_agg(json_build_object('id', d.id, 'number', d.number, 'revision', d.revision, 'kind', d.kind, 'status', d.status, 'file_id', d.file_id) order by d.number) from documents d where d.id = any(r.document_ids)) as documents,
                (select json_build_object('id', ev.id, 'status', ev.status, 'signer_name', ev.signer_name, 'signed_date', ev.signed_date, 'submitted_at', ev.submitted_at, 'submitted_by', su.full_name, 'submitted_by_id', ev.submitted_by, 'file_id', ev.file_id, 'review_note', ev.review_note)
                   from receipt_evidence ev join users su on su.id = ev.submitted_by where ev.receipt_id = r.id order by ev.submitted_at desc limit 1) as evidence
           from receipts r join service_jobs j on j.id = r.job_id join service_requests sr on sr.id = j.request_id join client_orgs o on o.id = r.client_org_id join sites s on s.id = j.site_id
           join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
           left join users u on u.id = r.acknowledged_by_user_id left join users xu on xu.id = r.exception_by left join custody_events ce on ce.id = r.custody_event_id
          where ($1 = '' or r.status = $1 or ($1 = 'open' and r.status in ('pending','closed_without_receipt'))) and ($2 = '' or r.set_kind = $2)
            and ($3 = '' or lower(j.number) like '%' || $3 || '%' or lower(coalesce(e.serial_no,'')) like '%' || $3 || '%' or lower(o.name) like '%' || $3 || '%')
            and ($4 = '' or j.id::text = $4)
            -- docs/34: an open unit return whose client-signed hand-over is already on file (direct return or delivery) is done.
            and not ($1 = 'open' and r.set_kind = 'unit_return' and (ce.evidence_file_id is not null or exists (
                  select 1 from unit_movement_jobs mj join unit_movements m on m.id = mj.movement_id
                   where mj.job_id = ce.job_id and m.direction = 'delivery' and m.status = 'delivered' and m.handover_at = ce.at and m.handover_evidence_file_id is not null)))
            and ${scopeClause(u, params, 'r.client_org_id', 'j.site_id')} order by r.requested_at desc limit 300`,
        params,
      );
      for (const r of rows) {
        r.connected_case = r.channel === 'hospital_integration';
        delete r.channel;
        // Clients never see who on the provider side submitted the evidence.
        if (!isProvider(u) && r.evidence) r.evidence = { status: r.evidence.status };
      }
      const cp: unknown[] = [kind];
      const counts = Object.fromEntries(
        (
          await q.query<{ status: string; n: number }>(
            `select r.status, count(*)::int as n from receipts r join service_jobs j on j.id = r.job_id
              where ($1 = '' or r.set_kind = $1) and ${scopeClause(u, cp, 'r.client_org_id', 'j.site_id')} group by r.status`,
            cp,
          )
        ).map((x) => [x.status, x.n]),
      );
      return c.json({ items: rows, counts, statements: { documents: RECEIPT_STATEMENT_DOCUMENTS, unit_return: RECEIPT_STATEMENT_UNIT_RETURN }, set_labels: RECEIPT_SET_LABEL });
    });
  })
  .post('/:id/concern', async (c) => {
    // A client concern about a set. Hospital people are contacts without a login: staff record what the
    // client said, with who said it and how it reached the provider.
    const u = me(c);
    const id = param(c, 'id');
    const { concern, contact_name, channel } = await body(c, z.object({ concern: reqText(4000), contact_name: text(200).default(''), channel: z.enum(DECISION_CHANNELS).optional() }));
    return tx(c, async (q) => {
      const r = await loadReceipt(q, u, id, true);
      if (!isProvider(u)) throw forbidden();
      requirePerm(u, 'jobs.close', 'quality.manage', 'requests.manage');
      if (!contact_name.trim() || !channel) throw invalid('Record who raised the concern and how it reached you', { contact_name: contact_name.trim() ? '' : 'Required', channel: channel ? '' : 'Required' });
      const said = `${concern} (raised by ${contact_name} by ${channel}; recorded by staff)`;
      await assertNotConnectedCase(q, r.request_id, 'Receipt');
      assertDecidable(r);
      const late = r.status === 'closed_without_receipt';
      await q.query(`update receipts set status = 'concern_raised', concern_text = $2, acknowledged_by_user_id = $3, decided_at = now(), late = $4 where id = $1`, [r.id, said, u.id, late]);
      const number = await nextNumber(q, 'complaint', svc(c).now());
      const [cp] = await q.query<{ id: string }>(`insert into complaints (number, client_org_id, job_id, raised_by, description) values ($1,$2,$3,$4,$5) returning id`, [
        number,
        r.client_org_id,
        r.job_id,
        u.id,
        `[${setWhat(r)}] ${said}`,
      ]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'concern_raised',$4,true)`, [r.job_id, r.client_org_id, u.id, `Concern ${number} on the ${setWhat(r).toLowerCase()}: ${said}`]);
      await notify(q, [...(await providerUsersWith(q, 'quality.manage', r.client_org_id)), ...(await providerUsersWith(q, 'jobs.close', r.client_org_id))], `Client concern ${number} on job ${r.job_number}`, `/complaints`, 'complaint', cp!.id, r.client_org_id);
      await audit(q, u.id, 'receipt.concern', 'receipt', r.id, r.client_org_id, { complaint: number, set_kind: r.set_kind, late, recorded_on_behalf: true, channel }, clientIp(c));
      return c.json({ ok: true, complaint_id: cp!.id, number });
    });
  })
  .post('/:id/record-paper', async (c) => {
    // Paper path, step 1: an authorized uploader attaches the COMPLETE signed scan to this exact set and
    // names the designated receiver and dates. This is evidence awaiting review: nothing is acknowledged yet.
    const u = me(c);
    requirePerm(u, 'custody.manage', 'jobs.close');
    const id = param(c, 'id');
    const input = await body(c, z.object({ file_id: uuid, authority_id: uuid, signer_name: reqText(200), signed_date: isoDate, note: text(1000).default('') }));
    return tx(c, async (q) => {
      const r = await loadReceipt(q, u, id, true);
      await assertNotConnectedCase(q, r.request_id, 'Receipt');
      assertDecidable(r);
      const [open] = await q.query(`select 1 from receipt_evidence where receipt_id = $1 and status = 'submitted'`, [r.id]);
      if (open) throw conflict('Signed evidence for this set is already waiting for review');
      const today = manilaDate(svc(c).now());
      if (input.signed_date > today) throw invalid('The signed date cannot be in the future');
      const [first] = await q.query<{ d: string }>(`select min(issued_at)::date::text as d from documents where id = any($1::uuid[])`, [r.document_ids]);
      if (first?.d && input.signed_date < first.d) throw invalid('The signed date is before the documents were issued');
      const [f] = await q.query(`select 1 from files where id = $1 and owner_kind = 'receipt' and owner_id = $2 and client_org_id = $3 and removed_at is null`, [input.file_id, r.id, r.client_org_id]);
      if (!f) throw invalid('Upload the full signed copy to this receipt set first (active file of this set only)');
      const [a] = await q.query<{ user_id: string; site_id: string | null }>(
        `select user_id, site_id from client_authorities where id = $1 and client_org_id = $2 and kind = 'receiver' and revoked_at is null and effective_from <= $3 and (effective_to is null or effective_to >= $3)`,
        [input.authority_id, r.client_org_id, input.signed_date],
      );
      if (!a || (a.site_id && a.site_id !== r.site_id)) throw invalid('The named person held no receiver designation for this site on the signed date');
      const [ev] = await q.query<{ id: string }>(
        `insert into receipt_evidence (receipt_id, client_org_id, file_id, authority_id, signer_name, signed_date, note, submitted_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [r.id, r.client_org_id, input.file_id, input.authority_id, input.signer_name, input.signed_date, input.note, u.id],
      );
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'receipt_paper_submitted',$4,false)`, [
        r.job_id,
        r.client_org_id,
        u.id,
        `Signed ${setWhat(r).toLowerCase()} form uploaded (${input.signer_name}, ${input.signed_date}); awaiting review`,
      ]);
      await notify(q, (await providerUsersWith(q, 'jobs.close', r.client_org_id)).filter((x) => x !== u.id), `Signed acknowledgment to review for job ${r.job_number}`, `/jobs/${r.job_id}?tab=documents#receipt-sets`, 'job', r.job_id, r.client_org_id);
      await audit(q, u.id, 'receipt.paper_submitted', 'receipt', r.id, r.client_org_id, { ...input, evidence_id: ev!.id }, clientIp(c));
      return c.json({ ok: true, evidence_id: ev!.id, status: 'submitted' }, 201);
    });
  })
  .post('/:id/evidence/:eid/review', async (c) => {
    // Paper path, step 2: a DIFFERENT authorized person checks the scan (complete, right set, legible
    // signature of the named receiver) and accepts it, or returns it for correction. No OCR, no auto-accept.
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const eid = param(c, 'eid');
    const input = await body(c, z.object({ decision: z.enum(['accept', 'return']), note: text(1000).default('') }));
    return tx(c, async (q) => {
      const r = await loadReceipt(q, u, id, true);
      const [ev] = await q.query<{ id: string; status: string; submitted_by: string; authority_id: string; signer_name: string; signed_date: string; file_id: string }>(
        `select id, status, submitted_by, authority_id, signer_name, signed_date::text as signed_date, file_id from receipt_evidence where id = $1 and receipt_id = $2 for update`,
        [eid, r.id],
      );
      if (!ev) throw invalid('No such evidence for this set');
      if (ev.status !== 'submitted') throw conflict('This evidence was already reviewed');
      if (ev.submitted_by === u.id) throw forbidden('The person who uploaded the signed form cannot also accept it');
      if (input.decision === 'return' && !input.note.trim()) throw invalid('Say what must be corrected', { note: 'Required' });
      const now = svc(c).now();
      if (input.decision === 'return') {
        await q.query(`update receipt_evidence set status = 'returned', reviewed_by = $2, reviewed_at = $3, review_note = $4 where id = $1`, [ev.id, u.id, now, input.note]);
        await notify(q, [ev.submitted_by], `Signed receipt form for job ${r.job_number} returned for correction`, `/jobs/${r.job_id}?tab=documents#receipt-sets`, 'job', r.job_id, r.client_org_id);
        await audit(q, u.id, 'receipt.paper_returned', 'receipt', r.id, r.client_org_id, { evidence_id: ev.id, note: input.note }, clientIp(c));
        return c.json({ ok: true, status: 'returned' });
      }
      await assertNotConnectedCase(q, r.request_id, 'Receipt');
      assertDecidable(r);
      const [a] = await q.query<{ user_id: string }>('select user_id from client_authorities where id = $1', [ev.authority_id]);
      await q.query(`update receipt_evidence set status = 'accepted', reviewed_by = $2, reviewed_at = $3, review_note = $4 where id = $1`, [ev.id, u.id, now, input.note]);
      await q.query('update receipts set paper_file_id = $2, paper_signer_name = $3, paper_signed_date = $4 where id = $1', [r.id, ev.file_id, ev.signer_name, ev.signed_date]);
      const res = await acknowledgeSet(q, r, {
        method: 'paper',
        userId: a!.user_id,
        authorityId: ev.authority_id,
        recordedBy: u.id,
        at: now,
        extra: { paper: { evidence_id: ev.id, file_id: ev.file_id, signer: ev.signer_name, signed_date: ev.signed_date, submitted_by: ev.submitted_by, reviewed_by: u.id } },
      });
      await audit(q, u.id, 'receipt.paper_accepted', 'receipt', r.id, r.client_org_id, { evidence_id: ev.id, hash: res.hash, late: res.late }, clientIp(c));
      return c.json({ ok: true, status: 'accepted', late: res.late });
    });
  })
  .post('/:id/close-without-receipt', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const r = await loadReceipt(q, u, id, true);
      if (r.status !== 'pending') throw conflict('This receipt set is no longer pending');
      const [open] = await q.query(`select 1 from receipt_evidence where receipt_id = $1 and status = 'submitted'`, [r.id]);
      if (open) throw conflict('Signed evidence for this set is waiting for review; review it first');
      const s = await getSettings(q);
      const ageDays = (svc(c).now().getTime() - new Date(r.requested_at).getTime()) / 86400000;
      if (r.reminder_count < 1 || ageDays < s.receipt_exception_after_days) throw conflict(`Closure without receipt is allowed only after reminders and ${s.receipt_exception_after_days} days`);
      await q.query(`update receipts set status = 'closed_without_receipt', exception_reason = $2, exception_by = $3, exception_at = now(), decided_at = now() where id = $1`, [r.id, reason, u.id]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'receipt_exception',$4,true)`, [
        r.job_id,
        r.client_org_id,
        u.id,
        `${setWhat(r)} closed without client confirmation: ${reason}. The client can still confirm it later.`,
      ]);
      await notify(q, await clientUsersWith(q, r.client_org_id, 'receiver', r.site_id), `${setWhat(r)} for job ${r.job_number} was closed without your confirmation; you can still confirm it`, `/jobs/${r.job_id}?tab=documents#receipt-sets`, 'job', r.job_id, r.client_org_id);
      await audit(q, u.id, 'receipt.closed_without_receipt', 'receipt', r.id, r.client_org_id, { reason, set_kind: r.set_kind }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .get('/:id/form.pdf', async (c) => {
    // Printable receipt form for the paper path, one per set (PC5). Not stored; carries the set id.
    const u = me(c);
    const id = param(c, 'id');
    const pdf = await tx(c, async (q) => {
      const r = await loadReceipt(q, u, id);
      requireRead(canReadReceipts(u) || (await canReadJob(q, u, r.job_id)));
      const content = await receiptContent(q, r);
      const [p] = await q.query<{ value: string }>(`select value #>> '{}' as value from settings where key = 'provider_name'`);
      const [eq] = await q.query<{ unit: string }>(
        `select f.name || ' ' || m.name || ' SN ' || coalesce(e.serial_no, '—') || coalesce(' · tag ' || nullif(e.asset_tag, ''), '') as unit
           from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id where j.id = $1`,
        [r.job_id],
      );
      const unitSet = r.set_kind === 'unit_return';
      return renderDoc(q, {
        title: unitSet ? 'Returned Unit Receipt' : 'Document Receipt Acknowledgment',
        number: `RCPT-${r.id.slice(0, 8).toUpperCase()}`,
        revision: 0,
        draft: false,
        issuedAt: svc(c).now(),
        provider: { name: p?.value ?? 'Service provider', address: '', contact: '' },
        meta: [
          ['Job', r.job_number],
          ['Equipment', eq?.unit ?? ''],
          ['Receipt set', RECEIPT_SET_LABEL[r.set_kind]],
          ...(unitSet && content.unit_return
            ? ([
                ['Accessories as recorded', content.unit_return.accessories || '—'],
                ['Condition as recorded', content.unit_return.condition || '—'],
              ] as [string, string][])
            : []),
        ],
        sections: [
          {
            heading: unitSet ? 'Return slip' : 'Documents received',
            kind: 'table',
            columns: [{ label: 'Document no.', width: 3 }, { label: 'Rev', width: 1, align: 'right' }, { label: 'SHA-256 (first 16)', width: 3 }],
            rows: content.documents.map((d) => [d.number, String(d.revision), d.sha256.slice(0, 16)]),
          },
        ],
        notes: [receiptStatement(r.set_kind), 'Sign below, then return the FULL signed page. The provider uploads it to this exact set, and a second person reviews it before it counts as receipt.'],
        signatures: [
          { role: 'Signature of designated receiver', name: ' ', detail: 'Printed name:' },
          { role: 'Position / department', name: ' ', detail: '' },
          { role: 'Date received', name: ' ', detail: '' },
        ],
        templateLabel: `Template ${unitSet ? 'RET-TPL' : 'ACK-TPL'} rev 3 · reference baseline form, pending company approval (not an approved company form)`,
      });
    });
    return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="receipt-form.pdf"', 'content-security-policy': "default-src 'none'" } });
  });

/** Reminders and expiry. Runs on a timer (single process) and in tests. Per set, with kind-specific wording (PC10). */
export async function housekeeping(db: Db, now: Date) {
  return db.tx(async (q) => {
    const s = await getSettings(q);
    const expired = await q.query<{ id: string }>(`update quotation_revisions set status = 'expired' where status = 'issued' and valid_until < $1 returning id`, [manilaDate(now)]);
    const due = await q.query<{ id: string; job_id: string; client_org_id: string; site_id: string; number: string; reminder_count: number; set_kind: string }>(
      `select r.id, r.job_id, r.client_org_id, j.site_id, j.number, r.reminder_count, r.set_kind from receipts r join service_jobs j on j.id = r.job_id
        where r.status = 'pending' and coalesce(r.last_reminded_at, r.requested_at) < $1 for update of r`,
      [new Date(now.getTime() - s.receipt_reminder_days * 86400000)],
    );
    let reminded = 0;
    for (const r of due) {
      // docs/34: sending/hand-over of the documents and the signed return form are enough, so nobody is reminded to confirm
      // receipt. Reminders stay only where a receipt is genuinely expected: connected cases and a company rule requiring it.
      const [x] = await q.query<{ expected: boolean }>(
        `select (sr.channel = 'hospital_integration' or ($2::boolean and r.set_kind <> 'unit_return')) as expected
           from receipts r join service_jobs j on j.id = r.job_id join service_requests sr on sr.id = j.request_id where r.id = $1`,
        [r.id, s.document_receipt_required_for_closure],
      );
      if (!x?.expected) continue;
      const recipients = await clientUsersWith(q, r.client_org_id, 'receiver', r.site_id);
      // After the first reminder, provider coordinators are told too (escalation, never auto-acceptance).
      if (r.reminder_count >= 1) recipients.push(...(await providerUsersWith(q, 'jobs.close', r.client_org_id)));
      const what = r.set_kind === 'unit_return' ? 'the returned unit' : 'the issued documents';
      await notify(q, recipients, `Reminder: please confirm receipt of ${what} for job ${r.number}`, `/jobs/${r.job_id}?tab=documents#receipt-sets`, 'job', r.job_id, r.client_org_id);
      await q.query('update receipts set reminder_count = reminder_count + 1, last_reminded_at = $2 where id = $1', [r.id, now]);
      reminded++;
    }
    return { expired_quotations: expired.length, receipt_reminders: reminded };
  });
}


export const complaintRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    requireRead(canReadComplaints(u));
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const rows = await q.query(
        `select cp.*, o.name as client_name, j.number as job_number, u.full_name as raised_by_name, fj.number as follow_up_job_number
           from complaints cp join client_orgs o on o.id = cp.client_org_id left join service_jobs j on j.id = cp.job_id join users u on u.id = cp.raised_by
           left join service_jobs fj on fj.id = cp.follow_up_job_id
          where ${scopeClause(u, params, 'cp.client_org_id')} order by cp.created_at desc limit 300`,
        params,
      );
      if (!isProvider(u)) for (const r of rows as Record<string, unknown>[]) delete r.investigation;
      return c.json({ items: rows });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    const input = await body(c, z.object({ job_id: uuid.nullable().default(null), document_id: uuid.nullable().default(null), description: reqText(4000), client_org_id: uuid.optional() }));
    return tx(c, async (q) => {
      let org = u.client_org_id;
      if (isProvider(u)) {
        requirePerm(u, 'quality.manage', 'requests.manage');
        org = input.client_org_id ?? null;
      } else if (!u.authorities.length) throw forbidden();
      if (input.job_id) {
        const [j] = await q.query<{ client_org_id: string; site_id: string }>('select client_org_id, site_id from service_jobs where id = $1', [input.job_id]);
        assertInScope(u, j, 'Job');
        org = j!.client_org_id;
      }
      if (!org) throw invalid('Choose the client or the job');
      const number = await nextNumber(q, 'complaint', svc(c).now());
      const [cp] = await q.query<{ id: string }>('insert into complaints (number, client_org_id, job_id, document_id, raised_by, description) values ($1,$2,$3,$4,$5,$6) returning id', [
        number,
        org,
        input.job_id,
        input.document_id,
        u.id,
        input.description,
      ]);
      await notify(q, await providerUsersWith(q, 'quality.manage', org), `New complaint ${number}`, `/complaints`, 'complaint', cp!.id, org);
      await audit(q, u.id, 'complaint.created', 'complaint', cp!.id, org, input, clientIp(c));
      return c.json({ id: cp!.id, number }, 201);
    });
  })
  .patch('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'quality.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ status: z.enum(['open', 'investigating', 'resolved']).optional(), containment: text(4000).optional(), investigation: text(8000).optional(), resolution: text(4000).optional() }));
    return tx(c, async (q) => {
      const [cp] = await q.query<{ client_org_id: string; status: string; number: string }>('select * from complaints where id = $1 for update', [id]);
      assertInScope(u, cp, 'Complaint');
      if (cp!.status === 'resolved') throw conflict('Resolved complaints are read-only; open a new one if needed');
      if (input.status === 'resolved' && !(input.resolution ?? '').trim()) throw invalid('Record the resolution');
      await q.query(
        `update complaints set status = coalesce($2, status), containment = coalesce($3, containment), investigation = coalesce($4, investigation), resolution = coalesce($5, resolution),
                resolved_at = case when $2 = 'resolved' then now() else resolved_at end, resolved_by = case when $2 = 'resolved' then $6::uuid else resolved_by end where id = $1`,
        [id, input.status ?? null, input.containment ?? null, input.investigation ?? null, input.resolution ?? null, u.id],
      );
      await audit(q, u.id, 'complaint.updated', 'complaint', id, cp!.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/follow-up', async (c) => {
    // "Still not working": a linked follow-up line on the original request; original records stay intact.
    const u = me(c);
    requirePerm(u, 'quality.manage', 'requests.manage');
    const id = param(c, 'id');
    const { service_type, problem } = await body(c, z.object({ service_type: z.enum(['repair', 'pm', 'inspection', 'calibration', 'other']), problem: reqText(2000) }));
    return tx(c, async (q) => {
      const [cp] = await q.query<{ client_org_id: string; job_id: string | null; number: string }>('select * from complaints where id = $1 for update', [id]);
      assertInScope(u, cp, 'Complaint');
      if (!cp!.job_id) throw invalid('This complaint is not linked to a job');
      const [j] = await q.query<{ request_id: string; equipment_id: string; service_location: string; number: string }>('select request_id, equipment_id, service_location, number from service_jobs where id = $1', [cp!.job_id]);
      const [line] = await q.query<{ id: string }>(
        `insert into request_lines (request_id, client_org_id, equipment_id, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6) returning id`,
        [j!.request_id, cp!.client_org_id, j!.equipment_id, service_type, `Follow-up of complaint ${cp!.number} (job ${j!.number}): ${problem}`, j!.service_location],
      );
      await q.query(`update service_requests set status = case when status = 'completed' then 'in_delivery' else status end, updated_at = now() where id = $1`, [j!.request_id]);
      await audit(q, u.id, 'complaint.follow_up', 'complaint', id, cp!.client_org_id, { line_id: line!.id }, clientIp(c));
      return c.json({ ok: true, request_line_id: line!.id, request_id: j!.request_id });
    });
  });

