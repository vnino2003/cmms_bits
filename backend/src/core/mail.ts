import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';
import type { Db, Queryable } from '../db/types';
import { ApiError, conflict, invalid } from '../http/errors';
import { readStored } from './files';
import { GMAIL_SEND_SCOPE, patchGmailConnection } from './gmail-state';

/*
 * Company e-mail (docs/09 §4). The system is the source of business records; e-mail is only a channel.
 *  - Every message goes through a durable outbox (email_outbox) with retry and backoff.
 *  - "sent" means the mail service ACCEPTED the message. Delivery to an inbox and reading are never
 *    known and never claimed.
 *  - Transports: 'test_sink' (default outside production: stored locally, never leaves the machine),
 *    'gmail_api' (Google Workspace / Gmail via OAuth 2.0 with the gmail.send scope; real sending is
 *    refused unless Config.emailAllowReal), or 'off'.
 *  - Secrets (OAuth client secret, refresh token) are encrypted with AES-256-GCM using a key outside
 *    the database. They are never returned by the API, written to logs or shown in the UI: only a hint.
 *  - docs/34: every message has a stable Message-ID (kept across retries) so client replies can be matched by
 *    In-Reply-To / References; replies are threaded with In-Reply-To, References and the Gmail thread id.
 *    Each attempt is kept in email_attempts. Replies come back through the Gmail synchronisation (gmail-sync.ts).
 */

export type Transport = 'off' | 'test_sink' | 'gmail_api';
export type EmailCategory = 'acknowledgment' | 'internal_alert' | 'training' | 'correspondence' | 'test';

export interface EmailConfig {
  transport: Transport;
  sender_address: string;
  sender_name: string;
  reply_to: string;
  company_recipients: string[];
  send_acknowledgments: boolean;
  send_internal_alerts: boolean;
  send_training: boolean;
  send_correspondence: boolean;
  gmail_client_id: string;
  /** docs/34: also read client replies from the mailbox (asks Google for gmail.readonly as well as gmail.send). */
  gmail_sync: boolean;
  /** Test sink only: fail the next N attempts, to exercise retry and failure visibility. */
  test_fail_next: number;
}

export const EMAIL_DEFAULTS: EmailConfig = {
  transport: 'test_sink',
  sender_address: '',
  sender_name: '',
  reply_to: '',
  company_recipients: [],
  send_acknowledgments: true,
  send_internal_alerts: true,
  send_training: true,
  send_correspondence: true,
  gmail_client_id: '',
  gmail_sync: true,
  test_fail_next: 0,
};
const KEY = 'email_config';
export const SECRET_KEYS = ['gmail_client_secret', 'gmail_refresh_token'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

export async function getEmailConfig(q: Queryable, cfg?: Pick<Config, 'profile'>): Promise<EmailConfig> {
  const [row] = await q.query<{ value: Partial<EmailConfig> }>('select value from settings where key = $1', [KEY]);
  const base = { ...EMAIL_DEFAULTS, ...(cfg?.profile === 'production' ? { transport: 'off' as Transport } : {}) };
  return { ...base, ...(row?.value ?? {}) };
}

export async function saveEmailConfig(q: Queryable, value: EmailConfig, by: string | null) {
  await q.query(
    `insert into settings (key, value, updated_at, updated_by) values ($1, $2, now(), $3)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [KEY, JSON.stringify(value), by],
  );
}

/* ------------------------------------------------------------------ secrets */

function keyBytes(cfg: Pick<Config, 'secretKey' | 'dataDir' | 'profile'>): Buffer {
  let k = cfg.secretKey;
  if (!k) {
    if (cfg.profile === 'production') throw new ApiError(409, 'secret_key_missing', 'Set BSP_SECRET_KEY on the server before storing e-mail credentials');
    // Development/demo only: a random key file next to the local database, created once.
    mkdirSync(cfg.dataDir, { recursive: true });
    const file = join(cfg.dataDir, 'secret.key');
    if (!existsSync(file)) {
      writeFileSync(file, randomBytes(32).toString('base64'), { flag: 'wx' });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* best effort on Windows */
      }
    }
    k = readFileSync(file, 'utf8').trim();
  }
  return createHash('sha256').update(k).digest();
}

export function encryptSecret(cfg: Pick<Config, 'secretKey' | 'dataDir' | 'profile'>, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyBytes(cfg), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
}

export function decryptSecret(cfg: Pick<Config, 'secretKey' | 'dataDir' | 'profile'>, stored: string): string {
  const raw = Buffer.from(stored.replace(/^v1:/, ''), 'base64');
  const d = createDecipheriv('aes-256-gcm', keyBytes(cfg), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

/** Hint only: length class and last 2 characters. Never enough to use the secret. */
export const secretHint = (s: string) => `set · ends …${s.slice(-2)}`;

export async function storeSecret(q: Queryable, cfg: Pick<Config, 'secretKey' | 'dataDir' | 'profile'>, key: SecretKey, plain: string, by: string) {
  await q.query(
    `insert into secrets (key, ciphertext, hint, updated_at, updated_by) values ($1,$2,$3,now(),$4)
     on conflict (key) do update set ciphertext = excluded.ciphertext, hint = excluded.hint, updated_at = now(), updated_by = excluded.updated_by`,
    [key, encryptSecret(cfg, plain), secretHint(plain), by],
  );
}

export async function readSecret(q: Queryable, cfg: Pick<Config, 'secretKey' | 'dataDir' | 'profile'>, key: SecretKey): Promise<string | null> {
  const [row] = await q.query<{ ciphertext: string }>('select ciphertext from secrets where key = $1', [key]);
  return row ? decryptSecret(cfg, row.ciphertext) : null;
}

export async function secretStatus(q: Queryable) {
  const rows = await q.query<{ key: string; hint: string; updated_at: Date }>('select key, hint, updated_at from secrets where key = any($1)', [[...SECRET_KEYS]]);
  return Object.fromEntries(SECRET_KEYS.map((k) => [k, rows.find((r) => r.key === k) ? { set: true, hint: rows.find((r) => r.key === k)!.hint, updated_at: rows.find((r) => r.key === k)!.updated_at } : { set: false }]));
}

/* ------------------------------------------------------------------ outbox */

const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;
export const isEmail = (s: string) => EMAIL_RE.test(s) && s.length <= 200;

export interface OutgoingEmail {
  category: EmailCategory;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  /** Only stored files: issued documents or files the caller already checked. */
  attachments?: { file_id: string; name: string }[];
  record_kind?: string;
  record_id?: string;
  created_by?: string | null;
  /** Threading (docs/34): the Message-ID being answered, the chain, and the Gmail thread to keep it in. */
  in_reply_to?: string | null;
  references?: string[];
  gmail_thread_id?: string | null;
}

/** Message-IDs are stored with angle brackets, lower-cased host part kept as generated. */
export const messageIdFor = (id: string, sender: string) => `<${id}@${(sender.split('@')[1] || 'provider.local').toLowerCase()}>`;

const SWITCH: Record<EmailCategory, keyof EmailConfig | null> = {
  acknowledgment: 'send_acknowledgments',
  internal_alert: 'send_internal_alerts',
  training: 'send_training',
  correspondence: 'send_correspondence',
  test: null,
};

/**
 * Queue a message. Automatic categories are skipped quietly when switched off (returns null);
 * correspondence a staff member explicitly sends is refused with a clear reason instead.
 */
export async function enqueueEmail(q: Queryable, m: OutgoingEmail, opts: { explicit?: boolean } = {}): Promise<string | null> {
  const cfg = await getEmailConfig(q);
  const sw = SWITCH[m.category];
  const off = cfg.transport === 'off' || (sw !== null && !cfg[sw]);
  if (off) {
    if (opts.explicit) throw conflict(cfg.transport === 'off' ? 'Company e-mail is switched off in Settings › E-mail' : 'Service correspondence e-mail is switched off in Settings › E-mail', 'email_off');
    return null;
  }
  const to = [...new Set(m.to.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const cc = [...new Set((m.cc ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (!to.length) {
    if (opts.explicit) throw invalid('Add at least one recipient');
    return null;
  }
  for (const a of [...to, ...cc]) if (!isEmail(a)) throw invalid(`Not a valid e-mail address: ${a}`);
  const id = randomUUID();
  const [row] = await q.query<{ id: string }>(
    `insert into email_outbox (id, category, to_addresses, cc_addresses, reply_to, subject, body_text, attachments, record_kind, record_id, created_by, message_id_header, in_reply_to, references_header, gmail_thread_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
    [
      id, m.category, to, cc, cfg.reply_to || null, m.subject.slice(0, 250), m.body, JSON.stringify(m.attachments ?? []), m.record_kind ?? null, m.record_id ?? null, m.created_by ?? null,
      messageIdFor(id, cfg.sender_address), m.in_reply_to ?? null, m.references?.length ? m.references.join(' ') : null, m.gmail_thread_id ?? null,
    ],
  );
  return row!.id;
}

/** Company notification recipients for internal alerts (configured, never inferred). */
export async function companyRecipients(q: Queryable): Promise<string[]> {
  return (await getEmailConfig(q)).company_recipients.filter(isEmail);
}

/* ------------------------------------------------------------------ MIME */

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');
const wrap76 = (s: string) => s.replace(/(.{76})/g, '$1\r\n');
const encHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const stripCrLf = (s: string) => s.replace(/[\r\n]+/g, ' ');

export function buildMime(m: { from: string; fromName: string; to: string[]; cc: string[]; replyTo: string | null; subject: string; body: string; attachments: { name: string; mime: string; data: Buffer }[]; messageId: string; date: Date; inReplyTo?: string | null; references?: string | null }): string {
  const boundary = `bsp-${randomUUID()}`;
  const from = m.fromName ? `${encHeader(stripCrLf(m.fromName))} <${m.from}>` : m.from;
  const head = [
    `From: ${from}`,
    `To: ${m.to.join(', ')}`,
    ...(m.cc.length ? [`Cc: ${m.cc.join(', ')}`] : []),
    ...(m.replyTo ? [`Reply-To: ${m.replyTo}`] : []),
    `Subject: ${encHeader(stripCrLf(m.subject))}`,
    `Date: ${m.date.toUTCString()}`,
    `Message-ID: ${m.messageId.startsWith('<') ? m.messageId : `<${m.messageId}>`}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${stripCrLf(m.inReplyTo)}`] : []),
    ...(m.references ? [`References: ${stripCrLf(m.references)}`] : []),
    'MIME-Version: 1.0',
  ];
  const text = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(m.body))].join('\r\n');
  if (!m.attachments.length) return [...head, text].join('\r\n');
  const parts = [
    `--${boundary}\r\n${text}`,
    ...m.attachments.map(
      (a) =>
        `--${boundary}\r\nContent-Type: ${a.mime}; name="${encHeader(stripCrLf(a.name)).replace(/"/g, '')}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${encHeader(stripCrLf(a.name)).replace(/"/g, '')}"\r\n\r\n${wrap76(a.data.toString('base64'))}`,
    ),
    `--${boundary}--`,
  ];
  return [...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts].join('\r\n');
}

