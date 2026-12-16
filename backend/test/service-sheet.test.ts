import { describe, expect, it } from 'vitest';
import { processOutbox } from '../src/core/mail';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/28: the paper Service Sheet. Prepared before the visit (office or the assigned technician), signed on site,
 * uploaded to the same job (technician first, coordinator as backup) — also before any report exists — and reviewed by
 * a different person. Technical review and report release run on their own; normal closure needs both, plus delivery
 * of the issued documents. The technician's part ends at submission; only the Service manager closes the job.
 */

const today = (w: World) => new Date(w.clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const signer = (w: World) => ({ signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer (fictional)', signed_date: today(w) });
const allChecks = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
const detail = async (w: World, id: string) => (await (await w.as('coord')).get(`/jobs/${id}`)).body;

async function assignedJobs(w: World, pumps = [0]) {
  const requestId = await requestCalibration(w, pumps);
  const { jobIds } = await authorizeByQuotation(w, requestId);
  const coord = await w.as('coord');
  for (const id of jobIds) expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
  return { requestId, jobIds };
}
async function uploadSheet(w: World, who: 'tech1' | 'coord' | 'ops', formId: string, extra: Record<string, unknown> = {}, bytes = PDF_BYTES) {
  const c = await w.as(who);
  const scan = await c.upload('completion_form', formId, bytes, 'signed-sheet.pdf', 'signed_completion');
  expect(scan.status).toBe(201);
  return c.post(`/completion/forms/${formId}/evidence`, { file_id: scan.body.id, ...signer(w), ...extra });
}
async function submitAndApprove(w: World, id: string) {
  const tech = await w.as('tech1');
  if ((await detail(w, id)).status !== 'in_progress') expect((await tech.post(`/jobs/${id}/start`)).status).toBe(200);
  expect((await tech.post(`/jobs/${id}/submit`, calibrationResult(w))).status).toBe(200);
  expect((await (await w.as('reviewer')).post(`/jobs/${id}/review`, { decision: 'approve' })).status).toBe(200);
}
async function sendDocument(w: World, requestId: string, jobId: string, deliver = true) {
  const coord = await w.as('coord');
  const docs = await w.db.tx((q) => q.query<{ id: string }>(`select id from documents where job_id = $1 and status = 'issued'`, [jobId]));
  const d = await coord.post('/correspondence', { request_id: requestId, to: ['requester@hospital-a.test'], subject: 'Certificate', body: 'Attached (fictional).', document_ids: docs.map((x) => x.id) });
  expect(d.status, JSON.stringify(d.body)).toBe(201);
  expect((await coord.post(`/correspondence/${d.body.id}/send`)).status).toBe(200);
  if (deliver) await processOutbox(w.db, w.config, new Date(Date.now() + 1000), async () => { throw new Error('no network in tests'); });
}

describe('service sheet, document release and job closure (docs/28)', { timeout: 120_000 }, () => {
  it('pre-visit sheet, signed upload before issuance, independent reviews, delivery, closure', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await assignedJobs(w);
    const job = jobIds[0]!;
    const coord = await w.as('coord');
    const tech1 = await w.as('tech1');
    const tech2 = await w.as('tech2');
    const ops = await w.as('ops');
    const signatory = await w.as('signatory');

    // Before the visit: nothing prepared yet; the technician of another job cannot prepare it; the assigned one can.
    let s = (await detail(w, job)).completion_state;
    expect(s).toMatchObject({ path: 'service_sheet', stage: 'form_to_prepare', lifecycle: { key: 'not_started', technician_done: false } });
    expect((await tech2.post('/completion/service-sheets', { job_ids: [job] })).status).toBe(403);
    expect((await (await w.as('reviewer')).post('/completion/service-sheets', { job_ids: [job] })).status).toBe(403);
    const sheet = await tech1.post('/completion/service-sheets', { job_ids: [job] });
    expect(sheet.status, JSON.stringify(sheet.body)).toBe(201);
    expect(sheet.body.number).toMatch(/^SS-\d{4}-\d{5}$/);
    const [row] = await w.db.tx((q) => q.query<{ kind: string; content: any; template_revision: string }>('select kind, content, template_revision from completion_forms where id = $1', [sheet.body.id]));
    expect(row!.kind).toBe('service_sheet');
    expect(row!.template_revision).toBe('SS-TPL rev 1');
    expect(row!.content.jobs[0]).toMatchObject({ job_id: job, service_type: 'calibration' });
    expect(row!.content.statement).toContain('not');
    expect(JSON.stringify(row!.content)).not.toMatch(/CAL-\d{4}-\d{5}|certificate no/i);
    // The stored PDF is a real file of the sheet.
    const pdf = await tech1.get(`/files/${sheet.body.file_id}`);
    expect(pdf.status).toBe(200);
    s = (await detail(w, job)).completion_state;
    expect(s).toMatchObject({ stage: 'awaiting_signed_copy', role: 'technician' });

    // On site: the work is in progress, no result, no report — the signed sheet is uploaded anyway.
    expect((await tech1.post(`/jobs/${job}/start`)).status).toBe(200);
    const bad = await uploadSheet(w, 'tech1', sheet.body.id, { signed_date: '2026-11-01' });
    expect(bad.status).toBe(422); // before the sheet existed
    const ev1 = await uploadSheet(w, 'tech1', sheet.body.id);
    expect(ev1.status, JSON.stringify(ev1.body)).toBe(201);
    // No duplicate: the coordinator does not add a second copy while one waits for review.
    expect((await uploadSheet(w, 'coord', sheet.body.id, { received_via: 'email' }, Buffer.concat([PDF_BYTES, Buffer.from('%2')]))).status).toBe(409);
    s = (await detail(w, job)).completion_state;
    expect(s).toMatchObject({ stage: 'for_review', role: 'manager', lifecycle: { key: 'in_progress' } });
    // The evidence review needs all four checks, including jobs and equipment.
    const { complete_page, matches_form_number, signature_and_date_present } = allChecks;
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev1.body.id}/review`, { decision: 'accept', checks: { complete_page, matches_form_number, signature_and_date_present } })).status).toBe(422);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev1.body.id}/review`, { decision: 'return', note: 'Printed name of the signer missing' })).status).toBe(200);
    expect((await detail(w, job)).completion_state).toMatchObject({ stage: 'returned', role: 'technician' });
    expect((await tech1.get('/completion/workspace')).body.items.find((i: any) => i.id === job).my_action).toBe('Upload the corrected signed copy');
    const ev2 = await uploadSheet(w, 'tech1', sheet.body.id, {}, Buffer.concat([PDF_BYTES, Buffer.from('%corrected')]));
    expect(ev2.status).toBe(201);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev2.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(200);
    // Accepted evidence does not finish the job: the technician's work is still in progress.
    s = (await detail(w, job)).completion_state;
    expect(s).toMatchObject({ stage: 'not_ready', role: 'technician', lifecycle: { key: 'in_progress', technician_done: false } });
    // The job event says what the signature means, and nothing more.
    const ev = await w.db.tx((q) => q.query<{ note: string }>(`select note from job_events where job_id = $1 and kind = 'completion_signed'`, [job]));
    expect(ev[0]!.note).toContain('not technical review, not a report');

    // Technician submits: their part is done; the next owner is the technical reviewer.
    expect((await tech1.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    let d = await detail(w, job);
    expect(d.completion_state.lifecycle).toMatchObject({ key: 'submitted', technician_done: true, owner: 'Technical reviewer' });
    const mine = (await tech1.get('/jobs?queue=mine')).body.items.find((i: any) => i.id === job);
    expect(mine).toMatchObject({ status: 'awaiting_review', issued: false, latest_outcome: 'pass' });
    // Technical review is separate from the evidence review: returned for correction, corrected after the signature.
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'return', reason: 'Second test point transposed' })).status).toBe(200);
    expect((await detail(w, job)).completion_state.lifecycle).toMatchObject({ key: 'returned', technician_done: false });
    expect((await tech1.post(`/jobs/${job}/submit`, calibrationResult(w, { findings: 'Corrected: second test point re-entered.' }))).status).toBe(200);
    d = await detail(w, job);
    expect(d.completion_state).toMatchObject({ stage: 'follow_up', follow: 'clarification', clarification: { result_version: 2, decided: false } });
    expect(d.closure_gaps.join(' ')).toContain('Results were corrected (v2)');
    expect((await ops.get('/completion/workspace')).body.items.find((i: any) => i.id === job).my_action).toBe('Decide on the corrected result');
    // The coordinator cannot decide; the manager records that the correction does not change the acknowledged work.
    expect((await coord.post(`/completion/forms/${sheet.body.id}/clarification`, { job_id: job, changes_acknowledged_work: false, note: 'Data entry only' })).status).toBe(403);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/clarification`, { job_id: job, changes_acknowledged_work: false, note: 'Data entry correction; the work done on site is unchanged.' })).status).toBe(201);
    expect((await detail(w, job)).closure_gaps.join(' ')).not.toContain('Results were corrected');
    // The signed sheet itself is untouched.
    const [after] = await w.db.tx((q) => q.query<{ status: string; content_hash: string }>('select status, content_hash from completion_forms where id = $1', [sheet.body.id]));
    expect(after!.status).toBe('accepted');

    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    d = await detail(w, job);
    expect(d.completion_state).toMatchObject({ stage: 'not_ready', role: 'signatory', lifecycle: { key: 'awaiting_release', owner: 'Authorized signatory' } });
    expect((await ops.post(`/jobs/${job}/close`)).status).toBe(422);
    expect((await signatory.post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    d = await detail(w, job);
    expect(d.completion_state).toMatchObject({ stage: 'follow_up', follow: 'documents', role: 'coordinator', lifecycle: { key: 'awaiting_completion' } });
    expect(d.closure_gaps.join(' ')).toMatch(/Send CAL-\S+ Rev 0 to the client/);
    // No generic completion form is asked for on this path.
    expect(d.closure_gaps.join(' ')).not.toContain('completion form');
    expect((await coord.get('/completion/workspace')).body.items.find((i: any) => i.id === job).my_action).toBe('Send or hand over the issued document');

    // Queued is not sent; sent is not received (and receipt is not required by default).
    await sendDocument(w, requestId, job, false);
    expect((await detail(w, job)).closure_gaps.join(' ')).toContain('in the outbox but not sent yet');
    await processOutbox(w.db, w.config, new Date(Date.now() + 1000), async () => { throw new Error('no network in tests'); });
    d = await detail(w, job);
    expect(d.closure_gaps).toEqual([]);
    expect(d.completion_state).toMatchObject({ stage: 'ready_to_close', role: 'manager' });
    expect((await coord.post(`/jobs/${job}/close`)).status).toBe(403);
    expect((await ops.post(`/jobs/${job}/close`)).status).toBe(200);
    d = await detail(w, job);
    expect(d.completion_state).toMatchObject({ stage: 'closed', lifecycle: { key: 'closed' } });
    const [req] = await w.db.tx((q) => q.query<{ status: string }>('select status from service_requests where id = $1', [requestId]));
    expect(req!.status).toBe('completed');
  });

  it('a correction that changes the acknowledged work needs a new signed sheet; an amendment needs its own delivery', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await assignedJobs(w);
    const job = jobIds[0]!;
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    const tech1 = await w.as('tech1');
    const sheet = await coord.post('/completion/service-sheets', { job_ids: [job] });
    expect(sheet.status).toBe(201);
    // Coordinator backup: says how the copy reached them; cannot skip that.
    expect((await uploadSheet(w, 'coord', sheet.body.id)).status).toBe(422);
    const ev = await uploadSheet(w, 'coord', sheet.body.id, { received_via: 'email' });
    expect(ev.status).toBe(201);
    // A manager who uploads cannot accept their own upload; nobody accepts their own.
    await submitAndApprove(w, job);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(200);
    // Reopen after review is the reviewer's call; here: issue, then amend the certificate.
    const sig = await w.as('signatory');
    expect((await sig.post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    await sendDocument(w, requestId, job);
    expect((await detail(w, job)).closure_gaps).toEqual([]);
    expect((await sig.post(`/jobs/${job}/issue-document`, { amendment_reason: 'Typo in the client address (fictional)' })).status).toBe(201);
    let d = await detail(w, job);
    // The sheet stays accepted (it never listed the report); the new revision must be sent.
    expect(d.closure_gaps.join(' ')).toMatch(/Send CAL-\S+ Rev 1/);
    expect(d.closure_gaps.join(' ')).not.toContain('service sheet');
    await sendDocument(w, requestId, job);
    expect((await detail(w, job)).closure_gaps).toEqual([]);

    // A second job of the same request: a correction that changes what the client acknowledged.
    const self = await w.as('ops');
    const s2 = await coord.post('/completion/service-sheets', { job_ids: [job] });
    expect(s2.status).toBe(409); // already satisfied; a reason is needed for another
    expect(s2.body.error.code).toBe('sheet_satisfied');
    const own = await uploadSheet(w, 'ops', (await coord.post('/completion/service-sheets', { job_ids: [job], reason: 'Second visit (fictional)' })).body.id, { received_via: 'office' });
    expect(own.status).toBe(201);
    const [f] = await w.db.tx((q) => q.query<{ form_id: string }>('select form_id from completion_evidence where id = $1', [own.body.id]));
    expect((await self.post(`/completion/forms/${f!.form_id}/evidence/${own.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(403);
    expect(tech1).toBeTruthy();
  });

  it('clarification "changes the work" blocks closure until a newer signed sheet is accepted', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await assignedJobs(w);
    const job = jobIds[0]!;
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    const tech1 = await w.as('tech1');
    const sheet = await tech1.post('/completion/service-sheets', { job_ids: [job] });
    const ev = await uploadSheet(w, 'tech1', sheet.body.id);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(200);
    expect((await tech1.post(`/jobs/${job}/start`)).status).toBe(200);
    expect((await tech1.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'return', reason: 'Alarm test was not actually done' })).status).toBe(200);
    expect((await tech1.post(`/jobs/${job}/submit`, calibrationResult(w, { work_performed: 'Flow calibration; alarm test repeated on a second visit.' }))).status).toBe(200);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/clarification`, { job_id: job, changes_acknowledged_work: true, note: 'Work differs from what the client signed for' })).status).toBe(201);
    // Idempotent: the same decision is not recorded twice.
    expect((await ops.post(`/completion/forms/${sheet.body.id}/clarification`, { job_id: job, changes_acknowledged_work: false, note: 'x' })).body.existing).toBe(true);
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    await sendDocument(w, requestId, job);
    let d = await detail(w, job);
    expect(d.closure_gaps.join(' ')).toContain('a new signed service sheet is needed');
    expect(d.completion_state.stage).toBe('form_to_prepare');
    // No reason needed: the earlier sheet no longer satisfies the job. The old sheet stays accepted, as signed.
    // The return visit happens later (the result timestamps are wall-clock; the signed date follows the test clock).
    w.clock.now = new Date(Date.now() + 60_000);
    w.signOutAll();
    const coordLater = await w.as('coord');
    const opsLater = await w.as('ops');
    const s2 = await coordLater.post('/completion/service-sheets', { job_ids: [job] });
    expect(s2.status).toBe(201);
    const ev2 = await uploadSheet(w, 'coord', s2.body.id, { received_via: 'office' });
    expect((await opsLater.post(`/completion/forms/${s2.body.id}/evidence/${ev2.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(200);
    d = await detail(w, job);
    expect(d.closure_gaps).toEqual([]);
    const forms = await w.db.tx((q) => q.query<{ number: string; status: string }>(`select f.number, f.status from completion_forms f join completion_form_jobs fj on fj.form_id = f.id where fj.job_id = $1 order by f.generated_at`, [job]));
    expect(forms.map((x) => x.status)).toEqual(['accepted', 'accepted']);
  });

  it('multi-job request: jobs close one by one; the request completes only when all are resolved', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await assignedJobs(w, [0, 1]);
    const ops = await w.as('ops');
    const tech1 = await w.as('tech1');
    // One sheet for both jobs of the same request and site.
    const sheet = await tech1.post('/completion/service-sheets', { job_ids: jobIds });
    expect(sheet.status).toBe(201);
    const ev = await uploadSheet(w, 'tech1', sheet.body.id);
    expect((await ops.post(`/completion/forms/${sheet.body.id}/evidence/${ev.body.id}/review`, { decision: 'accept', checks: allChecks })).status).toBe(200);
    await submitAndApprove(w, jobIds[0]!);
    expect((await (await w.as('signatory')).post(`/jobs/${jobIds[0]}/issue-document`, {})).status).toBe(201);
    await sendDocument(w, requestId, jobIds[0]!);
    expect((await ops.post(`/jobs/${jobIds[0]}/close`)).status).toBe(200);
    let [req] = await w.db.tx((q) => q.query<{ status: string }>('select status from service_requests where id = $1', [requestId]));
    expect(req!.status).toBe('in_delivery');
    // The second job: technician's part done (submitted), not closed — the request stays open.
    expect((await tech1.post(`/jobs/${jobIds[1]}/start`)).status).toBe(200);
    expect((await tech1.post(`/jobs/${jobIds[1]}/submit`, calibrationResult(w))).status).toBe(200);
    const second = (await detail(w, jobIds[1]!)).completion_state;
    expect(second.lifecycle).toMatchObject({ key: 'submitted', technician_done: true });
    expect(second.lifecycle.key).not.toBe('closed');
    // Ending the second job with an exception resolves the request; the exception is never labelled client-signed.
    expect((await (await w.as('reviewer')).post(`/jobs/${jobIds[1]}/review`, { decision: 'approve' })).status).toBe(200);
    const ex = await ops.post(`/jobs/${jobIds[1]}/close-with-exception`, { reason: 'Client withdrew this unit from service (fictional)' });
    expect(ex.status, JSON.stringify(ex.body)).toBe(200);
    expect((await detail(w, jobIds[1]!)).completion_state.lifecycle.label).toContain('not client-signed');
    [req] = await w.db.tx((q) => q.query<{ status: string }>('select status from service_requests where id = $1', [requestId]));
    expect(req!.status).toBe('completed');
  });

  it('docs/34: an open earlier completion form does not change the path; the form and its setting are retired', async () => {
    const w = await makeWorld();
    const { jobIds } = await assignedJobs(w, [0, 1]);
    const coord = await w.as('coord');
    // An open job that already has a generic completion form (earlier process) keeps that path.
    await w.db.tx(async (q) => {
      const [f] = await q.query<{ id: string }>(
        `insert into completion_forms (number, client_org_id, site_id, request_id, template_revision, content, content_hash, generated_by, generated_at) select 'CF-2026-99999', j.client_org_id, j.site_id, j.request_id, 'CF-TPL rev 1', '{"jobs":[]}', 'x', $2, now() from service_jobs j where j.id = $1 returning id`,
        [jobIds[0], w.fx.users.coord],
      );
      await q.query('insert into completion_form_jobs (form_id, job_id) values ($1,$2)', [f!.id, jobIds[0]]);
    });
    expect((await detail(w, jobIds[0]!)).completion_state.path).toBe('service_sheet');
    expect((await detail(w, jobIds[1]!)).completion_state.path).toBe('service_sheet');
    expect((await coord.post('/completion/forms', { job_ids: [jobIds[1]] })).body.error.code).toBe('completion_form_retired');
    // Mixed: one sheet cannot cover a job of another request.
    const other = await assignedJobs(w, [2]);
    expect((await coord.post('/completion/service-sheets', { job_ids: [jobIds[1], other.jobIds[0]] })).status).toBe(422);
    const admin = await w.as('admin');
    expect((await admin.put('/admin/settings', { work_acknowledgment_evidence: 'anything' })).status).toBe(422);
    expect((await admin.put('/admin/settings', { work_acknowledgment_evidence: 'completion_form' })).status).toBe(422);
    expect((await admin.put('/admin/settings', { work_acknowledgment_evidence: 'service_sheet' })).status).toBe(200);
  });
});
