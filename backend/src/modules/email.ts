import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { MESSAGE_TOPICS } from '@bsp/shared';
import { verifyPassword, sha256 } from '../auth/password';
import { assertInScope, has, requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { enqueueEmail, getEmailConfig, isEmail, readSecret, saveEmailConfig, secretStatus, storeSecret, type EmailConfig } from '../core/mail';
import { GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, connectionState, getGmailConnection, patchGmailConnection, resetGmailConnection } from '../core/gmail-state';
import type { Queryable } from '../db/types';
import { ApiError, conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type Ctx, type CurrentUser } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';

/* ------------------------------------------------------------------ admin: company e-mail configuration */

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GMAIL_SCOPE = GMAIL_SEND_SCOPE;
/** docs/34: sending only, or sending and reading client replies (gmail.readonly). */
const scopesFor = (sync: boolean) => (sync ? [GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE] : [GMAIL_SEND_SCOPE]);

/** Re-authentication: the administrator confirms their own password for credential changes. */
async function reauth(q: Queryable, u: CurrentUser, password: string) {
  const [row] = await q.query<{ password_hash: string | null }>('select password_hash from users where id = $1', [u.id]);
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash))) throw invalid('Confirm with your current password', { current_password: 'Incorrect' });
}

const emails = z.array(z.string().trim().toLowerCase().max(200)).max(20);
const configSchema = z.object({
  current_password: z.string().min(1, 'Confirm with your current password').max(200),
  transport: z.enum(['off', 'test_sink', 'gmail_api']),
  sender_address: z.string().trim().toLowerCase().max(200).default(''),
  sender_name: text(120).default(''),
  reply_to: z.string().trim().toLowerCase().max(200).default(''),
  company_recipients: emails.default([]),
  send_acknowledgments: z.boolean(),
  send_internal_alerts: z.boolean(),
  send_training: z.boolean(),
  send_correspondence: z.boolean(),
  gmail_client_id: text(300).default(''),
  gmail_sync: z.boolean().default(true),
  /** Write-only: given only when it changes. Never returned. */
  gmail_client_secret: z.string().trim().max(500).optional(),
  test_fail_next: z.number().int().min(0).max(10).default(0),
});

/** Fixed, configured callback on the staff origin (never derived from the request). */
const redirectUri = (c: Ctx) => svc(c).config.emailOAuthRedirectUri;

