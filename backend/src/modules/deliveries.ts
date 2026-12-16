import { Hono } from 'hono';
import { z } from 'zod';
import { assertInScope, has, isProvider, requirePerm, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { isEmail } from '../core/mail';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';

/*
 * docs/30 — delivery of issued reports/certificates. The Authorized signatory ISSUES; the Service coordinator DELIVERS:
 *  - by the company e-mail (Messages): recognized automatically once the outbox says `sent` (queued/failed never count);
 *  - or by recording a delivery made another way: printed copy handed over, external e-mail, courier, other channel.
 * Delivery is per exact issued revision (documents.id): an amendment needs its own delivery. A delivery record is
 * dispatch/hand-over, never the client's confirmed receipt — receipt sets stay separate and are not required by default.
 */
export const MAIN_DOC_KINDS = ['calibration_certificate', 'test_report', 'service_report'] as const;
export const DELIVERY_CHANNELS = ['hand_delivered', 'external_email', 'courier', 'other'] as const;
export const CHANNEL_LABEL: Record<string, string> = {
  company_email: 'Company e-mail',
  hand_delivered: 'Printed copy handed over',
  external_email: 'E-mail outside the system',
  courier: 'Courier (dispatched)',
  other: 'Other channel',
};

export type DeliveryState = 'sent' | 'recorded' | 'received' | 'queued' | 'failed' | 'none';
export interface DeliveryInfo { state: DeliveryState; label: string; at: Date | null; via: string | null }

/** The delivery state of ONE issued revision: e-mail sent or a recorded delivery satisfies it; queued/failed do not. */
export async function deliveryInfo(q: Queryable, docId: string): Promise<DeliveryInfo> {
  const [d] = await q.query<{ file_id: string }>('select file_id from documents where id = $1', [docId]);
  if (!d) return { state: 'none', label: 'Not delivered', at: null, via: null };
  const [rec] = await q.query<{ channel: string; delivered_at: Date; recipient_name: string }>(
    `select channel, delivered_at, recipient_name from document_deliveries where document_id = $1 and status = 'recorded' order by delivered_at desc limit 1`,
    [docId],
  );
  const [mail] = await q.query<{ status: 'sent' | 'queued' | 'failed'; at: Date; to: string[] }>(
    `select m.status, coalesce(o.sent_at, m.updated_at) as at, m.to_addresses as to from correspondence m left join email_outbox o on o.id = m.outbox_id
      where m.direction = 'outgoing' and ($1 = any(m.document_ids) or $2 = any(m.file_ids)) and m.status in ('queued','sent','failed')
      order by case m.status when 'sent' then 0 when 'queued' then 1 else 2 end, m.updated_at desc limit 1`,
    [docId, d.file_id],
  );
  if (mail?.status === 'sent') return { state: 'sent', label: `E-mailed ${mail.to.join(', ')}`, at: mail.at, via: 'company_email' };
  if (rec) return { state: 'recorded', label: `${CHANNEL_LABEL[rec.channel] ?? rec.channel} · ${rec.recipient_name}`, at: rec.delivered_at, via: rec.channel };
  // docs/34: a receipt the client confirmed (reviewed signed copy, earlier record or integration) proves the revision
  // reached them, even when no sending was recorded; it is shown as received, never invented as "sent".
  const [ack] = await q.query<{ decided_at: Date; by: string | null }>(
    `select r.decided_at, u.full_name as by from receipts r left join users u on u.id = r.acknowledged_by_user_id
      where $1 = any(r.document_ids) and r.set_kind <> 'unit_return' and r.status = 'acknowledged' order by r.decided_at desc limit 1`,
    [docId],
  );
  if (ack) return { state: 'received', label: `Receipt confirmed by the client${ack.by ? ` (${ack.by})` : ''}`, at: ack.decided_at, via: null };
  if (mail?.status === 'queued') return { state: 'queued', label: 'In the outbox · not sent yet', at: mail.at, via: 'company_email' };
  if (mail?.status === 'failed') return { state: 'failed', label: 'E-mail failed · send again or record another delivery', at: mail.at, via: 'company_email' };
  return { state: 'none', label: 'Not sent or handed over yet', at: null, via: null };
}
export const delivered = (s: DeliveryState) => s === 'sent' || s === 'recorded' || s === 'received';

/** Every delivery attempt of the given revisions (e-mails and recorded deliveries, voided ones included), newest first. */
export async function deliveryHistory(q: Queryable, docIds: string[]) {
  if (!docIds.length) return [];
  const mails = await q.query(
    `select 'company_email' as channel, m.id, d.id as document_id, m.status, m.to_addresses as recipients, m.subject as reference, coalesce(o.sent_at, m.updated_at) as at,
            u.full_name as by_name, o.last_error as note, null::text as void_reason
       from documents d join correspondence m on m.direction = 'outgoing' and (d.id = any(m.document_ids) or d.file_id = any(m.file_ids)) and m.status in ('queued','sent','failed','cancelled')
       left join email_outbox o on o.id = m.outbox_id left join users u on u.id = coalesce(m.sent_by, m.author_user_id)
      where d.id = any($1::uuid[])`,
    [docIds],
  );
  const recs = await q.query(
    `select x.channel, x.id, x.document_id, x.status, array[x.recipient_name || case when x.recipient_detail <> '' then ' (' || x.recipient_detail || ')' else '' end] as recipients,
            x.reference, x.delivered_at as at, u.full_name as by_name, x.note, x.void_reason, x.evidence_file_id
       from document_deliveries x join users u on u.id = x.recorded_by where x.document_id = any($1::uuid[])`,
    [docIds],
  );
  return [...mails, ...recs].sort((a: any, b: any) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

/**
 * Issued (current) main documents of standalone cases still to send or hand over. Connected cases are delivered through
 * the hospital connection; withdrawn and superseded revisions never appear; one row per document.
 */
export async function deliveryQueue(q: Queryable, u: CurrentUser, opts: { jobId?: string } = {}) {
  const params: unknown[] = [MAIN_DOC_KINDS];
  const rows = await q.query<{ id: string; number: string; revision: number; kind: string; issued_at: Date; client_name: string; client_org_id: string; job_id: string; job_number: string; request_number: string; request_id: string; serial_no: string; site_name: string; job_status: string }>(
    `select d.id, d.number, d.revision, d.kind, d.issued_at, o.name as client_name, d.client_org_id, j.id as job_id, j.number as job_number, sr.number as request_number, sr.id as request_id,
            e.serial_no, s.name as site_name, j.status as job_status
       from documents d join service_jobs j on j.id = d.job_id join service_requests sr on sr.id = j.request_id join client_orgs o on o.id = d.client_org_id
       join client_equipment e on e.id = j.equipment_id join sites s on s.id = j.site_id
      where d.status = 'issued' and d.kind = any($1::text[]) and sr.channel <> 'hospital_integration' and j.status <> 'cancelled'
        and (j.status not in ('closed','closed_with_exception') or d.issued_at > coalesce(j.closed_at, d.issued_at))
        ${opts.jobId ? `and j.id = $${params.push(opts.jobId)}` : ''}
        and ${scopeClause(u, params, 'd.client_org_id', 'd.site_id')}
      order by d.issued_at`,
    params,
  );
  const out = [];
  for (const r of rows) {
    const info = await deliveryInfo(q, r.id);
    if (delivered(info.state)) continue;
    out.push({ ...r, delivery: info });
  }
  return out;
}

const canDeliver = (u: CurrentUser) => has(u, 'custody.manage') || has(u, 'jobs.close');
const atTime = z.string().datetime({ offset: true });

export const deliveryRoutes = new Hono<AppEnv>()
  /** Reports to send / hand over (already officially issued; not awaiting the signatory). */
  .get('/queue', async (c) => {
    const u = me(c);
    if (!isProvider(u) || !(canDeliver(u) || has(u, 'jobs.read_all'))) throw notFound();
    return tx(c, async (q) => c.json({ items: await deliveryQueue(q, u) }));
  })
  /** One revision's delivery state and full history (e-mails and recorded deliveries, voided ones too). */
  .get('/document/:id', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [d] = await q.query<{ client_org_id: string; site_id: string }>('select client_org_id, site_id from documents where id = $1', [id]);
      assertInScope(u, d, 'Document');
      const contacts = await q.query(`select id, full_name, position_title, email from users where kind = 'client' and client_org_id = $1 and is_active order by full_name`, [d!.client_org_id]);
      return c.json({ delivery: await deliveryInfo(q, id), history: await deliveryHistory(q, [id]), contacts });
    });
  })
  /**
   * Record a delivery made outside the company e-mail. Validated against the exact issued revision; the recipient must
   * be a contact of the same client when one is chosen; evidence must be a file of the same client. Recorded, audited.
   */
  .post('/', async (c) => {
    const u = me(c);
    if (!canDeliver(u)) throw forbidden('Only the Service coordinator or a Service manager records a document delivery');
    const input = await body(
      c,
      z.object({
        document_id: uuid,
        channel: z.enum(DELIVERY_CHANNELS),
        recipient_name: reqText(200),
        recipient_contact_id: uuid.nullable().optional(),
        recipient_detail: text(300).default(''),
        delivered_at: atTime,
        reference: text(300).default(''),
        evidence_file_id: uuid.nullable().optional(),
        note: text(2000).default(''),
      }),
    );
    return tx(c, async (q) => {
      const [d] = await q.query<{ id: string; number: string; revision: number; status: string; kind: string; client_org_id: string; site_id: string; job_id: string | null; issued_at: Date }>(
        'select id, number, revision, status, kind, client_org_id, site_id, job_id, issued_at from documents where id = $1 for update',
        [input.document_id],
      );
      assertInScope(u, d, 'Document');
      if (d!.status !== 'issued') throw conflict(`${d!.number} Rev ${d!.revision} is ${d!.status}: record the delivery of the current revision`);
      const at = new Date(input.delivered_at);
      if (at.getTime() > svc(c).now().getTime() + 5 * 60_000) throw invalid('The delivery time cannot be in the future', { delivered_at: 'Future' });
      if (at.getTime() < new Date(d!.issued_at).getTime() - 60_000) throw invalid('The delivery cannot be before the document was issued', { delivered_at: 'Before issue' });
      if (input.channel === 'external_email' && !isEmail(input.recipient_detail.trim())) throw invalid('Give the e-mail address it was sent to', { recipient_detail: 'E-mail address' });
      if (input.channel === 'courier' && !input.reference.trim()) throw invalid('Give the courier and the tracking or waybill number', { reference: 'Required' });
      if (input.channel === 'other' && input.note.trim().length < 10) throw invalid('Describe the approved channel used', { note: 'Required' });
      if (input.recipient_contact_id) {
        const [ct] = await q.query(`select 1 from users where id = $1 and kind = 'client' and client_org_id = $2`, [input.recipient_contact_id, d!.client_org_id]);
        if (!ct) throw invalid('The recipient must be a contact of this client', { recipient_contact_id: 'Other client' });
      }
      if (input.evidence_file_id) {
        const [f] = await q.query(`select 1 from files where id = $1 and client_org_id = $2 and removed_at is null`, [input.evidence_file_id, d!.client_org_id]);
        if (!f) throw invalid('The evidence must be a file of this client (attach it to the job first)', { evidence_file_id: 'Other client' });
      }
      // The same delivery recorded twice (retry or double click) answers with the first one.
      const [dup] = await q.query<{ id: string }>(
        `select id from document_deliveries where document_id = $1 and status = 'recorded' and channel = $2 and recipient_name = $3 and delivered_at = $4`,
        [d!.id, input.channel, input.recipient_name.trim(), at],
      );
      if (dup) return c.json({ id: dup.id, existing: true });
      const [x] = await q.query<{ id: string }>(
        `insert into document_deliveries (document_id, client_org_id, job_id, channel, recipient_name, recipient_contact_id, recipient_detail, delivered_at, reference, evidence_file_id, note, recorded_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [d!.id, d!.client_org_id, d!.job_id, input.channel, input.recipient_name.trim(), input.recipient_contact_id ?? null, input.recipient_detail.trim(), at, input.reference.trim(), input.evidence_file_id ?? null, input.note.trim(), u.id],
      );
      const what = `${d!.number} Rev ${d!.revision}`;
      if (d!.job_id)
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'document_delivered',$4,true)`, [
          d!.job_id, d!.client_org_id, u.id,
          `${what} delivered: ${CHANNEL_LABEL[input.channel]} to ${input.recipient_name.trim()}${input.reference.trim() ? ` (ref. ${input.reference.trim()})` : ''}. Dispatch/hand-over only, not the client's confirmed receipt.`,
        ]);
      await audit(q, u.id, 'document.delivery_recorded', 'document', d!.id, d!.client_org_id, { delivery_id: x!.id, ...input }, clientIp(c));
      return c.json({ id: x!.id }, 201);
    });
  })
  /** A delivery recorded by mistake is voided with a reason (kept in the history; the obligation opens again). */
  .post('/:id/void', async (c) => {
    const u = me(c);
    if (!canDeliver(u)) throw forbidden('Only the Service coordinator or a Service manager corrects a delivery record');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const [x] = await q.query<{ id: string; status: string; client_org_id: string; site_id: string; job_id: string | null; document_id: string }>(
        `select x.id, x.status, x.client_org_id, d.site_id, x.job_id, x.document_id from document_deliveries x join documents d on d.id = x.document_id where x.id = $1 for update of x`,
        [id],
      );
      if (!x) throw notFound('Delivery');
      assertInScope(u, x, 'Delivery');
      if (x.status !== 'recorded') throw conflict('This record was already voided');
      await q.query(`update document_deliveries set status = 'voided', void_reason = $2, voided_by = $3, voided_at = $4 where id = $1`, [id, reason, u.id, svc(c).now()]);
      if (x.job_id) await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'document_delivery_voided',$4,false)`, [x.job_id, x.client_org_id, u.id, `Delivery record voided: ${reason}`]);
      await audit(q, u.id, 'document.delivery_voided', 'document', x.document_id, x.client_org_id, { delivery_id: id, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });
