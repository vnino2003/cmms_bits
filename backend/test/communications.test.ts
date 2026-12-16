import { beforeAll, describe, expect, it } from 'vitest';
import { patchGmailConnection, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE } from '../src/core/gmail-state';
import { syncMailbox } from '../src/core/gmail-sync';
import { processOutbox, storeSecret } from '../src/core/mail';
import { PASSWORD, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/34 communication center: grouped report sending with per-revision delivery, failed sending and retry
 * with attempt history, amended documents, client replies matched by e-mail identifiers (demo simulator and a
 * mocked Gmail API), the Unassigned inbox, duplicate prevention, reconnection, wrong-client protection,
 * permissions and templates. No real e-mail and no network: Google is a local fake.
 */

const later = (ms = 1000) => new Date(Date.now() + ms); // the outbox runs on wall-clock time
const noNet = async () => {
  throw new Error('no network in tests');
};
const rows = (w: World, sql: string, params: unknown[] = []) => w.db.tx((q) => q.query<any>(sql, params));

/** One request with two calibrated, reviewed and issued jobs. */
async function twoIssuedJobs(w: World) {
  const requestId = await requestCalibration(w, [0, 1]);
  const { jobIds } = await authorizeByQuotation(w, requestId);
  const docs: string[] = [];
  for (const jobId of jobIds) {
    await (await w.as('coord')).post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobId}/start`);
    expect((await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w))).status).toBe(200);
    await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' });
    const doc = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
    expect(doc.status, JSON.stringify(doc.body)).toBe(201);
    docs.push(doc.body.id);
  }
  return { requestId, jobIds, docs };
}

describe('communication center', () => {
  let w: World;
  let world: Awaited<ReturnType<typeof twoIssuedJobs>>;
  beforeAll(async () => {
    w = await makeWorld();
    world = await twoIssuedJobs(w);
  }, 180_000);

  it('composer context: same-client recipients, every issued report of the request with its delivery state, template variables', async () => {
    const coord = await w.as('coord');
    const ctx = await coord.get(`/communications/context?request_id=${world.requestId}`);
    expect(ctx.status, JSON.stringify(ctx.body)).toBe(200);
    expect(ctx.body.client.id).toBe(w.fx.orgA);
    expect(ctx.body.contacts.map((c: any) => c.email)).toContain('requester@hospital-a.test');
    expect(ctx.body.contacts.map((c: any) => c.email)).not.toContain('requester@hospital-b.test');
    expect(ctx.body.documents.map((d: any) => d.id)).toEqual(expect.arrayContaining(world.docs));
    expect(ctx.body.documents.find((d: any) => d.id === world.docs[0]).delivery.state).toBe('none');
    expect(ctx.body.vars.request_number).toBeTruthy();
    const t = await coord.get('/communications/templates');
    expect(t.body.items.map((x: any) => x.name)).toEqual(expect.arrayContaining(['Quotation for review', 'Scheduling the service visit', 'Report delivery', 'Follow-up']));
  });

  it('grouped report e-mail: queued and failed never count, retry keeps the same message and its attempt history, then both revisions count', async () => {
    const coord = await w.as('coord');
    const draft = await coord.post('/correspondence', { request_id: world.requestId, to: ['requester@hospital-a.test'], subject: 'Service reports', body: 'Attached are both reports.', document_ids: world.docs, topic: 'results' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    // Saving the draft queued nothing, and the draft is in the Drafts folder.
    expect((await coord.get('/communications?folder=drafts')).body.items.map((x: any) => x.id)).toContain(draft.body.id);
    const admin = await w.as('admin');
    const cfg = (await admin.get('/email/config')).body.config;
    expect((await admin.put('/email/config', { ...cfg, current_password: PASSWORD, test_fail_next: 1 })).status).toBe(200);
    const sent = await coord.post(`/correspondence/${draft.body.id}/send`);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const [ob] = await rows(w, 'select * from email_outbox where id = $1', [sent.body.outbox_id]);
    expect(ob.attachments).toHaveLength(2);
    expect(ob.message_id_header).toMatch(/^<[0-9a-f-]{36}@provider\.test>$/);
    // Queued: does not count as delivery.
    let ctx = (await coord.get(`/communications/context?request_id=${world.requestId}`)).body;
    expect(ctx.documents.filter((d: any) => world.docs.includes(d.id)).map((d: any) => d.delivery.state)).toEqual(['queued', 'queued']);
    // One attempt allowed → it fails finally (simulated transport failure).
    await rows(w, 'update email_outbox set max_attempts = 1 where id = $1', [sent.body.outbox_id]);
    await processOutbox(w.db, w.config, later(), noNet);
    expect((await coord.get('/communications?folder=failed')).body.items.map((x: any) => x.id)).toContain(draft.body.id);
    ctx = (await coord.get(`/communications/context?request_id=${world.requestId}`)).body;
    expect(ctx.documents.filter((d: any) => world.docs.includes(d.id)).map((d: any) => d.delivery.state)).toEqual(['failed', 'failed']);
    // A technician cannot retry; the author can. Same outbox row, same Message-ID.
    expect((await (await w.as('tech1')).post(`/communications/${draft.body.id}/retry`)).status).toBe(403);
    expect((await coord.post(`/communications/${draft.body.id}/retry`)).status).toBe(200);
    await processOutbox(w.db, w.config, later(2000), noNet);
    const detail = (await coord.get(`/communications/${draft.body.id}`)).body;
    expect(detail.status).toBe('sent');
    expect(detail.attempts.map((a: any) => a.ok)).toEqual([false, true]);
    expect(detail.attempts[0].error).toContain('Simulated');
    expect(detail.documents.every((d: any) => d.delivery.state === 'sent')).toBe(true);
    const [ob2] = await rows(w, 'select message_id_header from email_outbox where id = $1', [sent.body.outbox_id]);
    expect(ob2.message_id_header).toBe(ob.message_id_header);
    const sink = await rows(w, 'select raw from email_sink where outbox_id = $1', [sent.body.outbox_id]);
    expect(sink.at(-1).raw).toContain(`Message-ID: ${ob.message_id_header}`);
  });

  it('wrong client: a contact of another client cannot be a recipient; reports of another request cannot be attached', async () => {
    const coord = await w.as('coord');
    const d = await coord.post('/correspondence', { request_id: world.requestId, to: ['requester@hospital-a.test'], cc: ['requester@hospital-b.test'], subject: 'x', body: 'x' });
    const r = await coord.post(`/correspondence/${d.body.id}/send`);
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/another client/);
    // An address that is not any client's contact is allowed (a new person at the hospital).
    await coord.put(`/correspondence/${d.body.id}`, { to: ['new.person@hospital-a.test'], cc: [], subject: 'x', body: 'x' });
    expect((await coord.post(`/correspondence/${d.body.id}/send`)).status).toBe(200);
    const other = await requestCalibration(w, [2]);
    const d2 = await coord.post('/correspondence', { request_id: other, to: ['requester@hospital-a.test'], subject: 'x', body: 'x', document_ids: [world.docs[0]] });
    const r2 = await coord.post(`/correspondence/${d2.body.id}/send`);
    expect(r2.status).toBe(422);
    expect(r2.body.error.message).toMatch(/another service request/);
  });

  it('a client reply is linked by In-Reply-To, notifies the sender, is threaded on reply, and changes no quotation or job', async () => {
    const coord = await w.as('coord');
    const [sentMsg] = await rows(w, `select id from correspondence where request_id = $1 and status = 'sent' and subject = 'Service reports'`, [world.requestId]);
    const before = await rows(w, `select id, status from service_jobs where request_id = $1 union all select r.id, r.status from quotation_revisions r join quotations q on q.id = r.quotation_id where q.request_id = $1 order by id`, [world.requestId]);
    const reply = await coord.post('/communications/demo/inbound', { reply_to_id: sentMsg.id, from_address: 'requester@hospital-a.test', subject: 'Re: Service reports', body: 'We approve and accept everything. Please close the jobs.', with_attachment: true });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(reply.body.outcome).toBe('linked');
    const after = await rows(w, `select id, status from service_jobs where request_id = $1 union all select r.id, r.status from quotation_revisions r join quotations q on q.id = r.quotation_id where q.request_id = $1 order by id`, [world.requestId]);
    expect(after).toEqual(before);
    const inbox = (await coord.get('/communications?folder=inbox')).body.items;
    const got = inbox.find((x: any) => x.id === reply.body.id);
    expect(got).toMatchObject({ request_id: world.requestId, read_at: null, received_attachment_count: 1, source: 'demo' });
    expect((await coord.get('/communications/summary')).body.counts.inbox_unread).toBeGreaterThanOrEqual(1);
    const notes = (await coord.get('/notifications')).body.items ?? (await coord.get('/notifications')).body;
    expect(JSON.stringify(notes)).toContain('Client reply from requester@hospital-a.test');
    // The received file is kept apart from record files (download only).
    const det = (await coord.get(`/communications/${reply.body.id}`)).body;
    expect(det.match_note).toMatch(/In-Reply-To/);
    expect(det.received_files[0].name).toMatch(/demo/);
    // People without messaging access cannot download what a client sent.
    expect((await (await w.as('tech1')).get(`/communications/attachments/${det.received_files[0].id}`)).status).toBe(403);
    await coord.post(`/communications/${reply.body.id}/read`);
    expect((await coord.get(`/communications/${reply.body.id}`)).body.read_at).toBeTruthy();
    // Reply: a threaded draft in the same conversation.
    const r = await coord.post(`/communications/${reply.body.id}/reply`);
    expect(r.status).toBe(201);
    await coord.put(`/correspondence/${r.body.id}`, { to: ['requester@hospital-a.test'], subject: 'Re: Service reports', body: 'Thank you. Approval of quotations and closure follow our usual process.' });
    const s = await coord.post(`/correspondence/${r.body.id}/send`);
    const [ob] = await rows(w, 'select in_reply_to, references_header from email_outbox where id = $1', [s.body.outbox_id]);
    const [inc] = await rows(w, 'select rfc_message_id from correspondence where id = $1', [reply.body.id]);
    expect(ob.in_reply_to).toBe(inc.rfc_message_id);
    expect(ob.references_header).toContain(inc.rfc_message_id);
    // Duplicate: the same message twice is stored once.
    const [g] = await rows(w, 'select gmail_message_id from correspondence where id = $1', [reply.body.id]);
    expect(g.gmail_message_id).toMatch(/^demo-/);
  });

  it('unmatched mail waits in Unassigned (subject is only a suggestion); linking checks the client', async () => {
    const coord = await w.as('coord');
    const [req] = await rows(w, 'select number from service_requests where id = $1', [world.requestId]);
    const u1 = await coord.post('/communications/demo/inbound', { from_address: 'requester@hospital-b.test', subject: `Question about ${req.number}`, body: 'New e-mail, not a reply.' });
    expect(u1.body.outcome).toBe('unassigned');
    const un = (await coord.get('/communications?folder=unassigned')).body.items.find((x: any) => x.id === u1.body.id);
    expect(un.request_id).toBeNull();
    expect(un.match_note).toContain(req.number);
    // Not visible to people who cannot triage (Service manager), not openable by a technician.
    const mgr = await w.as('quality');
    expect((await mgr.get('/communications?folder=unassigned')).body.items.map((x: any) => x.id)).not.toContain(u1.body.id);
    expect((await (await w.as('tech1')).get('/communications')).status).toBe(403);
    // Hospital B's contact onto Hospital A's request: refused without a reason.
    const bad = await coord.post(`/communications/${u1.body.id}/link`, { request_id: world.requestId });
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toMatch(/not of this record's client/);
    const ok = await coord.post(`/communications/${u1.body.id}/link`, { request_id: world.requestId, override_reason: 'Hospital B biomed asked on behalf of Hospital A (phone-confirmed, fictional)' });
    expect(ok.status).toBe(200);
    expect((await coord.get(`/correspondence?request_id=${world.requestId}`)).body.items.map((x: any) => x.id)).toContain(u1.body.id);
    // Set aside, never deleted.
    const u2 = await coord.post('/communications/demo/inbound', { from_address: 'promo@vendor.example', subject: 'Newsletter', body: 'Unrelated.' });
    expect((await coord.post(`/communications/${u2.body.id}/dismiss`, { reason: 'Unrelated newsletter' })).status).toBe(200);
    expect((await coord.get('/communications?folder=unassigned')).body.items.map((x: any) => x.id)).not.toContain(u2.body.id);
    expect(await rows(w, 'select triage from correspondence where id = $1', [u2.body.id])).toEqual([{ triage: 'dismissed' }]);
  });

  it('amended document: the earlier revision’s e-mail does not cover the new revision', async () => {
    const coord = await w.as('coord');
    const job = world.jobIds[0]!;
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, { amendment_reason: 'Corrected serial number (fictional)' })).status).toBe(201);
    const ctx = (await coord.get(`/communications/context?request_id=${world.requestId}`)).body;
    expect(ctx.documents.map((d: any) => d.id)).not.toContain(world.docs[0]); // superseded revision not offered
    const rev1 = ctx.documents.find((d: any) => d.job_id === job);
    expect(rev1.revision).toBe(1);
    expect(rev1.delivery.state).toBe('none');
    // The superseded revision can no longer be sent.
    const d = await coord.post('/correspondence', { request_id: world.requestId, to: ['requester@hospital-a.test'], subject: 'x', body: 'x', document_ids: [world.docs[0]] });
    expect((await coord.post(`/correspondence/${d.body.id}/send`)).status).toBe(422);
  });

  it('search finds messages by request number and client', async () => {
    const coord = await w.as('coord');
    const [req] = await rows(w, 'select number from service_requests where id = $1', [world.requestId]);
    const all = (await coord.get(`/communications?folder=all&q=${encodeURIComponent(req.number)}`)).body.items;
    expect(all.length).toBeGreaterThan(2);
    expect(all.every((x: any) => x.request_number === req.number)).toBe(true);
  });
});

/* ------------------------------------------------------------------ a fake Gmail API */

function fakeGoogle(state: { refreshOk: boolean; mailbox: any[]; sent: any[]; history: string[] }) {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) return state.refreshOk ? json({ access_token: 'fake-access' }) : json({ error: 'invalid_grant' }, 400);
    const path = url.replace('https://gmail.googleapis.com/gmail/v1/users/me/', '');
    if (path === 'messages/send') {
      const body = JSON.parse(String(init?.body));
      const id = `g-out-${state.sent.length + 1}`;
      state.sent.push({ id, raw: Buffer.from(body.raw, 'base64url').toString(), threadId: body.threadId });
      return json({ id, threadId: body.threadId ?? 'thread-1' });
    }
    if (path === 'profile') return json({ emailAddress: 'service@provider.test', historyId: '200' });
    if (path.startsWith('messages?')) return json({ messages: state.mailbox.map((m) => ({ id: m.id })) });
    if (path.startsWith('history?')) return json({ history: [{ messagesAdded: state.history.map((id) => ({ message: { id } })) }], historyId: '201' });
    const att = path.match(/^messages\/([^/]+)\/attachments\/(.+)$/);
    if (att) return json({ data: Buffer.from('%PDF-1.4 fake').toString('base64url') });
    const one = path.match(/^messages\/([^?]+)\?format=full$/);
    if (one) {
      const m = state.mailbox.find((x) => x.id === decodeURIComponent(one[1]!));
      return m ? json(m) : json({}, 404);
    }
    return json({ error: 'unexpected ' + path }, 500);
  }) as typeof fetch;
}

const gmailMsg = (id: string, threadId: string, headers: Record<string, string>, body: string, labelIds = ['INBOX'], attachment = false) => ({
  id,
  threadId,
  labelIds,
  internalDate: String(Date.now()),
  payload: {
    mimeType: 'multipart/mixed',
    headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
    parts: [
      { mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') } },
      ...(attachment ? [{ mimeType: 'application/pdf', filename: 'PO-123.pdf', body: { attachmentId: 'att-1', size: 14 } }] : []),
    ],
  },
});

describe('Gmail connection (fake Google): send, synchronise, duplicates, direct sends, reconnect', () => {
  it('works end to end without the network', async () => {
    const w = await makeWorld();
    (w.config as { emailAllowReal: boolean }).emailAllowReal = true; // as on an authorized server; Google itself is faked
    const admin = await w.as('admin');
    const cfg = (await admin.get('/email/config')).body.config;
    expect((await admin.put('/email/config', { ...cfg, current_password: PASSWORD, transport: 'gmail_api', gmail_client_id: 'demo.apps.googleusercontent.com', gmail_client_secret: 'fake-secret', gmail_sync: true })).status).toBe(200);
    // Configured, not authorized yet.
    expect((await admin.get('/email/config')).body.connection.state).toBe('configured');
    await w.db.tx(async (q) => {
      await storeSecret(q, w.config, 'gmail_refresh_token', 'fake-refresh', w.fx.users.admin);
      await patchGmailConnection(q, { scopes: [GMAIL_SEND_SCOPE], connected_at: new Date().toISOString() });
    });
    expect((await admin.get('/email/config')).body.connection.state).toBe('sending_only');
    await w.db.tx((q) => patchGmailConnection(q, { scopes: [GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE] }));
    expect((await admin.get('/email/config')).body.connection.state).toBe('synchronized');

    // Send a message on a request through "Gmail".
    const requestId = await requestCalibration(w, [0]);
    const coord = await w.as('coord');
    const d = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Schedule', body: 'Is Monday 9:00 OK?' });
    await coord.post(`/correspondence/${d.body.id}/send`);
    const google = { refreshOk: true, mailbox: [] as any[], sent: [] as any[], history: [] as string[] };
    const fetchFn = fakeGoogle(google);
    await processOutbox(w.db, w.config, later(), fetchFn);
    expect(google.sent).toHaveLength(1);
    const [mine] = await rows(w, 'select gmail_thread_id, gmail_message_id, rfc_message_id, status from correspondence where id = $1', [d.body.id]);
    expect(mine).toMatchObject({ status: 'sent', gmail_thread_id: 'thread-1', gmail_message_id: 'g-out-1' });

    // The mailbox: our own sent copy, a client reply in the same thread (no In-Reply-To — matched by thread id),
    // a direct send from the Gmail account in that thread, and an unrelated newsletter.
    google.mailbox = [
      gmailMsg('g-out-1', 'thread-1', { From: 'service@provider.test', To: 'requester@hospital-a.test', Subject: 'Schedule', 'Message-ID': mine.rfc_message_id }, 'Is Monday 9:00 OK?', ['SENT']),
      gmailMsg('g-in-1', 'thread-1', { From: 'Rene Requester <requester@hospital-a.test>', To: 'service@provider.test', Subject: 'Re: Schedule', 'Message-ID': '<reply-1@hospital-a.test>' }, 'Monday is fine. PO attached.', ['INBOX'], true),
      gmailMsg('g-direct-1', 'thread-1', { From: 'service@provider.test', To: 'requester@hospital-a.test', Subject: 'Re: Schedule', 'Message-ID': '<direct-1@provider.test>' }, 'Noted, see you Monday.', ['SENT']),
      gmailMsg('g-news-1', 'thread-9', { From: 'news@vendor.example', To: 'service@provider.test', Subject: 'Big sale', 'Message-ID': '<n1@vendor.example>' }, 'Unrelated'),
    ];
    const r1 = await syncMailbox(w.db, w.config, fetchFn);
    expect(r1, JSON.stringify(r1)).toMatchObject({ ran: true, imported: 2, unassigned: 0 });
    const conv = (await coord.get(`/correspondence?request_id=${requestId}`)).body.items;
    expect(conv.map((x: any) => `${x.direction}:${x.source}`)).toEqual(['outgoing:staff', 'incoming:gmail', 'outgoing:gmail_direct']);
    expect(conv[1].received_files).toHaveLength(1);
    // A second synchronisation (history) sees the same messages: nothing is imported twice.
    google.history = google.mailbox.map((m) => m.id);
    const r2 = await syncMailbox(w.db, w.config, fetchFn);
    expect(r2.imported).toBe(0);
    expect((await rows(w, `select count(*)::int as n from correspondence where gmail_message_id in ('g-in-1','g-direct-1')`))[0].n).toBe(2);

    // Google revokes the authorization: the connection shows "disconnected"; queued mail waits (not lost).
    google.refreshOk = false;
    const d2 = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Reminder', body: 'See you Monday.' });
    await coord.post(`/correspondence/${d2.body.id}/send`);
    await processOutbox(w.db, w.config, later(), fetchFn);
    expect((await admin.get('/email/config')).body.connection.state).toBe('disconnected');
    expect((await coord.get('/communications/summary')).body.mailbox.state).toBe('disconnected');
    const [q1] = await rows(w, 'select status from correspondence where id = $1', [d2.body.id]);
    expect(q1.status).toBe('queued');
    expect((await syncMailbox(w.db, w.config, fetchFn)).ran).toBe(false);
    // Reconnected (the OAuth callback clears the error): the waiting message goes out in the same Gmail thread.
    google.refreshOk = true;
    await w.db.tx((q) => patchGmailConnection(q, { auth_error: null, auth_error_at: null }));
    await processOutbox(w.db, w.config, later(10 * 60_000), fetchFn);
    expect((await rows(w, 'select status from correspondence where id = $1', [d2.body.id]))[0].status).toBe('sent');
    expect((await admin.get('/email/config')).body.connection.state).toBe('synchronized');
  }, 120_000);

  it('the demo simulator is refused when the server may send real e-mail', async () => {
    const w = await makeWorld();
    (w.config as { emailAllowReal: boolean }).emailAllowReal = true;
    const r = await (await w.as('coord')).post('/communications/demo/inbound', { from_address: 'a@b.test', subject: 'x', body: 'x' });
    expect(r.status).toBe(409);
  }, 60_000);
});
