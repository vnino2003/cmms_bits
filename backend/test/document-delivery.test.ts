import { describe, expect, it } from 'vitest';
import { processOutbox } from '../src/core/mail';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/30: an issued report/certificate must reach the client (dispatch/hand-over) before normal closure — by the
 * company e-mail (sent; queued/failed never count) or by a recorded delivery (printed copy, external e-mail, courier,
 * other). Per exact revision; never the client's confirmed receipt; audited; correctable only by voiding with a reason.
 */
const checks = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
const detail = async (w: World, id: string) => (await (await w.as('coord')).get(`/jobs/${id}`)).body;
const flush = (w: World) => processOutbox(w.db, w.config, new Date(Date.now() + 1000), async () => { throw new Error('no network in tests'); });
const iso = (w: World, minutesAgo = 0) => new Date(w.clock.now.getTime() - minutesAgo * 60_000).toISOString();

/** On-site job up to an issued certificate, signed sheet accepted (the helper uploads the sheet before submit). */
async function issuedJob(w: World, pump = 0) {
  const requestId = await requestCalibration(w, [pump]);
  const { jobIds } = await authorizeByQuotation(w, requestId);
  const job = jobIds[0]!;
  const coord = await w.as('coord');
  const tech = await w.as('tech1');
  await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
  await tech.post(`/jobs/${job}/start`);
  expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
  const d0 = await detail(w, job);
  const sheet = d0.completion.find((f: any) => f.kind === 'service_sheet');
  const ev = sheet.evidence.find((e: any) => e.status === 'submitted');
  expect((await (await w.as('ops')).post(`/completion/forms/${sheet.id}/evidence/${ev.id}/review`, { decision: 'accept', checks })).status).toBe(200);
  expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
  expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
  const d = await detail(w, job);
  const doc = d.documents.find((x: any) => x.status === 'issued');
  return { requestId, job, doc };
}

