import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderPdf, type DocModel } from '../src/pdf/render';
import { PASSWORD, PDF_BYTES, calibrationResult, makeWorld, type World } from './helpers';

/* Public intake (PROJECT_BRIEF §0 items 2–3, §14 scenarios 43–48), "before work" printouts and
 * scenarios 27, 49 and 50. All names and addresses are fictional. */

type Ws = World;

async function publicPost(w: Ws, path: string, payload: Record<string, unknown>, files: { name: string; bytes: Buffer }[] = []) {
  let res: Response;
  if (files.length) {
    const fd = new FormData();
    fd.set('payload', JSON.stringify(payload));
    for (const f of files) fd.append('files', new File([new Uint8Array(f.bytes)], f.name));
    res = await w.app.request(`/api/v1/public${path}`, { method: 'POST', headers: { 'x-bsp-request': '1' }, body: fd });
  } else {
    res = await w.app.request(`/api/v1/public${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(payload) });
  }
  return { status: res.status, body: (await res.json()) as any };
}

const anti = (w: Ws) => ({ idempotency_key: randomUUID(), website: '', form_started_at: w.clock.now.getTime() - 90_000 });

const inquiry = (w: Ws, over: Record<string, unknown> = {}) => ({
  organization_name: 'Sample General Hospital (fictional)',
  site_name: 'Main Building',
  address: '1 Example Road, Quezon City',
  contact_name: 'Dana Dela Cruz',
  contact_position: 'Biomedical Engineering Head',
  contact_email: 'dana@sample-hospital.test',
  contact_phone: '+63 2 0000 1111',
  preferred_location: 'on_site',
  preferred_schedule: 'Weekdays after 1 PM',
  message: 'Annual calibration and one repair.',
  lines: [
    { service_type: 'calibration', equipment_description: 'Infusion pump', manufacturer: 'DemoMed', model: 'IP-100', qty: 2 },
    { service_type: 'repair', equipment_description: 'Patient monitor', serial_no: 'PM-9', qty: 1, problem: 'No display' },
  ],
  ...anti(w),
  ...over,
});

const application = (w: Ws, over: Record<string, unknown> = {}) => ({
  organization_name: 'Sample General Hospital (fictional)',
  site_name: 'Main Building',
  applicant_name: 'Dana Dela Cruz',
  applicant_position: 'Biomedical Engineering Head',
  email: 'dana@sample-hospital.test',
  designation_basis: 'Office Order 2026-014 (fictional)',
  requested_kinds: ['requester', 'receiver'],
  ...anti(w),
  ...over,
});

async function loginRaw(w: Ws, email: string, password: string) {
  const res = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email, password }) });
  return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

async function rawGet(w: Ws, path: string, cookie = '') {
  const res = await w.app.request(`/api/v1${path}`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? ((await res.json()) as any) : null };
}

const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;

describe('public inquiry → provider inbox (scenarios 43–45)', () => {
  let w: Ws;
  beforeAll(async () => {
    w = await makeWorld();
  });

  it('one submit creates one record; a repeated submit returns the same reference only', async () => {
    const payload = inquiry(w);
    const a = await publicPost(w, '/inquiries', payload);
    expect(a.status).toBe(201);
    expect(a.body.reference).toMatch(/^INQ-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(Object.keys(a.body)).toEqual(['reference']); // nothing stored is echoed back
    const again = await publicPost(w, '/inquiries', payload);
    expect(again.status).toBe(200);
    expect(again.body.reference).toBe(a.body.reference);
    const [n] = await w.db.tx((q) => q.query<{ n: number }>('select count(*)::int as n from inquiries where contact_email = $1', ['dana@sample-hospital.test']));
    expect(n!.n).toBe(1);
    // Lands in the provider inbox automatically and notifies coordinators.
    const coord = await w.as('coord');
    const inbox = await coord.get('/inquiries?status=new');
    const row = inbox.body.items.find((i: any) => i.reference === a.body.reference);
    expect(Number(row.units)).toBe(3);
    const notes = await coord.get('/notifications');
    expect(JSON.stringify(notes.body)).toContain(a.body.reference);
  });

  it('anonymous visitors get nothing back; staff without inbox permission cannot open it (scenario 44)', async () => {
    expect((await rawGet(w, '/inquiries')).status).toBe(401);
    const getPublic = await w.app.request('/api/v1/public/inquiries');
    expect([401, 404, 405]).toContain(getPublic.status); // never returns stored data
    const tech = await w.as('tech1');
    expect((await tech.get('/inquiries')).status).toBe(403);
    // No CSRF header → refused even for public forms.
    const noCsrf = await w.app.request('/api/v1/public/inquiries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(inquiry(w)) });
    expect(noCsrf.status).toBe(403);
  });

  it('rejects bots and bad input: honeypot, too-fast submit, no lines, non-PDF/image files', async () => {
    expect((await publicPost(w, '/inquiries', inquiry(w, { website: 'http://spam.test' }))).status).toBe(422);
    expect((await publicPost(w, '/inquiries', inquiry(w, { form_started_at: w.clock.now.getTime() - 500 }))).status).toBe(422);
    expect((await publicPost(w, '/inquiries', inquiry(w, { lines: [] }))).status).toBe(422);
    const exe = await publicPost(w, '/inquiries', inquiry(w), [{ name: 'quote.exe', bytes: Buffer.from('MZ\x90\x00not a pdf') }]);
    expect(exe.status).toBe(422);
    const tooMany = await publicPost(w, '/inquiries', inquiry(w), [1, 2, 3, 4].map((i) => ({ name: `p${i}.pdf`, bytes: PDF_BYTES })));
    expect(tooMany.status).toBe(422);
  });

  it('attachments stay internal: not downloadable publicly or by staff without inbox permission', async () => {
    const r = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'files@sample-hospital.test' }), [{ name: 'equipment-list.pdf', bytes: PDF_BYTES }]);
    expect(r.status).toBe(201);
    const [f] = await w.db.tx((q) => q.query<{ id: string; visibility: string; client_org_id: string | null; kind: string }>(
      `select f.* from files f join inquiries i on i.id = f.owner_id where f.owner_kind = 'inquiry' and i.reference = $1`, [r.body.reference]));
    expect(f).toMatchObject({ visibility: 'internal', client_org_id: null, kind: 'public_upload_unverified' });
    expect((await (await w.as('coord')).get(`/files/${f!.id}`)).status).toBe(200);
    expect((await (await w.as('tech1')).get(`/files/${f!.id}`)).status).toBe(404);
    expect((await (await w.as('admin')).get(`/files/${f!.id}`)).status).toBe(404);
    expect((await rawGet(w, `/files/${f!.id}`)).status).toBe(401);
  });

  it('converts without retyping: lines carried over, linked units and unknown units, verification recorded (scenario 45)', async () => {
    const coord = await w.as('coord');
    const sub = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'convert@sample-hospital.test', organization_name: 'Hospital A (as typed by visitor)' }));
    const list = await coord.get('/inquiries');
    const id = list.body.items.find((i: any) => i.reference === sub.body.reference).id;
    const detail = await coord.get(`/inquiries/${id}`);
    const [calLine, repLine] = detail.body.lines;
    // Never auto-linked by name: nothing is attached to a client until a coordinator verifies it.
    expect(detail.body.inquiry.client_org_id).toBeNull();
    const noNote = await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: '' });
    expect(noNote.status).toBe(422);
    const foreign = await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'Called back the hospital', links: { [calLine.id]: [w.fx.pumpsB[0]] } });
    expect(foreign.status).toBe(422);
    const conv = await coord.post(`/inquiries/${id}/convert`, {
      client_org_id: w.fx.orgA,
      site_id: w.fx.siteAMain,
      verification_note: 'Called the hospital trunk line; BME head confirmed the inquiry',
      links: { [calLine.id]: [w.fx.pumpsA[4]] },
    });
    expect(conv.status).toBe(201);
    expect(conv.body.lines).toBe(3);
    expect((await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'again' })).status).toBe(409);

    const req = await coord.get(`/requests/${conv.body.request_id}`);
    expect(req.body.request.channel).toBe('web_inquiry');
    expect(req.body.request.inquiry_reference).toBe(sub.body.reference);
    expect(req.body.request.requester_name).toContain('Dana Dela Cruz');
    expect(req.body.request.channel_evidence).toContain('Called the hospital trunk line');
    expect(req.body.lines.filter((l: any) => l.equipment_id === w.fx.pumpsA[4])).toHaveLength(1);
    expect(req.body.lines.filter((l: any) => !l.equipment_id && l.service_type === 'calibration')).toHaveLength(1);
    expect(req.body.lines.find((l: any) => l.service_type === 'repair').unknown_equipment.serial_no).toBe('PM-9');
    expect(repLine.problem).toBe('No display');
    // The submitted inquiry is evidence: it cannot be rewritten.
    await expect(w.db.tx((q) => q.query(`update inquiries set contact_name = 'x' where id = $1`, [id]))).rejects.toThrow(/immutable/);

    // No account was created and no contact linked by e-mail or name: the requester is named, not a login.
    expect(req.body.request.requested_by_user_id ?? null).toBeNull();
    const [acc] = await w.db.tx((q) => q.query<{ n: number }>(`select count(*)::int as n from users where lower(email) = 'convert@sample-hospital.test'`));
    expect(acc!.n).toBe(0);

    // Encoders cannot fake the web channel.
    const fake = await coord.post('/requests', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, channel: 'web_inquiry', channel_evidence: 'x', requester_name: 'x', description: 'x', lines: [{ equipment_id: w.fx.pumpsA[5], service_type: 'repair' }] });
    expect(fake.status).toBe(422);
  });

  it('closing or asking for clarification needs a reason', async () => {
    const coord = await w.as('coord');
    const sub = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'close@sample-hospital.test' }));
    const id = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === sub.body.reference).id;
    expect((await coord.post(`/inquiries/${id}/status`, { status: 'closed' })).status).toBe(422);
    expect((await coord.post(`/inquiries/${id}/status`, { status: 'closed', reason: 'Outside service area' })).status).toBe(200);
    expect((await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'x' })).status).toBe(409);
  });
});

describe('contacts are not accounts; retired account applications (scenarios 45–47)', () => {
  it('an inquiry links to a contact only when staff choose that contact; a matching e-mail never links or creates anything', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    // Same e-mail as Hospital A's existing requester contact.
    const inq = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'requester@hospital-a.test', organization_name: 'Hospital A' }));
    expect(inq.status).toBe(201);
    const inqId = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === inq.body.reference).id;
    expect((await coord.get(`/inquiries/${inqId}`)).body.inquiry.client_org_id).toBeNull();
    // A contact of another client cannot be chosen as requester.
    const [bContact] = await w.db.tx((q) => q.query<{ id: string }>(`select id from users where email = 'requester@hospital-b.test'`));
    expect((await coord.post(`/inquiries/${inqId}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'Verified by call', requester_contact_id: bContact!.id })).status).toBe(422);
    const conv = await coord.post(`/inquiries/${inqId}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'Verified by call' });
    expect(conv.status).toBe(201);
    const req = (await coord.get(`/requests/${conv.body.request_id}`)).body.request;
    expect(req.requested_by_user_id ?? null).toBeNull(); // not linked by the matching e-mail
    // Choosing the contact explicitly is what links it.
    const inq2 = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'requester@hospital-a.test' }));
    const id2 = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === inq2.body.reference).id;
    const conv2 = await coord.post(`/inquiries/${id2}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'Verified by call', requester_contact_id: w.fx.users.aRequester });
    expect(conv2.status).toBe(201);
    expect((await coord.get(`/requests/${conv2.body.request_id}`)).body.request.requested_by_user_id).toBe(w.fx.users.aRequester);
    // No login exists for the contact.
    expect((await loginRaw(w, 'requester@hospital-a.test', PASSWORD)).status).toBe(401);
  }, 60_000);

  it('a new client can be created from the inquiry without retyping; nothing becomes an account', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const inq = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'dana@new-clinic.test', organization_name: 'New Clinic (fictional)' }));
    const id = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === inq.body.reference).id;
    const both = await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'x', new_client: { code: 'NEWCL', name: 'New Clinic (fictional)', site_name: 'Main' } });
    expect(both.status).toBe(422);
    const conv = await coord.post(`/inquiries/${id}/convert`, { verification_note: 'Called the clinic back on its listed number', new_client: { code: 'NEWCL', name: 'New Clinic (fictional)', kind: 'clinic', site_name: 'Main', address: '2 Example St (fictional)' } });
    expect(conv.status).toBe(201);
    const [n] = await w.db.tx((q) => q.query<{ n: number }>(`select count(*)::int as n from users where lower(email) = 'dana@new-clinic.test'`));
    expect(n!.n).toBe(0);
    const dup = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'other@new-clinic.test' }));
    const id2 = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === dup.body.reference).id;
    expect((await coord.post(`/inquiries/${id2}/convert`, { verification_note: 'x', new_client: { code: 'NEWCL', name: 'Again', site_name: 'Main' } })).status).toBe(422);
  }, 60_000);

  it('former account applications: no public form and no staff pages; existing rows are kept as data', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const app = await publicPost(w, '/applications', application(w));
    expect([401, 404]).toContain(app.status); // not served
    const [n] = await w.db.tx((q) => q.query<{ n: number }>('select count(*)::int as n from account_applications'));
    expect(n!.n).toBe(0);
    // An older application row (inserted directly here) stays in the database; nothing in the API serves or changes it.
    const [row] = await w.db.tx((q) =>
      q.query<{ id: string }>(
        `insert into account_applications (reference, organization_name, applicant_name, applicant_position, email, designation_basis, requested_kinds, idempotency_key)
         values ('APP-OLD00-00001', 'Hospital A', 'Old Applicant', 'Nurse', 'old@hospital-a.test', 'Memo (fictional)', '{requester}', 'old-key-1') returning id`,
      ),
    );
    expect((await coord.get(`/applications/${row!.id}`)).status).toBe(404);
    expect((await coord.post(`/applications/${row!.id}/reject`, { reason: 'x' })).status).toBe(404);
    const [kept] = await w.db.tx((q) => q.query<{ n: number }>('select count(*)::int as n from account_applications'));
    expect(kept!.n).toBe(1);
  }, 60_000);

  it('rate limits per e-mail and per address (scenario 48)', async () => {
    const w = await makeWorld();
    for (let i = 0; i < 5; i++) expect((await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'flood@spam.test' }))).status).toBe(201);
    expect((await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'flood@spam.test' }))).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await publicPost(w, '/inquiries', inquiry(w, { contact_email: `x${i}@spam.test` }))).status).toBe(201);
    expect((await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'fresh@spam.test' }))).status).toBe(429); // 10 per hour per address
    w.clock.now = new Date(w.clock.now.getTime() + 61 * 60_000);
    w.signOutAll();
    expect((await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'fresh@spam.test' }))).status).toBe(201);
  }, 60_000);
});

