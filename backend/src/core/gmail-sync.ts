import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../auth/password';
import type { Config } from '../config';
import type { Db, Queryable } from '../db/types';
import { MAX_FILE_BYTES } from './files';
import { GMAIL_READ_SCOPE, getGmailConnection, patchGmailConnection } from './gmail-state';
import { getEmailConfig, gmailAccessToken } from './mail';
import { notify, providerUsersWith } from './notify';

/*
 * docs/34 §4: client replies into the CMMS.
 *
 * Matching uses e-mail identifiers only, in this order:
 *   1. In-Reply-To / References name a Message-ID this system sent (email_outbox.message_id_header);
 *   2. … or a reply already linked to a conversation (correspondence.rfc_message_id);
 *   3. the Gmail thread id of a known conversation.
 * The subject is never used to link: a record number in the subject is only offered to staff as a suggestion.
 * A matched reply from a contact of ANOTHER client is not linked (Unassigned, with the reason).
 *
 * Duplicates: the Gmail message id and the incoming Message-ID are unique; copies of the system's own messages
 * (Gmail "Sent") are recognised by their Message-ID or Gmail id and skipped. Messages sent directly from the
 * Gmail account in a known conversation are recorded as "sent from Gmail" (never counted as document delivery).
 *
 * Nothing here changes a quotation, a result or a job: a reply is a message for staff to read and act on.
 */

export interface InboundMessage {
  source: 'gmail' | 'demo';
  provider_id: string | null;
  thread_id: string | null;
  rfc_message_id: string | null;
  in_reply_to: string | null;
  references: string[];
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  date: Date;
  attachments: { name: string; mime: string; data: Buffer }[];
  /** Import even when nothing links it (demo simulator; the real mailbox imports only client-related mail). */
  force?: boolean;
}

export type IngestResult = { outcome: 'duplicate' | 'own_copy' | 'ignored' | 'linked' | 'unassigned' | 'sent_direct'; id?: string };

const ids = (s: string | null | undefined) => (s ?? '').match(/<[^<>\s]+>/g) ?? [];
export const addressOf = (s: string) => (s.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? s.trim()).toLowerCase();
export const addressList = (s: string | null | undefined) => (s ?? '').split(',').map((x) => addressOf(x)).filter((x) => x.includes('@'));

const PARENT_COLS = 'inquiry_id, request_id, job_id, training_booking_id, quotation_id, client_org_id';
type ParentRow = { id: string; inquiry_id: string | null; request_id: string | null; job_id: string | null; training_booking_id: string | null; quotation_id: string | null; client_org_id: string | null; sent_by: string | null; author_user_id: string | null };

async function findConversation(q: Queryable, m: InboundMessage): Promise<{ row: ParentRow; via: string } | null> {
  const refs = [...new Set([...(m.in_reply_to ? ids(m.in_reply_to) : []), ...m.references])];
  if (refs.length) {
    const [mine] = await q.query<ParentRow>(
      `select c.id, ${PARENT_COLS.split(', ').map((x) => `c.${x}`).join(', ')}, c.sent_by, c.author_user_id from email_outbox o join correspondence c on c.outbox_id = o.id
        where o.message_id_header = any($1) order by o.created_at desc limit 1`,
      [refs],
    );
    if (mine) return { row: mine, via: 'its In-Reply-To/References header names a message sent from this system' };
    const [prev] = await q.query<ParentRow>(
      `select id, ${PARENT_COLS}, sent_by, author_user_id from correspondence where rfc_message_id = any($1) and triage = 'linked' order by created_at desc limit 1`,
      [refs],
    );
    if (prev) return { row: prev, via: 'its References header names an earlier message in this conversation' };
  }
  if (m.thread_id) {
    const [t] = await q.query<ParentRow>(
      `select id, ${PARENT_COLS}, sent_by, author_user_id from correspondence where gmail_thread_id = $1 and triage = 'linked' order by created_at desc limit 1`,
      [m.thread_id],
    );
    if (t) return { row: t, via: 'it is in the same Gmail thread as this conversation' };
  }
  return null;
}

/** Record numbers mentioned in the subject: offered to staff, never used to link automatically. */
async function suggestions(q: Queryable, subject: string): Promise<string[]> {
  if (!subject.trim()) return [];
  const rows = await q.query<{ number: string }>(
    `select number from (select number from service_requests union all select number from service_jobs union all select number from quotations) x
      where length(number) >= 5 and position(lower(number) in lower($1)) > 0 limit 3`,
    [subject],
  );
  return rows.map((r) => r.number);
}

