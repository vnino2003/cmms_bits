import { describe, expect, it } from 'vitest';
import { processOutbox } from '../src/core/mail';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/28 §2a–§5 (default standalone on-site flow): the technician uploads the client-signed Service Sheet, THEN
 * submits; review, release, sending and the manager's completion check follow. No generic completion form and no
 * client receipt are required. Workshop jobs are not gated; their return is acknowledged by the hand-over.
 */
const today = (w: World) => new Date(w.clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const checks = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
const detail = async (w: World, id: string) => (await (await w.as('coord')).get(`/jobs/${id}`)).body;
const step = (d: any, key: string) => d.progress.find((s: any) => s.key === key);

async function onsiteJob(w: World) {
  const requestId = await requestCalibration(w, [0]);
  const { jobIds } = await authorizeByQuotation(w, requestId);
  const job = jobIds[0]!;
  expect((await (await w.as('coord')).post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
  return { requestId, job };
}
async function upload(w: World, who: 'tech1' | 'coord', formId: string, extra: Record<string, unknown> = {}, tag = '') {
  const c = await w.as(who);
  const scan = await c.upload('completion_form', formId, Buffer.concat([PDF_BYTES, Buffer.from(`% ${who} ${tag}`)]), 'signed-sheet.pdf', 'signed_completion');
  return c.post(`/completion/forms/${formId}/evidence`, { file_id: scan.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer', signed_date: today(w), ...extra });
}
const flush = (w: World) => processOutbox(w.db, w.config, new Date(Date.now() + 1000), async () => { throw new Error('no network in tests'); });

describe('default standalone on-site flow (docs/28)', { timeout: 120_000 }, () => {
  it('submit is blocked until the signed sheet is uploaded; draft saves; generic files and returned scans do not count', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const { job } = await onsiteJob(w);
    const tech = await w.as('tech1');
    const ops = await w.as('ops');
    expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
    // Draft saving is never gated.
    expect((await tech.put(`/jobs/${job}/draft`, { findings: 'half way' })).status).toBe(200);
    let r = await tech.post(`/jobs/${job}/submit`, calibrationResult(w));
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/Service Sheet/);
    // A generic job attachment is not signed evidence.
    expect((await tech.upload('job', job, PDF_BYTES, 'photo.pdf', 'photo')).status).toBe(201);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(422);
    // A printed (prepared) sheet alone does not count either.
    const sheet = await tech.post('/completion/service-sheets', { job_ids: [job] });
    expect(sheet.status).toBe(201);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(422);
    // Upload, returned by the manager → still blocked; corrected upload → submit works (acceptance is not required first).
    const ev1 = await upload(w, 'tech1', sheet.body.id, {}, 'a');
    expect(ev1.status).toBe(201);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev1.body.id}/review`, { decision: 'return', note: 'Date missing' })).status).toBe(200);
    r = await tech.post(`/jobs/${job}/submit`, calibrationResult(w));
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/returned for correction/);
    expect((await upload(w, 'tech1', sheet.body.id, {}, 'b')).status).toBe(201);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    // The technician's part is done; the evidence review is still open, on its own.
    const d = await detail(w, job);
    expect(d.completion_state.lifecycle).toMatchObject({ key: 'submitted', technician_done: true });
    expect(step(d, 'work').state).toBe('done');
    expect(step(d, 'signed')).toMatchObject({ state: 'current', parallel: true });
    expect(step(d, 'review').state).toBe('current');
    expect(d.progress.map((s: any) => s.label)).not.toContain('Documents received');
    expect(d.progress.map((s: any) => s.label)).not.toContain('Completion form signed');
  });

  it('signature exception: asked with a reason, decided by another person; lets submit, never counts as signed', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const { job } = await onsiteJob(w);
    const tech = await w.as('tech1');
    const ops = await w.as('ops');
    const coord = await w.as('coord');
    expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
    expect((await tech.post(`/completion/jobs/${job}/signature-exception`, { reason_kind: 'signer_unavailable', reason: 'short' })).status).toBe(422);
    expect((await (await w.as('tech2')).post(`/completion/jobs/${job}/signature-exception`, { reason_kind: 'signer_unavailable', reason: 'Nobody from biomed was on duty during the whole visit' })).status).toBe(403);
    const x = await tech.post(`/completion/jobs/${job}/signature-exception`, { reason_kind: 'signer_unavailable', reason: 'Biomedical office closed; ward nurse not designated to sign', contact_name: 'Ward 3 nurse' });
    expect(x.status).toBe(201);
    // Still blocked while it waits; the manager sees it as their action.
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(422);
    expect((await ops.get('/completion/workspace')).body.items.find((i: any) => i.id === job).my_action).toBe('Decide on the signature exception');
    expect((await coord.post(`/completion/signature-exceptions/${x.body.id}/decide`, { decision: 'approve', note: 'ok' })).status).toBe(403);
    expect((await ops.post(`/completion/signature-exceptions/${x.body.id}/decide`, { decision: 'approve', note: 'Second visit not possible this week; obtain the signature by e-mail' })).status).toBe(200);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    // Not signed evidence: normal closure stays blocked; the exception closure path stays available and honest.
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    const d = await detail(w, job);
    expect(d.closure_gaps.join(' ')).toMatch(/No client signature \(exception approved/);
    expect(step(d, 'signed').note).toMatch(/exception approved/);
    expect((await ops.post(`/jobs/${job}/close`)).status).toBe(422);
    const audit = await w.db.tx((q) => q.query<{ action: string }>(`select action from audit_logs where action like 'completion.signature_exception%' order by at`));
    expect(audit.map((a) => a.action)).toEqual(['completion.signature_exception_requested', 'completion.signature_exception_approved']);
  });

  it('send is enough: queued is not sent, failed is shown, no receipt reminder; generic completion form refused', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const { requestId, job } = await onsiteJob(w);
    const tech = await w.as('tech1');
    const ops = await w.as('ops');
    const coord = await w.as('coord');
    const sheet = await coord.post('/completion/service-sheets', { job_ids: [job] });
    expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
    const ev = await upload(w, 'coord', sheet.body.id, { received_via: 'email' });
    expect(ev.status).toBe(201);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev.body.id}/review`, { decision: 'accept', checks })).status).toBe(200);
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    // No second client form for this job.
    const cf = await coord.post('/completion/forms', { job_ids: [job] });
    expect(cf.status).toBe(409);
    expect(cf.body.error.code).toBe('completion_form_retired');
    let d = await detail(w, job);
    expect(step(d, 'receipt')).toMatchObject({ state: 'current', note: 'To send or hand over' });
    // First message fails for good: shown as failed, never as sent.
    const docs = d.documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id);
    const m1 = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate', body: 'Attached.', document_ids: docs });
    expect((await coord.post(`/correspondence/${m1.body.id}/send`)).status).toBe(200);
    expect((await detail(w, job)).closure_gaps.join(' ')).toContain('in the outbox but not sent yet');
    await w.db.tx((q) => q.query(`update correspondence set status = 'failed' where id = $1`, [m1.body.id]));
    d = await detail(w, job);
    expect(d.closure_gaps.join(' ')).toMatch(/the e-mail failed/);
    expect(step(d, 'receipt')).toMatchObject({ state: 'blocked', note: 'E-mail failed · send again or record delivery' });
    // Resent and delivered: nothing else is needed — no receipt reply, no extra signature.
    const m2 = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate (resent)', body: 'Attached.', document_ids: docs });
    expect((await coord.post(`/correspondence/${m2.body.id}/send`)).status).toBe(200);
    await flush(w);
    d = await detail(w, job);
    expect(d.closure_gaps).toEqual([]);
    expect(step(d, 'receipt').state).toBe('done');
    expect(step(d, 'closed').state).toBe('current');
    expect(d.receipts.find((r: any) => r.set_kind === 'documents').status).toBe('pending'); // never fabricated
    // The pending document set is not chased on this path.
    const { housekeeping } = await import('../src/modules/receipts');
    const res = await housekeeping(w.db, new Date(Date.now() + 30 * 86400000));
    expect(res.receipt_reminders).toBe(0);
    expect((await ops.post(`/jobs/${job}/close`)).status).toBe(200);
    d = await detail(w, job);
    expect(step(d, 'closed').state).toBe('done');
  });

  it('workshop: no sheet gate; the return is acknowledged by the hand-over, not by a document receipt', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const coord = await w.as('coord');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, channel: 'email', channel_evidence: 'E-mail', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester,
      description: 'Bench calibration', lines: [{ equipment_id: w.fx.pumpsA[3], service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const job = jobIds[0]!;
    const custody = await w.as('custody');
    const tech = await w.as('tech1');
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await custody.post(`/jobs/${job}/custody`, { kind: 'received_from_client', at: '2026-12-07T01:00:00Z', accessories: 'Power cord', condition: 'Scratched', counterparty_name: 'Remy Receiver' });
    expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200); // no sheet needed
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    const docs = (await detail(w, job)).documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id);
    const m = await coord.post('/correspondence', { request_id: r.body.id, to: ['requester@hospital-a.test'], subject: 'Certificate', body: 'Attached.', document_ids: docs });
    await coord.post(`/correspondence/${m.body.id}/send`);
    await flush(w);
    await custody.post(`/jobs/${job}/custody`, { kind: 'returned_to_client', at: '2026-12-07T01:50:00Z', accessories: 'Power cord', condition: 'As received', counterparty_name: 'Remy Receiver' });
    let d = await detail(w, job);
    expect(d.closure_gaps.join(' ')).toMatch(/Signed return form/);
    expect(d.closure_gaps.join(' ')).not.toMatch(/service sheet/i);
    expect(step(d, 'unit')).toMatchObject({ state: 'current' });
    // The signed return slip, reviewed by another person, acknowledges the unit only.
    const unitSet = d.receipts.find((x: any) => x.set_kind === 'unit_return');
    const up = await custody.upload('receipt', unitSet.id, PDF_BYTES, 'slip.pdf', 'signed_receipt');
    const sub = await custody.post(`/receipts/${unitSet.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: today(w) });
    expect((await (await w.as('ops')).post(`/receipts/${unitSet.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept', note: 'Full page' })).status).toBe(200);
    d = await detail(w, job);
    expect(d.closure_gaps).toEqual([]);
    expect(d.receipts.find((x: any) => x.set_kind === 'documents').status).toBe('pending');
    expect(step(d, 'unit').state).toBe('done');
  });

  it('docs/34: an earlier OPEN completion form is not required; an ACCEPTED one acknowledges the work (history)', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const { job } = await onsiteJob(w);
    await w.db.tx(async (q) => {
      const [f] = await q.query<{ id: string }>(
        `insert into completion_forms (number, client_org_id, site_id, request_id, template_revision, content, content_hash, generated_by, generated_at) select 'CF-2026-99998', j.client_org_id, j.site_id, j.request_id, 'CF-TPL rev 1', '{"jobs":[]}', 'x', $2, now() from service_jobs j where j.id = $1 returning id`,
        [job, w.fx.users.coord],
      );
      await q.query('insert into completion_form_jobs (form_id, job_id) values ($1,$2)', [f!.id, job]);
    });
    const tech = await w.as('tech1');
    expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
    // Open earlier form: ignored. The normal Service Sheet rule applies (gated until the signed sheet is uploaded).
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(422);
    let d = await detail(w, job);
    expect(d.completion_state.path).toBe('service_sheet');
    expect(step(d, 'signed').label).toBe('Signed Service Sheet');
    // Accepted earlier form: the work is already acknowledged; not gated again, nothing more asked for it.
    await w.db.tx((q) => q.query(`update completion_forms set status = 'accepted', accepted_at = now() where number = 'CF-2026-99998'`));
    expect((await tech.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    d = await detail(w, job);
    expect(step(d, 'signed')).toMatchObject({ label: 'Signed Service Sheet', state: 'done' });
    expect(d.closure_gaps.join(' ')).not.toMatch(/service sheet|completion form/i);
  });
});
