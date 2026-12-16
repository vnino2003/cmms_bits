import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { hashPassword } from '../auth/password';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * FILM DEMO — an isolated, fully FICTIONAL database used only to capture the product film (film/).
 *
 *   npm run demo:film -w backend            create backend/data/film-demo.db.gz (refuses if it exists)
 *   npm run demo:film -w backend -- --reset delete and recreate ONLY the film database and its uploads
 *
 * It never opens provider-demo.db.gz, provider-showcase.db.gz, a PostgreSQL server or any real record.
 * Base reference data (staff, one contract client, catalogue, instruments) is inserted directly; the whole service
 * story after that goes through the real API, so every status, number, PDF and audit entry is produced by the system.
 *
 * One connected story (all names, serials, readings, signatures and documents are invented):
 *  - Northpoint General Hospital sends a public quotation request (no account) → converted into a Service Request →
 *    client, contacts and 4 units registered → quotation issued, e-mailed (test sink), PO recorded →
 *    3 pump calibrations on one confirmed visit (one shared Service Sheet), 1 defibrillator safety test on a later,
 *    tentative visit. J1 closed end to end, J2 waiting for release, J3 in progress (the technician's phone).
 *  - Lakeside Medical Center: 2 patient-monitor PMs at the WORKSHOP under a service agreement: picked up, received,
 *    serviced; one returned with a signed hand-over (ready to close), one waiting for technical review.
 */
const DATA = resolve(SERVER_ROOT, 'data');
const file = resolve(DATA, 'film-demo.db.gz');
const uploadDir = resolve(DATA, 'film-uploads');
const credFile = resolve(DATA, 'film-credentials.txt');
if (!file.endsWith('film-demo.db.gz')) throw new Error('Refusing: wrong target');
if (existsSync(file)) {
  if (!process.argv.includes('--reset')) {
    console.log(`Film database already exists: ${file}\nUse --reset to recreate it (only the film database is touched).`);
    process.exit(0);
  }
  rmSync(file, { force: true });
  rmSync(`${file}.lock`, { force: true });
  rmSync(uploadDir, { recursive: true, force: true });
}
mkdirSync(uploadDir, { recursive: true });

const password = `Film-${randomBytes(9).toString('base64url')}-7`;
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (d: number) => new Date(Date.now() + d * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const PDF = Buffer.from('%PDF-1.4\n% FICTIONAL DEMONSTRATION SCAN - NOT A REAL RECORD\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

const config = { ...loadConfig(['node', 'film'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir, databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

const STAFF = [
  ['admin', 'Ana Cruz', 'System Administrator', 'provider_admin'],
  ['coord', 'Carla Mendoza', 'Service Coordinator', 'coordinator'],
  ['ops', 'Oscar Villareal', 'Service Manager', 'service_manager'],
  ['tech1', 'Tomas Reyes', 'Biomedical Technician', 'technician'],
  ['tech2', 'Tina Bautista', 'Biomedical Technician', 'technician'],
  ['reviewer', 'Rita Santos', 'Technical Reviewer', 'reviewer'],
  ['signatory', 'Sergio Lim', 'Authorized Signatory', 'signatory'],
  ['assets', 'Cora Navarro', 'Asset & Instrument Officer', 'asset_officer'],
] as const;

try {
  await migrate(db);
  /* ------------------------------------------------------------------ base reference data (fictional) */
  const base = await db.tx(async (q) => {
    const hash = await hashPassword(password);
    const u: Record<string, string> = {};
    await q.query(`update settings set value = '"BITS Biomedical"' where key = 'provider_name'`);
    await q.query(`insert into settings (key, value) values ('provider_name', '"BITS Biomedical"') on conflict (key) do update set value = excluded.value`);
    await q.query(`insert into settings (key, value) values ('provider_address', '"Demonstration environment (fictional records)"'), ('provider_contact', '"service@bits-demo.test"') on conflict (key) do update set value = excluded.value`);
    for (const [k, name, title, role] of STAFF) {
      const [row] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, password_hash, must_change_password) values ($1,$2,$3,'provider',$4,false) returning id`, [`${k}@provider.test`, name, title, hash]);
      u[k] = row!.id;
      await q.query(`insert into user_roles (user_id, role, basis) values ($1,$2,'Office order FILM-001 (fictional demonstration)')`, [row!.id, role]);
    }
    for (const kind of ['calibration_certificate', 'test_report', 'service_report', 'service_summary'])
      await q.query(`insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,'Signatory designation FILM-002 (fictional)',$3)`, [u.signatory, kind, u.admin]);

    // Catalogue (fictional manufacturers).
    const mf = async (name: string) => (await q.query<{ id: string }>(`insert into manufacturers (name) values ($1) returning id`, [name]))[0]!.id;
    const meridian = await mf('Meridian Medical');
    const corvex = await mf('Corvex');
    const halden = await mf('Halden Systems');
    const model = async (m: string, name: string, cat: string) => (await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category) values ($1,$2,$3) returning id`, [m, name, cat]))[0]!.id;
    const vp300 = await model(meridian, 'VP-300 Volumetric Infusion Pump', 'Infusion pump');
    const df5 = await model(corvex, 'DF-5 Defibrillator', 'Defibrillator');
    const pm9 = await model(halden, 'PM-9 Patient Monitor', 'Patient monitor');
    const sp20 = await model(meridian, 'SP-20 Syringe Pump', 'Syringe pump');

    // Lakeside Medical Center: an existing client under a service agreement.
    const [lmc] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('LMC', 'Lakeside Medical Center', 'hospital', 'Harbor Road, Sample City (fictional)') returning id`);
    const [lmcSite] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main Building', 'Harbor Road, Sample City (fictional)') returning id`, [lmc!.id]);
    const [lmcIcu] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'Intensive Care Unit') returning id`, [lmc!.id, lmcSite!.id]);
    const contact = async (org: string, email: string, name: string, title: string, kinds: string[]) => {
      const [c] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, portal_retired_at) values ($1,$2,$3,'client',$4,null,false,now()) returning id`, [email, name, title, org]);
      const auth: Record<string, string> = {};
      for (const k of kinds) auth[k] = (await q.query<{ id: string }>(`insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, created_by) values ($1,$2,$3,null,'Designation letter on file (fictional)','2026-01-01',$4) returning id`, [org, c!.id, k, u.coord]))[0]!.id;
      return { id: c!.id, name, auth };
    };
    const lmcMark = await contact(lmc!.id, 'm.aquino@lakeside-demo.test', 'Mark Aquino', 'Engineering Supervisor', ['requester', 'receiver']);
    await contact(lmc!.id, 'g.tan@lakeside-demo.test', 'Grace Tan', 'Hospital Administrator', ['approver']);
    const [contract] = await q.query<{ id: string }>(
      `insert into contracts (client_org_id, ref_no, title, service_types, site_id, start_date, end_date, created_by) values ($1,'SA-LMC-2026','Annual preventive maintenance of patient monitors (fictional)','{pm,inspection}',$2,'2026-01-01','2026-12-31',$3) returning id`,
      [lmc!.id, lmcSite!.id, u.coord],
    );
    const unit = async (org: string, site: string, dept: string | null, m: string, serial: string, tag: string) =>
      (await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [org, site, dept, m, serial, tag, u.coord]))[0]!.id;
    const lmcPm1 = await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, pm9, 'PM9-22-1003', 'LMC-ICU-031');
    const lmcPm2 = await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, pm9, 'PM9-22-1007', 'LMC-ICU-034');
    await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, sp20, 'SP20-23-0558', 'LMC-ICU-040');
    await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, vp300, 'VP3-23-0890', 'LMC-ICU-041');

    // Reference instruments (provider-owned) with certificate history; one is due soon (officer's queue).
    const inst = async (tag: string, desc: string, mdl: string, serial: string, caps: unknown[], cert: [string, string, string | null, string, string[]]) => {
      const [i] = await q.query<{ id: string }>(`insert into reference_instruments (tag, description, manufacturer, model, serial_no, capabilities) values ($1,$2,'Example Metrology (fictional)',$3,$4,$5) returning id`, [tag, desc, mdl, serial, JSON.stringify(caps)]);
      await q.query(
        `insert into instrument_certificates (instrument_id, cert_no, issuer, calibration_date, valid_until_stated, provider_due_date, scope_text, created_by, covered_quantities) values ($1,$2,'Example Calibration Laboratory (fictional)',$3,$4,$5,'Ranges as listed on the certificate (fictional)',$6,$7)`,
        [i!.id, cert[0], cert[1], cert[2], cert[3], u.assets, `{${cert[4].join(',')}}`],
      );
      return i!.id;
    };
    const ida = await inst('IDA-02', 'Infusion device analyzer', 'IDA-X2', 'IDX-40217', [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }, { quantity: 'pressure', unit: 'kPa', range_min: 0, range_max: 200 }], ['EXT-CAL-2026-0311', '2026-03-11', null, '2027-03-11', ['flow_rate', 'pressure']]);
    const esa = await inst('ESA-03', 'Electrical safety analyzer', 'ESA-Y3', 'ESY-88310', [
      { quantity: 'protective_earth_resistance', unit: 'Ω', range_min: 0, range_max: 2 },
      { quantity: 'insulation_resistance', unit: 'MΩ', range_min: 0, range_max: 500 },
      { quantity: 'leakage_current', unit: 'µA', range_min: 0, range_max: 10000 },
    ], ['EXT-CAL-2025-1229', '2025-12-29', '2026-12-29', '2026-12-29', ['protective_earth_resistance', 'insulation_resistance', 'leakage_current']]);
    const dfa = await inst('DFA-01', 'Defibrillator analyzer', 'DFA-Z', 'DFZ-12008', [{ quantity: 'energy', unit: 'J', range_min: 0, range_max: 400 }], ['EXT-CAL-2026-0702', '2026-07-02', '2027-07-02', '2027-07-02', ['energy']]).catch(() => null);
    const [lab] = await q.query<{ id: string }>(`insert into company_locations (name, kind, created_by) values ('Calibration Lab', 'lab', $1) returning id`, [u.assets]);
    const [store] = await q.query<{ id: string }>(`insert into company_locations (name, kind, created_by) values ('Main Office Store', 'storage', $1) returning id`, [u.assets]);
    for (const [iid, tag, name, mdl, serial] of [[ida, 'IDA-02', 'Infusion device analyzer', 'IDA-X2', 'IDX-40217'], [esa, 'ESA-03', 'Electrical safety analyzer', 'ESA-Y3', 'ESY-88310'], ...(dfa ? [[dfa, 'DFA-01', 'Defibrillator analyzer', 'DFA-Z', 'DFZ-12008']] : [])] as string[][])
      await q.query(`insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, location, location_id, custodian_user_id, created_by, instrument_id) values ($1,$2,'reference_instrument','Example Metrology (fictional)',$3,$4,'Calibration Lab',$5,$6,$6,$7)`, [tag, name, mdl, serial, lab!.id, u.assets, iid]);
    for (const [tag, name, cat] of [['TK-07', 'Field toolkit 07', 'tool'], ['TK-08', 'Field toolkit 08', 'tool'], ['LT-03', 'Service laptop 03', 'it_equipment'], ['VH-02', 'Service van 02 (pickups and returns)', 'vehicle']])
      await q.query(`insert into inventory_items (asset_tag, name, category, location, location_id, custodian_user_id, created_by) values ($1,$2,$3,'Main Office Store',$4,$5,$5)`, [tag, name, cat, store!.id, u.assets]);

    // Training: one public program and an open session.
    const [tp] = await q.query<{ id: string }>(
      `insert into training_programs (code, title, description, audience, prerequisites, created_by) values ('MEC-101', 'Medical Equipment Care for Ward Staff', 'Safe handling, cleaning and first-line checks of common ward equipment (fictional course outline for the demonstration).', 'Nurses and biomedical staff', 'None', $1) returning id`,
      [u.coord],
    );
    const [ts] = await q.query<{ id: string }>(
      `insert into training_sessions (program_id, starts_on, ends_on, schedule_text, venue, delivery_mode, capacity, registration_deadline, fee_text, instructions, status, created_by)
       values ($1, '2027-01-21', '2027-01-21', '8:00 AM – 5:00 PM', 'BITS Training Room (fictional venue)', 'in_person', 24, '2027-01-14', 'Fee confirmed by the training desk', 'Bring a valid ID.', 'open', $2) returning id`,
      [tp!.id, u.coord],
    );
    await q.query(`insert into settings (key, value) values ('email_config', $1) on conflict (key) do update set value = excluded.value`, [
      JSON.stringify({ transport: 'test_sink', sender_address: 'service@bits-demo.test', sender_name: 'BITS Biomedical Service Desk (demo)', reply_to: 'service@bits-demo.test', company_recipients: ['alerts@bits-demo.test'], send_acknowledgments: true, send_internal_alerts: true, send_training: true, send_correspondence: true, gmail_client_id: '', test_fail_next: 0 }),
    ]);
    return { u, vp300, df5, pm9, sp20, lmc: lmc!.id, lmcSite: lmcSite!.id, lmcMark, contract: contract!.id, lmcPm1, lmcPm2, session: ts!.id };
  });

  /* ------------------------------------------------------------------ API session helpers */
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  let uploads = 0;
  const as = async (who: string) => {
    const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: `${who}@provider.test`, password }) });
    if (res.status !== 200) throw new Error(`login ${who} failed ${res.status} ${await res.text()}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, data?: unknown) => {
      const r = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 700)}`);
      return text ? JSON.parse(text) : null;
    };
    return {
      get: (p: string) => call('GET', p),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerKind: string, ownerId: string, name: string, kind: string) => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(Buffer.concat([PDF, Buffer.from(`% ${name} ${++uploads}\n`)]))], name, { type: 'application/pdf' }));
        fd.set('owner_kind', ownerKind);
        fd.set('owner_id', ownerId);
        fd.set('kind', kind);
        const r = await app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
        if (r.status !== 201) throw new Error(`upload ${name} → ${r.status} ${await r.text()}`);
        return (await r.json()) as { id: string };
      },
    };
  };
  const admin = await as('admin');
  const coord = await as('coord');
  const ops = await as('ops');
  const tech1 = await as('tech1');
  const tech2 = await as('tech2');
  const reviewer = await as('reviewer');
  const signatory = await as('signatory');
  const outbox = (at = new Date(Date.now() + 1000)) => processOutbox(db, config as never, at, async () => { throw new Error('no network in the film demo'); });
  const log: string[] = [];

  await admin.put('/admin/settings', { work_acknowledgment_evidence: 'service_sheet' });

  /* ------------------------------------------------------------------ service checklists (Technical reviewer) */
  const publish = async (data: Record<string, unknown>) => {
    const d = await reviewer.post('/procedures', data);
    await reviewer.post(`/procedures/${d.id}/publish`, { change_note: 'First issue (demonstration checklist)' });
    return d.id as string;
  };
  const DEMO = 'DEMONSTRATION CHECKLIST — fictional; limits are placeholders, not an approved method.';
  await publish({
    code: 'CAL-VP', title: 'Volumetric infusion pump flow calibration', service_type: 'calibration', equipment_category: 'Infusion pump', body: `${DEMO}\nWarm up the pump, prime the set, then measure each flow point with the infusion device analyzer.`,
    decision_rule: 'Simple acceptance: reading within the stated limit (demonstration)',
    checklist: [
      { key: 'visual', label: 'Housing, door, clamp and power cord intact', kind: 'check', required: true },
      { key: 'selftest', label: 'Power-on self-test passes', kind: 'check', required: true },
      { key: 'occlusion', label: 'Downstream occlusion alarm activates', kind: 'check', required: true },
      { key: 'battery', label: 'Runs on battery when unplugged', kind: 'check', required: true },
    ],
    measurement_points: [
      { key: 'f25', label: 'Flow rate at 25 mL/h', quantity: 'flow_rate', unit: 'mL/h', nominal: '25', limit_text: '± 5 % (demo limit)', required: true },
      { key: 'f100', label: 'Flow rate at 100 mL/h', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', limit_text: '± 5 % (demo limit)', required: true },
      { key: 'f500', label: 'Flow rate at 500 mL/h', quantity: 'flow_rate', unit: 'mL/h', nominal: '500', limit_text: '± 5 % (demo limit)', required: true },
    ],
  });
  await publish({
    code: 'ES-GEN', title: 'Electrical safety test of mains-powered equipment', service_type: 'electrical_safety', body: `${DEMO}\nVisual check, then protective earth, insulation and leakage tests with the electrical safety analyzer.`,
    decision_rule: 'Simple acceptance: each test within the stated limit (demonstration)',
    checklist: [{ key: 'visual', label: 'Plug, cord and housing intact', kind: 'check', required: true }],
    measurement_points: [
      { key: 'pe', label: 'Protective earth resistance', quantity: 'protective_earth_resistance', unit: 'Ω', limit_text: '≤ 0.3 Ω (demo limit)', required: true },
      { key: 'ecl', label: 'Earth leakage current', quantity: 'leakage_current', unit: 'µA', limit_text: '≤ 500 µA (demo limit)', required: true },
    ],
  });
  await publish({
    code: 'PM-PMON', title: 'Preventive maintenance of patient monitors', service_type: 'pm', equipment_category: 'Patient monitor', body: `${DEMO}\nClean, inspect and function-check the monitor and its accessories.`,
    decision_rule: 'All checklist items done and satisfactory',
    checklist: [
      { key: 'clean', label: 'Cleaned housing, screen and cables', kind: 'check', required: true },
      { key: 'cables', label: 'ECG, SpO₂ and NIBP accessories inspected', kind: 'check', required: true },
      { key: 'alarms', label: 'Audible and visual alarms checked', kind: 'check', required: true },
      { key: 'battery', label: 'Battery runs the monitor when unplugged', kind: 'check', required: true },
    ],
  });
  for (const [code, st, title] of [['REP-GEN', 'repair', 'Corrective maintenance work instruction'], ['ASM-GEN', 'assessment', 'Diagnosis / assessment checklist'], ['INS-GEN', 'inspection', 'General inspection checklist']] as const)
    await publish({ code, title, service_type: st, body: `${DEMO}`, checklist: [{ key: 'done', label: 'Work instruction followed', kind: 'check', required: true }] });

  /* ------------------------------------------------------------------ 1. a public quotation request (no account) */
  const pub = async (path: string, data: unknown) => {
    const r = await app.request(`/api/v1/public${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(data) });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`public ${path} → ${r.status} ${text.slice(0, 500)}`);
    return JSON.parse(text);
  };
  const inq = await pub('/inquiries', {
    kind: 'quotation', organization_name: 'Northpoint General Hospital', site_name: 'Main Campus', address: 'Ridge Avenue, Example City (fictional)',
    contact_name: 'Engr. Paolo Dizon', contact_position: 'Biomedical Engineer', contact_email: 'p.dizon@northpoint-demo.test', contact_phone: '+63 900 000 0141',
    preferred_location: 'on_site', preferred_schedule: 'Weekday mornings, this month',
    message: 'Please quote the annual flow calibration of three ICU infusion pumps and an electrical safety test of our ER defibrillator.',
    lines: [
      { service_type: 'calibration', equipment_description: 'Volumetric infusion pump', manufacturer: 'Meridian Medical', model: 'VP-300', serial_no: '', qty: 3, problem: 'Annual flow calibration' },
      { service_type: 'electrical_safety', equipment_description: 'Defibrillator', manufacturer: 'Corvex', model: 'DF-5', serial_no: 'DF5-23-0042', qty: 1, problem: 'Annual electrical safety test' },
    ],
    idempotency_key: randomUUID(), website: '', form_started_at: Date.now() - 4 * 60_000,
  });
  const inqRow = (await coord.get('/inquiries')).items.find((i: any) => i.reference === inq.reference);
  await coord.post(`/inquiries/${inqRow.id}/status`, { status: 'in_review' });
  await coord.post(`/inquiries/${inqRow.id}/notes`, { body: 'Called Engr. Dizon on the hospital trunk line to confirm the request and the four units.' }).catch(() => coord.post(`/inquiries/${inqRow.id}/notes`, { note: 'Called Engr. Dizon on the hospital trunk line to confirm the request and the four units.' }));
  const conv = await coord.post(`/inquiries/${inqRow.id}/convert`, {
    new_client: { code: 'NGH', name: 'Northpoint General Hospital', kind: 'hospital', site_name: 'Main Campus', address: 'Ridge Avenue, Example City (fictional)' },
    verification_note: 'Verified by phone with Engr. Paolo Dizon (Biomedical Engineering) on the hospital trunk line.',
    service_location: 'on_site',
  });
  const R1 = conv.request_id as string;
  const ngh = (await coord.get(`/requests/${R1}`)).request.client_org_id as string;
  const nghSite = (await coord.get(`/requests/${R1}`)).request.site_id as string;
  log.push(`Public inquiry ${inq.reference} → converted to ${conv.number} for the new client Northpoint General Hospital`);

  // Client contacts with designations (no logins), departments, and the four units registered from the lines.
  const designation = (kind: string) => ({ kind, site_id: null, basis: 'Designation letter dated 2 Dec 2026 (fictional)', effective_from: '2026-12-01' });
  const addContact = async (full_name: string, position_title: string, email: string, kinds: string[]) => {
    try {
      return await coord.post(`/clients/${ngh}/contacts`, { full_name, position_title, email, designations: kinds.map(designation) });
    } catch (e) {
      return await admin.post(`/clients/${ngh}/contacts`, { full_name, position_title, email, designations: kinds.map(designation) });
    }
  };
  await addContact('Engr. Paolo Dizon', 'Biomedical Engineer', 'p.dizon@northpoint-demo.test', ['requester', 'receiver']);
  await addContact('Dr. Liza Ramos', 'Chief Administrative Officer', 'l.ramos@northpoint-demo.test', ['approver']);
  await addContact('Joy Santiago', 'Head Nurse, ICU', 'j.santiago@northpoint-demo.test', ['requester']);
  const dept = async (name: string) => (await coord.post(`/clients/${ngh}/departments`, { site_id: nghSite, name })).id as string;
  const icu = await dept('Intensive Care Unit');
  const er = await dept('Emergency Room');
  await dept('Ward 3');
  const look = await db.tx(async (q) => {
    const auth = async (kind: string) => (await q.query<{ id: string; user_id: string; full_name: string; email: string }>(`select a.id, a.user_id, u.full_name, u.email from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 order by u.full_name limit 1`, [ngh, kind]))[0]!;
    return { approver: await auth('approver'), receiver: await auth('receiver'), requester: await auth('requester') };
  });
  const req1 = await coord.get(`/requests/${R1}`);
  const lines = req1.lines as any[];
  const UNITS = [
    { serial: 'VP3-24-0117', tag: 'NGH-ICU-0411', model: base.vp300, dept: icu },
    { serial: 'VP3-24-0118', tag: 'NGH-ICU-0412', model: base.vp300, dept: icu },
    { serial: 'VP3-24-0121', tag: 'NGH-ICU-0415', model: base.vp300, dept: icu },
    { serial: 'DF5-23-0042', tag: 'NGH-ER-0107', model: base.df5, dept: er },
  ];
  const pumpLines = lines.filter((l) => l.service_type === 'calibration');
  const defLine = lines.find((l) => l.service_type === 'electrical_safety');
  for (const [i, l] of [...pumpLines, defLine].entries())
    await coord.post(`/requests/${R1}/lines/${l.id}/link`, { register: { model_id: UNITS[i]!.model, serial_no: UNITS[i]!.serial, asset_tag: UNITS[i]!.tag, department_id: UNITS[i]!.dept } });
  // A few more registered units of the same hospital (its equipment register, not part of this request).
  for (const [m, s, t, d] of [[base.pm9, 'PM9-24-2210', 'NGH-ICU-0420', icu], [base.pm9, 'PM9-24-2214', 'NGH-ICU-0421', icu], [base.sp20, 'SP20-24-0931', 'NGH-ICU-0430', icu], [base.vp300, 'VP3-24-0124', 'NGH-ICU-0416', icu]] as const)
    await coord.post('/equipment', { client_org_id: ngh, site_id: nghSite, department_id: d, model_id: m, serial_no: s, asset_tag: t });

  /* ------------------------------------------------------------------ 2. quotation → e-mailed → client PO recorded */
  await coord.post(`/requests/${R1}/scope`);
  const qn = await coord.post(`/quotations/from-request/${R1}`, {});
  let rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
  await coord.put(`/quotations/revisions/${rev.id}`, {
    valid_until: ahead(30), terms: 'Payment within 30 days of completion. On-site service at Main Campus.', discount_cents: 0,
    lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: /electrical/i.test(l.description) ? 220000 : 185000 })),
  });
  try {
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  } catch (e) {
    if (!/pricing approval/i.test((e as Error).message)) throw e;
    await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
    await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard annual rates' });
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  }
  rev = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1);
  const qMail = await coord.post('/correspondence', { request_id: R1, quotation_id: qn.id, to: [look.approver.email], cc: ['p.dizon@northpoint-demo.test'], subject: `Quotation for ${conv.number} — Northpoint General Hospital`, body: 'Dear Dr. Ramos,\n\nPlease find our quotation for the calibration of three infusion pumps and the electrical safety test of one defibrillator.\n\nBITS Biomedical Service Desk' }).catch(() =>
    coord.post('/correspondence', { request_id: R1, to: [look.approver.email], subject: `Quotation for ${conv.number} — Northpoint General Hospital`, body: 'Dear Dr. Ramos,\n\nPlease find our quotation attached.\n\nBITS Biomedical Service Desk' }));
  await coord.post(`/correspondence/${qMail.id}/send`).catch(() => {});
  await outbox();
  const po = await coord.upload('quotation_revision', rev.id, 'NGH-PO-2026-1187.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'NGH-PO-2026-1187', evidence_file_id: po.id, confirm_total_cents: rev.total_cents });
  log.push(`Quotation issued, e-mailed (test sink) and accepted with PO NGH-PO-2026-1187 (recorded by the coordinator)`);

  /* ------------------------------------------------------------------ 3. planning: checklists, technicians, visits, shared sheet */
  const ws = await coord.get(`/planning/requests/${R1}`);
  const jobOf = (serial: string) => ws.items.find((i: any) => i.serial_no === serial || i.unit?.serial_no === serial)?.id as string;
  const bySerial = async (serial: string) => (await db.tx((q) => q.query<{ id: string }>('select j.id from service_jobs j join client_equipment e on e.id = j.equipment_id where j.request_id = $1 and e.serial_no = $2', [R1, serial])))[0]?.id as string;
  void jobOf;
  const J = { j1: await bySerial('VP3-24-0117'), j2: await bySerial('VP3-24-0118'), j3: await bySerial('VP3-24-0121'), j4: await bySerial('DF5-23-0042') };
  if (Object.values(J).some((x) => !x)) {
    const ids = ws.items.map((i: any) => i.id);
    [J.j1, J.j2, J.j3, J.j4] = ids;
  }
  for (const id of Object.values(J)) {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Published checklist for this equipment and service' });
  }
  for (const id of [J.j1, J.j2, J.j3]) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: base.u.tech1 });
  await coord.post(`/jobs/${J.j4}/assign`, { assignee_user_id: base.u.tech2 });
  const vA = await coord.post('/visits', { client_org_id: ngh, site_id: nghSite, planned_date: TODAY, planned_time: '08:30', notes: 'ICU, 3rd floor — report to the Biomedical Engineering office first', job_ids: [J.j1, J.j2, J.j3] });
  await coord.post(`/visits/${vA.id}/confirm`, { basis: 'client_phone', client_contact_name: 'Engr. Paolo Dizon', note: 'Agreed by phone with Biomedical Engineering' });
  const vB = await coord.post('/visits', { client_org_id: ngh, site_id: nghSite, planned_date: ahead(6), planned_time: '09:00', notes: 'Emergency Room — defibrillator available after the morning shift', job_ids: [J.j4] });
  const sheet = await coord.post('/completion/service-sheets', { job_ids: [J.j1, J.j2, J.j3] });
  log.push(`${vA.number} today 08:30 (confirmed by phone) with 3 pump jobs and one shared Service Sheet ${sheet.number}; ${vB.number} in 6 days (tentative) for the defibrillator`);

  /* ------------------------------------------------------------------ 4. on site: work, signed sheet, submit */
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const ida = sel.find((x) => x.usable && x.tag === 'IDA-02');
  if (!ida) throw new Error('IDA-02 not selectable');
  const readings = (vals: [string, string, string]) => (['25', '100', '500'] as const).map((nominal, i) => ({ kind: 'calibration_point', quantity: 'flow_rate', point_key: `f${nominal}`, parameter: `Flow rate at ${nominal} mL/h`, unit: 'mL/h', nominal, as_found: vals[i], as_left: vals[i], limit_text: '± 5 % (demo limit)', result: 'pass', instrument_id: ida.instrument_id }));
  const result = (vals: [string, string, string], findings: string) => ({
    service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the stated limit (demonstration)', findings,
    work_performed: 'Visual and functional checks; flow measured at 25, 100 and 500 mL/h with IDA-02. No adjustment needed.',
    checklist_answers: ['visual', 'selftest', 'occlusion', 'battery'].map((key) => ({ key, value: 'pass' })),
    readings: readings(vals), references: [{ instrument_id: ida.instrument_id, certificate_id: ida.certificate_id, replacement_reason: '' }],
  });
  for (const id of [J.j1, J.j2, J.j3]) await tech1.post(`/jobs/${id}/start`);
  const scan = await tech1.upload('completion_form', sheet.id, `${sheet.number}-signed.pdf`, 'signed_completion');
  const ev = await tech1.post(`/completion/forms/${sheet.id}/evidence`, { file_id: scan.id, signer_authority_id: look.receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original filed in the NGH job folder, office cabinet A' });
  await tech1.post(`/jobs/${J.j1}/submit`, result(['24.8', '99.6', '498.9'], 'Unit in good condition. All flow points within the demonstration limit.'));
  await tech1.post(`/jobs/${J.j2}/submit`, result(['25.1', '100.3', '501.2'], 'Unit in good condition. Door latch slightly stiff; advised the ward.'));
  await tech1.put(`/jobs/${J.j3}/draft`, { note: 'Started on site; readings in progress' }).catch(() => {});

  /* ------------------------------------------------------------------ 5. evidence review, technical review, release, delivery, closure */
  await ops.post(`/completion/forms/${sheet.id}/evidence/${ev.id}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true } });
  const CONFIRM = 'Checked against the instrument certificate: IDA-02 type and range suitable for these readings.';
  await reviewer.post(`/jobs/${J.j1}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
  await reviewer.post(`/jobs/${J.j2}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
  await signatory.post(`/jobs/${J.j1}/issue-document`, {});
  const d1 = await coord.get(`/jobs/${J.j1}`);
  const cert = await coord.post('/correspondence', { request_id: R1, to: ['p.dizon@northpoint-demo.test'], subject: `Calibration certificate — VP3-24-0117 (${d1.job.number})`, body: 'Dear Engr. Dizon,\n\nPlease find attached the calibration certificate for infusion pump VP3-24-0117.\n\nBITS Biomedical Service Desk', document_ids: d1.documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id) });
  await coord.post(`/correspondence/${cert.id}/send`);
  await outbox();
  await ops.post(`/jobs/${J.j1}/close`);
  log.push(`${d1.job.number} (VP3-24-0117): worked → signed sheet uploaded → submitted → sheet accepted → reviewed → certificate issued → sent → closed`);
  log.push(`J2 (VP3-24-0118): reviewed, waiting for the Authorized signatory · J3 (VP3-24-0121): in progress on the technician's phone · J4: visit to confirm`);

  /* ------------------------------------------------------------------ 6. Lakeside: workshop PM under the service agreement */
  const r2 = await coord.post('/requests', {
    client_org_id: base.lmc, site_id: base.lmcSite, channel: 'phone', channel_evidence: 'Call from Mark Aquino, Engineering (fictional)', requester_name: 'Mark Aquino', requested_by_user_id: base.lmcMark.id,
    description: 'Scheduled preventive maintenance of two ICU patient monitors at the BITS workshop',
    lines: [base.lmcPm1, base.lmcPm2].map((equipment_id) => ({ equipment_id, service_type: 'pm', service_location: 'provider_workshop', problem: 'Scheduled PM under SA-LMC-2026' })),
  });
  await coord.post(`/requests/${r2.id}/scope`);
  const r2d = await coord.get(`/requests/${r2.id}`);
  await coord.post(`/requests/${r2.id}/authorize-by-contract`, { line_ids: r2d.lines.map((l: any) => l.id), contract_id: base.contract });
  const ws2 = await coord.get(`/planning/requests/${r2.id}`);
  void ws2;
  const jobFor = async (rid: string, eq: string) => (await db.tx((q) => q.query<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [rid, eq])))[0]!.id;
  const w1 = await jobFor(r2.id, base.lmcPm1);
  const w2 = await jobFor(r2.id, base.lmcPm2);
  for (const id of [w1, w2]) {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Published PM checklist for patient monitors' });
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: base.u.tech2 });
  }
  const pmResult = (findings: string) => ({ service_date: TODAY, outcome: 'pass', decision_rule: 'All checklist items done and satisfactory', findings, work_performed: 'Cleaned, inspected accessories, checked alarms and battery operation.', checklist_answers: ['clean', 'cables', 'alarms', 'battery'].map((key) => ({ key, value: 'pass' })), readings: [], references: [], verification: { status: 'performed', method: 'Power-on self-test and simulated alarm check after PM', summary: 'Monitor powered up, all parameters displayed, alarms audible.', reason: '' } });
  for (const [eq, id, mins] of [[base.lmcPm1, w1, 420], [base.lmcPm2, w2, 400]] as const) {
    const p = await coord.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: [id], collector_user_id: base.u.tech2, planned_date: TODAY, location: 'Lakeside Medical Center, Engineering office', contact_name: 'Mark Aquino', instructions: 'Padded case; bring the ECG and SpO₂ accessories' });
    await tech2.post(`/movements/${p.id}/collect`, { at: minutesAgo(mins), client_person: 'Mark Aquino', serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, ECG cable, SpO₂ sensor' });
    await coord.post(`/movements/${p.id}/receive`, { at: minutesAgo(mins - 60), location: 'Workshop intake bench', serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, ECG cable, SpO₂ sensor' });
    await tech2.post(`/jobs/${id}/start`);
  }
  await tech2.post(`/jobs/${w1}/submit`, pmResult('All PM items satisfactory.'));
  await tech2.post(`/jobs/${w2}/submit`, pmResult('All PM items satisfactory. SpO₂ sensor cable worn; replacement advised.'));
  await reviewer.post(`/jobs/${w1}/review`, { decision: 'approve', instrument_confirmation: 'No reference instrument needed for this PM checklist.' }).catch(() => reviewer.post(`/jobs/${w1}/review`, { decision: 'approve' }));
  await signatory.post(`/jobs/${w1}/issue-document`, {});
  const dw1 = await coord.get(`/jobs/${w1}`);
  const m2 = await coord.post('/correspondence', { request_id: r2.id, to: ['m.aquino@lakeside-demo.test'], subject: `Service report — PM9-22-1003 (${dw1.job.number})`, body: 'Dear Mark,\n\nPlease find the PM service report attached.\n\nBITS Biomedical Service Desk', document_ids: dw1.documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id) });
  await coord.post(`/correspondence/${m2.id}/send`);
  await outbox();
  const del = await coord.post('/movements', { direction: 'delivery', equipment_id: base.lmcPm1, collector_user_id: base.u.tech2, planned_date: TODAY, planned_time: '15:00', location: 'Lakeside Medical Center, Engineering office', contact_name: 'Mark Aquino', instructions: 'Hand over to Engineering' });
  await coord.post(`/movements/${del.id}/dispatch`, { at: minutesAgo(90), condition: 'PM done; housing intact', accessories: 'Power cord, ECG cable, SpO₂ sensor' });
  const ho = await tech2.upload('unit_movement', del.id, 'signed-hand-over-PM9-22-1003.pdf', 'handover');
  await tech2.post(`/movements/${del.id}/deliver`, { at: minutesAgo(45), client_person: 'Mark Aquino', condition: 'As dispatched', evidence_file_id: ho.id });
  log.push(`${r2d.request.number}: workshop PM under SA-LMC-2026 — PM9-22-1003 picked up, received, serviced, report issued and sent, returned with signed hand-over (ready to close); PM9-22-1007 waiting for technical review`);

  /* ------------------------------------------------------------------ summary + credentials */
  const queues = async (who: Awaited<ReturnType<typeof as>>, name: string) => {
    const w = await who.get('/workspace');
    return `${name}: ${w.summary?.action ?? '?'} need action · ${(w.queues as any[]).filter((x) => x.total).map((x) => `${x.key} ${x.total}`).join(', ')}`;
  };
  for (const [w, n] of [[coord, 'coordinator'], [ops, 'manager'], [tech1, 'tech1'], [reviewer, 'reviewer'], [signatory, 'signatory']] as const) log.push(await queues(w, n));
  writeFileSync(credFile, ['FICTIONAL FILM DEMO ACCOUNTS (backend/data/film-demo.db.gz only; not for real use)', `Password for every film account: ${password}`, '', ...STAFF.map(([k, n, t]) => `${`${k}@provider.test`.padEnd(26)} ${n} — ${t}`), ''].join('\n'));
  console.log(['Film demo created (fictional):', ...log.map((l) => `  - ${l}`), `Credentials: ${credFile}`].join('\n'));
} finally {
  await db.close();
}
