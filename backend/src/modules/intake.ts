import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { CLIENT_AUTHORITY_KINDS, PREFERRED_LOCATIONS, SERVICE_LOCATIONS, SERVICE_TYPES, manilaDate } from '@bsp/shared';
import { hashPassword, temporaryPassword } from '../auth/password';
import { assertInScope, requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { saveFile } from '../core/files';
import { nextNumber } from '../core/numbering';
import { notify, providerUsersWith } from '../core/notify';
import { companyRecipients, enqueueEmail } from '../core/mail';
import { DEFAULT_SETTINGS, getSettings } from '../core/settings';
import type { Queryable } from '../db/types';
import { ApiError, conflict, fromZodError, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type Ctx } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';

/*
 * PUBLIC INTAKE (PROJECT_BRIEF §0 items 2-3, §7B).
 * - Anyone may send a service inquiry or apply for client access, without an account.
 * - Submissions land in the provider inbox automatically; nobody retypes them.
 * - The response carries only a random reference. No public endpoint returns stored data, so a
 *   guessed reference reveals nothing (scenario 44).
 * - Unverified intake never grants access: conversion to a client request and account approval are
 *   explicit provider actions with a recorded verification note (scenario 45).
 * - No e-mail is sent (no outbound channel is configured or authorized).
 */

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32, no I/L/O/U
export function reference(prefix: string): string {
  const bytes = randomBytes(10);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % 32];
  return `${prefix}-${s.slice(0, 5)}-${s.slice(5)}`;
}

const MAX_PUBLIC_FILES = 3;
export const MIN_FILL_MS = 3_000;
const LIMITS = { perIpPerHour: 10, perEmailPerHour: 5 };

const antiAbuse = {
  idempotency_key: uuid,
  website: z.string().max(0, 'Leave this field empty').default(''), // honeypot: humans never see it
  form_started_at: z.number().int().positive(),
};

const inquirySchema = z.object({
  /** quotation = request a quote / service; general = a contact message to the company (no equipment lines). */
  kind: z.enum(['quotation', 'general']).default('quotation'),
  organization_name: reqText(200),
  site_name: text(200).default(''),
  address: text(500).default(''),
  contact_name: reqText(200),
  contact_position: text(200).default(''),
  contact_email: z.string().trim().toLowerCase().email().max(200),
  contact_phone: text(50).default(''),
  preferred_location: z.enum(PREFERRED_LOCATIONS).default('either'),
  preferred_schedule: text(500).default(''),
  message: text(4000).default(''),
  lines: z
    .array(
      z.object({
        service_type: z.enum(SERVICE_TYPES),
        equipment_description: reqText(300),
        manufacturer: text(200).default(''),
        model: text(200).default(''),
        serial_no: text(100).default(''),
        qty: z.number().int().min(1).max(200),
        problem: text(1000).default(''),
      }),
    )
    .max(50)
    .default([]),
  ...antiAbuse,
}).refine((d) => d.kind === 'general' || d.lines.length >= 1, { message: 'Add at least one equipment line', path: ['lines'] })
  .refine((d) => d.kind === 'quotation' || d.message.trim().length >= 5, { message: 'Write your message', path: ['message'] });

const applicationSchema = z.object({
  organization_name: reqText(200),
  site_name: text(200).default(''),
  address: text(500).default(''),
  applicant_name: reqText(200),
  applicant_position: reqText(200),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: text(50).default(''),
  designation_basis: reqText(500),
  requested_kinds: z.array(z.enum(CLIENT_AUTHORITY_KINDS)).min(1).max(5),
  message: text(2000).default(''),
  inquiry_reference: text(30).default(''),
  ...antiAbuse,
});

