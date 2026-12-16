import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { MESSAGE_TOPICS, type Permission } from '@bsp/shared';
import { has, requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { readStored } from '../core/files';
import { connectionState, getGmailConnection } from '../core/gmail-state';
import { ingestInbound, syncMailbox } from '../core/gmail-sync';
import { getEmailConfig, secretStatus } from '../core/mail';
import type { Queryable } from '../db/types';
import { conflict, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';
import { deliveryInfo } from './deliveries';
import { parentContext, parentSchema } from './email';

/*
 * docs/34: the communication center. One place for client e-mail across all records: Inbox, Unassigned,
 * Drafts, Sent (and in the outbox), Failed. Conversations still belong to their record (service request, job,
 * quotation, inquiry, training registration): the Message buttons on those pages open the same composer and
 * write to the same table (correspondence), so there is never a second, separate conversation.
 *
 * Every route checks the person's permissions and client scope (the same rules as the record pages).
 * Nothing here approves a quotation, accepts results or closes a job.
 */

const MESSAGING: Permission[] = ['requests.manage', 'quotations.manage', 'jobs.close', 'jobs.assign', 'training.manage'];
const FOLDERS = ['inbox', 'unassigned', 'drafts', 'sent', 'failed', 'all'] as const;

/** Which correspondence rows this person may see (alias m), mirroring parentContext's rules. */
function visibleSql(u: CurrentUser, params: unknown[]): string {
  const req = has(u, 'requests.manage');
  const onRequest = req || has(u, 'quotations.manage') || has(u, 'jobs.close');
  const onJob = req || has(u, 'jobs.close') || has(u, 'jobs.assign');
  const parts = [
    `(m.triage <> 'linked' and ${req})`,
    `(m.triage = 'linked' and m.inquiry_id is not null and ${req})`,
    `(m.triage = 'linked' and m.training_booking_id is not null and ${has(u, 'training.manage')})`,
    `(m.triage = 'linked' and m.request_id is not null and ${onRequest})`,
    `(m.triage = 'linked' and m.request_id is null and m.job_id is not null and ${onJob})`,
  ];
  let scope = 'true';
  if (u.client_scope !== null) {
    params.push(u.client_scope);
    scope = `(m.client_org_id is null or m.client_org_id = any($${params.length}::uuid[]))`;
  }
  return `((${parts.join(' or ')}) and ${scope})`;
}

const FOLDER_SQL: Record<(typeof FOLDERS)[number], string> = {
  inbox: `m.direction = 'incoming' and m.triage = 'linked'`,
  unassigned: `m.direction = 'incoming' and m.triage = 'unassigned'`,
  drafts: `m.status = 'draft'`,
  sent: `m.direction = 'outgoing' and m.status in ('queued', 'sending', 'sent')`,
  failed: `m.direction = 'outgoing' and m.status = 'failed'`,
  all: `m.status <> 'cancelled' and m.triage <> 'dismissed'`,
};

const LIST_COLS = `m.id, m.direction, m.status, m.source, m.triage, m.topic, m.subject, left(m.body, 240) as preview, m.from_address, m.to_addresses, m.cc_addresses,
  m.created_at, m.updated_at, m.received_at, o.sent_at, m.read_at, m.match_note, o.last_error, o.attempts, o.next_attempt_at,
  m.client_org_id, co.name as client_name, m.request_id, sr.number as request_number, m.job_id, sj.number as job_number, m.quotation_id, qt.number as quotation_number,
  m.inquiry_id, iq.reference as inquiry_reference, m.training_booking_id, tb.reference as training_reference, au.full_name as author_name,
  cardinality(m.document_ids) + cardinality(m.file_ids) as sent_attachment_count,
  (select count(*)::int from email_inbound_attachments a where a.correspondence_id = m.id) as received_attachment_count`;
const LIST_FROM = `from correspondence m left join email_outbox o on o.id = m.outbox_id left join client_orgs co on co.id = m.client_org_id
  left join service_requests sr on sr.id = m.request_id left join service_jobs sj on sj.id = m.job_id left join quotations qt on qt.id = m.quotation_id
  left join inquiries iq on iq.id = m.inquiry_id left join training_bookings tb on tb.id = m.training_booking_id left join users au on au.id = m.author_user_id`;

async function loadVisible(q: Queryable, u: CurrentUser, id: string) {
  const params: unknown[] = [id];
  const [row] = await q.query<Record<string, any>>(`select ${LIST_COLS}, m.body, m.document_ids, m.file_ids, m.reply_to_id, m.outbox_id, m.rfc_message_id, m.in_reply_to, m.gmail_thread_id, m.triage_reason, m.sent_by, m.author_user_id
    ${LIST_FROM} where m.id = $1 and ${visibleSql(u, params)}`, params);
  if (!row) throw notFound('Message');
  // Linked rows: the record-level rules (scope of the request/job site) apply as on the record page.
  if (row.triage === 'linked') await parentContext(q, u, { inquiry_id: row.inquiry_id ?? undefined, request_id: row.request_id ?? undefined, job_id: row.request_id ? undefined : (row.job_id ?? undefined), training_booking_id: row.training_booking_id ?? undefined });
  return row;
}

const mayEdit = (u: CurrentUser, row: { author_user_id: string | null }) => row.author_user_id === u.id || has(u, 'requests.manage') || has(u, 'training.manage') || has(u, 'quotations.manage');

/** Template placeholders: {{name}}. Unknown ones are left for the person to fill in. */
export const TEMPLATE_VARS = ['client_name', 'contact_name', 'request_number', 'job_number', 'job_number_suffix', 'quotation_number', 'documents', 'sender_name', 'company_name'] as const;

const templateSchema = z.object({
  name: reqText(120),
  topic: z.enum(MESSAGE_TOPICS).default('general'),
  subject: reqText(250),
  body: reqText(20000),
  is_active: z.boolean().default(true),
});

export const communicationsRoutes = new Hono<AppEnv>()
  /** Folder counts and the mailbox state (no secrets) for the center's header and the navigation. */
  .get('/summary', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    return tx(c, async (q) => {
      const params: unknown[] = [u.id];
      const vis = visibleSql(u, params);
      const [n] = await q.query<Record<string, number>>(
        `select count(*) filter (where ${FOLDER_SQL.inbox} and m.read_at is null)::int as inbox_unread,
                count(*) filter (where ${FOLDER_SQL.unassigned})::int as unassigned,
                count(*) filter (where ${FOLDER_SQL.drafts} and m.author_user_id = $1)::int as my_drafts,
                count(*) filter (where ${FOLDER_SQL.drafts})::int as drafts,
                count(*) filter (where ${FOLDER_SQL.failed})::int as failed,
                count(*) filter (where m.direction = 'outgoing' and m.status in ('queued','sending'))::int as queued
           from correspondence m where ${vis}`,
        params,
      );
      const cfg = await getEmailConfig(q, svc(c).config);
      const sec = await secretStatus(q);
      const conn = await getGmailConnection(q);
      const state = connectionState({ transport: cfg.transport, client_id: cfg.gmail_client_id, secret_set: sec.gmail_client_secret!.set, token_set: sec.gmail_refresh_token!.set, real_allowed: svc(c).config.emailAllowReal, conn, sync_enabled: cfg.gmail_sync });
      return c.json({
        counts: n,
        mailbox: { state, sender: cfg.sender_address, sender_name: cfg.sender_name, last_sync_at: conn.last_sync_at, last_sync_error: conn.last_sync_error, auth_error: conn.auth_error, demo_tools: state === 'demo' && !svc(c).config.emailAllowReal },
        can_triage: has(u, 'requests.manage'),
        can_manage_templates: has(u, 'requests.manage') || has(u, 'settings.manage'),
      });
    });
  })
  .get('/', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const folder = (FOLDERS as readonly string[]).includes(c.req.query('folder') ?? '') ? (c.req.query('folder') as (typeof FOLDERS)[number]) : 'inbox';
    const search = (c.req.query('q') ?? '').trim().slice(0, 100);
    const client = c.req.query('client_org_id') ?? '';
    const record = c.req.query('request_id') ?? '';
    const limit = Math.min(Number(c.req.query('limit')) || 50, 100);
    const offset = Math.max(Number(c.req.query('offset')) || 0, 0);
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const where = [visibleSql(u, params), FOLDER_SQL[folder]];
      if (search) {
        params.push(`%${search.replace(/[%_\\]/g, '\\$&')}%`);
        const p = `$${params.length}`;
        where.push(`(m.subject ilike ${p} or m.body ilike ${p} or m.from_address ilike ${p} or array_to_string(m.to_addresses, ' ') ilike ${p} or co.name ilike ${p}
                     or sr.number ilike ${p} or sj.number ilike ${p} or qt.number ilike ${p} or iq.reference ilike ${p} or tb.reference ilike ${p})`);
      }
      if (/^[0-9a-f-]{36}$/.test(client)) {
        params.push(client);
        where.push(`m.client_org_id = $${params.length}`);
      }
      if (/^[0-9a-f-]{36}$/.test(record)) {
        params.push(record);
        where.push(`(m.request_id = $${params.length} or m.job_id in (select id from service_jobs where request_id = $${params.length}))`);
      }
      params.push(limit + 1, offset);
      const rows = await q.query(
        `select ${LIST_COLS} ${LIST_FROM} where ${where.join(' and ')} order by coalesce(m.received_at, o.sent_at, m.updated_at) desc limit $${params.length - 1} offset $${params.length}`,
        params,
      );
      return c.json({ items: rows.slice(0, limit), more: rows.length > limit, folder });
    });
  })
  /** What the composer needs for one record: recipients of the same client, issued documents with their delivery state, files, variables. */
  .get('/context', async (c) => {
    const u = me(c);
    const p = parentSchema.parse({ inquiry_id: c.req.query('inquiry_id') || undefined, request_id: c.req.query('request_id') || undefined, job_id: c.req.query('job_id') || undefined, training_booking_id: c.req.query('training_booking_id') || undefined, quotation_id: c.req.query('quotation_id') || undefined });
    return tx(c, async (q) => {
      const ctx = await parentContext(q, u, p);
      const cfg = await getEmailConfig(q, svc(c).config);
      let requestId = p.request_id ?? null;
      if (!requestId && p.job_id) requestId = (await q.query<{ request_id: string }>('select request_id from service_jobs where id = $1', [p.job_id]))[0]?.request_id ?? null;
      const [client] = ctx.client_org_id ? await q.query<{ id: string; name: string }>('select id, name from client_orgs where id = $1', [ctx.client_org_id]) : [];
      const contacts = ctx.client_org_id
        ? await q.query<{ name: string; email: string; position: string }>(
            `select full_name as name, lower(email) as email, coalesce(position_title, '') as position from users where kind = 'client' and client_org_id = $1 and is_active and email is not null and email <> '' order by full_name`,
            [ctx.client_org_id],
          )
        : [];
      let suggested = '';
      let record: { kind: string; id: string; number: string; href: string };
      let jobs: { id: string; number: string }[] = [];
      let quotations: { id: string; number: string }[] = [];
      let documents: any[] = [];
      let files: any[] = [];
      if (requestId) {
        const [r] = await q.query<{ number: string; email: string | null }>(
          `select r.number, coalesce(ru.email, i.contact_email) as email from service_requests r left join users ru on ru.id = r.requested_by_user_id left join inquiries i on i.id = r.inquiry_id where r.id = $1`,
          [requestId],
        );
        suggested = r?.email ?? '';
        record = { kind: 'request', id: requestId, number: r?.number ?? '', href: `/requests/${requestId}` };
        jobs = await q.query('select id, number from service_jobs where request_id = $1 order by number', [requestId]);
        quotations = await q.query('select id, number from quotations where request_id = $1 order by number', [requestId]);
        documents = await q.query(
          `select d.id, d.number, d.revision, d.kind, d.status, d.issued_at, j.number as job_number, j.id as job_id
             from documents d left join service_jobs j on j.id = d.job_id left join quotation_revisions qr on qr.id = d.quotation_revision_id left join quotations qt on qt.id = qr.quotation_id
            where d.status = 'issued' and (j.request_id = $1 or qt.request_id = $1) order by j.number nulls first, d.number`,
          [requestId],
        );
        for (const d of documents) d.delivery = await deliveryInfo(q, d.id);
        files = await q.query(
          `select f.id, f.original_name, f.kind, f.owner_kind from files f where f.removed_at is null and ((f.owner_kind = 'request' and f.owner_id = $1) or (f.owner_kind = 'job' and f.owner_id in (select id from service_jobs where request_id = $1))) order by f.created_at`,
          [requestId],
        );
      } else if (p.inquiry_id) {
        const [i] = await q.query<{ reference: string; contact_email: string }>('select reference, contact_email from inquiries where id = $1', [p.inquiry_id]);
        suggested = i?.contact_email ?? '';
        record = { kind: 'inquiry', id: p.inquiry_id, number: i?.reference ?? '', href: `/inquiries/${p.inquiry_id}` };
      } else {
        const [b] = await q.query<{ reference: string; contact_email: string; session_id: string }>('select reference, contact_email, session_id from training_bookings where id = $1', [p.training_booking_id]);
        suggested = b?.contact_email ?? '';
        record = { kind: 'training', id: p.training_booking_id!, number: b?.reference ?? '', href: `/training-desk/sessions/${b?.session_id ?? ''}` };
      }
      const job = p.job_id ? jobs.find((j) => j.id === p.job_id) : undefined;
      const quote = p.quotation_id ? quotations.find((x) => x.id === p.quotation_id) : quotations.at(-1);
      const contact = contacts.find((x) => x.email === suggested.toLowerCase()) ?? contacts[0];
      return c.json({
        label: ctx.label,
        record,
        client: client ?? null,
        request_id: requestId,
        jobs,
        quotations,
        contacts,
        suggested_to: suggested.toLowerCase(),
        documents,
        files,
        sender: { address: cfg.sender_address, name: cfg.sender_name },
        vars: {
          client_name: client?.name ?? '',
          contact_name: contact?.name ?? 'Sir/Madam',
          request_number: requestId ? record.number : ctx.label,
          job_number: job?.number ?? '',
          job_number_suffix: job ? ` (job ${job.number})` : '',
          quotation_number: quote?.number ?? '',
          sender_name: u.full_name,
          company_name: cfg.sender_name,
        },
      });
    });
  })
  /* ---------------------------------------------------------------- templates */
  .get('/templates', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING, 'settings.manage');
    return tx(c, async (q) =>
      c.json({ items: await q.query(`select t.id, t.name, t.topic, t.subject, t.body, t.is_active, t.updated_at, uu.full_name as updated_by_name from email_templates t left join users uu on uu.id = t.updated_by order by t.is_active desc, t.name`), vars: TEMPLATE_VARS }),
    );
  })
  .post('/templates', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage', 'settings.manage');
    const input = await body(c, templateSchema);
    return tx(c, async (q) => {
      const [row] = await q.query<{ id: string }>('insert into email_templates (name, topic, subject, body, is_active, created_by, updated_by) values ($1,$2,$3,$4,$5,$6,$6) returning id', [input.name, input.topic, input.subject, input.body, input.is_active, u.id]);
      await audit(q, u.id, 'email_template.created', 'email_template', row!.id, null, { name: input.name }, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .put('/templates/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage', 'settings.manage');
    const id = param(c, 'id');
    const input = await body(c, templateSchema);
    return tx(c, async (q) => {
      const [row] = await q.query('update email_templates set name = $2, topic = $3, subject = $4, body = $5, is_active = $6, updated_by = $7, updated_at = now() where id = $1 returning id', [id, input.name, input.topic, input.subject, input.body, input.is_active, u.id]);
      if (!row) throw notFound('Template');
      await audit(q, u.id, 'email_template.updated', 'email_template', id, null, { name: input.name, is_active: input.is_active }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /* ---------------------------------------------------------------- mailbox */
  /** Synchronise now (also runs every minute on the server). In demo mode replies are simulated instead. */
  .post('/sync', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage', 'settings.manage');
    const r = await syncMailbox(svc(c).db, svc(c).config);
    return c.json(r);
  })
  /**
   * DEMO ONLY (test sink, real e-mail not allowed on this server): simulate a client's reply as it would arrive
   * from Gmail, through the same matching code. Never available on a server allowed to send real e-mail.
   */
  .post('/demo/inbound', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const input = await body(
      c,
      z.object({ reply_to_id: uuid.optional(), from_address: z.string().trim().toLowerCase().email().max(200), subject: reqText(250), body: reqText(20000), with_attachment: z.boolean().default(false), thread_hint: text(100).optional() }),
    );
    return tx(c, async (q) => {
      const cfg = await getEmailConfig(q, svc(c).config);
      if (svc(c).config.emailAllowReal || cfg.transport !== 'test_sink') throw conflict('Simulated replies are only available in demo mode (test sink).', 'not_demo');
      let inReplyTo: string | null = null;
      let refs: string[] = [];
      if (input.reply_to_id) {
        const [m] = await q.query<{ rfc_message_id: string | null; references_ids: string[]; status: string }>('select rfc_message_id, references_ids, status from correspondence where id = $1', [input.reply_to_id]);
        if (!m || !m.rfc_message_id) throw invalid('That message has no e-mail identifier yet (it was never queued)');
        if (m.status !== 'sent' && m.status !== 'recorded') throw invalid('A client can only reply to a message that was actually sent');
        inReplyTo = m.rfc_message_id;
        refs = [...(m.references_ids ?? []), m.rfc_message_id];
      }
      const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
      const id = randomUUID();
      const out = await ingestInbound(
        q,
        svc(c).config,
        {
          source: 'demo',
          provider_id: `demo-${id}`,
          thread_id: null,
          rfc_message_id: `<demo-${id}@${input.from_address.split('@')[1]}>`,
          in_reply_to: inReplyTo,
          references: refs,
          from: input.from_address,
          to: [cfg.sender_address],
          cc: [],
          subject: input.subject,
          body: input.body,
          date: svc(c).now(),
          attachments: input.with_attachment ? [{ name: 'signed-purchase-order (demo).pdf', mime: 'application/pdf', data: pdf }] : [],
          force: true,
        },
        cfg.sender_address,
      );
      await audit(q, u.id, 'correspondence.demo_inbound', 'correspondence', out.id ?? null, null, { outcome: out.outcome, from: input.from_address }, clientIp(c));
      return c.json(out, 201);
    });
  })
  .get('/attachments/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    const { row, data } = await tx(c, async (q) => {
      const [a] = await q.query<{ correspondence_id: string; name: string; mime: string; storage_name: string }>('select correspondence_id, name, mime, storage_name from email_inbound_attachments where id = $1', [id]);
      if (!a) throw notFound('Attachment');
      await loadVisible(q, u, a.correspondence_id);
      return { row: a, data: readStored(svc(c).config.uploadDir, a.storage_name) };
    });
    // What a client sent is not trusted: always a download, never rendered by the browser.
    return new Response(new Uint8Array(data), {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  })
  /* ---------------------------------------------------------------- one message */
  .get('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const row = await loadVisible(q, u, id);
      const documents = (row.document_ids as string[]).length
        ? await q.query<any>('select id, number, revision, status, kind from documents where id = any($1::uuid[]) order by number', [row.document_ids])
        : [];
      // Per document and revision: what THIS message means for its delivery, and the document's overall state.
      for (const d of documents) {
        d.this_message = row.status === 'sent' ? 'Sent with this e-mail (counts as delivery)' : row.status === 'failed' ? 'Not sent — does not count' : row.status === 'draft' ? 'Draft — not sent' : 'In the outbox — does not count yet';
        d.delivery = await deliveryInfo(q, d.id);
      }
      const attempts = row.outbox_id ? await q.query('select attempt, at, ok, transport, error from email_attempts where outbox_id = $1 order by attempt', [row.outbox_id]) : [];
      const received = await q.query('select id, name, size_bytes, mime from email_inbound_attachments where correspondence_id = $1 order by created_at', [id]);
      const sentFiles = (row.file_ids as string[]).length ? await q.query('select id, original_name from files where id = any($1::uuid[])', [row.file_ids]) : [];
      return c.json({ ...row, documents, attempts, received_files: received, files: sentFiles, can_edit: mayEdit(u, row as { author_user_id: string | null }), can_triage: has(u, 'requests.manage') });
    });
  })
  .post('/:id/read', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      await loadVisible(q, u, id);
      await q.query(`update correspondence set read_at = coalesce(read_at, now()), read_by = coalesce(read_by, $2) where id = $1 and direction = 'incoming'`, [id, u.id]);
      return c.json({ ok: true });
    });
  })
  /** Start a reply: a draft in the same conversation, threaded to the message answered. */
  .post('/:id/reply', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const row = await loadVisible(q, u, id);
      if (row.triage !== 'linked') throw conflict('Link this message to a record before replying, so the reply is kept with the right client');
      const to = row.direction === 'incoming' ? [row.from_address] : row.to_addresses;
      const subject = /^re:/i.test(row.subject) ? row.subject : `Re: ${row.subject}`;
      const [d] = await q.query<{ id: string }>(
        `insert into correspondence (direction, status, inquiry_id, request_id, job_id, training_booking_id, quotation_id, client_org_id, to_addresses, cc_addresses, subject, body, author_user_id, topic, reply_to_id)
         values ('outgoing','draft',$1,$2,$3,$4,$5,$6,$7,'{}',$8,'',$9,$10,$11) returning id`,
        [row.inquiry_id, row.request_id, row.job_id, row.training_booking_id, row.quotation_id, row.client_org_id, to, subject.slice(0, 250), u.id, row.topic, id],
      );
      await audit(q, u.id, 'correspondence.reply_started', 'correspondence', d!.id, row.client_org_id, { reply_to: id }, clientIp(c));
      return c.json({ id: d!.id }, 201);
    });
  })
  /** A failed message: queue the SAME message again (same Message-ID); earlier attempts stay in its history. */
  .post('/:id/retry', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const row = await loadVisible(q, u, id);
      if (!mayEdit(u, row as { author_user_id: string | null })) throw conflict('Only the author or a coordinator can send this again');
      if (row.status !== 'failed' || !row.outbox_id) throw conflict('Only a failed message can be sent again');
      await q.query(`update email_outbox set status = 'queued', max_attempts = attempts + 3, next_attempt_at = now(), updated_at = now() where id = $1 and status = 'failed'`, [row.outbox_id]);
      await q.query(`update correspondence set status = 'queued', updated_at = now() where id = $1 and status = 'failed'`, [id]);
      await audit(q, u.id, 'correspondence.retry', 'correspondence', id, row.client_org_id, { outbox_id: row.outbox_id }, clientIp(c));
      return c.json({ ok: true, status: 'queued' });
    });
  })
  /** Copy a sent or failed message into a new draft (e.g. to correct an address). The original stays as it was. */
  .post('/:id/duplicate', async (c) => {
    const u = me(c);
    requirePerm(u, ...MESSAGING);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const row = await loadVisible(q, u, id);
      if (row.direction !== 'outgoing' || row.status === 'draft') throw conflict('Only a sent or failed message can be copied');
      const [full] = await q.query<any>('select * from correspondence where id = $1', [id]);
      const [d] = await q.query<{ id: string }>(
        `insert into correspondence (direction, status, inquiry_id, request_id, job_id, training_booking_id, quotation_id, client_org_id, to_addresses, cc_addresses, subject, body, document_ids, file_ids, author_user_id, topic, reply_to_id)
         values ('outgoing','draft',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
        [full.inquiry_id, full.request_id, full.job_id, full.training_booking_id, full.quotation_id, full.client_org_id, full.to_addresses, full.cc_addresses, full.subject, full.body, full.document_ids, full.file_ids, u.id, full.topic, full.reply_to_id],
      );
      await audit(q, u.id, 'correspondence.copied', 'correspondence', d!.id, full.client_org_id, { from: id }, clientIp(c));
      return c.json({ id: d!.id }, 201);
    });
  })
  /** Link an unassigned message to the right record. A sender of another client needs a reason (audited). */
  .post('/:id/link', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const input = await body(c, parentSchema.extend({ override_reason: text(500).optional() }));
    return tx(c, async (q) => {
      const [row] = await q.query<{ triage: string; direction: string; from_address: string; match_note: string }>('select triage, direction, from_address, match_note from correspondence where id = $1 for update', [id]);
      if (!row || row.direction !== 'incoming') throw notFound('Message');
      if (row.triage === 'linked') throw conflict('This message is already linked');
      const ctx = await parentContext(q, u, input);
      const owners = await q.query<{ client_org_id: string; name: string }>(`select distinct u.client_org_id, o.name from users u join client_orgs o on o.id = u.client_org_id where u.kind = 'client' and lower(u.email) = $1`, [row.from_address.toLowerCase()]);
      const otherClient = owners.length > 0 && !owners.some((o) => o.client_org_id === ctx.client_org_id);
      if (otherClient && !input.override_reason?.trim()) throw invalid(`${row.from_address} is a contact of ${owners.map((o) => o.name).join(', ')}, not of this record's client. Give a reason to link it anyway.`, { override_reason: 'Required' });
      let requestId = input.request_id ?? null;
      let jobId = input.job_id ?? null;
      if (!requestId && jobId) requestId = (await q.query<{ request_id: string }>('select request_id from service_jobs where id = $1', [jobId]))[0]?.request_id ?? null;
      await q.query(
        `update correspondence set triage = 'linked', inquiry_id = $2, request_id = $3, job_id = $4, training_booking_id = $5, quotation_id = $6, client_org_id = $7,
                triaged_by = $8, triaged_at = now(), triage_reason = $9, match_note = trim(match_note || ' Linked by staff to ' || $10 || '.'), updated_at = now() where id = $1`,
        [id, input.inquiry_id ?? null, requestId, jobId, input.training_booking_id ?? null, input.quotation_id ?? null, ctx.client_org_id, u.id, input.override_reason ?? '', ctx.label],
      );
      await audit(q, u.id, 'correspondence.linked', 'correspondence', id, ctx.client_org_id, { record: ctx.label, other_client_sender: otherClient, reason: input.override_reason ?? null }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Not for the CMMS (spam, unrelated): set aside, never deleted. */
  .post('/:id/dismiss', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(300) }));
    return tx(c, async (q) => {
      const [row] = await q.query<{ triage: string }>('select triage from correspondence where id = $1 for update', [id]);
      if (!row) throw notFound('Message');
      if (row.triage !== 'unassigned') throw conflict('Only an unassigned message can be set aside');
      await q.query(`update correspondence set triage = 'dismissed', triaged_by = $2, triaged_at = now(), triage_reason = $3, updated_at = now() where id = $1`, [id, u.id, reason]);
      await audit(q, u.id, 'correspondence.dismissed', 'correspondence', id, null, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });
