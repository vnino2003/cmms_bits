import { Hono } from 'hono';
import { z } from 'zod';
import { manilaDate } from '@bsp/shared';
import { requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { companyRecipients, enqueueEmail } from '../core/mail';
import { notify, providerUsersWith } from '../core/notify';
import type { Queryable } from '../db/types';
import { ApiError, conflict, fromZodError, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type Ctx } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { MIN_FILL_MS, reference } from './intake';

/*
 * NATIVE TRAINING REGISTRATION (docs/09 §6). Replaces dependence on external forms.
 *  - Staff with training.manage run programs and sessions (capacity, deadline, venue, fees text).
 *  - The public views open sessions and registers without an account: individuals or organizations
 *    sending several participants.
 *  - A submission is NOT a confirmed seat, a confirmed payment, attendance or completion. Staff
 *    confirm (capacity checked), waitlist or cancel; payment, attendance and completion are recorded
 *    separately. Completion requires recorded full attendance.
 *  - Duplicate protection: one live seat per e-mail per session (database index).
 */

const SESSION_COLS = `s.id, s.program_id, s.starts_on::text as starts_on, s.ends_on::text as ends_on, s.schedule_text, s.venue, s.delivery_mode, s.capacity,
  s.registration_deadline::text as registration_deadline, s.fee_text, s.instructions, s.status, s.status_reason, p.code, p.title, p.description, p.audience, p.prerequisites`;

async function seatCounts(q: Queryable, sessionId: string) {
  const [r] = await q.query<{ confirmed: number; pending: number; waitlisted: number }>(
    `select count(*) filter (where b.status = 'confirmed')::int as confirmed, count(*) filter (where b.status = 'pending')::int as pending, count(*) filter (where b.status = 'waitlisted')::int as waitlisted
       from training_participants tp join training_bookings b on b.id = tp.booking_id where tp.session_id = $1 and not tp.cancelled`,
    [sessionId],
  );
  return r ?? { confirmed: 0, pending: 0, waitlisted: 0 };
}

const fmtSession = (s: { title: string; starts_on: string; ends_on: string; venue: string; delivery_mode: string; schedule_text: string }) =>
  `${s.title}\nDate: ${s.starts_on}${s.ends_on !== s.starts_on ? ' to ' + s.ends_on : ''}${s.schedule_text ? ' (' + s.schedule_text + ')' : ''}\nVenue: ${s.venue || (s.delivery_mode === 'online' ? 'Online' : 'to be announced')}`;

const participantSchema = z.object({ full_name: reqText(200), email: z.string().trim().toLowerCase().email().max(200), profession: text(200).default('') });
const bookingSchema = z
  .object({
    booking_type: z.enum(['individual', 'organization']),
    organization_name: text(200).default(''),
    contact_name: reqText(200),
    contact_email: z.string().trim().toLowerCase().email().max(200),
    contact_phone: text(50).default(''),
    notes: text(2000).default(''),
    participants: z.array(participantSchema).min(1, 'Add at least one participant').max(50),
  })
  .refine((d) => d.booking_type === 'organization' || d.participants.length === 1, { message: 'An individual registration has one participant', path: ['participants'] })
  .refine((d) => d.booking_type === 'individual' || d.organization_name.trim().length > 0, { message: 'Enter the organization name', path: ['organization_name'] })
  .refine((d) => new Set(d.participants.map((p) => p.email)).size === d.participants.length, { message: 'Each participant needs their own e-mail address', path: ['participants'] });
type BookingInput = z.infer<typeof bookingSchema>;

/** Creates one booking. Status: pending (seat NOT confirmed) or waitlisted when the confirmed seats leave too little room. */
async function createBooking(q: Queryable, c: Ctx, sessionId: string, input: BookingInput, extra: { idempotency_key: string | null; ip: string | null; channel: string; encoded_by: string | null }) {
  const now = svc(c).now();
  const [s] = await q.query<Record<string, any>>(`select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id where s.id = $1 for update of s`, [sessionId]);
  if (!s || s.status === 'draft') throw notFound('Training session');
  const today = manilaDate(now);
  if (s.status !== 'open') throw conflict('Registration for this session is not open');
  if (extra.channel === 'web' && today > s.registration_deadline) throw conflict('The registration deadline for this session has passed');
  const taken = await q.query<{ email: string }>(`select email from training_participants where session_id = $1 and not cancelled and lower(email) = any($2)`, [sessionId, input.participants.map((p) => p.email)]);
  if (taken.length) throw conflict(`Already registered for this session: ${taken.map((t) => t.email).join(', ')}. Contact us if this is a mistake.`, 'duplicate_registration');
  const counts = await seatCounts(q, sessionId);
  const left = s.capacity - counts.confirmed;
  const status = input.participants.length > left ? 'waitlisted' : 'pending';
  const ref = reference('TRN');
  const [b] = await q.query<{ id: string }>(
    `insert into training_bookings (reference, session_id, booking_type, organization_name, contact_name, contact_email, contact_phone, notes, status, status_reason, idempotency_key, submit_ip, channel, encoded_by, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) returning id`,
    [ref, sessionId, input.booking_type, input.organization_name, input.contact_name, input.contact_email, input.contact_phone, input.notes, status, status === 'waitlisted' ? `Only ${Math.max(left, 0)} seat(s) were open when submitted` : null, extra.idempotency_key, extra.ip, extra.channel, extra.encoded_by, now],
  );
  for (const p of input.participants) {
    await q.query('insert into training_participants (booking_id, session_id, full_name, email, profession) values ($1,$2,$3,$4,$5)', [b!.id, sessionId, p.full_name, p.email, p.profession]);
  }
  await enqueueEmail(q, {
    category: 'training',
    to: [input.contact_email],
    subject: `Training registration received (${ref})`,
    body: [
      `Dear ${input.contact_name},`,
      '',
      `We received your registration for:\n${fmtSession(s as never)}`,
      `Participants: ${input.participants.map((p) => p.full_name).join(', ')}`,
      `Reference: ${ref}`,
      `Session details: ${svc(c).config.publicWebOrigin}/training/${sessionId}`,
      '',
      status === 'waitlisted'
        ? 'The session currently has fewer open seats than the participants you registered, so this registration is on the WAITLIST. We will tell you if seats become available.'
        : 'Your seat is NOT yet confirmed. Our training team will review the registration and send a separate confirmation.',
      'Payment, attendance and any completion record are handled separately; this message does not confirm any of them.',
      s.fee_text ? `\nFees and payment instructions: ${s.fee_text}` : '',
    ].join('\n'),
    record_kind: 'training_booking',
    record_id: b!.id,
  });
  await enqueueEmail(q, {
    category: 'internal_alert',
    to: await companyRecipients(q),
    subject: `New training registration ${ref} (${s.code} ${s.starts_on})`,
    body: `A training registration arrived (${extra.channel}).\n\nSession: ${s.title} on ${s.starts_on}\nReference: ${ref}\nType: ${input.booking_type}${input.organization_name ? ' (' + input.organization_name + ')' : ''}\nParticipants: ${input.participants.length}\nStatus: ${status}\n\nConfirm, waitlist or cancel it in the staff application (sign-in required): ${svc(c).config.staffWebOrigin}/training-desk/sessions/${sessionId}`,
    record_kind: 'training_booking',
    record_id: b!.id,
  });
  await notify(q, await providerUsersWith(q, 'training.manage', null), `Training registration ${ref} (${input.participants.length} participant(s))`, `/training-desk/sessions/${sessionId}`, 'training_booking', b!.id, null);
  return { id: b!.id, reference: ref, status };
}

/* ------------------------------------------------------------------ public */

const LIMITS = { perIpPerHour: 10, perEmailPerHour: 5 };

export const publicTrainingRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const today = manilaDate(svc(c).now());
    return tx(c, async (q) => {
      const rows = await q.query<Record<string, any>>(
        `select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id
          where s.status in ('open','closed') and s.ends_on >= $1 and p.is_active order by s.starts_on limit 100`,
        [today],
      );
      for (const r of rows) {
        const n = await seatCounts(q, r.id);
        r.seats_left = Math.max(r.capacity - n.confirmed, 0);
        r.registration_open = r.status === 'open' && today <= r.registration_deadline;
      }
      return c.json({ items: rows });
    });
  })
  .get('/:id', async (c) => {
    const id = param(c, 'id');
    const today = manilaDate(svc(c).now());
    return tx(c, async (q) => {
      const [s] = await q.query<Record<string, any>>(`select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id where s.id = $1 and s.status <> 'draft'`, [id]);
      if (!s) throw notFound('Training session');
      const n = await seatCounts(q, id);
      return c.json({ session: { ...s, seats_left: Math.max(s.capacity - n.confirmed, 0), registration_open: s.status === 'open' && today <= s.registration_deadline }, server_time: svc(c).now().getTime() });
    });
  })
  .post('/:id/register', async (c) => {
    const id = param(c, 'id');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new ApiError(400, 'bad_json', 'The form could not be read');
    }
    const anti = z.object({ idempotency_key: uuid, website: z.string().max(0).default(''), form_started_at: z.number().int().positive(), consent: z.literal(true, { message: 'Please agree to the use of your details for this registration' }) }).safeParse(raw);
    if (!anti.success) throw fromZodError(anti.error);
    const parsed = bookingSchema.safeParse(raw);
    if (!parsed.success) throw fromZodError(parsed.error);
    const now = svc(c).now();
    const elapsed = now.getTime() - anti.data.form_started_at;
    if (elapsed < MIN_FILL_MS || elapsed > 24 * 3600_000) throw invalid('Please review the form and submit again');
    const ip = clientIp(c);
    return tx(c, async (q) => {
      const [dup] = await q.query<{ reference: string; status: string }>('select reference, status from training_bookings where idempotency_key = $1', [anti.data.idempotency_key]);
      if (dup) return c.json({ reference: dup.reference, status: dup.status, duplicate: true });
      const since = new Date(now.getTime() - 3600_000);
      const [r] = await q.query<{ by_ip: number; by_email: number }>(
        `select count(*) filter (where submit_ip = $1)::int as by_ip, count(*) filter (where lower(contact_email) = $2)::int as by_email from training_bookings where created_at > $3`,
        [ip, parsed.data.contact_email, since],
      );
      if (r!.by_ip >= LIMITS.perIpPerHour || r!.by_email >= LIMITS.perEmailPerHour) throw new ApiError(429, 'rate_limited', 'Too many registrations. Please try again later or contact us.');
      const b = await createBooking(q, c, id, parsed.data, { idempotency_key: anti.data.idempotency_key, ip, channel: 'web', encoded_by: null });
      await audit(q, null, 'training.registered', 'training_booking', b.id, null, { reference: b.reference, status: b.status, participants: parsed.data.participants.length }, ip);
      return c.json({ reference: b.reference, status: b.status }, 201);
    });
  });