const onBehalf = (w: Ws) => ({ client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester });

describe('printouts, contacts without login, failed follow-up, PM report, long tables', () => {
  it('request record PDF for staff in scope; worksheet PDF only for the work order’s people', async () => {
    const w = await makeWorld();
    const req = await w.as('coord');
    const r = await req.post('/requests', { ...onBehalf(w), site_id: w.fx.siteAMain, description: 'PM of pumps', lines: [0, 1].map((i) => ({ equipment_id: w.fx.pumpsA[i], service_type: 'pm', service_location: 'on_site' })) });
    const coord = await w.as('coord');
    const lines = (await coord.get(`/requests/${r.body.id}`)).body.lines.map((l: any) => l.id);
    const auth = await coord.post(`/requests/${r.body.id}/authorize-by-contract`, { line_ids: lines, contract_id: w.fx.contractA });
    expect(auth.status).toBe(200);
    const jobs = (await coord.get(`/jobs?request_id=${r.body.id}`)).body.items;
    await coord.post(`/jobs/${jobs[0].id}/assign`, { assignee_user_id: w.fx.users.tech2 });

    const pdf = await req.get(`/requests/${r.body.id}/request.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.raw.headers.get('content-type')).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await w.app.request(`/api/v1/requests/${r.body.id}/request.pdf`)).status).toBe(401);
    const ws = await (await w.as('tech2')).get(`/jobs/${jobs[0].id}/worksheet.pdf`);
    expect(ws.status).toBe(200);
    expect((ws.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // A technician not on the work order gets nothing.
    expect((await (await w.as('tech1')).get(`/jobs/${jobs[0].id}/worksheet.pdf`)).status).toBe(404);
    expect((await coord.get(`/jobs/${jobs[0].id}`)).body.job.assignee_name).toBeTruthy();
  }, 60_000);

  it('PM work issues a service report, never a calibration certificate (scenario 50)', async () => {
    const w = await makeWorld();
    const req = await w.as('coord');
    const r = await req.post('/requests', { ...onBehalf(w), site_id: w.fx.siteAMain, description: 'PM', lines: [{ equipment_id: w.fx.pumpsA[2], service_type: 'pm', service_location: 'on_site' }] });
    const coord = await w.as('coord');
    const line = (await coord.get(`/requests/${r.body.id}`)).body.lines[0].id;
    expect((await coord.post(`/requests/${r.body.id}/authorize-by-contract`, { line_ids: [line], contract_id: w.fx.contractA })).status).toBe(200);
    const jobId = (await coord.get(`/jobs?request_id=${r.body.id}`)).body.items[0].id;
    expect((await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech2 })).status).toBe(200);
    const tech = await w.as('tech2');
    expect((await tech.post(`/jobs/${jobId}/start`)).status).toBe(200);
    const pmResult = {
      service_date: '2026-12-07',
      procedure_id: w.fx.procPm,
      findings: 'Clean, battery holds charge.',
      work_performed: 'Cleaning and battery check per checklist.',
      checklist_answers: [{ key: 'clean', value: 'pass' }, { key: 'battery', value: 'pass' }],
      outcome: 'pass',
    };
    // D1 (docs/11): a PM result states the post-service verification.
    const missing = await tech.post(`/jobs/${jobId}/submit`, pmResult);
    expect(missing.status).toBe(422);
    expect(JSON.stringify(missing.body)).toContain('post-service verification');
    const sub = await tech.post(`/jobs/${jobId}/submit`, { ...pmResult, verification: { status: 'performed', method: 'Functional test per checklist', summary: 'Runs at all rates; alarms sound.' } });
    expect(sub.status).toBe(200);
    const [stored] = await w.db.tx((q) => q.query<{ verification: any }>('select verification from work_results where job_id = $1', [jobId]));
    expect(stored!.verification).toMatchObject({ status: 'performed', summary: 'Runs at all rates; alarms sound.' });
    expect((await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);
    const issued = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
    expect(issued.status).toBe(201);
    expect(issued.body.number).not.toMatch(/^CAL-/);
    const [d] = await w.db.tx((q) => q.query<{ kind: string }>('select kind from documents where id = $1', [issued.body.id]));
    expect(d!.kind).toBe('service_report');
  }, 60_000);

  it('a failed calibration proposes a follow-up line but authorizes and bills nothing (scenario 49)', async () => {
    const w = await makeWorld();
    const req = await w.as('coord');
    const r = await req.post('/requests', { ...onBehalf(w), site_id: w.fx.siteAMain, description: 'Calibration', lines: [{ equipment_id: w.fx.pumpsA[3], service_type: 'calibration', service_location: 'on_site' }] });
    // Authorize the calibration through a PO recorded for a client approver contact (contacts have no login).
    const coord = await w.as('coord');
    const contact = await coord.post(`/clients/${w.fx.orgA}/contacts`, {
      email: 'po-approver@hospital-a.test',
      full_name: 'Paula Approver',
      position_title: 'Chief Administrative Officer',
      designations: [{ kind: 'approver', site_id: null, basis: 'Board Resolution 2026-07 (fictional)', effective_from: '2026-01-01' }],
    });
    expect(contact.status).toBe(201);
    expect(contact.body.temporary_password).toBeUndefined();
    expect((await loginRaw(w, 'po-approver@hospital-a.test', 'whatever-password-1')).status).toBe(401);

    expect((await coord.post(`/requests/${r.body.id}/scope`)).status).toBe(200);
    const sales = await w.as('commercial');
    const qt = await sales.post(`/quotations/from-request/${r.body.id}`, {});
    const rev = (await sales.get(`/quotations/${qt.body.id}`)).body.revisions[0];
    await sales.put(`/quotations/revisions/${rev.id}`, { valid_until: '2026-12-31', terms: 'Net 30 (fictional)', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 250000 })) });
    expect((await sales.post(`/quotations/revisions/${rev.id}/issue`)).status).toBe(200);
    const evidence = await sales.upload('quotation_revision', rev.id, PDF_BYTES, 'po.pdf', 'purchase_order');
    expect(evidence.status).toBe(201);
    const [authority] = await w.db.tx((q) => q.query<{ id: string }>(`select id from client_authorities where user_id = $1 and kind = 'approver'`, [contact.body.id]));
    const rec = await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', channel: 'courier', decision_date: '2026-12-07', authority_id: authority!.id, po_number: 'PO-A-778', evidence_file_id: evidence.body.id });
    expect(rec.status).toBe(200);

    const jobId = (await coord.get(`/jobs?request_id=${r.body.id}`)).body.items[0].id;
    await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobId}/start`);
    const fail = await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w, { outcome: 'fail', readings: [{ parameter: 'Flow rate', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', as_found: '86.0', limit_text: 'per approved method', result: 'fail' }], recommendation: 'Repair and recalibrate' }));
    expect(fail.status).toBe(200);
    const billingBefore = (await (await w.as('billing')).get('/billing')).body.items.length;
    expect((await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);

    const detail = await coord.get(`/requests/${r.body.id}`);
    const followUps = detail.body.lines.filter((l: any) => l.problem.startsWith('Follow-up'));
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toMatchObject({ status: 'pending', service_type: 'repair', job_id: null });
    expect((await (await w.as('billing')).get('/billing')).body.items.length).toBe(billingBefore); // nothing billed
    const jobsNow = (await coord.get(`/jobs?request_id=${r.body.id}`)).body.items;
    expect(jobsNow).toHaveLength(1); // no repair job was created
    // The PM contract does not cover repair: the follow-up cannot ride on it.
    const viaContract = await coord.post(`/requests/${r.body.id}/authorize-by-contract`, { line_ids: [followUps[0].id], contract_id: w.fx.contractA });
    expect(viaContract.status).toBe(422);
    expect(viaContract.body.error.message).toContain('does not cover');
  }, 60_000);

  it('long tables continue on further pages with headers (scenario 27)', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const big = await publicPost(w, '/inquiries', inquiry(w, { contact_email: 'fleet@hospital-a.test', lines: [{ service_type: 'pm', equipment_description: 'Infusion pump fleet', qty: 80 }] }));
    const id = (await coord.get('/inquiries')).body.items.find((i: any) => i.reference === big.body.reference).id;
    const conv = await coord.post(`/inquiries/${id}/convert`, { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, verification_note: 'Verified by call' });
    expect(conv.body.lines).toBe(80);
    const pdf = await coord.get(`/requests/${conv.body.request_id}/request.pdf`);
    expect(pdf.status).toBe(200);
    expect(pageCount(pdf.body as Buffer)).toBeGreaterThan(1);

    const model: DocModel = {
      title: 'Table test', number: 'T-1', revision: 0, draft: false, issuedAt: null,
      provider: { name: 'Demo (fictional)', address: '', contact: '' } as DocModel['provider'],
      meta: [], notes: [], signatures: [], templateLabel: 'test',
      sections: [{ heading: 'Rows', kind: 'table', columns: [{ label: 'A', width: 1 }, { label: 'B', width: 3 }], rows: Array.from({ length: 150 }, (_, i) => [String(i + 1), `Row ${i + 1}`]) }],
    };
    expect(pageCount(await renderPdf(model))).toBeGreaterThanOrEqual(3);
  }, 60_000);
});
