import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration } from './helpers';

async function startedJob(w: Awaited<ReturnType<typeof makeWorld>>) {
  const rid = await requestCalibration(w, [0]);
  const { jobIds } = await authorizeByQuotation(w, rid);
  await (await w.as('coord')).post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
  const tech = await w.as('tech1');
  await tech.post(`/jobs/${jobIds[0]}/start`);
  return { jobId: jobIds[0]!, tech, requestId: rid };
}

describe('reference instrument certificates (scenarios 18–22)', () => {
  it('the exact certificate persists after renewal; renewal does not validate earlier dates', async () => {
    const w = await makeWorld();
    const { jobId, tech } = await startedJob(w);
    expect((await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w))).status).toBe(200);
    const custody = await w.as('assets');
    const renewed = await custody.post(`/instruments/${w.fx.ida}/certificates`, { cert_no: 'EXT-CAL-2026-1207', issuer: 'Example Calibration Lab (fictional)', calibration_date: '2026-12-07', provider_due_date: '2027-12-07' });
    expect(renewed.status).toBe(201);
    const job = await (await w.as('reviewer')).get(`/jobs/${jobId}`);
    expect(job.body.results[0].references[0].cert_no).toBe('EXT-CAL-2026-0110');

    // Expired ESA renewed today: it does NOT validate work dated before the renewal
    await custody.post(`/instruments/${w.fx.esa}/certificates`, { cert_no: 'EXT-CAL-2026-1206', issuer: 'Lab', calibration_date: '2026-12-06', provider_due_date: '2027-12-06' });
    const sel = await tech.get('/instruments/selectable?service_date=2026-12-01');
    expect(sel.body.items.find((i: any) => i.tag === 'ESA-01').usable).toBe(false);
    const sel2 = await tech.get('/instruments/selectable?service_date=2026-12-07');
    expect(sel2.body.items.find((i: any) => i.tag === 'ESA-01').usable).toBe(true);
  }, 60_000);

  it('backdated work needs a reason and is checked against the certificate valid on that date', async () => {
    const w = await makeWorld();
    const { jobId, tech } = await startedJob(w);
    const noReason = await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w, { service_date: '2026-11-20' }));
    expect(noReason.status).toBe(422);
    const beforeCal = await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w, { service_date: '2026-01-05', backdate_reason: 'Paper worksheet encoded late' }));
    expect(beforeCal.status).toBe(422);
    expect(beforeCal.body.error.message).toContain('not valid on 2026-01-05');
    const ok = await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w, { service_date: '2026-11-20', backdate_reason: 'Paper worksheet encoded late' }));
    expect(ok.status).toBe(200);
  }, 60_000);

  it('invalidating a certificate withdraws the instrument and lists affected jobs for review', async () => {
    const w = await makeWorld();
    const { jobId, tech } = await startedJob(w);
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    const quality = await w.as('quality');
    const inv = await quality.post(`/instruments/certificates/${w.fx.idaCert}/invalidate`, { reason: 'Found out of tolerance at external recalibration' });
    expect(inv.status).toBe(200);
    expect(inv.body.affected_jobs.map((a: any) => a.job_id)).toEqual([jobId]);
    const sel = await tech.get('/instruments/selectable?service_date=2026-12-07');
    expect(sel.body.items.find((i: any) => i.tag === 'IDA-01').usable).toBe(false);
    const events = (await (await w.as('reviewer')).get(`/jobs/${jobId}`)).body.events;
    expect(events.some((e: any) => e.kind === 'reference_invalidated')).toBe(true);
  }, 60_000);
});

describe('history and evidence immutability', () => {
  it('submitted results, issued quotation lines and audit rows cannot be altered in the database', async () => {
    const w = await makeWorld();
    const { jobId, tech } = await startedJob(w);
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    await expect(w.db.tx((q) => q.query(`update work_results set outcome = 'fail' where job_id = $1`, [jobId]))).rejects.toThrow(/immutable/);
    await expect(w.db.tx((q) => q.query('delete from audit_logs'))).rejects.toThrow(/immutable/);
    await expect(w.db.tx((q) => q.query('update quote_lines set unit_price_cents = 1'))).rejects.toThrow(/immutable/);
  }, 60_000);
});

describe('catalog, complaints and client contacts (scenarios 7, 34)', () => {
  it('unknown equipment is added to the catalog where it is registered: same name reused, near names asked, duplicates merged with a reason (docs/18 §6)', async () => {
    const w = await makeWorld();
    // Encoded by the coordinator from the client's e-mail (hospital people have no login).
    const coord = await w.as('coord');
    const onBehalf = { client_org_id: w.fx.orgA, channel: 'email', channel_evidence: 'E-mail from the requester (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester };
    const count = async () => (await w.db.tx((q) => q.query<{ n: number }>("select count(*)::int as n from models where status <> 'merged'")))[0]!.n;
    const before = await count();
    const r = await coord.post('/requests', { ...onBehalf, site_id: w.fx.siteAMain, description: 'Unknown monitor', lines: [{ unknown_equipment: { manufacturer: 'Acme Medical (fictional)', model: 'IP-100 infusion pump ', serial_no: 'NEW-1', description: 'Pump from donation' }, service_type: 'inspection' }] });
    expect(r.status).toBe(201);
    expect((await coord.post(`/requests/${r.body.id}/scope`)).status).toBe(422); // unknown unit not linked yet
    const line = (await coord.get(`/requests/${r.body.id}`)).body.lines[0];
    const linked = await coord.post(`/requests/${r.body.id}/lines/${line.id}/link`, { register: { manufacturer_name: 'Acme Medical (fictional)', model_name: 'IP-100 Infusion Pump', serial_no: 'NEW-1' } });
    expect(linked.status).toBe(200);
    // Same model written differently matched the existing entry: nothing new, nothing pending.
    expect(await count()).toBe(before);

    // A near-identical manufacturer is not created silently: the person picks the entry or confirms.
    const r2 = await coord.post('/requests', { ...onBehalf, site_id: w.fx.siteAMain, description: 'Unknown', lines: [{ unknown_equipment: { description: 'Suction machine' }, service_type: 'inspection' }] });
    const line2 = (await coord.get(`/requests/${r2.body.id}`)).body.lines[0];
    const near = await coord.post(`/requests/${r2.body.id}/lines/${line2.id}/link`, { register: { manufacturer_name: 'Acme Medicals (fictional)', model_name: 'S-1', serial_no: 'SX-1' } });
    expect(near.status).toBe(409);
    expect(near.body.error.code).toBe('possible_duplicate');
    const ok = await coord.post(`/requests/${r2.body.id}/lines/${line2.id}/link`, { register: { manufacturer_name: 'Acme Medicals (fictional)', model_name: 'S-1', serial_no: 'SX-1', confirm_new: true } });
    expect(ok.status).toBe(200);
    expect(await count()).toBe(before + 1);

    // Later found to be the same manufacturer: merged with a reason; the merged entry is kept, not deleted.
    const cat = (await coord.get('/catalog')).body;
    const dup = cat.manufacturers.find((m: any) => m.name === 'Acme Medicals (fictional)');
    const keep = cat.manufacturers.find((m: any) => m.name === 'Acme Medical (fictional)');
    expect(cat.suspects.some((x: any) => x.kind === 'manufacturer')).toBe(true);
    expect((await coord.post(`/catalog/manufacturers/${dup.id}/merge`, { into_id: keep.id, reason: '' })).status).toBe(422);
    expect((await coord.post(`/catalog/manufacturers/${dup.id}/merge`, { into_id: keep.id, reason: 'Same company, typo at registration' })).status).toBe(200);
    const [m] = await w.db.tx((q) => q.query<{ status: string }>('select status from manufacturers where id = $1', [dup.id]));
    expect(m!.status).toBe('merged');
    // A technician does not maintain the catalog.
    expect((await (await w.as('tech1')).post(`/catalog/manufacturers/${dup.id}/merge`, { into_id: keep.id, reason: 'x' })).status).toBe(403);
  }, 60_000);

  it('a “still not working” concern creates a linked complaint and follow-up line, preserving originals', async () => {
    const w = await makeWorld();
    const { jobId, tech, requestId } = await startedJob(w);
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' });
    await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
    // The receiver phones the coordinator; the concern is recorded on their behalf.
    const coord = await w.as('coord');
    const rc = (await coord.get('/receipts?status=pending')).body.items.find((x: any) => x.job_id === jobId);
    const concern = await coord.post(`/receipts/${rc.id}/concern`, { concern: 'Pump alarms again after return', contact_name: 'Remy Receiver', channel: 'phone' });
    expect(concern.status).toBe(200);
    const quality = await w.as('quality');
    const fu = await quality.post(`/complaints/${concern.body.complaint_id}/follow-up`, { service_type: 'repair', problem: 'Recurring alarm' });
    expect(fu.status).toBe(200);
    const req = await (await w.as('coord')).get(`/requests/${requestId}`);
    expect(req.body.lines.some((l: any) => l.status === 'pending' && l.problem.includes('complaint'))).toBe(true);
    const doc = (await (await w.as('coord')).get(`/jobs/${jobId}`)).body.documents.find((d: any) => d.kind === 'calibration_certificate');
    expect(doc.status).toBe('issued'); // original issued certificate untouched
  }, 60_000);

  it('a client contact is added by staff with designations; it has no login and cannot be activated into one', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const n = await coord.post(`/clients/${w.fx.orgA}/contacts`, {
      full_name: 'New Nurse',
      email: 'new@hospital-a.test',
      designations: [{ kind: 'requester', site_id: w.fx.siteAMain, basis: 'Memo 12-2026 (fictional)', effective_from: '2026-12-01' }],
    });
    expect(n.status).toBe(201);
    // No client nominations route, and no activation of a contact into a login.
    expect((await coord.post('/portal/nominations', { email: 'x@hospital-a.test', full_name: 'X', kinds: ['approver'], basis: 'x', effective_from: '2026-12-01' })).status).toBe(404);
    const act = await coord.post(`/admin/users/${n.body.id}/activate`, { verification: 'Called hospital admin office to confirm memo' });
    expect(act.status).toBe(200);
    expect(act.body).toEqual({ ok: true, login: false });
    expect((await (await w.as('admin')).post(`/admin/users/${n.body.id}/reset-password`, {})).status).toBe(409);
    const [row] = await w.db.tx((q) => q.query<{ password_hash: string | null }>('select password_hash from users where id = $1', [n.body.id]));
    expect(row!.password_hash).toBeNull();
    const detail = await coord.get(`/clients/${w.fx.orgA}`);
    const c = detail.body.contacts.find((x: any) => x.id === n.body.id);
    expect(c.full_name).toBe('New Nurse');
  }, 60_000);
});