describe('document delivery (docs/30)', { timeout: 120_000 }, () => {
  it('a recorded hand-over satisfies dispatch without a duplicate e-mail; it is not receipt; audited', async () => {
    const w = await makeWorld();
    const { job, doc } = await issuedJob(w);
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    let d = await detail(w, job);
    expect(d.document_delivery[doc.id].state).toBe('none');
    expect(d.closure_gaps.join(' ')).toMatch(/record how it was delivered/);
    // Visible to the coordinator: overview queue, filtered document list, the queue endpoint.
    const ws = (await coord.get('/workspace')).body.queues.find((q: any) => q.key === 'documents_to_deliver');
    expect(ws).toMatchObject({ title: 'Reports to send / hand over', total: 1 });
    expect(ws.items[0].title).toContain(`${doc.number} Rev 0`);
    expect((await coord.get('/documents?delivery=pending')).body.items.map((x: any) => x.id)).toEqual([doc.id]);
    expect((await coord.get('/deliveries/queue')).body.items).toHaveLength(1);
    expect((await (await w.as('tech1')).get('/workspace')).body.queues.some((q: any) => q.key === 'documents_to_deliver')).toBe(false);
    // Only the office records it.
    const body = { document_id: doc.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', recipient_contact_id: w.fx.users.aReceiver, recipient_detail: 'Biomedical engineering office', delivered_at: iso(w), note: 'Printed copy handed over at the end of the visit' };
    expect((await (await w.as('tech1')).post('/deliveries', body)).status).toBe(403);
    expect((await (await w.as('reviewer')).post('/deliveries', body)).status).toBe(403);
    const r = await coord.post('/deliveries', body);
    expect(r.status).toBe(201);
    // A retry answers with the same record.
    const again = await coord.post('/deliveries', body);
    expect(again.body).toMatchObject({ id: r.body.id, existing: true });
    d = await detail(w, job);
    expect(d.document_delivery[doc.id]).toMatchObject({ state: 'recorded', via: 'hand_delivered' });
    expect(d.closure_gaps).toEqual([]);
    expect(d.progress.find((s: any) => s.key === 'receipt')).toMatchObject({ state: 'done', label: 'Report sent / handed over' });
    expect(d.receipts.find((x: any) => x.set_kind === 'documents').status).toBe('pending'); // not received, not fabricated
    expect((await coord.get('/deliveries/queue')).body.items).toHaveLength(0);
    const audits = await w.db.tx((q) => q.query<{ action: string }>(`select action from audit_logs where action = 'document.delivery_recorded'`));
    expect(audits).toHaveLength(1);
    expect((await ops.post(`/jobs/${job}/close`)).status).toBe(200);
  });

  it('validation: channel details, time, other client contacts and files are refused', async () => {
    const w = await makeWorld();
    const { doc } = await issuedJob(w);
    const coord = await w.as('coord');
    const base = { document_id: doc.id, recipient_name: 'Remy Receiver', delivered_at: iso(w) };
    expect((await coord.post('/deliveries', { ...base, channel: 'external_email', recipient_detail: 'not-an-address' })).status).toBe(422);
    expect((await coord.post('/deliveries', { ...base, channel: 'courier', reference: '' })).status).toBe(422);
    expect((await coord.post('/deliveries', { ...base, channel: 'other', note: 'x' })).status).toBe(422);
    expect((await coord.post('/deliveries', { ...base, channel: 'hand_delivered', delivered_at: new Date(w.clock.now.getTime() + 3600_000).toISOString() })).status).toBe(422);
    expect((await coord.post('/deliveries', { ...base, channel: 'hand_delivered', delivered_at: '2026-01-01T00:00:00Z' })).status).toBe(422);
    // A contact of another client.
    expect((await coord.post('/deliveries', { ...base, channel: 'hand_delivered', recipient_contact_id: w.fx.users.bReceiver })).status).toBe(422);
    // A file of another client cannot be the evidence.
    const otherReq = await coord.post('/requests', { client_org_id: w.fx.orgB, channel: 'phone', channel_evidence: 'Call', requester_name: 'Ben Requester', requested_by_user_id: w.fx.users.bRequester, site_id: w.fx.siteBMain, description: 'PM', lines: [{ equipment_id: w.fx.pumpsB[0], service_type: 'pm', service_location: 'on_site' }] });
    const foreign = await coord.upload('request', otherReq.body.id, PDF_BYTES, 'other.pdf', 'supporting');
    expect(foreign.status).toBe(201);
    expect((await coord.post('/deliveries', { ...base, channel: 'hand_delivered', evidence_file_id: foreign.body.id })).status).toBe(422);
    // Courier: dispatched with a tracking number — still not confirmed receipt.
    const c = await coord.post('/deliveries', { ...base, channel: 'courier', reference: 'LBC waybill 1234-5678', recipient_detail: 'Biomed office, Main Campus' });
    expect(c.status).toBe(201);
    const info = (await coord.get(`/deliveries/document/${doc.id}`)).body;
    expect(info.delivery.label).toMatch(/Courier \(dispatched\)/);
    expect(info.contacts.every((x: any) => x.id !== w.fx.users.bReceiver)).toBe(true);
  });

  it('e-mail: queued and failed never count; a recorded delivery after a failure satisfies it; voiding reopens it', async () => {
    const w = await makeWorld();
    const { requestId, job, doc } = await issuedJob(w);
    const coord = await w.as('coord');
    const m = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate', body: 'Attached.', document_ids: [doc.id] });
    expect((await coord.post(`/correspondence/${m.body.id}/send`)).status).toBe(200);
    expect((await detail(w, job)).document_delivery[doc.id].state).toBe('queued');
    expect((await detail(w, job)).closure_gaps.join(' ')).toMatch(/outbox but not sent/);
    await w.db.tx((q) => q.query(`update correspondence set status = 'failed' where id = $1`, [m.body.id]));
    let d = await detail(w, job);
    expect(d.document_delivery[doc.id].state).toBe('failed');
    expect((await coord.get('/workspace')).body.queues.find((q: any) => q.key === 'documents_to_deliver').tone).toBe('bad');
    // The coordinator e-mails it from their own mailbox outside the system and records that (no duplicate company e-mail).
    const r = await coord.post('/deliveries', { document_id: doc.id, channel: 'external_email', recipient_name: 'Rene Requester', recipient_detail: 'requester@hospital-a.test', delivered_at: iso(w), reference: 'Sent from the coordinator mailbox' });
    expect(r.status).toBe(201);
    d = await detail(w, job);
    expect(d.closure_gaps).toEqual([]);
    expect(d.delivery_history.map((h: any) => `${h.channel}:${h.status}`)).toEqual(expect.arrayContaining(['company_email:failed', 'external_email:recorded']));
    // Recorded by mistake → voided with a reason: the obligation opens again; the history keeps it.
    expect((await (await w.as('tech1')).post(`/deliveries/${r.body.id}/void`, { reason: 'wrong' })).status).toBe(403);
    expect((await coord.post(`/deliveries/${r.body.id}/void`, { reason: 'Wrong document attached to that e-mail' })).status).toBe(200);
    d = await detail(w, job);
    expect(d.closure_gaps.join(' ')).toMatch(/e-mail failed/);
    expect(d.delivery_history.find((h: any) => h.id === r.body.id)).toMatchObject({ status: 'voided', void_reason: 'Wrong document attached to that e-mail' });
    // System e-mail, when it is actually sent, is recognized automatically.
    const m2 = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate (again)', body: 'Attached.', document_ids: [doc.id] });
    await coord.post(`/correspondence/${m2.body.id}/send`);
    await flush(w);
    expect((await detail(w, job)).document_delivery[doc.id].state).toBe('sent');
    expect((await detail(w, job)).closure_gaps).toEqual([]);
  });

  it('amendment: the earlier revision’s delivery does not cover the new revision; history is kept; one queue entry', async () => {
    const w = await makeWorld();
    const { job, doc } = await issuedJob(w);
    const coord = await w.as('coord');
    expect((await coord.post('/deliveries', { document_id: doc.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', delivered_at: iso(w) })).status).toBe(201);
    expect((await detail(w, job)).closure_gaps).toEqual([]);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, { amendment_reason: 'Corrected client address' })).status).toBe(201);
    const d = await detail(w, job);
    const rev1 = d.documents.find((x: any) => x.status === 'issued');
    expect(rev1.revision).toBe(1);
    expect(d.document_delivery[rev1.id].state).toBe('none');
    expect(d.closure_gaps.join(' ')).toMatch(/Rev 1/);
    // The superseded revision cannot take a new delivery record; its own history stays.
    expect((await coord.post('/deliveries', { document_id: doc.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', delivered_at: iso(w) })).status).toBe(409);
    expect(d.delivery_history.filter((h: any) => h.document_id === doc.id)).toHaveLength(1);
    const queue = (await coord.get('/deliveries/queue')).body.items;
    expect(queue.map((x: any) => `${x.number} Rev ${x.revision}`)).toEqual([`${rev1.number} Rev 1`]);
    expect((await coord.post('/deliveries', { document_id: rev1.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', delivered_at: iso(w) })).status).toBe(201);
    expect((await detail(w, job)).closure_gaps).toEqual([]);
  });

  it('connected cases are not in the delivery queue (the hospital system delivers and confirms)', async () => {
    const w = await makeWorld();
    const { requestId, doc } = await issuedJob(w);
    await w.db.tx((q) => q.query(`update service_requests set channel = 'hospital_integration' where id = $1`, [requestId]));
    const items = (await (await w.as('coord')).get('/deliveries/queue')).body.items;
    expect(items.some((x: any) => x.id === doc.id)).toBe(false);
  });
});