/* ------------------------------------------------------------------ internal workspace */

const sessionSchema = z.object({
  program_id: uuid,
  starts_on: isoDate,
  ends_on: isoDate,
  schedule_text: text(300).default(''),
  venue: text(300).default(''),
  delivery_mode: z.enum(['in_person', 'online', 'hybrid']).default('in_person'),
  capacity: z.number().int().min(1).max(1000),
  registration_deadline: isoDate,
  fee_text: text(1000).default(''),
  instructions: text(4000).default(''),
});

async function loadBooking(q: Queryable, id: string, lock = false) {
  const [b] = await q.query<Record<string, any>>(
    `select b.*, s.capacity, s.status as session_status, s.starts_on::text as starts_on, s.ends_on::text as ends_on, s.venue, s.delivery_mode, s.schedule_text, s.fee_text, p.title, p.code
       from training_bookings b join training_sessions s on s.id = b.session_id join training_programs p on p.id = s.program_id where b.id = $1${lock ? ' for update of b' : ''}`,
    [id],
  );
  if (!b) throw notFound('Registration');
  return b;
}

export const trainingRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requirePerm(me(c), 'training.manage');
    await next();
  })
  .get('/programs', async (c) =>
    tx(c, async (q) =>
      c.json({
        items: await q.query(
          `select p.*, (select count(*)::int from training_sessions s where s.program_id = p.id) as session_count from training_programs p order by p.is_active desc, p.title`,
        ),
      }),
    ),
  )
  .post('/programs', async (c) => {
    const u = me(c);
    const input = await body(c, z.object({ code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/, 'Use capital letters, digits and dashes'), title: reqText(200), description: text(4000).default(''), audience: text(1000).default(''), prerequisites: text(1000).default('') }));
    return tx(c, async (q) => {
      const [d] = await q.query('select 1 from training_programs where code = $1', [input.code]);
      if (d) throw invalid('That program code is already used', { code: 'Taken' });
      const [p] = await q.query<{ id: string }>('insert into training_programs (code, title, description, audience, prerequisites, created_by) values ($1,$2,$3,$4,$5,$6) returning id', [input.code, input.title, input.description, input.audience, input.prerequisites, u.id]);
      await audit(q, u.id, 'training.program_created', 'training_program', p!.id, null, input, clientIp(c));
      return c.json({ id: p!.id }, 201);
    });
  })
  .patch('/programs/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ title: reqText(200).optional(), description: text(4000).optional(), audience: text(1000).optional(), prerequisites: text(1000).optional(), is_active: z.boolean().optional() }));
    return tx(c, async (q) => {
      const [p] = await q.query('select 1 from training_programs where id = $1 for update', [id]);
      if (!p) throw notFound('Program');
      await q.query(
        `update training_programs set title = coalesce($2,title), description = coalesce($3,description), audience = coalesce($4,audience), prerequisites = coalesce($5,prerequisites), is_active = coalesce($6,is_active), updated_at = now() where id = $1`,
        [id, input.title ?? null, input.description ?? null, input.audience ?? null, input.prerequisites ?? null, input.is_active ?? null],
      );
      await audit(q, u.id, 'training.program_updated', 'training_program', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .get('/sessions', async (c) => {
    const status = c.req.query('status') ?? '';
    return tx(c, async (q) => {
      const rows = await q.query<Record<string, any>>(
        `select ${SESSION_COLS}, (select count(*)::int from training_bookings b where b.session_id = s.id and b.status = 'pending') as pending_bookings
           from training_sessions s join training_programs p on p.id = s.program_id where ($1 = '' or s.status = $1) order by s.starts_on desc limit 200`,
        [status],
      );
      for (const r of rows) Object.assign(r, { seats: await seatCounts(q, r.id) });
      return c.json({ items: rows });
    });
  })
  .post('/sessions', async (c) => {
    const u = me(c);
    const input = await body(c, sessionSchema.extend({ status: z.enum(['draft', 'open']).default('draft') }));
    if (input.ends_on < input.starts_on) throw invalid('The end date is before the start date', { ends_on: 'Before start' });
    if (input.registration_deadline > input.ends_on) throw invalid('The registration deadline is after the session', { registration_deadline: 'After the session' });
    return tx(c, async (q) => {
      const [p] = await q.query('select 1 from training_programs where id = $1 and is_active', [input.program_id]);
      if (!p) throw invalid('Choose an active program');
      const [s] = await q.query<{ id: string }>(
        `insert into training_sessions (program_id, starts_on, ends_on, schedule_text, venue, delivery_mode, capacity, registration_deadline, fee_text, instructions, status, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [input.program_id, input.starts_on, input.ends_on, input.schedule_text, input.venue, input.delivery_mode, input.capacity, input.registration_deadline, input.fee_text, input.instructions, input.status, u.id],
      );
      await audit(q, u.id, 'training.session_created', 'training_session', s!.id, null, input, clientIp(c));
      return c.json({ id: s!.id }, 201);
    });
  })
  .patch('/sessions/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, sessionSchema.partial().omit({ program_id: true }).extend({ status: z.enum(['draft', 'open', 'closed', 'cancelled', 'completed']).optional(), reason: text(1000).default(''), notify_participants: z.boolean().default(false) }));
    return tx(c, async (q) => {
      const [s] = await q.query<Record<string, any>>(`select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id where s.id = $1 for update of s`, [id]);
      if (!s) throw notFound('Session');
      if (['cancelled', 'completed'].includes(s.status)) throw conflict(`This session is ${s.status}`);
      if (input.status === 'cancelled' && !input.reason.trim()) throw invalid('Give the reason for cancelling the session', { reason: 'Required' });
      const counts = await seatCounts(q, id);
      if (input.capacity !== undefined && input.capacity < counts.confirmed) throw conflict(`${counts.confirmed} seats are already confirmed; capacity cannot be lower`);
      const next = { ...s, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
      if (next.ends_on < next.starts_on) throw invalid('The end date is before the start date');
      await q.query(
        `update training_sessions set starts_on = $2, ends_on = $3, schedule_text = $4, venue = $5, delivery_mode = $6, capacity = $7, registration_deadline = $8, fee_text = $9, instructions = $10,
                status = $11, status_reason = case when $11 <> status then nullif($12,'') else status_reason end, updated_at = now() where id = $1`,
        [id, next.starts_on, next.ends_on, next.schedule_text, next.venue, next.delivery_mode, next.capacity, next.registration_deadline, next.fee_text, next.instructions, next.status, input.reason],
      );
      let notified = 0;
      const live = await q.query<{ id: string; contact_email: string; contact_name: string; reference: string; status: string }>(`select id, contact_email, contact_name, reference, status from training_bookings where session_id = $1 and status <> 'cancelled'`, [id]);
      if (input.status === 'cancelled') {
        for (const b of live) {
          await q.query(`update training_bookings set status = 'cancelled', status_reason = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [b.id, `Session cancelled: ${input.reason}`, u.id]);
          await q.query('update training_participants set cancelled = true where booking_id = $1', [b.id]);
        }
      }
      if (input.notify_participants || input.status === 'cancelled') {
        const changed = input.status === 'cancelled' ? 'CANCELLED' : 'CHANGED';
        for (const b of live) {
          if (await enqueueEmail(q, { category: 'training', to: [b.contact_email], subject: `Training session ${changed.toLowerCase()}: ${s.title} (${b.reference})`, body: `Dear ${b.contact_name},\n\nThe training session you registered for has been ${changed.toLowerCase()}.\n\n${fmtSession(next as never)}${input.reason ? '\n\nNote from the training team: ' + input.reason : ''}\n\nReference: ${b.reference}`, record_kind: 'training_booking', record_id: b.id, created_by: u.id }))
            notified++;
        }
      }
      await audit(q, u.id, 'training.session_updated', 'training_session', id, null, { ...input, notified }, clientIp(c));
      return c.json({ ok: true, notified });
    });
  })
  .get('/sessions/:id', async (c) => {
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [s] = await q.query<Record<string, any>>(`select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id where s.id = $1`, [id]);
      if (!s) throw notFound('Session');
      const bookings = await q.query(
        `select b.id, b.reference, b.booking_type, b.organization_name, b.contact_name, b.contact_email, b.contact_phone, b.status, b.status_reason, b.payment_status, b.payment_note, b.channel, b.created_at,
                coalesce((select json_agg(json_build_object('id', tp.id, 'full_name', tp.full_name, 'email', tp.email, 'profession', tp.profession, 'cancelled', tp.cancelled, 'attendance', tp.attendance, 'completion', tp.completion, 'completion_note', tp.completion_note) order by tp.full_name)
                          from training_participants tp where tp.booking_id = b.id), '[]') as participants
           from training_bookings b where b.session_id = $1 order by b.created_at`,
        [id],
      );
      return c.json({ session: s, seats: await seatCounts(q, id), bookings, today: manilaDate(svc(c).now()) });
    });
  })
  .get('/sessions/:id/participants.csv', async (c) => {
    const id = param(c, 'id');
    const rows = await tx(c, (q) =>
      q.query<Record<string, string>>(
        `select b.reference, b.status as booking_status, b.payment_status, b.organization_name, tp.full_name, tp.email, tp.profession, tp.attendance, tp.completion
           from training_participants tp join training_bookings b on b.id = tp.booking_id where tp.session_id = $1 and not tp.cancelled order by b.status, tp.full_name`,
        [id],
      ),
    );
    const head = ['reference', 'booking_status', 'payment_status', 'organization_name', 'full_name', 'email', 'profession', 'attendance', 'completion'];
    // Spreadsheet-safe CSV: quote everything, neutralise leading formula characters.
    const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
    const csv = [head.join(','), ...rows.map((r) => head.map((h) => cell(r[h])).join(','))].join('\r\n');
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="participants.csv"', 'cache-control': 'no-store' } });
  })
  /** Registration taken by phone, e-mail or walk-in (encoded by staff, attributed separately). */
  .post('/sessions/:id/bookings', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new ApiError(400, 'bad_json', 'The request body must be JSON');
    }
    const ch = z.object({ channel: z.enum(['phone', 'email', 'walk_in']) }).safeParse(raw);
    if (!ch.success) throw fromZodError(ch.error);
    const parsed = bookingSchema.safeParse(raw);
    if (!parsed.success) throw fromZodError(parsed.error);
    return tx(c, async (q) => {
      const b = await createBooking(q, c, id, parsed.data, { idempotency_key: null, ip: null, channel: ch.data.channel, encoded_by: u.id });
      await audit(q, u.id, 'training.registered_on_behalf', 'training_booking', b.id, null, { reference: b.reference, channel: ch.data.channel }, clientIp(c));
      return c.json(b, 201);
    });
  })
  .get('/bookings/:id', async (c) => {
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const b = await loadBooking(q, id);
      return c.json({
        booking: b,
        participants: await q.query('select * from training_participants where booking_id = $1 order by full_name', [id]),
        notes: await q.query('select n.id, n.body, n.created_at, u.full_name as author from training_notes n join users u on u.id = n.author_user_id where n.booking_id = $1 order by n.created_at', [id]),
      });
    });
  })
  .post('/bookings/:id/status', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ status: z.enum(['confirmed', 'waitlisted', 'cancelled', 'pending']), reason: text(1000).default(''), notify: z.boolean().default(true) }));
    return tx(c, async (q) => {
      const b = await loadBooking(q, id, true);
      if (b.status === 'cancelled') throw conflict('A cancelled registration cannot change; register again if needed');
      if (['cancelled', 'completed'].includes(b.session_status)) throw conflict(`The session is ${b.session_status}`);
      if (b.status === input.status) throw conflict(`The registration is already ${input.status}`);
      if (input.status !== 'confirmed' && input.status !== 'pending' && !input.reason.trim()) throw invalid('Give the reason', { reason: 'Required' });
      if (input.status === 'confirmed') {
        // Capacity: lock the session row so two confirmations cannot overfill it.
        await q.query('select 1 from training_sessions where id = $1 for update', [b.session_id]);
        const counts = await seatCounts(q, b.session_id);
        const [mine] = await q.query<{ n: number }>('select count(*)::int as n from training_participants where booking_id = $1 and not cancelled', [id]);
        const left = b.capacity - counts.confirmed;
        if (mine!.n > left) throw conflict(`Only ${Math.max(left, 0)} seat(s) left for ${mine!.n} participant(s); keep it waitlisted or raise the capacity`, 'capacity');
      }
      await q.query('update training_bookings set status = $2, status_reason = nullif($3,\'\'), decided_by = $4, decided_at = now(), updated_at = now() where id = $1', [id, input.status, input.reason, u.id]);
      if (input.status === 'cancelled') await q.query('update training_participants set cancelled = true where booking_id = $1', [id]);
      let emailId: string | null = null;
      if (input.notify && input.status !== 'pending') {
        const lines: Record<string, string> = {
          confirmed: `Your seat${b.booking_type === 'organization' ? 's are' : ' is'} CONFIRMED for:\n${fmtSession(b as never)}${b.fee_text ? '\n\nFees and payment: ' + b.fee_text : ''}\n\nPayment and attendance are recorded separately.`,
          waitlisted: `Your registration is on the WAITLIST for:\n${fmtSession(b as never)}\n\n${input.reason}\nWe will contact you if seats become available.`,
          cancelled: `Your registration was CANCELLED for:\n${fmtSession(b as never)}\n\nReason: ${input.reason}`,
        };
        emailId = await enqueueEmail(q, { category: 'training', to: [b.contact_email], subject: `Training registration ${input.status} (${b.reference})`, body: `Dear ${b.contact_name},\n\n${lines[input.status]}\n\nReference: ${b.reference}`, record_kind: 'training_booking', record_id: id, created_by: u.id });
      }
      await audit(q, u.id, `training.booking_${input.status}`, 'training_booking', id, null, { reason: input.reason, email_queued: Boolean(emailId) }, clientIp(c));
      return c.json({ ok: true, email_queued: Boolean(emailId) });
    });
  })
  .post('/bookings/:id/payment', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ payment_status: z.enum(['not_recorded', 'awaiting', 'paid', 'waived', 'not_applicable']), payment_note: text(500).default('') }));
    if (input.payment_status === 'paid' && !input.payment_note.trim()) throw invalid('Record the official receipt or payment reference', { payment_note: 'Required for paid' });
    return tx(c, async (q) => {
      await loadBooking(q, id, true);
      await q.query('update training_bookings set payment_status = $2, payment_note = $3, updated_at = now() where id = $1', [id, input.payment_status, input.payment_note]);
      await audit(q, u.id, 'training.payment_recorded', 'training_booking', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/bookings/:id/notes', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { body: note } = await body(c, z.object({ body: reqText(4000) }));
    return tx(c, async (q) => {
      await loadBooking(q, id);
      await q.query('insert into training_notes (booking_id, author_user_id, body) values ($1,$2,$3)', [id, u.id, note]);
      return c.json({ ok: true }, 201);
    });
  })
  /** Attendance and completion: confirmed seats only, from the first day of the session; completion needs full attendance. */
  .post('/participants/:id/record', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ attendance: z.enum(['not_recorded', 'attended', 'partial', 'absent']), completion: z.enum(['not_recorded', 'completed', 'not_completed']), completion_note: text(1000).default('') }));
    return tx(c, async (q) => {
      const [p] = await q.query<{ booking_id: string; cancelled: boolean; booking_status: string; starts_on: string }>(
        `select tp.booking_id, tp.cancelled, b.status as booking_status, s.starts_on::text as starts_on from training_participants tp join training_bookings b on b.id = tp.booking_id join training_sessions s on s.id = tp.session_id where tp.id = $1 for update of tp`,
        [id],
      );
      if (!p) throw notFound('Participant');
      if (p.cancelled || p.booking_status !== 'confirmed') throw conflict('Attendance is recorded only for confirmed seats');
      if (manilaDate(svc(c).now()) < p.starts_on && input.attendance !== 'not_recorded') throw conflict('Attendance can be recorded from the first day of the session');
      if (input.completion === 'completed' && input.attendance !== 'attended') throw invalid('Completion requires recorded full attendance', { completion: 'Not eligible' });
      await q.query('update training_participants set attendance = $2, completion = $3, completion_note = $4, recorded_by = $5, recorded_at = now() where id = $1', [id, input.attendance, input.completion, input.completion_note, u.id]);
      await audit(q, u.id, 'training.attendance_recorded', 'training_participant', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/sessions/:id/remind', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [s] = await q.query<Record<string, any>>(`select ${SESSION_COLS} from training_sessions s join training_programs p on p.id = s.program_id where s.id = $1`, [id]);
      if (!s) throw notFound('Session');
      if (s.status !== 'open' && s.status !== 'closed') throw conflict('Reminders are sent for upcoming sessions only');
      const rows = await q.query<{ id: string; contact_email: string; contact_name: string; reference: string }>(`select id, contact_email, contact_name, reference from training_bookings where session_id = $1 and status = 'confirmed'`, [id]);
      let n = 0;
      for (const b of rows) {
        if (await enqueueEmail(q, { category: 'training', to: [b.contact_email], subject: `Reminder: ${s.title} on ${s.starts_on} (${b.reference})`, body: `Dear ${b.contact_name},\n\nThis is a reminder of your confirmed training:\n${fmtSession(s as never)}${s.instructions ? '\n\n' + s.instructions : ''}\n\nReference: ${b.reference}`, record_kind: 'training_booking', record_id: b.id, created_by: u.id })) n++;
      }
      await audit(q, u.id, 'training.reminders_queued', 'training_session', id, null, { count: n }, clientIp(c));
      return c.json({ ok: true, queued: n });
    });
  });