describe('correction before issue (docs/17)', () => {
  it('a reviewed result can be sent back before issue, keeping the approved version; after issue only an amendment corrects it', async () => {
    const w = await makeWorld();
    const { jobId, tech } = await startedJob(w);
    expect((await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w))).status).toBe(200);
    const reviewer = await w.as('reviewer');
    expect((await reviewer.post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);
    // Technicians cannot reopen; a reason is required.
    expect((await tech.post(`/jobs/${jobId}/reopen-for-correction`, { reason: 'x' })).status).toBe(403);
    expect((await reviewer.post(`/jobs/${jobId}/reopen-for-correction`, { reason: '' })).status).toBe(422);
    const signatory = await w.as('signatory');
    expect((await signatory.get(`/jobs/${jobId}`)).body.actions).toContain('reopen');
    const back = await signatory.post(`/jobs/${jobId}/reopen-for-correction`, { reason: 'Serial number on the draft does not match the label' });
    expect(back.status).toBe(200);
    const job = await reviewer.get(`/jobs/${jobId}`);
    expect(job.body.job.status).toBe('returned_for_correction');
    expect(job.body.job.standing_outcome).toBeNull();
    expect(job.body.results[0].status).toBe('returned');
    expect(job.body.results[0].reviews.map((r: any) => r.decision)).toEqual(['approve', 'return']);
    // Corrected version, reviewed and issued; then reopening is refused (amendment path only).
    expect((await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w))).status).toBe(200);
    expect((await reviewer.post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await signatory.post(`/jobs/${jobId}/issue-document`, {})).status).toBe(201);
    expect((await signatory.get(`/jobs/${jobId}`)).body.actions).not.toContain('reopen');
    const late = await reviewer.post(`/jobs/${jobId}/reopen-for-correction`, { reason: 'Too late' });
    expect(late.status).toBe(409);
  }, 60_000);
});