/** Multipart: field `payload` (JSON) plus up to three `files`. JSON body is also accepted (no files). */
async function readPublic<T>(c: Ctx, schema: z.ZodType<T>): Promise<{ data: T; files: File[] }> {
  const ct = c.req.header('content-type') ?? '';
  let raw: unknown;
  let files: File[] = [];
  if (ct.startsWith('multipart/form-data')) {
    const form = await c.req.parseBody({ all: true });
    try {
      raw = JSON.parse(String(form.payload ?? ''));
    } catch {
      throw new ApiError(400, 'bad_json', 'The form could not be read');
    }
    const f = form.files;
    files = (Array.isArray(f) ? f : f ? [f] : []).filter((x): x is File => x instanceof File && x.size > 0);
  } else {
    try {
      raw = await c.req.json();
    } catch {
      throw new ApiError(400, 'bad_json', 'The form could not be read');
    }
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw fromZodError(r.error);
  if (files.length > MAX_PUBLIC_FILES) throw invalid(`Attach at most ${MAX_PUBLIC_FILES} files`);
  return { data: r.data, files };
}

function checkTiming(c: Ctx, startedAt: number) {
  const now = svc(c).now().getTime();
  if (now - startedAt < MIN_FILL_MS || now - startedAt > 24 * 3600_000) throw invalid('Please review the form and submit again');
}

async function checkRate(q: Queryable, table: 'inquiries' | 'account_applications', emailCol: string, email: string, ip: string, now: Date) {
  const since = new Date(now.getTime() - 3600_000);
  const [r] = await q.query<{ by_ip: number; by_email: number }>(
    `select count(*) filter (where submit_ip = $1) as by_ip, count(*) filter (where lower(${emailCol}) = $2) as by_email from ${table} where created_at > $3`,
    [ip, email, since],
  );
  if (r!.by_ip >= LIMITS.perIpPerHour || r!.by_email >= LIMITS.perEmailPerHour) throw new ApiError(429, 'rate_limited', 'Too many submissions. Please try again later or contact the provider by phone.');
}

async function storePublicFiles(q: Queryable, c: Ctx, files: File[], ownerKind: 'inquiry' | 'account_application', ownerId: string) {
  for (const f of files) {
    // Untrusted until a provider reviews it: internal only, never client-visible, never evidence by itself.
    await saveFile(q, svc(c).config.uploadDir, Buffer.from(await f.arrayBuffer()), {
      client_org_id: null,
      owner_kind: ownerKind,
      owner_id: ownerId,
      visibility: 'internal',
      kind: 'public_upload_unverified',
      original_name: f.name,
      uploaded_by: null,
    });
  }
}

export const publicRoutes = new Hono<AppEnv>()
  /** Minimal identity for the public pages (no client data). */
  .get('/info', async (c) => {
    const s = await tx(c, (q) => getSettings(q));
    // server_time lets the form measure fill time against the server clock, not the visitor's.
    // Address and contact are the same business details printed on every issued document; they are
    // shown on the landing page only once an administrator has set them (placeholders stay hidden).
    const set = (v: string, placeholder: string) => (v && v !== placeholder ? v : '');
    return c.json({
      provider_name: s.provider_name,
      provider_name_set: s.provider_name !== DEFAULT_SETTINGS.provider_name,
      provider_address: set(s.provider_address, DEFAULT_SETTINGS.provider_address),
      provider_contact: set(s.provider_contact, DEFAULT_SETTINGS.provider_contact),
      corporate_site_url: s.corporate_site_url,
      // Configured origins (not secrets): the public site links to the staff app only when enabled.
      public_web_origin: svc(c).config.publicWebOrigin,
      staff_web_origin: svc(c).config.staffWebOrigin,
      show_staff_link: svc(c).config.publicStaffLink,
      server_time: svc(c).now().getTime(),
      // Hosted client demo (BSP_DEPLOYMENT=demo): the staff app shows a "fictional data" banner.
      demo_environment: svc(c).config.deployment === 'demo',
      demo_email: svc(c).config.emailAllowReal ? 'allowlist' : 'test_sink',
    });
  })
  .post('/inquiries', async (c) => {
    const { data, files } = await readPublic(c, inquirySchema);
    checkTiming(c, data.form_started_at);
    const now = svc(c).now();
    const ip = clientIp(c);
    return tx(c, async (q) => {
      const [dup] = await q.query<{ reference: string }>('select reference from inquiries where idempotency_key = $1', [data.idempotency_key]);
      if (dup) return c.json({ reference: dup.reference, duplicate: true }, 200);
      await checkRate(q, 'inquiries', 'contact_email', data.contact_email, ip, now);
      const ref = reference('INQ');
      const [row] = await q.query<{ id: string }>(
        `insert into inquiries (reference, organization_name, site_name, address, contact_name, contact_position, contact_email, contact_phone, preferred_location,
                                preferred_schedule, message, idempotency_key, submit_ip, created_at, updated_at, kind)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15) returning id`,
        [ref, data.organization_name, data.site_name, data.address, data.contact_name, data.contact_position, data.contact_email, data.contact_phone,
          data.preferred_location, data.preferred_schedule, data.message, data.idempotency_key, ip, now, data.kind],
      );
      let pos = 0;
      for (const l of data.lines) {
        await q.query(
          'insert into inquiry_lines (inquiry_id, position, service_type, equipment_description, manufacturer, model, serial_no, qty, problem) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [row!.id, ++pos, l.service_type, l.equipment_description, l.manufacturer, l.model, l.serial_no, l.qty, l.problem],
        );
      }
      await storePublicFiles(q, c, files, 'inquiry', row!.id);
      const what = data.kind === 'general' ? 'message' : 'quotation request';
      await notify(q, await providerUsersWith(q, 'requests.manage', null), `New ${what} ${ref} from ${data.organization_name}`, `/inquiries/${row!.id}`, 'inquiry', row!.id, null);
      // Configured e-mail notifications (queued in the outbox; nothing is sent inside this request).
      const units = data.lines.reduce((n, l) => n + l.qty, 0);
      await enqueueEmail(q, {
        category: 'acknowledgment',
        to: [data.contact_email],
        subject: `We received your ${what} (${ref})`,
        body: [
          `Dear ${data.contact_name},`,
          '',
          `Thank you. We received your ${what} on ${manilaDate(now)} with reference ${ref}.`,
          data.kind === 'general' ? '' : `It lists ${data.lines.length} equipment line(s), ${units} unit(s) in total.`,
          '',
          data.kind === 'general'
            ? 'Our team will reply to this address.'
            : 'This is an acknowledgment only. It is not a quotation and it does not authorize any service. Our team will review the details and reply, and may ask for more information (for example model and serial numbers) before preparing a quotation.',
          '',
          'Please keep the reference above in any reply.',
        ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n'),
        record_kind: 'inquiry',
        record_id: row!.id,
      });
      await enqueueEmail(q, {
        category: 'internal_alert',
        to: await companyRecipients(q),
        subject: `New ${what} ${ref} from ${data.organization_name}`,
        body: `A new ${what} arrived through the website.\n\nReference: ${ref}\nOrganization: ${data.organization_name}\nContact: ${data.contact_name}${data.contact_position ? ' (' + data.contact_position + ')' : ''}\n${data.kind === 'general' ? '' : 'Equipment lines: ' + data.lines.length + ' (' + units + ' units)\n'}Attachments: ${files.length}\n\nOpen it in the staff application (sign-in required): ${svc(c).config.staffWebOrigin}/inquiries/${row!.id}\nDetails are kept in the system, not in this e-mail.`,
        record_kind: 'inquiry',
        record_id: row!.id,
      });
      await audit(q, null, 'inquiry.submitted', 'inquiry', row!.id, null, { reference: ref, lines: data.lines.length, files: files.length }, ip);
      return c.json({ reference: ref }, 201);
    });
  });

/** Possible existing clients by name: a hint for the reviewer only; never linked automatically. */
async function nameCandidates(q: Queryable, orgName: string) {
  const words = orgName.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !['hospital', 'medical', 'center', 'centre', 'clinic', 'general'].includes(w));
  if (!words.length) return [];
  return q.query(
    `select o.id, o.code, o.name from client_orgs o where o.is_active and (${words.map((_, i) => `lower(o.name) like '%' || $${i + 1} || '%'`).join(' or ')}) order by o.name limit 10`,
    words,
  );
}

/** Case stage (docs/09 §2), derived from the inquiry, its request and the latest quotation revision. Uses aliases i and r. */
const STAGE_SQL = `(case
  when i.status = 'new' then 'new'
  when i.status = 'in_review' then 'under_review'
  when i.status = 'clarification' then 'clarification'
  when i.status = 'closed' then 'closed'
  when r.status in ('declined','withdrawn') then 'declined'
  when exists (select 1 from request_lines rl where rl.request_id = r.id and rl.status = 'authorized') then 'authorized'
  when (select qr.status from quotations qt join quotation_revisions qr on qr.quotation_id = qt.id where qt.request_id = r.id and not qt.is_variation order by qr.created_at desc limit 1) = 'issued' then 'awaiting_client_decision'
  when (select qr.status from quotations qt join quotation_revisions qr on qr.quotation_id = qt.id where qt.request_id = r.id and not qt.is_variation order by qr.created_at desc limit 1) = 'declined' then 'declined'
  else 'quotation_preparation' end)`;

const files = (q: Queryable, kind: string, id: string) =>
  q.query('select id, original_name, kind, visibility, size_bytes, sha256, created_at from files where owner_kind = $1 and owner_id = $2 and removed_at is null order by created_at', [kind, id]);

/* ------------------------------------------------------------------ provider inbox: inquiries */

export const inquiryRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    requirePerm(me(c), 'requests.manage');
    const status = c.req.query('status') ?? '';
    return tx(c, async (q) =>
      c.json({
        items: await q.query(
          `select i.id, i.reference, i.kind, i.status, i.organization_name, i.site_name, i.contact_name, i.contact_email, i.preferred_location, i.created_at, i.next_action, i.next_action_due,
                  ou.full_name as owner_name, i.owner_user_id,
                  (select coalesce(sum(qty), 0) from inquiry_lines l where l.inquiry_id = i.id) as units, r.number as request_number, ${STAGE_SQL} as stage,
                  (select max(m.created_at) from correspondence m where m.inquiry_id = i.id) as last_correspondence_at
             from inquiries i left join service_requests r on r.id = i.request_id left join users ou on ou.id = i.owner_user_id
            where ($1 = '' or i.status = $1 or ${STAGE_SQL} = $1) and ($2 = '' or i.kind = $2) and ($3 = '' or i.owner_user_id::text = $3)
            order by i.created_at desc limit 300`,
          [status, c.req.query('kind') ?? '', c.req.query('owner') === 'me' ? me(c).id : ''],
        ),
        // Counts per stage for the view tabs (same kind/owner filters, every stage).
        counts: Object.fromEntries(
          (
            await q.query<{ stage: string; n: number }>(
              `select ${STAGE_SQL} as stage, count(*)::int as n from inquiries i left join service_requests r on r.id = i.request_id where ($1 = '' or i.kind = $1) and ($2 = '' or i.owner_user_id::text = $2) group by 1`,
              [c.req.query('kind') ?? '', c.req.query('owner') === 'me' ? me(c).id : ''],
            )
          ).map((x) => [x.stage, x.n]),
        ),
      }),
    );
  })
  .get('/:id', async (c) => {
    requirePerm(me(c), 'requests.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [inquiry] = await q.query<{ organization_name: string; request_id: string | null }>(
        `select i.*, r.number as request_number, r.status as request_status, o.name as client_name, hu.full_name as handled_by_name, ou.full_name as owner_name, ${STAGE_SQL} as stage
           from inquiries i left join service_requests r on r.id = i.request_id
           left join client_orgs o on o.id = i.client_org_id left join users hu on hu.id = i.handled_by left join users ou on ou.id = i.owner_user_id where i.id = $1`,
        [id],
      );
      if (!inquiry) throw notFound('Inquiry');
      return c.json({
        inquiry,
        lines: await q.query('select * from inquiry_lines where inquiry_id = $1 order by position', [id]),
        notes: await q.query('select n.id, n.body, n.created_at, u.full_name as author from inquiry_notes n join users u on u.id = n.author_user_id where n.inquiry_id = $1 order by n.created_at', [id]),
        files: await files(q, 'inquiry', id),
        candidates: await nameCandidates(q, inquiry.organization_name),
        quotations: inquiry.request_id
          ? await q.query(
              `select qt.id, qt.number, qr.rev_no, qr.status, qr.total_cents, qr.valid_until, qr.issued_at from quotations qt join quotation_revisions qr on qr.quotation_id = qt.id
                where qt.request_id = $1 order by qt.number, qr.rev_no`,
              [inquiry.request_id],
            )
          : [],
        staff: await q.query(`select distinct u.id, u.full_name from users u join user_roles r on r.user_id = u.id where u.kind = 'provider' and u.is_active and r.role in ('coordinator','commercial','ops_manager') order by u.full_name`),
      });
    });
  })
  /** Owner and next action: who handles it and what happens next. */
  .post('/:id/assign', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ owner_user_id: uuid.nullable(), next_action: text(500).default(''), next_action_due: isoDate.nullable().default(null) }));
    return tx(c, async (q) => {
      const [i] = await q.query<{ status: string }>('select status from inquiries where id = $1 for update', [id]);
      if (!i) throw notFound('Inquiry');
      if (input.owner_user_id) {
        const [s] = await q.query(`select 1 from users where id = $1 and kind = 'provider' and is_active`, [input.owner_user_id]);
        if (!s) throw invalid('The owner must be an active staff member');
      }
      await q.query('update inquiries set owner_user_id = $2, next_action = $3, next_action_due = $4, updated_at = $5 where id = $1', [id, input.owner_user_id, input.next_action, input.next_action_due, svc(c).now()]);
      if (i.status === 'new') await q.query(`update inquiries set status = 'in_review', handled_by = $2 where id = $1`, [id, u.id]);
      if (input.owner_user_id && input.owner_user_id !== u.id) await notify(q, [input.owner_user_id], 'An inquiry was assigned to you', `/inquiries/${id}`, 'inquiry', id, null);
      await audit(q, u.id, 'inquiry.assigned', 'inquiry', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/notes', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const { body: note } = await body(c, z.object({ body: reqText(4000) }));
    return tx(c, async (q) => {
      const [i] = await q.query('select 1 from inquiries where id = $1', [id]);
      if (!i) throw notFound('Inquiry');
      await q.query('insert into inquiry_notes (inquiry_id, author_user_id, body) values ($1,$2,$3)', [id, u.id, note]);
      return c.json({ ok: true }, 201);
    });
  })
  .post('/:id/status', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ status: z.enum(['in_review', 'clarification', 'closed']), reason: text(2000).default('') }));
    if (input.status !== 'in_review' && !input.reason) throw invalid('Give the reason (what was asked, or why it is closed)');
    return tx(c, async (q) => {
      const [i] = await q.query<{ status: string }>('select status from inquiries where id = $1 for update', [id]);
      if (!i) throw notFound('Inquiry');
      if (['converted', 'closed'].includes(i.status)) throw conflict(`This inquiry is already ${i.status}`);
      await q.query('update inquiries set status = $2, status_reason = nullif($3, \'\'), handled_by = $4, updated_at = $5 where id = $1', [id, input.status, input.reason, u.id, svc(c).now()]);
      if (input.reason) await q.query('insert into inquiry_notes (inquiry_id, author_user_id, body) values ($1,$2,$3)', [id, u.id, `[${input.status}] ${input.reason}`]);
      await audit(q, u.id, `inquiry.${input.status}`, 'inquiry', id, null, { reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /**
   * Convert into a service request of a VERIFIED client. All submitted lines are carried over
   * automatically (no retyping): units the coordinator links become registered-equipment lines, the
   * rest stay "unlisted equipment" lines for the existing link/register step.
   */
  .post('/:id/convert', async (c) => {
    const u = me(c);
    requirePerm(u, 'requests.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        client_org_id: uuid.optional(),
        site_id: uuid.optional(),
        /** A new client record created from this inquiry (prospect). Needs clients.manage. */
        new_client: z.object({ code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/, 'Use capital letters, digits and dashes'), name: reqText(200), kind: z.enum(['hospital', 'clinic', 'laboratory', 'other']).default('hospital'), site_name: reqText(200), address: text(500).default('') }).optional(),
        /** The named contact who made the request, chosen explicitly (never matched by e-mail or domain). */
        requester_contact_id: uuid.nullable().default(null),
        verification_note: reqText(1000),
        service_location: z.enum(SERVICE_LOCATIONS).optional(),
        links: z.record(z.string(), z.array(uuid).max(200)).default({}),
      }),
    );
    return tx(c, async (q) => {
      const [i] = await q.query<Record<string, any>>('select * from inquiries where id = $1 for update', [id]);
      if (!i) throw notFound('Inquiry');
      if (i.status === 'converted') throw conflict('This inquiry was already converted');
      if (i.status === 'closed') throw conflict('This inquiry is closed');
      if (i.kind === 'general') throw conflict('A general message has no equipment lines to convert; reply to it or close it');
      if (input.new_client) {
        requirePerm(u, 'clients.manage');
        if (input.client_org_id) throw invalid('Choose an existing client or create a new one, not both');
        const [dupCode] = await q.query('select 1 from client_orgs where code = $1', [input.new_client.code]);
        if (dupCode) throw invalid('That client code is already used', { code: 'Taken' });
        const [o] = await q.query<{ id: string }>('insert into client_orgs (code, name, kind, address) values ($1,$2,$3,$4) returning id', [input.new_client.code, input.new_client.name, input.new_client.kind, input.new_client.address]);
        const [st] = await q.query<{ id: string }>('insert into sites (client_org_id, name, address) values ($1,$2,$3) returning id', [o!.id, input.new_client.site_name, input.new_client.address]);
        await audit(q, u.id, 'client.created', 'client_org', o!.id, o!.id, { ...input.new_client, from_inquiry: i.reference }, clientIp(c));
        input.client_org_id = o!.id;
        input.site_id = st!.id;
      }
      if (!input.client_org_id || !input.site_id) throw invalid('Choose the verified client and site, or create the client');
      assertInScope(u, { client_org_id: input.client_org_id }, 'Client');
      const [site] = await q.query('select 1 from sites s join client_orgs o on o.id = s.client_org_id where s.id = $1 and s.client_org_id = $2 and s.is_active and o.is_active', [input.site_id, input.client_org_id]);
      if (!site) throw invalid('Choose an active site of the verified client');
      const lines = await q.query<{ id: string; service_type: string; equipment_description: string; manufacturer: string; model: string; serial_no: string; qty: number; problem: string }>(
        'select * from inquiry_lines where inquiry_id = $1 order by position',
        [id],
      );
      for (const key of Object.keys(input.links)) if (!lines.some((l) => l.id === key)) throw invalid('Unknown inquiry line');
      const location = input.service_location ?? (i.preferred_location === 'provider_workshop' ? 'provider_workshop' : 'on_site');
      const now = svc(c).now();
      const number = await nextNumber(q, 'request', now);
      // The requester contact is linked only when staff choose it; a matching e-mail never links anyone.
      let known: { id: string } | undefined;
      if (input.requester_contact_id) {
        [known] = await q.query<{ id: string }>(`select id from users where id = $1 and client_org_id = $2 and kind = 'client'`, [input.requester_contact_id, input.client_org_id]);
        if (!known) throw invalid('The chosen contact does not belong to this client');
      }
      const [r] = await q.query<{ id: string }>(
        `insert into service_requests (number, client_org_id, site_id, requested_by_user_id, requester_name, encoded_by_user_id, channel, channel_evidence, description, preferred_schedule, inquiry_id, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,'web_inquiry',$7,$8,$9,$10,$11,$11) returning id`,
        [
          number,
          input.client_org_id,
          input.site_id!,
          known?.id ?? null,
          i.contact_position ? `${i.contact_name} (${i.contact_position})` : i.contact_name,
          u.id,
          `Web inquiry ${i.reference} submitted ${new Date(i.created_at).toISOString()} by ${i.contact_name} <${i.contact_email}>${i.contact_phone ? ' ' + i.contact_phone : ''}. Verified: ${input.verification_note}`,
          i.message || `Service inquiry ${i.reference}`,
          i.preferred_schedule,
          id,
          now,
        ],
      );
      let total = 0;
      for (const l of lines) {
        const linked = input.links[l.id] ?? [];
        if (linked.length > l.qty) throw invalid(`More units linked than requested for "${l.equipment_description}"`);
        for (const eq of linked) {
          const [e] = await q.query('select 1 from client_equipment where id = $1 and client_org_id = $2 and site_id = $3', [eq, input.client_org_id, input.site_id]);
          if (!e) throw invalid('A linked unit does not belong to this client site');
          await q.query('insert into request_lines (request_id, client_org_id, equipment_id, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6)', [
            r!.id, input.client_org_id, eq, l.service_type, l.problem, location,
          ]);
          total++;
        }
        for (let n = linked.length; n < l.qty; n++) {
          const unknown = { description: l.equipment_description, manufacturer: l.manufacturer, model: l.model, serial_no: l.qty === 1 ? l.serial_no : '' };
          await q.query('insert into request_lines (request_id, client_org_id, unknown_equipment, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6)', [
            r!.id, input.client_org_id, JSON.stringify(unknown), l.service_type, l.problem, location,
          ]);
          total++;
        }
      }
      if (new Set(Object.values(input.links).flat()).size !== Object.values(input.links).flat().length) throw invalid('The same unit was linked twice');
      await q.query(`update inquiries set status = 'converted', client_org_id = $2, request_id = $3, handled_by = $4, updated_at = $5 where id = $1`, [id, input.client_org_id, r!.id, u.id, now]);
      await q.query('insert into inquiry_notes (inquiry_id, author_user_id, body) values ($1,$2,$3)', [id, u.id, `[converted to ${number}] ${input.verification_note}`]);
      await audit(q, u.id, 'inquiry.converted', 'inquiry', id, input.client_org_id, { request_id: r!.id, number, lines: total, verification: input.verification_note }, clientIp(c));
      return c.json({ request_id: r!.id, number, lines: total }, 201);
    });
  });

