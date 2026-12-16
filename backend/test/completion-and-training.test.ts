import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, signCompletion, type World } from './helpers';

/*
 * Closure rule (docs/28, docs/34): a job closes when its real obligations are met (reviewed signed Service Sheet on site,
 * issued documents sent or handed over, signed return form for a workshop unit), or with an attributable exception that
 * is never shown as signed. The generic completion form is retired. Training (docs/09 §7): a registration is not a seat, payment,
 * attendance or certificate.
 */

async function reviewedAndIssued(w: World, pumps = [0]) {
  const rid = await requestCalibration(w, pumps);
  const { jobIds } = await authorizeByQuotation(w, rid);
  const coord = await w.as('coord');
  const tech = await w.as('tech1');
  for (const id of jobIds) {
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech.post(`/jobs/${id}/start`);
    await tech.post(`/jobs/${id}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${id}/review`, { decision: 'approve' });
    expect((await (await w.as('signatory')).post(`/jobs/${id}/issue-document`, {})).status).toBe(201);
  }
  return { requestId: rid, jobIds };
}

const checks = { complete_page: true, matches_form_number: true, signature_and_date_present: true };

describe('closure obligations (no completion form)', () => {
  it('docs/34: the completion form is retired — refused, never required; an accepted earlier one stays valid history', async () => {
    const w = await makeWorld();
    const { jobIds } = await reviewedAndIssued(w, [0, 1]);
    const [a, b] = jobIds as [string, string];
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    // Never prepared again, whatever the role.
    const f = await coord.post('/completion/forms', { job_ids: [a] });
    expect(f.status).toBe(409);
    expect(f.body.error.code).toBe('completion_form_retired');
    // The setting can no longer bring it back.
    expect((await (await w.as('admin')).put('/admin/settings', { work_acknowledgment_evidence: 'completion_form' })).status).toBe(422);
    // Closure lists the real obligations only: the Signed Service Sheet review and sending the report. No completion
    // form, no completion check, no client receipt.
    const gaps = (await coord.get(`/jobs/${a}`)).body.closure_gaps.join(' | ');
    expect(gaps).toMatch(/Signed service sheet .*waiting for review/);
    expect(gaps).toMatch(/Send CAL-/);
    expect(gaps).not.toMatch(/completion form|completion check|receipt/i);
    const steps = (await coord.get(`/jobs/${a}`)).body.completion_state.progress.map((x: any) => x.label);
    expect(steps).toContain('Signed Service Sheet');
    expect(steps).toContain('Closed by the Service manager');
    expect(steps.join()).not.toMatch(/Completion check|Completion form|Documents received/);
    // An earlier-process form accepted for job b (history) still acknowledges b's work; an OPEN one would not be asked for.
    await w.db.tx(async (q) => {
      const [x] = await q.query<{ id: string }>(
        `insert into completion_forms (number, client_org_id, site_id, request_id, template_revision, content, content_hash, generated_by, generated_at, status, accepted_at)
         select 'CF-2026-99997', j.client_org_id, j.site_id, j.request_id, 'CF-TPL rev 1', '{"jobs":[]}', 'x', $2, now(), 'accepted', now() from service_jobs j where j.id = $1 returning id`,
        [b, w.fx.users.coord],
      );
      await q.query('insert into completion_form_jobs (form_id, job_id) values ($1,$2)', [x!.id, b]);
      // Its pending sheet scan is voided so only the earlier form remains (what an earlier job looks like).
      await q.query(`update completion_forms f set status = 'void', void_reason = 'test' from completion_form_jobs fj where fj.form_id = f.id and fj.job_id = $1 and f.kind = 'service_sheet'`, [b]);
    });
    const db = (await coord.get(`/jobs/${b}`)).body;
    expect(db.closure_gaps.join(' ')).not.toMatch(/service sheet/i);
    expect(db.completion_state.progress.find((x: any) => x.key === 'signed')).toMatchObject({ state: 'done', note: expect.stringContaining('CF-2026-99997') });
    // Recording the hand-over of the certificate is then all that is left; the Service manager closes.
    const doc = db.documents.find((x: any) => x.status === 'issued');
    expect((await coord.post('/deliveries', { document_id: doc.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', recipient_detail: 'BME office', delivered_at: w.clock.now.toISOString(), note: 'Printed copy' })).status).toBe(201);
    expect((await coord.get(`/jobs/${b}`)).body.closure_gaps).toEqual([]);
    expect((await ops.post(`/jobs/${b}/close`)).status).toBe(200);
  }, 120_000);

  it('exception closure needs a reason (and optional evidence), is audited, and never shows as signed', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobIds } = await reviewedAndIssued(w, [2]);
    const coord = await w.as('coord');
    const jobId = jobIds[0]!;
    expect((await (await w.as('ops')).post(`/jobs/${jobId}/close-with-exception`, { reason: 'No signature' })).status).toBe(422);
    expect((await (await w.as('tech1')).post(`/jobs/${jobId}/close-with-exception`, { reason: 'Client office closed for the holidays; no signatory available' })).status).toBe(403);
    const memo = await coord.upload('job', jobId, PDF_BYTES, 'memo.pdf');
    const r = await (await w.as('ops')).post(`/jobs/${jobId}/close-with-exception`, { reason: 'Client office closed for the holidays; no signatory available', evidence_file_id: memo.body.id });
    expect(r.status).toBe(200);
    const d = (await coord.get(`/jobs/${jobId}`)).body;
    expect(d.job.status).toMatch(/closed/);
    expect(d.events.some((e: any) => /no client-signed completion evidence/i.test(e.note ?? ''))).toBe(true);
    expect((d.completion ?? []).some((f: any) => f.status === 'accepted')).toBe(false);
    const [a] = await w.db.tx((q) => q.query<any>(`select data from audit_logs where record_id = $1 and action = 'job.closed_with_exception'`, [jobId]));
    expect(a.data.client_signed).toBe(false);
  }, 120_000);

});

/* ------------------------------------------------------------------ training */

const reg = (w: World, over: Record<string, unknown> = {}) => ({
  booking_type: 'individual',
  contact_name: 'Ira Individual',
  contact_email: 'ira@example-clinic.test',
  participants: [{ full_name: 'Ira Individual', email: 'ira@example-clinic.test', profession: 'Nurse' }],
  idempotency_key: randomUUID(),
  website: '',
  form_started_at: w.clock.now.getTime() - 90_000,
  consent: true,
  ...over,
});

async function register(w: World, sessionId: string, payload: Record<string, unknown>) {
  const res = await w.app.request(`/api/v1/public/training/${sessionId}/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(payload) });
  return { status: res.status, body: (await res.json()) as any };
}

describe('native training: public registration and internal management', () => {
  let w: World;
  let sid: string;
  beforeAll(async () => {
    w = await makeWorld({ completionFormPolicy: true });
    sid = w.fx.trainingSession;
  });

  it('public list shows the session and seats only; registration is honest and not a confirmed seat', async () => {
    const list = await w.app.request('/api/v1/public/training');
    const body = (await list.json()) as any;
    const s = body.items.find((x: any) => x.id === sid);
    expect(s).toMatchObject({ capacity: 3, seats_left: 3, registration_open: true });
    expect(JSON.stringify(body)).not.toMatch(/@provider\.test|participants|contact_email/);
    // Consent, honeypot and timing are required.
    expect((await register(w, sid, reg(w, { consent: false }))).status).toBe(422);
    expect((await register(w, sid, reg(w, { website: 'http://spam.test' }))).status).toBe(422);
    expect((await register(w, sid, reg(w, { form_started_at: w.clock.now.getTime() - 200 }))).status).toBe(422);
    const payload = reg(w);
    const r = await register(w, sid, payload);
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('pending');
    expect(r.body.reference).toMatch(/^TRN-/);
    // The same submit again returns the same reference; nothing is duplicated.
    const again = await register(w, sid, payload);
    expect(again.body.reference).toBe(r.body.reference);
    // Same e-mail on a new submit: duplicate protection.
    const dup = await register(w, sid, reg(w));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('duplicate_registration');
    // Acknowledgment says the seat is NOT confirmed; a company alert is queued.
    const mails = await w.db.tx((q) => q.query<any>(`select category, to_addresses, body_text from email_outbox where subject like $1`, [`%${r.body.reference}%`]));
    expect(mails.map((m) => m.category).sort()).toEqual(['internal_alert', 'training']);
    expect(mails.find((m) => m.category === 'training').body_text).toContain('NOT yet confirmed');
  });

  it('capacity, waitlist, confirmation, cancellation, payment note and on-behalf booking', async () => {
    const coord = await w.as('coord');
    expect((await (await w.as('tech1')).get('/training/sessions')).status).toBe(403);
    const org = await register(w, sid, reg(w, {
      booking_type: 'organization', organization_name: 'Example Clinic (fictional)', contact_name: 'Olga Org', contact_email: 'olga@example-clinic.test',
      participants: [{ full_name: 'P One', email: 'p1@example-clinic.test' }, { full_name: 'P Two', email: 'p2@example-clinic.test' }],
    }));
    expect(org.body.status).toBe('pending');
    const detail = async () => (await coord.get(`/training/sessions/${sid}`)).body;
    const find = async (ref: string) => (await detail()).bookings.find((b: any) => b.reference === ref);
    const orgB = await find(org.body.reference);
    expect((await coord.post(`/training/bookings/${orgB.id}/status`, { status: 'confirmed' })).status).toBe(200);
    // 2 of 3 seats confirmed. A 2-person registration now goes to the waitlist; confirming it is refused.
    const big = await register(w, sid, reg(w, { booking_type: 'organization', organization_name: 'Other Clinic (fictional)', contact_name: 'Bo', contact_email: 'bo@other.test', participants: [{ full_name: 'Q1', email: 'q1@other.test' }, { full_name: 'Q2', email: 'q2@other.test' }] }));
    expect(big.body.status).toBe('waitlisted');
    const bigB = await find(big.body.reference);
    const refused = await coord.post(`/training/bookings/${bigB.id}/status`, { status: 'confirmed' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('capacity');
    // Cancelling needs a reason and frees the seats; then the waitlisted booking can be confirmed.
    expect((await coord.post(`/training/bookings/${orgB.id}/status`, { status: 'cancelled' })).status).toBe(422);
    expect((await coord.post(`/training/bookings/${orgB.id}/status`, { status: 'cancelled', reason: 'Clinic withdrew (fictional)' })).status).toBe(200);
    expect((await coord.post(`/training/bookings/${bigB.id}/status`, { status: 'confirmed' })).status).toBe(200);
    const conf = await w.db.tx((q) => q.query<any>(`select body_text from email_outbox where category = 'training' and record_id = $1 order by created_at desc limit 1`, [bigB.id]));
    expect(conf[0].body_text.toLowerCase()).toContain('confirm');
    // Confirmation is not payment.
    expect((await find(big.body.reference)).payment_status).toBe('not_recorded');
    expect((await coord.post(`/training/bookings/${bigB.id}/payment`, { payment_status: 'paid' })).status).toBe(422);
    expect((await coord.post(`/training/bookings/${bigB.id}/payment`, { payment_status: 'paid', payment_note: 'OR 0001 (fictional)' })).status).toBe(200);
    // A phone registration is encoded by staff with its channel.
    const phone = await coord.post(`/training/sessions/${sid}/bookings`, { channel: 'phone', booking_type: 'individual', contact_name: 'Pia Phone', contact_email: 'pia@example.test', participants: [{ full_name: 'Pia Phone', email: 'pia@example.test' }] });
    expect(phone.status).toBe(201);
    expect((await find(phone.body.reference)).channel).toBe('phone');
    expect((await coord.post(`/training/sessions/${sid}/bookings`, { booking_type: 'individual', contact_name: 'X', contact_email: 'x@example.test', participants: [{ full_name: 'X', email: 'x@example.test' }] })).status).toBe(422);
  });

  it('attendance from the first day, completion only after attendance; spreadsheet-safe export', async () => {
    const coord = await w.as('coord');
    const evil = await register(w, sid, reg(w, { contact_name: 'Eve', contact_email: 'eve@example.test', participants: [{ full_name: '=HYPERLINK("http://x.test","click")', email: 'eve@example.test' }] }));
    expect(evil.status).toBe(201);
    let d = (await coord.get(`/training/sessions/${sid}`)).body;
    const conf = d.bookings.find((b: any) => b.status === 'confirmed');
    const p = conf.participants[0];
    expect((await coord.post(`/training/participants/${p.id}/record`, { attendance: 'attended', completion: 'not_recorded' })).status).toBe(409); // before the session
    // A pending (unconfirmed) seat gets no attendance.
    const pend = d.bookings.find((b: any) => b.reference === evil.body.reference);
    w.clock.now = new Date('2027-01-20T02:00:00Z');
    w.signOutAll();
    const coord2 = await w.as('coord');
    expect((await coord2.post(`/training/participants/${pend.participants[0].id}/record`, { attendance: 'attended', completion: 'not_recorded' })).status).toBe(409);
    expect((await coord2.post(`/training/participants/${p.id}/record`, { attendance: 'absent', completion: 'completed' })).status).toBe(422);
    expect((await coord2.post(`/training/participants/${p.id}/record`, { attendance: 'attended', completion: 'completed', completion_note: 'Completed all modules' })).status).toBe(200);
    d = (await coord2.get(`/training/sessions/${sid}`)).body;
    expect(d.bookings.find((b: any) => b.id === conf.id).participants[0]).toMatchObject({ attendance: 'attended', completion: 'completed' });
    const csv = await coord2.get(`/training/sessions/${sid}/participants.csv`);
    expect(csv.status).toBe(200);
    const text = Buffer.isBuffer(csv.body) ? csv.body.toString() : typeof csv.body === 'string' ? csv.body : await csv.raw.text();
    expect(text).toContain(`"'=HYPERLINK(`);
    expect(text).not.toMatch(/(^|,)"=HYPERLINK/m);
  });
});