async function saveAttachments(q: Queryable, uploadDir: string, correspondenceId: string, files: InboundMessage['attachments']): Promise<string[]> {
  const skipped: string[] = [];
  for (const f of files) {
    if (!f.data.length) continue;
    if (f.data.length > MAX_FILE_BYTES) {
      skipped.push(`${f.name} (over 10 MB, still in the mailbox)`);
      continue;
    }
    mkdirSync(uploadDir, { recursive: true });
    const storage = randomBytes(18).toString('hex');
    writeFileSync(join(uploadDir, storage), f.data, { flag: 'wx' });
    const name = f.name.replace(/[\u0000-\u001f"\\/]/g, '_').slice(0, 150) || 'attachment';
    await q.query('insert into email_inbound_attachments (correspondence_id, name, mime, size_bytes, sha256, storage_name) values ($1,$2,$3,$4,$5,$6)', [
      correspondenceId,
      name,
      (f.mime || 'application/octet-stream').slice(0, 100),
      f.data.length,
      sha256(f.data),
      storage,
    ]);
  }
  return skipped;
}

/** One incoming message (from Gmail or the demo simulator) into the communication center. Idempotent. */
export async function ingestInbound(q: Queryable, cfg: Pick<Config, 'uploadDir'>, m: InboundMessage, ourAddress: string): Promise<IngestResult> {
  // Duplicate prevention: the same Gmail message, the same Message-ID, or a copy of our own sent message.
  if (m.provider_id) {
    const [dup] = await q.query('select 1 from correspondence where gmail_message_id = $1', [m.provider_id]);
    if (dup) return { outcome: 'duplicate' };
    const [own] = await q.query('select 1 from email_outbox where provider_message_id = $1', [`gmail:${m.provider_id}`]);
    if (own) return { outcome: 'own_copy' };
  }
  if (m.rfc_message_id) {
    const [own] = await q.query('select 1 from email_outbox where message_id_header = $1', [m.rfc_message_id]);
    if (own) return { outcome: 'own_copy' };
    const [dup] = await q.query(`select 1 from correspondence where rfc_message_id = $1 and direction = 'incoming'`, [m.rfc_message_id]);
    if (dup) return { outcome: 'duplicate' };
  }
  const from = addressOf(m.from);
  const conv = await findConversation(q, m);
  const fromUs = Boolean(ourAddress) && from === ourAddress.toLowerCase();

  // Sent directly from the company Gmail account (not through the CMMS).
  if (fromUs) {
    if (!conv) return { outcome: 'ignored' };
    const r = conv.row;
    const [row] = await q.query<{ id: string }>(
      `insert into correspondence (direction, status, source, triage, ${PARENT_COLS}, to_addresses, cc_addresses, from_address, subject, body, received_at,
                                   rfc_message_id, in_reply_to, references_ids, gmail_message_id, gmail_thread_id, reply_to_id, match_note)
       values ('outgoing','sent','gmail_direct','linked',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
      [r.inquiry_id, r.request_id, r.job_id, r.training_booking_id, r.quotation_id, r.client_org_id, m.to, m.cc, from, m.subject.slice(0, 250) || '(no subject)', m.body, m.date,
       m.rfc_message_id, m.in_reply_to, m.references, m.provider_id, m.thread_id, r.id, `Sent from the Gmail account outside the CMMS; ${conv.via}. Attachments are not tracked as document delivery.`],
    );
    return { outcome: 'sent_direct', id: row!.id };
  }

  // Client-separation check: a contact of another client is never linked automatically.
  let linked = conv;
  let note = conv ? `Linked because ${conv.via}.` : '';
  const owners = await q.query<{ client_org_id: string; name: string }>(
    `select distinct u.client_org_id, o.name from users u join client_orgs o on o.id = u.client_org_id where u.kind = 'client' and lower(u.email) = $1`,
    [from],
  );
  if (conv?.row.client_org_id) {
    if (owners.length && !owners.some((o) => o.client_org_id === conv.row.client_org_id)) {
      note = `Not linked: ${from} is a contact of ${owners.map((o) => o.name).join(', ')}, not of the conversation's client. Check before linking.`;
      linked = null;
    } else if (!owners.length) note += ` The sender is not in the client's contact list.`;
  }
  if (!linked) {
    const sug = await suggestions(q, m.subject);
    if (!note) note = sug.length ? `No e-mail identifier matched. The subject mentions ${sug.join(', ')} — check before linking.` : 'No e-mail identifier matched a conversation.';
    else if (sug.length) note += ` The subject mentions ${sug.join(', ')}.`;
    // The real mailbox also receives unrelated mail: only client-related messages are imported.
    if (!m.force && !owners.length && !sug.length && !conv) return { outcome: 'ignored' };
  }
  const r = linked?.row;
  const [row] = await q.query<{ id: string }>(
    `insert into correspondence (direction, status, source, triage, ${PARENT_COLS}, to_addresses, cc_addresses, from_address, subject, body, received_at,
                                 rfc_message_id, in_reply_to, references_ids, gmail_message_id, gmail_thread_id, reply_to_id, match_note)
     values ('incoming','recorded',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning id`,
    [m.source, r ? 'linked' : 'unassigned', r?.inquiry_id ?? null, r?.request_id ?? null, r?.job_id ?? null, r?.training_booking_id ?? null, r?.quotation_id ?? null, r?.client_org_id ?? null,
     m.to, m.cc, from, m.subject.slice(0, 250) || '(no subject)', m.body, m.date, m.rfc_message_id, m.in_reply_to, m.references, m.provider_id, m.thread_id, r?.id ?? null, note.trim()],
  );
  const id = row!.id;
  const skipped = await saveAttachments(q, cfg.uploadDir, id, m.attachments);
  if (skipped.length) await q.query(`update correspondence set match_note = match_note || $2 where id = $1`, [id, ` Attachments not imported: ${skipped.join('; ')}.`]);

  // Notify the responsible staff: whoever sent the message being answered; else the client's coordinators.
  if (r) {
    const who = [r.sent_by ?? r.author_user_id].filter((x): x is string => Boolean(x));
    const users = who.length ? who : await providerUsersWith(q, 'requests.manage', r.client_org_id);
    await notify(q, users, `Client reply from ${from}: ${m.subject.slice(0, 80)}`, `/messages?id=${id}`, 'correspondence', id, r.client_org_id);
  } else {
    await notify(q, await providerUsersWith(q, 'requests.manage', null), `Unassigned e-mail from ${from} needs linking`, `/messages?folder=unassigned&id=${id}`, 'correspondence', id, null);
  }
  return { outcome: r ? 'linked' : 'unassigned', id };
}

/* ------------------------------------------------------------------ Gmail API (gmail.readonly) */

type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: Part[] };
type GmailMessage = { id: string; threadId?: string; labelIds?: string[]; internalDate?: string; payload?: Part };

const header = (p: Part | undefined, name: string) => p?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
const unb64 = (s: string) => Buffer.from(s, 'base64url');
const htmlToText = (h: string) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** Exported for tests: a Gmail API message (format=full) into an InboundMessage, fetching attachment bodies. */
export async function fromGmail(msg: GmailMessage, getAttachment: (attId: string) => Promise<Buffer>): Promise<InboundMessage> {
  let text: string | null = null;
  let html: string | null = null;
  const attachments: InboundMessage['attachments'] = [];
  const walk = async (p: Part | undefined) => {
    if (!p) return;
    if (p.filename) {
      const data = p.body?.attachmentId ? await getAttachment(p.body.attachmentId) : p.body?.data ? unb64(p.body.data) : Buffer.alloc(0);
      attachments.push({ name: p.filename, mime: p.mimeType ?? 'application/octet-stream', data });
    } else if (p.mimeType === 'text/plain' && p.body?.data && text === null) text = unb64(p.body.data).toString('utf8');
    else if (p.mimeType === 'text/html' && p.body?.data && html === null) html = unb64(p.body.data).toString('utf8');
    for (const c of p.parts ?? []) await walk(c);
  };
  await walk(msg.payload);
  const p = msg.payload;
  return {
    source: 'gmail',
    provider_id: msg.id,
    thread_id: msg.threadId ?? null,
    rfc_message_id: ids(header(p, 'Message-ID'))[0] ?? null,
    in_reply_to: header(p, 'In-Reply-To'),
    references: ids(header(p, 'References')),
    from: header(p, 'From') ?? '',
    to: addressList(header(p, 'To')),
    cc: addressList(header(p, 'Cc')),
    subject: header(p, 'Subject') ?? '',
    body: (text ?? (html ? htmlToText(html) : '')).slice(0, 20000),
    date: msg.internalDate ? new Date(Number(msg.internalDate)) : new Date(),
    attachments,
  };
}

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SKIP_LABELS = ['DRAFT', 'SPAM', 'TRASH', 'CHAT'];

export interface SyncResult { ran: boolean; reason?: string; fetched: number; imported: number; linked: number; unassigned: number; skipped: number; error?: string }

/**
 * Pull new messages from the connected mailbox (users.history.list from the last history id; on first run or
 * when the history id is too old, the last 7 days via users.messages.list). Safe to run repeatedly.
 */
export async function syncMailbox(db: Db, cfg: Config, fetchFn: typeof fetch = fetch): Promise<SyncResult> {
  const res: SyncResult = { ran: false, fetched: 0, imported: 0, linked: 0, unassigned: 0, skipped: 0 };
  const pre = await db.tx(async (q) => ({ ec: await getEmailConfig(q, cfg), conn: await getGmailConnection(q) }));
  if (pre.ec.transport !== 'gmail_api') return { ...res, reason: 'The company e-mail is not using Gmail' };
  if (!pre.ec.gmail_sync) return { ...res, reason: 'Reading replies is switched off (sending only)' };
  if (!pre.conn.scopes.includes(GMAIL_READ_SCOPE)) return { ...res, reason: 'The Google account was connected for sending only; reconnect to allow reading replies' };
  if (pre.conn.auth_error) return { ...res, reason: 'The Google account needs to be reconnected' };
  res.ran = true;
  try {
    const token = await db.tx((q) => gmailAccessToken(q, cfg, pre.ec, fetchFn));
    const get = async (path: string) => {
      const r = await fetchFn(`${API}/${path}`, { headers: { authorization: `Bearer ${token}` } });
      if (r.status === 401 || r.status === 403) {
        await db.tx((q) => patchGmailConnection(q, { auth_error: `Gmail refused to read the mailbox (HTTP ${r.status}); reconnect the account`, auth_error_at: new Date().toISOString() }));
      }
      return r;
    };
    const json = async <T>(path: string): Promise<T> => {
      const r = await get(path);
      if (!r.ok) throw Object.assign(new Error(`Gmail API ${path.split('?')[0]} failed (HTTP ${r.status})`), { status: r.status });
      return (await r.json()) as T;
    };
    const profile = await json<{ emailAddress: string; historyId: string }>('profile');
    let messageIds: string[] = [];
    let fullScan = !pre.conn.history_id;
    if (!fullScan) {
      try {
        let page: string | undefined;
        do {
          const h = await json<{ history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[]; nextPageToken?: string }>(
            `history?startHistoryId=${encodeURIComponent(pre.conn.history_id!)}&historyTypes=messageAdded&maxResults=500${page ? `&pageToken=${page}` : ''}`,
          );
          for (const e of h.history ?? []) for (const a of e.messagesAdded ?? []) if (!(a.message.labelIds ?? []).some((l) => SKIP_LABELS.includes(l))) messageIds.push(a.message.id);
          page = h.nextPageToken;
        } while (page);
      } catch (e) {
        // A history id older than Gmail keeps (about a week) answers 404: fall back to a recent full scan.
        if ((e as { status?: number }).status !== 404) throw e;
        fullScan = true;
      }
    }
    if (fullScan) {
      const l = await json<{ messages?: { id: string }[] }>(`messages?q=${encodeURIComponent('newer_than:7d -in:chats -in:spam -in:trash -in:drafts')}&maxResults=200`);
      messageIds = (l.messages ?? []).map((x) => x.id);
    }
    const seen = new Set<string>();
    for (const id of messageIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const known = await db.tx((q) => q.query(`select 1 from correspondence where gmail_message_id = $1 union all select 1 from email_outbox where provider_message_id = $2 limit 1`, [id, `gmail:${id}`]));
      if (known.length) {
        res.skipped++;
        continue;
      }
      const msg = await json<GmailMessage>(`messages/${encodeURIComponent(id)}?format=full`);
      if ((msg.labelIds ?? []).some((l) => SKIP_LABELS.includes(l))) continue;
      res.fetched++;
      const inbound = await fromGmail(msg, async (att) => unb64((await json<{ data: string }>(`messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(att)}`)).data ?? ''));
      const out = await db.tx((q) => ingestInbound(q, cfg, inbound, pre.ec.sender_address));
      if (out.outcome === 'linked' || out.outcome === 'sent_direct') res.linked++;
      if (out.outcome === 'unassigned') res.unassigned++;
      if (out.id) res.imported++;
      else res.skipped++;
    }
    await db.tx((q) =>
      patchGmailConnection(q, { history_id: profile.historyId, account_email: profile.emailAddress?.toLowerCase() ?? null, last_sync_at: new Date().toISOString(), last_sync_error: null, last_sync_imported: res.imported }),
    );
  } catch (e) {
    res.error = (e as Error).message.slice(0, 300);
    await db.tx((q) => patchGmailConnection(q, { last_sync_at: new Date().toISOString(), last_sync_error: res.error! }));
  }
  return res;
}
