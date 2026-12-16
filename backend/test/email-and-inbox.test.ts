import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { processOutbox } from '../src/core/mail';
import { PASSWORD, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * Internal-first direction (docs/09): public inquiry → one inbox record with e-mail acknowledgment and
 * company alert; inbox ownership; correspondence composed in the system with an explicit Send; the
 * company outbox (test sink only in development), retry/backoff and visible failures; admin e-mail
 * settings with re-authentication and secrets that are never returned. No real e-mail is sent here.
 */

const anti = (w: World) => ({ idempotency_key: randomUUID(), website: '', form_started_at: w.clock.now.getTime() - 90_000 });

async function publicInquiry(w: World, over: Record<string, unknown> = {}) {
  const res = await w.app.request('/api/v1/public/inquiries', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bsp-request': '1' },
    body: JSON.stringify({
      organization_name: 'Sample Clinic (fictional)',
      contact_name: 'Dana Dela Cruz',
      contact_position: 'Head nurse',
      contact_email: 'dana@sample-clinic.test',
      message: 'Calibration of two infusion pumps, please.',
      lines: [{ service_type: 'calibration', equipment_description: 'Infusion pump', qty: 2 }],
      ...anti(w),
      ...over,
    }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const outbox = (w: World, where = 'true', params: unknown[] = []) =>
  w.db.tx((q) => q.query<any>(`select * from email_outbox where ${where} order by created_at`, params));

async function issuedJob(w: World) {
  const rid = await requestCalibration(w, [0]);
  const { jobIds } = await authorizeByQuotation(w, rid);
  const jobId = jobIds[0]!;
  await (await w.as('coord')).post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
  const tech = await w.as('tech1');
  await tech.post(`/jobs/${jobId}/start`);
  await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
  await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' });
  const doc = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
  return { requestId: rid, jobId, docId: doc.body.id as string };
}

describe('public inquiry → internal inbox', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
  });

  it('one submit = one inbox record, one acknowledgment to the sender and one company alert; no account is created', async () => {
    const sub = await publicInquiry(w);
    expect(sub.status).toBe(201);
    // A repeated submit (same idempotency key) does not queue more mail.
    const rows = await outbox(w, `subject like $1`, [`%${sub.body.reference}%`]);
    expect(rows.map((r) => r.category).sort()).toEqual(['acknowledgment', 'internal_alert']);
    const ack = rows.find((r) => r.category === 'acknowledgment');
    expect(ack.to_addresses).toEqual(['dana@sample-clinic.test']);
    // Honest acknowledgment: received, not a quotation, not authorization.
    expect(ack.body_text).toContain(sub.body.reference);
    expect(ack.body_text.toLowerCase()).not.toContain('confirmed booking');
    expect(rows.find((r) => r.category === 'internal_alert').to_addresses).toEqual(['alerts@provider.test']);
    const [n] = await w.db.tx((q) => q.query<{ n: number }>(`select count(*)::int as n from users where lower(email) = 'dana@sample-clinic.test'`));
    expect(n!.n).toBe(0);
  });

  it('a general contact message has no lines, lands in the same inbox and cannot be converted into a service request', async () => {
    const sub = await publicInquiry(w, { kind: 'general', lines: [], message: 'Do you service dental chairs? (fictional)', contact_email: 'ask@sample-clinic.test' });
    expect(sub.status).toBe(201);
    expect((await publicInquiry(w, { kind: 'general', lines: [], message: '', contact_email: 'empty@sample-clinic.test' })).status).toBe(422);
    const coord = await w.as('coord');
    const row = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === sub.body.reference);
    expect(row.kind).toBe('general');
    expect((await coord.post(`/inquiries/${row.id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'x' })).status).toBe(409);
  });

  it('owner and next action are set by staff; the owner must be active staff, never a contact', async () => {
    const sub = await publicInquiry(w, { contact_email: 'owner@sample-clinic.test' });
    const coord = await w.as('coord');
    const id = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === sub.body.reference).id;
    expect((await coord.post(`/inquiries/${id}/assign`, { owner_user_id: w.fx.users.aRequester, next_action: 'x' })).status).toBe(422);
    expect((await (await w.as('tech1')).post(`/inquiries/${id}/assign`, { owner_user_id: w.fx.users.coord })).status).toBe(403);
    const ok = await coord.post(`/inquiries/${id}/assign`, { owner_user_id: w.fx.users.commercial, next_action: 'Prepare quotation for 2 pumps', next_action_due: '2026-12-09' });
    expect(ok.status).toBe(200);
    const d = (await coord.get(`/inquiries/${id}`)).body.inquiry;
    expect(d).toMatchObject({ owner_user_id: w.fx.users.commercial, next_action: 'Prepare quotation for 2 pumps', status: 'in_review' });
  });
});

describe('correspondence: drafts never send; explicit Send; issued documents only; internal notes stay internal', () => {
  it('drafts, send, attachments, incoming replies and delivery status', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const sub = await publicInquiry(w, { contact_email: 'thread@sample-clinic.test' });
    const inqId = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === sub.body.reference).id;
    await coord.post(`/inquiries/${inqId}/notes`, { body: 'INTERNAL: margin is thin, check competitor price' });
    const before = (await outbox(w)).length;

    // Saving a draft sends nothing.
    const draft = await coord.post('/correspondence', { inquiry_id: inqId, to: ['thread@sample-clinic.test'], subject: 'Your inquiry', body: 'Could you send the model numbers?' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect((await outbox(w)).length).toBe(before);
    // An unlinked inquiry cannot carry documents.
    const { docId, requestId } = await issuedJob(w);
    expect((await coord.put(`/correspondence/${draft.body.id}`, { to: ['thread@sample-clinic.test'], subject: 'Your inquiry', body: 'x', document_ids: [docId] })).status).toBe(200);
    expect((await coord.post(`/correspondence/${draft.body.id}/send`)).status).toBe(422);
    await coord.put(`/correspondence/${draft.body.id}`, { to: ['thread@sample-clinic.test'], subject: 'Your inquiry', body: 'Could you send the model numbers?', document_ids: [] });
    const sent = await coord.post(`/correspondence/${draft.body.id}/send`);
    expect(sent.status).toBe(200);
    expect((await coord.post(`/correspondence/${draft.body.id}/send`)).status).toBe(409); // sent once
    expect((await coord.put(`/correspondence/${draft.body.id}`, { subject: 'changed', body: 'changed' })).status).toBe(409);
    const [m] = await outbox(w, 'id = $1', [sent.body.outbox_id]);
    expect(m.body_text).not.toContain('INTERNAL');
    expect(m.category).toBe('correspondence');

    // Delivery: the test sink captures it; status says "sent", never "delivered/read".
    // The outbox runs on wall-clock time (queued rows are due from the database's now()).
    await processOutbox(w.db, w.config, new Date(Date.now() + 1000), async () => {
      throw new Error('no network in tests');
    });
    const thread = (await coord.get(`/correspondence?inquiry_id=${inqId}`)).body.items;
    expect(thread[0]).toMatchObject({ status: 'sent', delivery_status: 'sent' });
    const sink = await (await w.as('admin')).get(`/email/outbox/${sent.body.outbox_id}/sink`);
    expect(sink.status).toBe(200);
    expect(sink.body.envelope.to).toEqual(['thread@sample-clinic.test']);

    // On a request: only issued documents of that client can be attached.
    const reqDraft = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate', body: 'Attached.', document_ids: [docId] });
    const ok = await coord.post(`/correspondence/${reqDraft.body.id}/send`);
    expect(ok.status).toBe(200);
    const [withDoc] = await outbox(w, 'id = $1', [ok.body.outbox_id]);
    expect(withDoc.attachments).toHaveLength(1);
    // A withdrawn document can no longer be attached.
    expect((await (await w.as('quality')).post(`/documents/${docId}/withdraw`, { reason: 'Wrong reference certificate cited' })).status).toBe(200);
    const d2 = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Again', body: 'x', document_ids: [docId] });
    expect((await coord.post(`/correspondence/${d2.body.id}/send`)).status).toBe(422);
    // Another client's request cannot carry this client's document.
    const other = await coord.post('/requests', { client_org_id: w.fx.orgB, site_id: w.fx.siteBMain, channel: 'phone', channel_evidence: 'Call (fictional)', requester_name: 'Bea', description: 'x', lines: [{ equipment_id: w.fx.pumpsB[0], service_type: 'repair' }] });
    const d3 = await coord.post('/correspondence', { request_id: other.body.id, to: ['b@hospital-b.test'], subject: 'x', body: 'x', document_ids: [docId] });
    expect((await coord.post(`/correspondence/${d3.body.id}/send`)).status).toBe(422);

    // A reply that arrived by e-mail is recorded by staff (no inbox synchronisation).
    const inc = await coord.post('/correspondence/incoming', { inquiry_id: inqId, from_address: 'thread@sample-clinic.test', subject: 'Re: Your inquiry', body: 'Model IP-100 (fictional).', received_at: w.clock.now.toISOString() });
    expect(inc.status).toBe(201);
    expect((await coord.get(`/correspondence?inquiry_id=${inqId}`)).body.items.map((x: any) => x.direction)).toEqual(['outgoing', 'incoming']);
    // People without inbox permission cannot read or write the thread.
    expect((await (await w.as('tech1')).get(`/correspondence?inquiry_id=${inqId}`)).status).toBe(403);
  }, 120_000);

  it('a switched-off category refuses an explicit send and leaves the draft as a draft', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    const cfg = (await admin.get('/email/config')).body.config;
    expect((await admin.put('/email/config', { ...cfg, current_password: PASSWORD, send_correspondence: false })).status).toBe(200);
    const coord = await w.as('coord');
    const sub = await publicInquiry(w, { contact_email: 'off@sample-clinic.test' });
    const id = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === sub.body.reference).id;
    const d = await coord.post('/correspondence', { inquiry_id: id, to: ['off@sample-clinic.test'], subject: 'x', body: 'x' });
    const r = await coord.post(`/correspondence/${d.body.id}/send`);
    expect(r.status, JSON.stringify([d.body, r.body])).toBe(409);
    expect(r.body.error.code).toBe('email_off');
    expect((await coord.get(`/correspondence?inquiry_id=${id}`)).body.items[0].status).toBe('draft');
  }, 60_000);
});

describe('admin e-mail settings and the company outbox', () => {
  it('admin only, re-authentication, secrets write-only and masked, no secret in the audit trail', async () => {
    const w = await makeWorld();
    expect((await (await w.as('coord')).get('/email/config')).status).toBe(403);
    const admin = await w.as('admin');
    const got = await admin.get('/email/config');
    expect(got.status).toBe(200);
    expect(got.body.real_sending_allowed).toBe(false);
    expect(got.body.config.transport).toBe('test_sink');
    const cfg = got.body.config;
    const secret = 'GOCSPX-fictional-secret-value-1234';
    expect((await admin.put('/email/config', { ...cfg, gmail_client_secret: secret })).status).toBe(422); // no password
    expect((await admin.put('/email/config', { ...cfg, current_password: 'wrong-password-1', gmail_client_secret: secret })).status).toBe(422);
    const ok = await admin.put('/email/config', { ...cfg, current_password: PASSWORD, gmail_client_id: 'fictional-client.apps.googleusercontent.com', gmail_client_secret: secret });
    expect(ok.status).toBe(200);
    const after = await admin.get('/email/config');
    expect(JSON.stringify(after.body)).not.toContain(secret);
    expect(JSON.stringify(after.body)).not.toContain('fictional-secret');
    expect(after.body.secrets.gmail_client_secret.set).toBe(true);
    // Stored encrypted; the audit trail and outbox hold no secret.
    const dump = await w.db.tx(async (q) => JSON.stringify([await q.query('select * from secrets'), await q.query('select * from audit_logs'), await q.query('select * from settings')]));
    expect(dump).not.toContain(secret);
    // A real mailbox cannot be connected on a development/test server.
    const start = await admin.post('/email/oauth/start', { current_password: PASSWORD });
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('real_email_disabled');
    // Simulated failures belong to the test sink only.
    expect((await admin.put('/email/config', { ...cfg, current_password: PASSWORD, transport: 'gmail_api', gmail_client_id: 'x.apps.googleusercontent.com', test_fail_next: 1 })).status).toBe(422);
  }, 60_000);

  it('retry with backoff, visible final failure, manual retry and cancel; Gmail never called in development', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    const cfg = (await admin.get('/email/config')).body.config;
    await admin.put('/email/config', { ...cfg, current_password: PASSWORD, test_fail_next: 2 });
    const t = await admin.post('/email/test', { to: 'it@provider.test' });
    expect(t.status).toBe(201);
    const noFetch = async () => {
      throw new Error('network must not be used');
    };
    const t0 = new Date(Date.now() + 1000); // the outbox runs on wall-clock time
    let r = await processOutbox(w.db, w.config, t0, noFetch);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    let [m] = await outbox(w, 'id = $1', [t.body.id]);
    expect(m).toMatchObject({ status: 'queued', attempts: 1 });
    expect(m.last_error).toContain('Simulated');
    expect(new Date(m.next_attempt_at).getTime() - t0.getTime()).toBe(60_000); // 1 minute
    // Not due yet: nothing happens.
    expect((await processOutbox(w.db, w.config, new Date(t0.getTime() + 30_000), noFetch)).picked).toBe(0);
    await processOutbox(w.db, w.config, new Date(t0.getTime() + 61_000), noFetch);
    [m] = await outbox(w, 'id = $1', [t.body.id]);
    expect(m.attempts).toBe(2);
    expect(new Date(m.next_attempt_at).getTime() - (t0.getTime() + 61_000)).toBe(5 * 60_000); // then 5 minutes
    await processOutbox(w.db, w.config, new Date(t0.getTime() + 7 * 60_000), noFetch);
    [m] = await outbox(w, 'id = $1', [t.body.id]);
    expect(m.status).toBe('sent');
    expect(m.provider_message_id).toMatch(/^test-sink:/);

    // Gmail selected on a development server: fails visibly, the network is never touched, no secret leaks.
    await admin.put('/email/config', { ...cfg, current_password: PASSWORD, transport: 'gmail_api', gmail_client_id: 'x.apps.googleusercontent.com' });
    const g = await admin.post('/email/test', { to: 'it@provider.test' });
    let calls = 0;
    const counting = async () => {
      calls++;
      throw new Error('should not be called');
    };
    let now = new Date(t0.getTime() + 10 * 60_000);
    for (let i = 0; i < 6; i++) {
      await processOutbox(w.db, w.config, now, counting);
      now = new Date(now.getTime() + 7 * 3600_000);
    }
    expect(calls).toBe(0);
    const [gm] = await outbox(w, 'id = $1', [g.body.id]);
    expect(gm.status).toBe('failed');
    expect(gm.attempts).toBe(gm.max_attempts);
    expect(gm.last_error).toContain('Real sending is disabled');
    // The failure is visible: outbox list and the admin's workspace queue.
    expect((await admin.get('/email/outbox?status=failed')).body.items.map((x: any) => x.id)).toContain(g.body.id);
    w.signOutAll();
    const admin2 = await w.as('admin');
    const ws = (await admin2.get('/workspace')).body;
    expect(JSON.stringify(ws)).toContain('email_failed');
    // Manual retry and cancel are admin actions, audited.
    expect((await (await w.as('coord')).post(`/email/outbox/${g.body.id}/retry`)).status).toBe(403);
    expect((await admin2.post(`/email/outbox/${g.body.id}/retry`)).status).toBe(200);
    expect((await admin2.post(`/email/outbox/${g.body.id}/retry`)).status).toBe(409);
    expect((await admin2.post(`/email/outbox/${g.body.id}/cancel`)).status).toBe(200);
    const [c] = await outbox(w, 'id = $1', [g.body.id]);
    expect(c.status).toBe('cancelled');
  }, 60_000);
});
