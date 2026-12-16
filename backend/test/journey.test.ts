import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, signCompletion } from './helpers';

describe('request → quotation → service → review → certificate → signed Service Sheet review → closure (Hospital A, 10 pumps)', () => {
  it('runs the complete journey with corrections, a failed unit and unresolved units kept open', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const requestId = await requestCalibration(w, all);
    const { jobIds, revisionId } = await authorizeByQuotation(w, requestId);
    expect(jobIds).toHaveLength(10); // scenario 8: ten units → ten distinct jobs

    const coord = await w.as('coord');
    const tech = await w.as('tech1');
    const reviewer = await w.as('reviewer');
    const signatory = await w.as('signatory');
    const custody = await w.as('custody');
    const ops = await w.as('ops');

    // Billing record exists separately from technical work.
    const billing = await (await w.as('billing')).get('/billing');
    expect(billing.body.items.some((b: any) => b.quotation_revision_id === revisionId && b.status === 'not_invoiced')).toBe(true);

    // Visit + assignment
    const visit = await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-07', job_ids: jobIds });
    expect(visit.status).toBe(201);
    for (const id of jobIds) expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
    // Only a technician or a Service manager can be assigned (docs/18 §5: no competency gate in the app).
    const bad = await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.commercial });
    expect(bad.status).toBe(422);

    // Unit in use and unit not found stay open with reasons (scenario 13)
    expect((await tech.post(`/jobs/${jobIds[8]}/hold`, { reason: 'unit_in_use', note: 'Pump on patient in ICU bed 3' })).status).toBe(200);
    expect((await tech.post(`/jobs/${jobIds[9]}/hold`, { reason: 'unit_not_found', note: 'Not in ICU; ward check pending' })).status).toBe(200);

    // Selectable reference instruments for the service date expose the exact certificate (scenario 18)
    const sel = await tech.get('/instruments/selectable?service_date=2026-12-07');
    const ida = sel.body.items.find((i: any) => i.tag === 'IDA-01');
    expect(ida.cert_no).toBe('EXT-CAL-2026-0110');
    expect(ida.usable).toBe(true);
    const esa = sel.body.items.find((i: any) => i.tag === 'ESA-01');
    expect(esa.usable).toBe(false); // expired on the service date

    for (const id of jobIds.slice(0, 8)) {
      expect((await tech.post(`/jobs/${id}/start`)).status).toBe(200);
    }
    // Missing as-found reading cannot be submitted (scenario 16)
    const incomplete = await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w, { readings: [{ parameter: 'Flow rate', quantity: 'flow_rate', unit: 'mL/h', as_left: '100', result: 'pass' }] }));
    expect(incomplete.status).toBe(422);
    // A failed checklist item cannot be recorded as pass
    const contradictory = await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w, { checklist_answers: [{ key: 'visual', value: 'pass' }, { key: 'alarm', value: 'fail' }] }));
    expect(contradictory.status).toBe(422);
    // Expired reference rejected (scenario 20)
    const expiredRef = await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w, { references: [{ instrument_id: w.fx.esa, certificate_id: w.fx.esaCert }] }));
    expect(expiredRef.status).toBe(422);

    for (const id of jobIds.slice(0, 7)) expect((await tech.post(`/jobs/${id}/submit`, calibrationResult(w))).status).toBe(200);
    // Unit 8 fails
    const failRes = await tech.post(
      `/jobs/${jobIds[7]}/submit`,
      calibrationResult(w, {
        outcome: 'fail',
        readings: [{ parameter: 'Flow rate', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', as_found: '88.0', limit_text: 'per approved method', result: 'fail' }],
        recommendation: 'Repair and recalibrate',
      }),
    );
    expect(failRes.status).toBe(200);

    // Technician cannot review own work (no self-review)
    expect((await tech.post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' })).status).toBe(403);

    // Reviewer returns job 0; technician corrects with a new version (scenario 23)
    expect((await reviewer.post(`/jobs/${jobIds[0]}/review`, { decision: 'return', reason: 'Add environmental conditions' })).status).toBe(200);
    expect((await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w, { environment: '23 °C, 55 %RH' }))).status).toBe(200);
    for (const id of jobIds.slice(0, 8)) expect((await reviewer.post(`/jobs/${id}/review`, { decision: 'approve' })).status).toBe(200);

    const failedJob = await coord.get(`/jobs/${jobIds[7]}`);
    expect(failedJob.body.job.standing_outcome).toBe('fail');
    const req = await coord.get(`/requests/${requestId}`);
    expect(req.body.lines.filter((l: any) => l.status === 'pending' && l.problem.includes('Follow-up'))).toHaveLength(1); // scenario 17: follow-up needs authorization

    // Draft PDF is watermarked; final issue only by signatory; duplicate click refused (scenarios 25, 26)
    const draft = await reviewer.get(`/jobs/${jobIds[0]}/draft.pdf`);
    expect(draft.status).toBe(200);
    expect((await tech.post(`/jobs/${jobIds[0]}/issue-document`, {})).status).toBe(403);
    const issued = await signatory.post(`/jobs/${jobIds[0]}/issue-document`, {});
    expect(issued.status).toBe(201);
    expect(issued.body.number).toMatch(/^CAL-2026-\d{5}$/);
    expect((await signatory.post(`/jobs/${jobIds[0]}/issue-document`, {})).status).toBe(409);
    const failDoc = await signatory.post(`/jobs/${jobIds[7]}/issue-document`, {});
    expect(failDoc.status).toBe(201); // a failed result is reported honestly

    // Staff download the released PDF to send it to the client (scenario 29; hospital contacts have no login)
    const docs = await coord.get('/documents');
    const cal = docs.body.items.find((d: any) => d.id === issued.body.id);
    const pdf = await coord.get(`/files/${cal.file_id}`);
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    // Cannot close before receipt
    const early = await (await w.as('ops')).post(`/jobs/${jobIds[0]}/close`);
    expect(early.status).toBe(422);
    expect(early.body.error.details.join(' ')).toContain('Receipt of CAL-');
    // docs/34: the signed Service Sheet (uploaded before submission) waits for its review; no completion form is asked.
    expect(early.body.error.details.join(' ')).toMatch(/Signed service sheet .*waiting for review/);
    expect(early.body.error.details.join(' ')).not.toMatch(/completion form/i);
    expect((await coord.post('/completion/forms', { job_ids: [jobIds[0]] })).body.error.code).toBe('completion_form_retired');

    // Amendment after issue supersedes explicitly; original stays (scenario 28)
    const amended = await signatory.post(`/jobs/${jobIds[0]}/issue-document`, { amendment_reason: 'Corrected asset tag on page 1' });
    expect(amended.status).toBe(201);
    expect(amended.body.revision).toBe(1);
    const jobDocs = (await coord.get(`/jobs/${jobIds[0]}`)).body.documents;
    expect(jobDocs.map((d: any) => d.status).sort()).toEqual(['issued', 'superseded']);

    // The receipt set binds the exact document version (the company here requires the client's receipt).
    const receipts = await coord.get('/receipts?status=pending');
    const rc = receipts.body.items.find((r: any) => r.job_id === jobIds[0]);
    expect(rc.documents.map((d: any) => d.id)).toEqual([amended.body.id]);
    expect((await (await w.as('ops')).post(`/jobs/${jobIds[0]}/close`)).status).toBe(422);
    // Signed Service Sheet review, then the receipt of the current revision on reviewed paper (no client login needed).
    const sc = await signCompletion(w, [jobIds[0]!]);
    expect((await coord.get('/receipts?status=pending')).body.items.some((r: any) => r.id === rc.id)).toBe(false);
    // The result was corrected (v2) after the client signed: the Service manager records what that means.
    expect((await (await w.as('ops')).post(`/completion/forms/${sc.formId}/clarification`, { job_id: jobIds[0], changes_acknowledged_work: false, note: 'Data entry correction only; the work done on site is the same' })).status).toBe(201);

    const closed0 = await (await w.as('ops')).post(`/jobs/${jobIds[0]}/close`);
    expect(closed0.status, JSON.stringify(closed0.body)).toBe(200);
    // Request is not complete while other jobs (incl. in-use/not-found units) are open
    expect((await coord.get(`/requests/${requestId}`)).body.request.status).toBe('in_delivery');

    // Visit summary lists equipment status and tools used
    const summary = await signatory.post(`/visits/${visit.body.id}/issue-summary`, {});
    expect(summary.status).toBe(201);

    // Not-found unit is closed only as an attributable exception
    expect((await (await w.as('ops')).post(`/jobs/${jobIds[9]}/close`)).status).toBe(422);
    expect((await (await w.as('ops')).post(`/jobs/${jobIds[9]}/close-with-exception`, { reason: 'Unit not located after two visits; client informed' })).status).toBe(200);
  }, 120_000);

  it('phone request keeps actual requester and encoder apart (scenario 6)', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const coord = await w.as('coord');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA,
      site_id: w.fx.siteAMain,
      description: 'Pump alarm sounding',
      channel: 'phone',
      requester_name: 'Rene Requester',
      requested_by_user_id: w.fx.users.aRequester,
      channel_evidence: 'Call 10:05, logged by coordinator',
      lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'repair', problem: 'Occlusion alarm' }],
    });
    expect(r.status).toBe(201);
    const d = await coord.get(`/requests/${r.body.id}`);
    expect(d.body.request.requester_name).toBe('Rene Requester');
    expect(d.body.request.encoded_by_name).toBe('Carla Coordinator');
    expect(d.body.request.channel).toBe('phone');
    // Without evidence of the call, refused
    const r2 = await coord.post('/requests', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, description: 'x', channel: 'phone', requester_name: 'X', lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'repair' }] });
    expect(r2.status).toBe(422);
  }, 60_000);

  it('workshop custody, paper receipt and receipt reminders (scenarios 30, 31, 33)', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    // The requester e-mails; the coordinator encodes it on their behalf (hospital people have no login).
    const r = await (await w.as('coord')).post('/requests', {
      client_org_id: w.fx.orgA,
      site_id: w.fx.siteAMain,
      channel: 'email',
      channel_evidence: 'E-mail 2026-12-07 08:12 from the requester (fictional)',
      requester_name: 'Rene Requester',
      requested_by_user_id: w.fx.users.aRequester,
      description: 'Bench calibration',
      lines: [{ equipment_id: w.fx.pumpsA[2], service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    expect(r.status).toBe(201);
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const jobId = jobIds[0]!;
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech = await w.as('tech1');
    await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const recv = await custody.post(`/jobs/${jobId}/custody`, { kind: 'received_from_client', at: '2026-12-07T01:00:00Z', accessories: 'Power cord, pole clamp', condition: 'Housing scratched', counterparty_name: 'Remy Receiver' });
    expect(recv.status).toBe(201);
    expect(recv.body.slip.number).toMatch(/^RCV-/);
    await tech.post(`/jobs/${jobId}/start`);
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' });
    const doc = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
    expect(doc.status).toBe(201);
    // Not closable while the unit is still in provider custody
    const c1 = await (await w.as('ops')).post(`/jobs/${jobId}/close`);
    expect(c1.body.error.details.join(' ')).toContain('returned');
    await custody.post(`/jobs/${jobId}/custody`, { kind: 'returned_to_client', at: '2026-12-07T01:30:00Z', counterparty_name: 'Remy Receiver' });

    // Two separate sets: the certificate (documents) and the return slip (unit_return). The intake slip has none.
    const sets = (await custody.get('/receipts?status=pending')).body.items.filter((x: any) => x.job_id === jobId);
    expect(sets.map((x: any) => x.set_kind).sort()).toEqual(['documents', 'unit_return']);
    const pending = sets.find((x: any) => x.set_kind === 'unit_return');
    const docSet = sets.find((x: any) => x.set_kind === 'documents');
    expect(pending.documents[0].kind).toBe('receiving_slip');
    expect(pending.accessories).toBe('');
    // No early exception closure; reminders escalate instead of auto-accepting
    expect((await (await w.as('ops')).post(`/receipts/${pending.id}/close-without-receipt`, { reason: 'No answer' })).status).toBe(409);
    const { housekeeping } = await import('../src/modules/receipts');
    // requested_at defaults to the database's real now(); pin it to the scenario's date so the test
    // does not depend on the day it runs.
    await w.db.tx((q) => q.query(`update receipts set requested_at = '2026-12-07T02:00:00Z' where job_id = $1`, [jobId]));
    w.clock.now = new Date('2026-12-11T02:00:00Z');
    expect((await housekeeping(w.db, w.clock.now)).receipt_reminders).toBeGreaterThan(0);
    // Sessions idle for days have expired: sign in again.
    w.signOutAll();
    const custody2 = await w.as('custody');
    const coord2 = await w.as('coord');
    const stale = await custody.get('/receipts');
    expect(stale.status).toBe(401);

    // Paper path: needs an active file of THIS receipt and a designated receiver
    const wrongFile = await custody2.upload('job', jobId, PDF_BYTES);
    const bad = await custody2.post(`/receipts/${pending.id}/record-paper`, { file_id: wrongFile.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-08' });
    expect(bad.status).toBe(422);
    const up = await custody2.upload('receipt', pending.id, PDF_BYTES, 'signed-receipt.pdf', 'signed_receipt');
    expect(up.status).toBe(201);
    const notReceiver = await custody2.post(`/receipts/${pending.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aApprover:approver'], signer_name: 'Paz Approver', signed_date: '2026-12-08' });
    expect(notReceiver.status).toBe(422);
    const future = await custody2.post(`/receipts/${pending.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-30' });
    expect(future.status).toBe(422);
    const ok = await custody2.post(`/receipts/${pending.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-08' });
    expect(ok.status).toBe(201);
    // Upload + record is evidence only: nothing acknowledged, job not closable, no second open submission.
    expect((await custody2.get('/receipts?status=pending')).body.items.some((x: any) => x.id === pending.id)).toBe(true);
    expect((await custody2.post(`/receipts/${pending.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-08' })).status).toBe(409);
    // The coordinator files the evidence; a Service manager reviews it (the uploader never accepts their own upload).
    expect((await custody2.post(`/receipts/${pending.id}/evidence/${ok.body.evidence_id}/review`, { decision: 'accept', note: 'x' })).status).toBe(403);
    const ret = await (await w.as('ops')).post(`/receipts/${pending.id}/evidence/${ok.body.evidence_id}/review`, { decision: 'return', note: '' });
    expect(ret.status).toBe(422);
    const acc = await (await w.as('ops')).post(`/receipts/${pending.id}/evidence/${ok.body.evidence_id}/review`, { decision: 'accept', note: 'Full page, signature of designated receiver' });
    expect(acc.status).toBe(200);
    // Unit receipt alone does not close the job: the certificate set is still pending (T1).
    const c2 = await (await w.as('ops')).post(`/jobs/${jobId}/close`);
    expect(c2.status).toBe(422);
    expect(c2.body.error.details.join(' ')).toContain('Receipt of CAL-');
    expect(c2.body.error.details.join(' ')).not.toContain('Unit return');
    expect(c2.body.error.details.join(' ')).not.toMatch(/completion form/i);
    // The certificate set is acknowledged on reviewed paper (company rule); the unit's signed slip already counts.
    await signCompletion(w, [jobId]);
    expect((await custody2.get('/receipts?status=pending')).body.items.some((x: any) => x.id === docSet.id)).toBe(false);
    expect((await (await w.as('ops')).post(`/jobs/${jobId}/close`)).status).toBe(200);
    const after = await coord2.get(`/requests/${r.body.id}`);
    expect(after.body.request.status).toBe('completed');
  }, 60_000);
});