/* ------------------------------------------------------------------ transports */

interface Row {
  id: string;
  category: string;
  to_addresses: string[];
  cc_addresses: string[];
  reply_to: string | null;
  subject: string;
  body_text: string;
  attachments: { file_id: string; name: string }[];
  attempts: number;
  max_attempts: number;
  message_id_header: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  gmail_thread_id: string | null;
}

/** Backoff after attempt n (1-based): 1 min, 5 min, 30 min, 2 h, 6 h. */
export const BACKOFF_MIN = [1, 5, 30, 120, 360];

/**
 * A short-lived access token from the stored refresh token (developers.google.com/identity/protocols/oauth2/web-server).
 * When Google refuses the refresh token (revoked, expired, removed app access) the connection is marked
 * "disconnected" so administrators see that a reconnect is needed; queued mail waits and is retried after it.
 */
export async function gmailAccessToken(q: Queryable, cfg: Config, ec: EmailConfig, fetchFn: typeof fetch): Promise<string> {
  if (!cfg.emailAllowReal) throw new Error('Real sending is disabled on this server (development profile); use the test sink, or set BSP_EMAIL_ALLOW_REAL=1 only with explicit authorization');
  const secret = await readSecret(q, cfg, 'gmail_client_secret');
  const refresh = await readSecret(q, cfg, 'gmail_refresh_token');
  if (!ec.gmail_client_id || !secret || !refresh) throw new Error('The Google account is not connected (client ID, client secret and authorization are required)');
  const tok = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: ec.gmail_client_id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  if (!tok.ok) {
    const msg = `Google refused the stored authorization (HTTP ${tok.status}); reconnect the account in Settings › E-mail`;
    if (tok.status === 400 || tok.status === 401) await patchGmailConnection(q, { auth_error: msg, auth_error_at: new Date().toISOString() });
    throw new Error(msg);
  }
  const { access_token } = (await tok.json()) as { access_token?: string };
  if (!access_token) throw new Error('Google returned no access token');
  return access_token;
}

