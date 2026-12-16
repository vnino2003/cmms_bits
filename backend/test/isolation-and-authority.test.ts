import { beforeAll, describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * Hospital people are contacts without a login: the separation that remains is
 * between clients inside the provider (a staff member limited to some clients), the public site, and staff
 * permissions. Client contacts and sign-in are covered in staff-login.test.ts.
 */
describe('client isolation for client-scoped staff (scenarios 1–3, 29, 38)', () => {
  let w: World;
  let requestA: string;
  let jobA: string;
  let docA: { id: string; file_id: string };
  beforeAll(async () => {
    w = await makeWorld();
    // Operations manager limited to Hospital B (e.g. a branch office handling one account).
    await w.db.tx((q) => q.query('insert into user_client_scope (user_id, client_org_id) values ($1, $2)', [w.fx.users.ops, w.fx.orgB]));
    requestA = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, requestA);
    jobA = jobIds[0]!;
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobA}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobA}/start`);
    await tech.post(`/jobs/${jobA}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${jobA}/review`, { decision: 'approve' });
    const issued = await (await w.as('signatory')).post(`/jobs/${jobA}/issue-document`, {});
    const docs = await coord.get('/documents');
    docA = docs.body.items.find((d: any) => d.id === issued.body.id);
  }, 60_000);

  it('staff limited to Hospital B cannot see Hospital A records through lists, direct ids or search', async () => {
    const b = await w.as('ops');
    expect((await b.get('/equipment')).body.items.every((e: any) => e.client_org_id === w.fx.orgB)).toBe(true);
    expect((await b.get('/equipment?q=IPA-0001')).body.items).toHaveLength(0);
    expect((await b.get(`/equipment/${w.fx.pumpsA[0]}`)).status).toBe(404);
    expect((await b.get(`/requests/${requestA}`)).status).toBe(404);
    expect((await b.get(`/jobs/${jobA}`)).status).toBe(404);
    expect((await b.get('/requests')).body.items).toHaveLength(0);
    expect((await b.get('/documents')).body.items).toHaveLength(0);
    expect((await b.get(`/clients/${w.fx.orgA}`)).status).toBe(404);
    expect((await b.get('/clients')).body.items.map((c: any) => c.id)).toEqual([w.fx.orgB]);
  });

  it('documents and attachments of another client are not downloadable; nothing is public', async () => {
    expect((await (await w.as('ops')).get(`/files/${docA.file_id}`)).status).toBe(404);
    expect((await (await w.as('coord')).get(`/files/${docA.file_id}`)).status).toBe(200);
    expect((await w.app.request(`/api/v1/files/${docA.file_id}`)).status).toBe(401);
  });

  it('a request cannot mix another client’s unit or site', async () => {
    const coord = await w.as('coord');
    const base = { channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Bea Requester', description: 'x' };
    const r1 = await coord.post('/requests', { ...base, client_org_id: w.fx.orgB, site_id: w.fx.siteBMain, lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'repair' }] });
    expect(r1.status).toBe(422);
    const r2 = await coord.post('/requests', { ...base, client_org_id: w.fx.orgB, site_id: w.fx.siteAMain, lines: [{ equipment_id: w.fx.pumpsB[0], service_type: 'repair' }] });
    expect(r2.status).toBe(422); // site not found for this organization (no leak)
    const r3 = await coord.post('/requests', { ...base, client_org_id: w.fx.orgA, site_id: w.fx.siteBMain, lines: [{ equipment_id: w.fx.pumpsB[0], service_type: 'repair' }] });
    expect(r3.status).toBe(422);
    // Client-scoped staff cannot encode for a client outside their scope.
    const r4 = await (await w.as('ops')).post('/requests', { ...base, client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, lines: [{ equipment_id: w.fx.pumpsA[1], service_type: 'repair' }] });
    expect([403, 404, 422]).toContain(r4.status);
  });

  it('internal messages, drafts and internal quotation notes stay internal (technicians see only their work)', async () => {
    const coord = await w.as('coord');
    await coord.post(`/requests/${requestA}/messages`, { body: 'Internal: margin is thin', visibility: 'internal' });
    const tech2 = await w.as('tech2');
    expect((await tech2.get(`/jobs/${jobA}`)).status).toBe(404);
    expect((await tech2.get(`/jobs/${jobA}/draft.pdf`)).status).toBe(404);
    // The public site exposes no operational data.
    for (const path of ['/public/training']) {
      const res = await w.app.request(`/api/v1${path}`);
      const text = await res.text();
      expect(text).not.toContain('margin is thin');
      expect(text).not.toContain('IPA-0001');
    }
  });

  it('visits and notifications follow the staff member’s client scope', async () => {
    const coord = await w.as('coord');
    const { jobIds } = await authorizeByQuotation(w, await requestCalibration(w, [3]));
    const v = await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-10', job_ids: jobIds });
    expect(v.status).toBe(201);
    await coord.post(`/visits/${v.body.id}/reschedule`, { planned_date: '2026-12-11', reason: 'Ward access moved' });
    expect((await coord.get('/visits')).body.items.map((x: any) => x.id)).toContain(v.body.id);
    expect((await (await w.as('ops')).get('/visits')).body.items.some((x: any) => x.id === v.body.id)).toBe(false);
    const nb = await (await w.as('ops')).get('/notifications');
    expect(nb.body.items.every((x: any) => x.client_org_id === w.fx.orgB || x.client_org_id === null)).toBe(true);
  });
});

describe('authority and separation of duties (scenarios 4, 5, 9–11, 14, 24, 32, 36, 37)', () => {
  it('client decisions are recorded on the client’s behalf: designated approver, channel, date and evidence; provider never clicks for the client', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0]);
    const coord = await w.as('coord');
    const sales = await w.as('commercial');
    await coord.post(`/requests/${rid}/scope`);
    const q = await sales.post(`/quotations/from-request/${rid}`, {});
    const d = await sales.get(`/quotations/${q.body.id}`);
    const rev = d.body.revisions[0];
    await sales.put(`/quotations/revisions/${rev.id}`, { valid_until: '2026-12-20', discount_cents: 0, lines: [{ request_line_id: rev.lines[0].request_line_id, description: 'Calibration', qty: 1, unit_price_cents: 300000 }] });
    const rec = (body: Record<string, unknown>) => sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { channel: 'email', decision_date: '2026-12-07', ...body });
    // A draft cannot be decided.
    expect((await rec({ decision: 'decline', contact_name: 'Paz Approver', note: 'x' })).status).toBe(409);
    await sales.post(`/quotations/revisions/${rev.id}/issue`);
    // Issued revision lines are immutable (scenario 9)
    expect((await sales.put(`/quotations/revisions/${rev.id}`, { valid_until: '2026-12-20', discount_cents: 0, lines: [{ description: 'x', qty: 1, unit_price_cents: 1 }] })).status).toBe(409);
    // There is no client decision button: staff record what the client decided, with evidence.
    expect((await sales.post(`/quotations/revisions/${rev.id}/decision`, { decision: 'accept' })).status).toBe(404);
    const up = await sales.upload('quotation_revision', rev.id, PDF_BYTES, 'approval.pdf', 'written_approval');
    const accept = { decision: 'accept', method: 'written_approval', evidence_file_id: up.body.id };
    // A requester (not an approver), another hospital's approver, or no evidence: refused.
    expect((await rec({ ...accept, authority_id: w.fx.authorities['aRequester:requester'] })).status).toBe(422);
    expect((await rec({ ...accept, authority_id: w.fx.authorities['bApprover:approver'] })).status).toBe(422);
    expect((await rec({ ...accept, authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: null })).status).toBe(422);
    // A future decision date, or a stale amount, are refused.
    expect((await rec({ ...accept, authority_id: w.fx.authorities['aApprover:approver'], decision_date: '2026-12-30' })).status).toBe(422);
    expect((await rec({ ...accept, authority_id: w.fx.authorities['aApprover:approver'], confirm_total_cents: 1 })).status).toBe(409);

    // Revision requested by phone → Rev 1 supersedes Rev 0; Rev 0 can no longer be accepted (scenario 10)
    expect((await rec({ decision: 'request_revision', channel: 'phone', contact_name: 'Paz Approver' })).status).toBe(422); // reason required
    const asked = await rec({ decision: 'request_revision', channel: 'phone', contact_name: 'Paz Approver', note: 'Please review price' });
    expect(asked.status).toBe(200);
    expect(asked.body.status).toBe('revision_requested');
    const rv = await sales.post(`/quotations/${q.body.id}/revise`);
    expect(rv.status).toBe(201);
    await sales.post(`/quotations/revisions/${rv.body.revision_id}/issue`);
    expect((await rec({ ...accept, authority_id: w.fx.authorities['aApprover:approver'] })).status).toBe(409);
    // What was recorded, by whom, and how.
    const [row] = await w.db.tx((qq) => qq.query<any>('select decision_method, decision_channel, decided_contact_name, recorded_by from quotation_revisions where id = $1', [rev.id]));
    expect(row).toMatchObject({ decision_method: 'recorded_revision_request', decision_channel: 'phone', decided_contact_name: 'Paz Approver', recorded_by: w.fx.users.commercial });
    // Expired revision cannot authorize work
    w.clock.now = new Date('2027-02-15T02:00:00Z'); // past Rev 1 validity
    w.signOutAll();
    const sales2 = await w.as('commercial');
    const up2 = await sales2.upload('quotation_revision', rv.body.revision_id, PDF_BYTES, 'approval.pdf', 'written_approval');
    const late = await sales2.post(`/quotations/revisions/${rv.body.revision_id}/record-client-authorization`, { ...accept, evidence_file_id: up2.body.id, authority_id: w.fx.authorities['aApprover:approver'], channel: 'email', decision_date: '2027-02-15' });
    expect(late.status).toBe(409);
    expect(late.body.error.message).toContain('expired');
  }, 60_000);

  it('PO recording needs active evidence of this revision and a designated approver', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0]);
    const coord = await w.as('coord');
    const sales = await w.as('commercial');
    await coord.post(`/requests/${rid}/scope`);
    const q = await sales.post(`/quotations/from-request/${rid}`, {});
    const rev = (await sales.get(`/quotations/${q.body.id}`)).body.revisions[0];
    await sales.put(`/quotations/revisions/${rev.id}`, { valid_until: '2026-12-31', discount_cents: 0, lines: [{ request_line_id: rev.lines[0].request_line_id, description: 'Cal', qty: 1, unit_price_cents: 100000 }] });
    await sales.post(`/quotations/revisions/${rev.id}/issue`);
    const po = { decision: 'accept', method: 'purchase_order', channel: 'courier', decision_date: '2026-12-07', po_number: 'PO-9' };
    const noFile = await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: rev.id });
    expect(noFile.status).toBe(422);
    const up = await sales.upload('quotation_revision', rev.id, PDF_BYTES, 'po.pdf', 'purchase_order');
    // Removed evidence is refused
    await sales.post(`/files/${up.body.id}/remove`, { reason: 'wrong file' });
    expect((await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: up.body.id })).status).toBe(422);
    const up2 = await sales.upload('quotation_revision', rev.id, PDF_BYTES, 'po.pdf', 'purchase_order');
    expect((await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, authority_id: w.fx.authorities['aReceiver:receiver'], evidence_file_id: up2.body.id })).status).toBe(422);
    expect((await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, po_number: '', authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: up2.body.id })).status).toBe(422);
    // Without quotations.manage nobody records a client decision (operations approves pricing, it does not record the client's decision).
    expect((await (await w.as('ops')).post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: up2.body.id })).status).toBe(403);
    const ok = await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { ...po, authority_id: w.fx.authorities['aApprover:approver'], evidence_file_id: up2.body.id });
    expect(ok.status).toBe(200);
    expect(ok.body.job_ids).toHaveLength(1);
  }, 60_000);

  it('contract coverage is checked; uncovered service needs a quotation (scenario 11)', async () => {
    const w = await makeWorld();
    const req = await w.as('coord');
    const r = await req.post('/requests', { client_org_id: w.fx.orgA, channel: 'email', channel_evidence: 'E-mail (fictional)', requester_name: 'Rene Requester', site_id: w.fx.siteAMain, description: 'PM and calibration', lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'pm' }, { equipment_id: w.fx.pumpsA[1], service_type: 'calibration' }] });
    const coord = await w.as('coord');
    const d = await coord.get(`/requests/${r.body.id}`);
    const pm = d.body.lines.find((l: any) => l.service_type === 'pm');
    const cal = d.body.lines.find((l: any) => l.service_type === 'calibration');
    expect((await coord.post(`/requests/${r.body.id}/authorize-by-contract`, { line_ids: [cal.id], contract_id: w.fx.contractA })).status).toBe(422);
    expect((await coord.post(`/requests/${r.body.id}/authorize-by-contract`, { line_ids: [pm.id], contract_id: w.fx.contractA })).status).toBe(200);
  }, 60_000);

  it('variation holds the job until the client authorizes it', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    const coord = await w.as('coord');
    const tech = await w.as('tech1');
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech.post(`/jobs/${jobIds[0]}/start`);
    const v = await tech.post(`/jobs/${jobIds[0]}/variation`, { reason: 'Battery pack failed', lines: [{ description: 'Replacement battery pack', qty: 1, unit_price_cents: 450000 }] });
    expect(v.status).toBe(201);
    expect((await coord.get(`/jobs/${jobIds[0]}`)).body.job.hold_reason).toBe('waiting_client_authorization');
    expect((await tech.post(`/jobs/${jobIds[0]}/resume`, {})).status).toBe(409);
    const sales = await w.as('commercial');
    await sales.post(`/quotations/revisions/${v.body.revision_id}/issue`);
    // The client approves the variation in writing; it is recorded on their behalf with the evidence.
    const seen = await sales.get(`/quotations/${v.body.quotation_id}`);
    const ev = await sales.upload('quotation_revision', v.body.revision_id, PDF_BYTES, 'variation-approval.pdf', 'written_approval');
    const rec = await sales.post(`/quotations/revisions/${v.body.revision_id}/record-client-authorization`, {
      decision: 'accept', method: 'written_approval', authority_id: w.fx.authorities['aApprover:approver'], channel: 'email', decision_date: '2026-12-07',
      evidence_file_id: ev.body.id, confirm_total_cents: seen.body.revisions[0].total_cents,
    });
    expect(rec.status).toBe(200);
    expect((await coord.get(`/jobs/${jobIds[0]}`)).body.job.status).toBe('in_progress');
  }, 60_000);

  it('technicians see only assigned work and cannot self-grant powers (scenario 5)', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0, 1]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech1 = await w.as('tech1');
    expect((await tech1.get('/jobs')).body.items.map((j: any) => j.id)).toEqual([jobIds[0]]);
    expect((await tech1.get(`/jobs/${jobIds[1]}`)).status).toBe(404);
    expect((await tech1.put(`/admin/users/${w.fx.users.tech1}/roles`, { roles: ['technician', 'signatory'], basis: 'x' })).status).toBe(403);
    const admin = await w.as('admin');
    expect((await admin.put(`/admin/users/${w.fx.users.admin}/roles`, { roles: ['provider_admin', 'signatory'], basis: 'x' })).status).toBe(403);
    expect((await admin.put(`/admin/users/${w.fx.users.tech2}/roles`, { roles: ['technician', 'reviewer'] })).status).toBe(422); // needs basis
    // Admin is not a signatory or commercial approver
    expect((await admin.post(`/jobs/${jobIds[0]}/issue-document`, {})).status).toBe(404);
    // Signatory scope is granted by quality, never by self
    const quality = await w.as('quality');
    expect((await quality.post(`/admin/users/${w.fx.users.quality}/signatory-scopes`, { doc_kind: 'service_report', basis: 'x' })).status).toBe(403);
  }, 60_000);

  it('deactivating a technician routes open jobs to reassignment (scenario 14)', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const admin = await w.as('admin');
    const r = await admin.post(`/admin/users/${w.fx.users.tech1}/deactivate`, { reason: 'Resigned' });
    expect(r.body.jobs_to_reassign).toBe(1);
    const queue = await coord.get('/jobs?queue=reassignment');
    expect(queue.body.items.map((j: any) => j.id)).toEqual([jobIds[0]]);
    // The deactivated person's session no longer works
    const login = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: 'tech1@provider.test', password: 'Fictional-Test-Pass-1' }) });
    expect(login.status).toBe(401);
  }, 60_000);

  it('same-person review only under the recorded exception policy (scenario 32)', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    // Small provider: the Technical reviewer also does field work (docs/20).
    expect((await admin.put(`/admin/users/${w.fx.users.reviewer}/roles`, { roles: ['reviewer', 'technician'], basis: 'Demo office order' })).status).toBe(200);
    w.signOutAll();
    const rid = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    // A reviewer may do a job personally; reviewing it themself needs the recorded exception policy and a
    // reason. A technician never reviews.
    expect((await (await w.as('coord')).post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.reviewer })).status).toBe(200);
    const mgr = await w.as('reviewer');
    expect((await mgr.post(`/jobs/${jobIds[0]}/start`)).status).toBe(200);
    expect((await mgr.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w))).status).toBe(200);
    expect((await (await w.as('tech1')).post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' })).status).toBe(403);
    expect((await mgr.post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' })).status).toBe(403);
    await admin.put('/admin/settings', { allow_self_review_exception: true });
    expect((await mgr.post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' })).status).toBe(422);
    expect((await mgr.post(`/jobs/${jobIds[0]}/review`, { decision: 'approve', self_review_exception: 'Sole authorized reviewer on duty; owner informed' })).status).toBe(200);
  }, 60_000);

  it('concurrent double issuance creates one certificate (scenario 37)', async () => {
    const w = await makeWorld();
    const rid = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    await (await w.as('coord')).post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobIds[0]}/start`);
    await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' });
    const s = await w.as('signatory');
    const [a, b] = await Promise.all([s.post(`/jobs/${jobIds[0]}/issue-document`, {}), s.post(`/jobs/${jobIds[0]}/issue-document`, {})]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  }, 60_000);

  it('CSRF header and authentication are required', async () => {
    const w = await makeWorld();
    const res = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
    expect((await w.app.request('/api/v1/jobs')).status).toBe(401);
  });
});