export const emailAdminRoutes = new Hono<AppEnv>()
  .get('/config', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    return tx(c, async (q) => {
      const cfg = await getEmailConfig(q, svc(c).config);
      const [counts] = await q.query<Record<string, number>>(
        `select count(*) filter (where status = 'queued') as queued, count(*) filter (where status = 'sending') as sending,
                count(*) filter (where status = 'failed') as failed, count(*) filter (where status = 'sent') as sent from email_outbox`,
      );
      const secrets = await secretStatus(q);
      const conn = await getGmailConnection(q);
      const state = connectionState({ transport: cfg.transport, client_id: cfg.gmail_client_id, secret_set: secrets.gmail_client_secret!.set, token_set: secrets.gmail_refresh_token!.set, real_allowed: svc(c).config.emailAllowReal, conn, sync_enabled: cfg.gmail_sync });
      return c.json({
        config: cfg,
        secrets,
        counts,
        real_sending_allowed: svc(c).config.emailAllowReal,
        profile: svc(c).config.profile,
        oauth_redirect_uri: redirectUri(c),
        oauth_scope: scopesFor(cfg.gmail_sync).join(' '),
        connection: { state, ...conn },
      });
    });
  })
  .put('/config', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const input = await body(c, configSchema);
    for (const a of [input.sender_address, input.reply_to].filter(Boolean)) if (!isEmail(a)) throw invalid(`Not a valid e-mail address: ${a}`);
    for (const a of input.company_recipients) if (!isEmail(a)) throw invalid(`Not a valid e-mail address: ${a}`, { company_recipients: a });
    if (input.transport !== 'off' && !input.sender_address) throw invalid('Enter the approved company sender address', { sender_address: 'Required' });
    if (input.transport === 'gmail_api' && !input.gmail_client_id) throw invalid('Enter the Google OAuth client ID', { gmail_client_id: 'Required for Gmail' });
    if (input.test_fail_next && input.transport !== 'test_sink') throw invalid('Simulated failures apply to the test sink only');
    return tx(c, async (q) => {
      await reauth(q, u, input.current_password);
      const before = await getEmailConfig(q, svc(c).config);
      const { current_password: _p, gmail_client_secret, ...rest } = input;
      const next: EmailConfig = { ...before, ...rest };
      await saveEmailConfig(q, next, u.id);
      if (gmail_client_secret) await storeSecret(q, svc(c).config, 'gmail_client_secret', gmail_client_secret, u.id);
      // Audit what changed, never a secret value.
      const changed = (Object.keys(rest) as (keyof EmailConfig)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
      await audit(q, u.id, 'email.config_changed', 'settings', null, null, { changed, client_secret_replaced: Boolean(gmail_client_secret), transport: next.transport }, clientIp(c));
      return c.json({ ok: true, changed });
    });
  })
  /** Start the Google consent flow (gmail.send). Real mailboxes are connected only where real sending is authorized. */
  .post('/oauth/start', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const { current_password } = await body(c, z.object({ current_password: z.string().min(1).max(200) }));
    if (!svc(c).config.emailAllowReal) throw conflict('Connecting a real mailbox is disabled on this server. It needs explicit authorization (production, or BSP_EMAIL_ALLOW_REAL=1).', 'real_email_disabled');
    return tx(c, async (q) => {
      await reauth(q, u, current_password);
      const cfg = await getEmailConfig(q, svc(c).config);
      if (!cfg.gmail_client_id || !(await readSecret(q, svc(c).config, 'gmail_client_secret'))) throw invalid('Save the Google OAuth client ID and client secret first');
      const state = randomBytes(24).toString('base64url');
      await q.query(
        `insert into settings (key, value, updated_by) values ('email_oauth_state', $1, $2) on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
        [JSON.stringify({ hash: sha256(state), user: u.id, expires: svc(c).now().getTime() + 10 * 60_000 }), u.id],
      );
      await audit(q, u.id, 'email.oauth_started', 'settings', null, null, {}, clientIp(c));
      const url = new URL(GOOGLE_AUTH);
      url.search = new URLSearchParams({ client_id: cfg.gmail_client_id, redirect_uri: redirectUri(c), response_type: 'code', scope: scopesFor(cfg.gmail_sync).join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state, login_hint: cfg.sender_address }).toString();
      return c.json({ url: url.toString() });
    });
  })
  .get('/oauth/callback', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const code = c.req.query('code') ?? '';
    const state = c.req.query('state') ?? '';
    // Back to the staff application's e-mail settings: a fixed path on the configured staff origin.
    const back = (r: string) => c.redirect(`${svc(c).config.staffWebOrigin}/settings/email?google=${encodeURIComponent(r)}`);
    if (!svc(c).config.emailAllowReal) return back('disabled');
    return tx(c, async (q) => {
      const [row] = await q.query<{ value: { hash: string; user: string; expires: number } }>(`select value from settings where key = 'email_oauth_state'`);
      await q.query(`delete from settings where key = 'email_oauth_state'`);
      if (!row || !state || row.value.hash !== sha256(state) || row.value.user !== u.id || row.value.expires < svc(c).now().getTime() || !code) return back('invalid');
      const cfg = await getEmailConfig(q, svc(c).config);
      const secret = await readSecret(q, svc(c).config, 'gmail_client_secret');
      const res = await fetch(GOOGLE_TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: cfg.gmail_client_id, client_secret: secret ?? '', redirect_uri: redirectUri(c), grant_type: 'authorization_code' }),
      });
      const tok = res.ok ? ((await res.json()) as { refresh_token?: string; scope?: string }) : {};
      if (!tok.refresh_token) {
        await audit(q, u.id, 'email.oauth_failed', 'settings', null, null, { http_status: res.status }, clientIp(c));
        return back('failed');
      }
      await storeSecret(q, svc(c).config, 'gmail_refresh_token', tok.refresh_token, u.id);
      // Reconnect: a fresh authorization clears the error; the next synchronisation re-reads recent mail (duplicates are skipped).
      const scopes = (tok.scope ?? GMAIL_SCOPE).split(/\s+/).filter(Boolean);
      await resetGmailConnection(q, u.id);
      await patchGmailConnection(q, { scopes, connected_at: svc(c).now().toISOString(), connected_by: u.id }, u.id);
      await audit(q, u.id, 'email.oauth_connected', 'settings', null, null, { sender: cfg.sender_address, scopes }, clientIp(c));
      return back('connected');
    });
  })
  .post('/disconnect', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const { current_password } = await body(c, z.object({ current_password: z.string().min(1).max(200) }));
    return tx(c, async (q) => {
      await reauth(q, u, current_password);
      await q.query(`delete from secrets where key = 'gmail_refresh_token'`);
      await resetGmailConnection(q, u.id);
      await audit(q, u.id, 'email.oauth_disconnected', 'settings', null, null, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/test', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const { to } = await body(c, z.object({ to: z.string().trim().toLowerCase().max(200) }));
    if (!isEmail(to)) throw invalid('Enter a valid address', { to: 'Invalid' });
    return tx(c, async (q) => {
      const id = await enqueueEmail(
        q,
        { category: 'test', to: [to], subject: 'Test message from the service workspace', body: 'This is a configuration test from the service provider workspace. No action is needed.', record_kind: 'settings', created_by: u.id },
        { explicit: true },
      );
      await audit(q, u.id, 'email.test_queued', 'email_outbox', id, null, { to }, clientIp(c));
      return c.json({ id }, 201);
    });
  })
  .get('/outbox', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage', 'requests.manage', 'training.manage');
    const status = c.req.query('status') ?? '';
    return tx(c, async (q) =>
      c.json({
        items: await q.query(
          `select o.id, o.category, o.to_addresses, o.cc_addresses, o.subject, o.status, o.transport, o.attempts, o.max_attempts, o.next_attempt_at, o.last_error, o.provider_message_id,
                  o.record_kind, o.record_id, o.created_at, o.sent_at, jsonb_array_length(o.attachments) as attachment_count, cu.full_name as created_by_name
             from email_outbox o left join users cu on cu.id = o.created_by where ($1 = '' or o.status = $1) order by o.created_at desc limit 200`,
          [status],
        ),
      }),
    );
  })
  .post('/outbox/:id/retry', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [m] = await q.query<{ status: string }>('select status from email_outbox where id = $1 for update', [id]);
      if (!m) throw notFound('Message');
      if (m.status !== 'failed') throw conflict('Only a failed message can be retried');
      await q.query(`update email_outbox set status = 'queued', max_attempts = attempts + 3, next_attempt_at = now(), updated_at = now() where id = $1`, [id]);
      await q.query(`update correspondence set status = 'queued', updated_at = now() where outbox_id = $1 and status = 'failed'`, [id]);
      await audit(q, u.id, 'email.retry', 'email_outbox', id, null, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/outbox/:id/cancel', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [m] = await q.query<{ status: string }>('select status from email_outbox where id = $1 for update', [id]);
      if (!m) throw notFound('Message');
      if (!['queued', 'failed'].includes(m.status)) throw conflict('Only a queued or failed message can be cancelled');
      await q.query(`update email_outbox set status = 'cancelled', updated_at = now() where id = $1`, [id]);
      await q.query(`update correspondence set status = 'cancelled', updated_at = now() where outbox_id = $1 and status in ('queued','failed')`, [id]);
      await audit(q, u.id, 'email.cancelled', 'email_outbox', id, null, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Test sink only: what would have been sent (development verification). */
  .get('/outbox/:id/sink', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [s] = await q.query('select envelope, raw, captured_at from email_sink where outbox_id = $1 order by captured_at desc limit 1', [id]);
      if (!s) throw notFound('Captured message');
      return c.json(s);
    });
  });

/* ------------------------------------------------------------------ correspondence */

export const parentSchema = z.object({
  inquiry_id: uuid.optional(),
  request_id: uuid.optional(),
  job_id: uuid.optional(),
  training_booking_id: uuid.optional(),
  // docs/25: a request message may point at one job or quotation of the same request.
  quotation_id: uuid.optional(),
});
type Parent = z.infer<typeof parentSchema>;

/** Resolves the business record, checks the caller may correspond on it, and returns its client (if any). */
export async function parentContext(q: Queryable, u: CurrentUser, p: Parent): Promise<{ client_org_id: string | null; label: string }> {
  // docs/25: the service request is the main context; a job or quotation of that request may be named with it.
  const set = (['inquiry_id', 'request_id', 'job_id', 'training_booking_id'] as const).filter((k) => p[k] && !(k === 'job_id' && p.request_id));
  if (set.length !== 1) throw invalid('Correspondence belongs to exactly one record');
  if (p.quotation_id && !p.request_id) throw invalid('A quotation is referred to from its service request');
  if (p.request_id && p.job_id) {
    const [j] = await q.query('select 1 from service_jobs where id = $1 and request_id = $2', [p.job_id, p.request_id]);
    if (!j) throw invalid('The job does not belong to this service request');
  }
  if (p.request_id && p.quotation_id) {
    const [qt] = await q.query('select 1 from quotations where id = $1 and request_id = $2', [p.quotation_id, p.request_id]);
    if (!qt) throw invalid('The quotation does not belong to this service request');
  }
  if (p.inquiry_id) {
    requirePerm(u, 'requests.manage');
    const [i] = await q.query<{ client_org_id: string | null; reference: string }>('select client_org_id, reference from inquiries where id = $1', [p.inquiry_id]);
    if (!i) throw notFound('Inquiry');
    return { client_org_id: i.client_org_id, label: i.reference };
  }
  if (p.request_id) {
    requirePerm(u, 'requests.manage', 'quotations.manage', 'jobs.close');
    const [r] = await q.query<{ client_org_id: string; site_id: string; number: string }>('select client_org_id, site_id, number from service_requests where id = $1', [p.request_id]);
    assertInScope(u, r, 'Request');
    return { client_org_id: r!.client_org_id, label: r!.number };
  }
  if (p.job_id) {
    requirePerm(u, 'requests.manage', 'jobs.close', 'jobs.assign');
    const [j] = await q.query<{ client_org_id: string; site_id: string; number: string }>('select client_org_id, site_id, number from service_jobs where id = $1', [p.job_id]);
    assertInScope(u, j, 'Job');
    return { client_org_id: j!.client_org_id, label: j!.number };
  }
  requirePerm(u, 'training.manage');
  const [b] = await q.query<{ client_org_id: string | null; reference: string }>('select client_org_id, reference from training_bookings where id = $1', [p.training_booking_id]);
  if (!b) throw notFound('Registration');
  return { client_org_id: b.client_org_id, label: b.reference };
}

/**
 * Attachments: ISSUED documents of the same client only (quotations, reports, certificates, slips,
 * summaries). Internal files, drafts, superseded or withdrawn documents are never attachable.
 */
async function checkAttachments(q: Queryable, u: CurrentUser, ctx: { client_org_id: string | null }, ids: string[], requestId: string | null = null) {
  if (!ids.length) return [];
  if (!ctx.client_org_id) throw invalid('Documents can be attached only once the record is linked to a verified client');
  const docs = await q.query<{ id: string; number: string; revision: number; status: string; client_org_id: string; site_id: string; file_id: string; kind: string; request_id: string | null }>(
    `select d.id, d.number, d.revision, d.status, d.client_org_id, d.site_id, d.file_id, d.kind, coalesce(j.request_id, qt.request_id) as request_id
       from documents d left join service_jobs j on j.id = d.job_id left join quotation_revisions qr on qr.id = d.quotation_revision_id left join quotations qt on qt.id = qr.quotation_id
      where d.id = any($1::uuid[])`,
    [ids],
  );
  // docs/34: several reports may go in one e-mail, but only of the conversation's own service request.
  if (requestId) for (const d of docs) if (d.request_id && d.request_id !== requestId) throw invalid(`${d.number} belongs to another service request; send it from that request's conversation`);
  if (docs.length !== new Set(ids).size) throw invalid('A selected document was not found');
  for (const d of docs) {
    assertInScope(u, d, 'Document');
    if (d.client_org_id !== ctx.client_org_id) throw invalid(`${d.number} belongs to another client`);
    if (d.status !== 'issued') throw invalid(`${d.number} Rev ${d.revision} is ${d.status}; only current issued documents can be sent`);
  }
  return docs.map((d) => ({ file_id: d.file_id, name: `${d.number}-Rev${d.revision}.pdf` }));
}

/** Supporting files ticked for sending: only files of the message's own request or job, never removed ones. */
async function checkFiles(q: Queryable, row: { request_id: string | null; job_id: string | null }, ids: string[]) {
  if (!ids.length) return [];
  const files = await q.query<{ id: string; original_name: string; owner_kind: string; owner_id: string; removed_at: Date | null }>('select id, original_name, owner_kind, owner_id, removed_at from files where id = any($1::uuid[])', [ids]);
  if (files.length !== new Set(ids).size) throw invalid('A selected file was not found');
  for (const f of files) {
    const own = (f.owner_kind === 'job' && f.owner_id === row.job_id) || (f.owner_kind === 'request' && f.owner_id === row.request_id);
    if (!own || f.removed_at) throw invalid(`${f.original_name} is not a file of this record`);
  }
  return files.map((f) => ({ file_id: f.id, name: f.original_name }));
}

/**
 * docs/34: never send to a contact of ANOTHER client by mistake. Addresses not in any client's contact list are
 * allowed (a new person at the hospital), and shown as such in the composer.
 */
export async function checkRecipients(q: Queryable, clientOrgId: string | null, addresses: string[]) {
  if (!addresses.length) return;
  const rows = await q.query<{ email: string; client_org_id: string; name: string }>(
    `select lower(u.email) as email, u.client_org_id, o.name from users u join client_orgs o on o.id = u.client_org_id where u.kind = 'client' and lower(u.email) = any($1)`,
    [addresses.map((a) => a.toLowerCase())],
  );
  for (const a of addresses) {
    const owners = rows.filter((r) => r.email === a.toLowerCase());
    if (owners.length && !owners.some((r) => r.client_org_id === clientOrgId)) throw invalid(`${a} is a contact of ${owners[0]!.name}, another client. Remove it or send from that client's record.`, { to: a });
  }
}

const draftSchema = z.object({
  topic: z.enum(MESSAGE_TOPICS).default('general'),
  to: z.array(z.string().trim().toLowerCase().max(200)).max(10).default([]),
  cc: z.array(z.string().trim().toLowerCase().max(200)).max(10).default([]),
  subject: reqText(250),
  body: reqText(20000),
  document_ids: z.array(uuid).max(10).default([]),
  // Supporting files of the same request or job, sent only because the sender ticked them (never by classification).
  file_ids: z.array(uuid).max(10).default([]),
});

const canEdit = (u: CurrentUser, row: { author_user_id: string }) => row.author_user_id === u.id || has(u, 'requests.manage') || has(u, 'training.manage') || has(u, 'quotations.manage');

async function loadOne(q: Queryable, u: CurrentUser, id: string, lock = false) {
  const [row] = await q.query<Record<string, any>>(`select * from correspondence where id = $1${lock ? ' for update' : ''}`, [id]);
  if (!row) throw notFound('Message');
  const ctx = await parentContext(q, u, { inquiry_id: row.inquiry_id ?? undefined, request_id: row.request_id ?? undefined, job_id: row.job_id ?? undefined, training_booking_id: row.training_booking_id ?? undefined });
  return { row, ctx };
}

export const correspondenceRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    const p = parentSchema.parse({ inquiry_id: c.req.query('inquiry_id'), request_id: c.req.query('request_id'), job_id: c.req.query('job_id'), training_booking_id: c.req.query('training_booking_id') });
    return tx(c, async (q) => {
      await parentContext(q, u, p);
      const col = p.inquiry_id ? 'inquiry_id' : p.request_id ? 'request_id' : p.job_id ? 'job_id' : 'training_booking_id';
      const id = p.inquiry_id ?? p.request_id ?? p.job_id ?? p.training_booking_id;
      // A request's conversation also shows messages kept on its jobs (their original link is unchanged).
      const where = col === 'request_id' ? `(m.request_id = $1 or m.job_id in (select id from service_jobs where request_id = $1))` : `m.${col} = $1`;
      return c.json({
        items: await q.query(
          `select m.id, m.direction, m.status, m.to_addresses, m.cc_addresses, m.from_address, m.subject, m.body, m.document_ids, m.file_ids, m.received_at,
                  (select json_agg(json_build_object('id', f.id, 'original_name', f.original_name)) from files f where f.id = any(m.file_ids)) as files, m.created_at, m.updated_at,
                  au.full_name as author_name, su.full_name as sent_by_name, o.status as delivery_status, o.attempts, o.last_error, o.sent_at, o.next_attempt_at,
                  (select json_agg(json_build_object('id', d.id, 'number', d.number, 'revision', d.revision, 'status', d.status)) from documents d where d.id = any(m.document_ids)) as documents,
                  m.topic, m.request_id, m.job_id, sj.number as job_number, m.quotation_id, qt.number as quotation_number,
                  m.source, m.triage, m.match_note, m.reply_to_id, m.read_at, m.outbox_id, o.max_attempts,
                  (select json_agg(json_build_object('id', a.id, 'name', a.name, 'size_bytes', a.size_bytes) order by a.created_at) from email_inbound_attachments a where a.correspondence_id = m.id) as received_files
             from correspondence m left join users au on au.id = m.author_user_id left join users su on su.id = m.sent_by left join email_outbox o on o.id = m.outbox_id
             left join service_jobs sj on sj.id = m.job_id left join quotations qt on qt.id = m.quotation_id
            where ${where} and m.triage = 'linked' order by m.created_at`,
          [id],
        ),
      });
    });
  })
  /** A draft. Saving never sends anything. */
  .post('/', async (c) => {
    const u = me(c);
    const input = await body(c, draftSchema.merge(parentSchema).extend({ reply_to_id: uuid.optional() }));
    return tx(c, async (q) => {
      const ctx = await parentContext(q, u, input);
      if (input.reply_to_id) {
        const [p] = await q.query<{ client_org_id: string | null; triage: string }>('select client_org_id, triage from correspondence where id = $1', [input.reply_to_id]);
        if (!p || p.triage !== 'linked' || p.client_org_id !== ctx.client_org_id) throw invalid('The message being answered is not part of this conversation');
      }
      const [row] = await q.query<{ id: string }>(
        `insert into correspondence (direction, status, inquiry_id, request_id, job_id, training_booking_id, client_org_id, to_addresses, cc_addresses, subject, body, document_ids, author_user_id, file_ids, quotation_id, topic, reply_to_id)
         values ('outgoing','draft',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
        [input.inquiry_id ?? null, input.request_id ?? null, input.job_id ?? null, input.training_booking_id ?? null, ctx.client_org_id, input.to, input.cc, input.subject, input.body, input.document_ids, u.id, input.file_ids, input.quotation_id ?? null, input.topic, input.reply_to_id ?? null],
      );
      await audit(q, u.id, 'correspondence.draft_saved', 'correspondence', row!.id, ctx.client_org_id, { record: ctx.label }, clientIp(c));
      return c.json({ id: row!.id, status: 'draft' }, 201);
    });
  })
  .put('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, draftSchema);
    return tx(c, async (q) => {
      const { row } = await loadOne(q, u, id, true);
      if (row.status !== 'draft') throw conflict('Only a draft can be edited');
      if (!canEdit(u, row as { author_user_id: string })) throw forbidden();
      await q.query('update correspondence set to_addresses = $2, cc_addresses = $3, subject = $4, body = $5, document_ids = $6, file_ids = $7, topic = $8, updated_at = now() where id = $1', [id, input.to, input.cc, input.subject, input.body, input.document_ids, input.file_ids, input.topic]);
      return c.json({ ok: true });
    });
  })
  .post('/:id/discard', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const { row } = await loadOne(q, u, id, true);
      if (row.status !== 'draft') throw conflict('Only a draft can be discarded');
      await q.query(`update correspondence set status = 'cancelled', updated_at = now() where id = $1`, [id]);
      await audit(q, u.id, 'correspondence.draft_discarded', 'correspondence', id, row.client_org_id, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Explicit send: queues the message in the company outbox. Never an internal note, never an unreleased draft document. */
  .post('/:id/send', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const { row, ctx } = await loadOne(q, u, id, true);
      if (row.status !== 'draft') throw conflict('This message was already sent or discarded');
      if (!canEdit(u, row as { author_user_id: string })) throw forbidden();
      await checkRecipients(q, ctx.client_org_id, [...row.to_addresses, ...row.cc_addresses]);
      const requestId = (row.request_id as string | null) ?? (row.job_id ? ((await q.query<{ request_id: string }>('select request_id from service_jobs where id = $1', [row.job_id]))[0]?.request_id ?? null) : null);
      const attachments = [...(await checkAttachments(q, u, ctx, row.document_ids as string[], requestId)), ...(await checkFiles(q, row as { request_id: string | null; job_id: string | null }, (row.file_ids ?? []) as string[]))];
      // A reply keeps the e-mail thread: In-Reply-To / References and the Gmail thread id of the message answered.
      const [parentMsg] = row.reply_to_id
        ? await q.query<{ rfc_message_id: string | null; references_ids: string[]; gmail_thread_id: string | null }>('select rfc_message_id, references_ids, gmail_thread_id from correspondence where id = $1', [row.reply_to_id])
        : [];
      const outboxId = await enqueueEmail(
        q,
        {
          category: 'correspondence', to: row.to_addresses, cc: row.cc_addresses, subject: row.subject, body: row.body, attachments, record_kind: 'correspondence', record_id: id, created_by: u.id,
          in_reply_to: parentMsg?.rfc_message_id ?? null,
          references: parentMsg ? [...(parentMsg.references_ids ?? []), ...(parentMsg.rfc_message_id ? [parentMsg.rfc_message_id] : [])].slice(-20) : [],
          gmail_thread_id: parentMsg?.gmail_thread_id ?? null,
        },
        { explicit: true },
      );
      const cfg = await getEmailConfig(q, svc(c).config);
      const [ob] = await q.query<{ message_id_header: string | null; in_reply_to: string | null; references_header: string | null }>('select message_id_header, in_reply_to, references_header from email_outbox where id = $1', [outboxId]);
      await q.query(
        `update correspondence set status = 'queued', outbox_id = $2, sent_by = $3, from_address = $4, rfc_message_id = $5, in_reply_to = $6, references_ids = $7, gmail_thread_id = coalesce(gmail_thread_id, $8), updated_at = now() where id = $1`,
        [id, outboxId, u.id, cfg.sender_address, ob?.message_id_header ?? null, ob?.in_reply_to ?? null, (ob?.references_header ?? '').split(' ').filter(Boolean), parentMsg?.gmail_thread_id ?? null],
      );
      await audit(q, u.id, 'correspondence.sent', 'correspondence', id, row.client_org_id, { record: ctx.label, to: row.to_addresses, documents: row.document_ids, files: row.file_ids, outbox_id: outboxId }, clientIp(c));
      return c.json({ ok: true, outbox_id: outboxId, status: 'queued' });
    });
  })
  /** An incoming reply, recorded by staff (no inbox synchronisation). */
  .post('/incoming', async (c) => {
    const u = me(c);
    const input = await body(c, parentSchema.extend({ from_address: reqText(200), subject: reqText(250), body: reqText(20000), received_at: z.string().datetime({ offset: true }), topic: z.enum(MESSAGE_TOPICS).default('general') }));
    if (new Date(input.received_at).getTime() > svc(c).now().getTime() + 5 * 60_000) throw invalid('The received time cannot be in the future');
    return tx(c, async (q) => {
      const ctx = await parentContext(q, u, input);
      const [row] = await q.query<{ id: string }>(
        `insert into correspondence (direction, status, source, inquiry_id, request_id, job_id, training_booking_id, client_org_id, from_address, subject, body, received_at, author_user_id, quotation_id, topic, read_at, read_by)
         values ('incoming','recorded','recorded',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now(),$10) returning id`,
        [input.inquiry_id ?? null, input.request_id ?? null, input.job_id ?? null, input.training_booking_id ?? null, ctx.client_org_id, input.from_address, input.subject, input.body, input.received_at, u.id, input.quotation_id ?? null, input.topic],
      );
      await audit(q, u.id, 'correspondence.incoming_recorded', 'correspondence', row!.id, ctx.client_org_id, { record: ctx.label, from: input.from_address }, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  });

export { ApiError };