async function gmailSend(q: Queryable, cfg: Config, ec: EmailConfig, raw: string, threadId: string | null, fetchFn: typeof fetch): Promise<{ id: string; threadId: string | null }> {
  const access_token = await gmailAccessToken(q, cfg, ec, fetchFn);
  // users.messages.send with the raw RFC 2822 message, base64url (gmail.send scope); threadId keeps a reply in its Gmail thread.
  const res = await fetchFn('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url'), ...(threadId ? { threadId } : {}) }),
  });
  if (res.status === 401 || res.status === 403) {
    await patchGmailConnection(q, { auth_error: `Gmail refused the account's permission (HTTP ${res.status}); reconnect it with the ${GMAIL_SEND_SCOPE.split('/').pop()} permission`, auth_error_at: new Date().toISOString() });
  }
  if (!res.ok) throw new Error(`Gmail refused the message (HTTP ${res.status})`);
  const out = (await res.json()) as { id?: string; threadId?: string };
  return { id: out.id ? `gmail:${out.id}` : 'gmail:accepted', threadId: out.threadId ?? null };
}

/**
 * Recipients real e-mail may not reach on this server (demo deployments: docs/CLIENT-DEMO-DEPLOYMENT.md).
 * An allowlist entry is a full address or "@domain"; an empty allowlist restricts nothing (startup
 * refuses an empty allowlist when a demo deployment enables real e-mail).
 */
export function recipientsOutsideAllowlist(cfg: Pick<Config, 'emailAllowlist'>, addresses: string[]): string[] {
  if (!cfg.emailAllowlist.length) return [];
  return addresses.filter((a) => {
    const addr = (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase();
    return !cfg.emailAllowlist.includes(addr) && !cfg.emailAllowlist.includes(addr.slice(addr.lastIndexOf('@')));
  });
}

/**
 * Send due messages (one process; called on a timer and in tests). Each attempt is recorded; a
 * failure is retried with backoff and finally marked failed, visible in Settings › E-mail › Outbox.
 */
export async function processOutbox(db: Db, cfg: Config, now: Date, fetchFn: typeof fetch = fetch, limit = 20) {
  const due = await db.tx((q) =>
    q.query<Row>(
      `update email_outbox set status = 'sending', attempts = attempts + 1, updated_at = $1
        where id in (select id from email_outbox where status = 'queued' and next_attempt_at <= $1 order by next_attempt_at limit $2)
        returning id, category, to_addresses, cc_addresses, reply_to, subject, body_text, attachments, attempts, max_attempts, message_id_header, in_reply_to, references_header, gmail_thread_id`,
      [now, limit],
    ),
  );
  let sent = 0;
  let failed = 0;
  for (const m of due) {
    await db.tx(async (q) => {
      const ec = await getEmailConfig(q, cfg);
      const transport = ec.transport;
      try {
        if (transport === 'off') throw new Error('Company e-mail is switched off');
        const files = await Promise.all(
          m.attachments.map(async (a) => {
            const [f] = await q.query<{ storage_name: string; mime: string; removed_at: Date | null }>('select storage_name, mime, removed_at from files where id = $1', [a.file_id]);
            if (!f || f.removed_at) throw new Error(`Attachment ${a.name} is no longer available`);
            return { name: a.name, mime: f.mime, data: readStored(cfg.uploadDir, f.storage_name) };
          }),
        );
        const from = ec.sender_address || 'no-sender-configured@invalid';
        // The same Message-ID on every attempt: a retry is the same message, and replies point back to it.
        const messageId = m.message_id_header ?? messageIdFor(m.id, from);
        const raw = buildMime({ from, fromName: ec.sender_name, to: m.to_addresses, cc: m.cc_addresses, replyTo: m.reply_to, subject: m.subject, body: m.body_text, attachments: files, messageId, date: now, inReplyTo: m.in_reply_to, references: m.references_header });
        let providerId: string;
        let threadId: string | null = m.gmail_thread_id;
        if (transport === 'test_sink') {
          if (ec.test_fail_next > 0) {
            await saveEmailConfig(q, { ...ec, test_fail_next: ec.test_fail_next - 1 }, null);
            throw new Error('Simulated transport failure (test sink)');
          }
          const [s] = await q.query<{ id: string }>('insert into email_sink (outbox_id, envelope, raw) values ($1,$2,$3) returning id', [
            m.id,
            JSON.stringify({ from, to: m.to_addresses, cc: m.cc_addresses, reply_to: m.reply_to, subject: m.subject, attachments: files.map((f) => f.name) }),
            raw,
          ]);
          providerId = `test-sink:${s!.id}`;
        } else {
          const blocked = recipientsOutsideAllowlist(cfg, [...m.to_addresses, ...m.cc_addresses]);
          if (blocked.length) throw new Error(`Not sent: ${blocked.join(', ')} is outside the e-mail allowlist of this server (BSP_EMAIL_ALLOWLIST)`);
          const r = await gmailSend(q, cfg, ec, raw, m.gmail_thread_id, fetchFn);
          providerId = r.id;
          threadId = r.threadId ?? threadId;
          await patchGmailConnection(q, { auth_error: null, auth_error_at: null });
        }
        await q.query(`update email_outbox set status = 'sent', transport = $2, provider_message_id = $3, sent_at = $4, last_error = null, updated_at = $4, message_id_header = $5, gmail_thread_id = $6 where id = $1`, [m.id, transport, providerId, now, messageId, threadId]);
        await q.query(`update correspondence set status = 'sent', updated_at = $2, gmail_thread_id = coalesce($3, gmail_thread_id), gmail_message_id = coalesce(gmail_message_id, $4) where outbox_id = $1 and status = 'queued'`, [m.id, now, threadId, providerId.startsWith('gmail:') && providerId !== 'gmail:accepted' ? providerId.slice(6) : null]);
        await q.query('insert into email_attempts (outbox_id, attempt, at, ok, transport, provider_message_id) values ($1,$2,$3,true,$4,$5)', [m.id, m.attempts, now, transport, providerId]);
        sent++;
      } catch (e) {
        const msg = (e as Error).message.slice(0, 500);
        const final = m.attempts >= m.max_attempts;
        const next = new Date(now.getTime() + (BACKOFF_MIN[Math.min(m.attempts, BACKOFF_MIN.length) - 1] ?? 360) * 60_000);
        await q.query(`update email_outbox set status = $2, transport = $3, last_error = $4, next_attempt_at = $5, updated_at = $6 where id = $1`, [m.id, final ? 'failed' : 'queued', transport, msg, next, now]);
        if (final) await q.query(`update correspondence set status = 'failed', updated_at = $2 where outbox_id = $1 and status = 'queued'`, [m.id, now]);
        await q.query('insert into email_attempts (outbox_id, attempt, at, ok, transport, error) values ($1,$2,$3,false,$4,$5)', [m.id, m.attempts, now, transport, msg]);
        failed++;
      }
    });
  }
  return { picked: due.length, sent, failed };
}
