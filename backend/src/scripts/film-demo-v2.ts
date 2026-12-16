import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApp } from '../app';
import { hashPassword } from '../auth/password';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * FILM DEMO v2: an isolated, fully FICTIONAL database used only to capture the four-to-five-minute product film.
 *
 *   npm run demo:film2 -w backend
 *
 * Touches ONLY backend/data/film-demo.db.gz, backend/data/film-uploads and backend/data/film-stages/. It never opens
 * provider-demo.db.gz, provider-showcase.db.gz, a PostgreSQL server or any real record. Base reference data (staff,
 * catalogue, instruments, one contract client) is inserted directly. The rest of the story goes through the real API,
 * so every status, number, PDF and audit entry is produced by the system.
 *
 * One request, followed from first contact to closure (all names, serials, readings and signatures are invented):
 *   Northpoint General Hospital e-mails a request for 4 units → the coordinator records it (channel: e-mail) →
 *   quotation → Service Manager pricing approval → issued and e-mailed (test sink) → simulated client reply with a PO →
 *   authorization recorded with the PO as evidence → 4 jobs → planned: 3 ICU jobs on one confirmed visit with one
 *   Service Sheet, the ER defibrillator on a later tentative visit → technician work → review → issue → send → close.
 * Supporting: Lakeside Medical Center under a service agreement: an SP-20 syringe pump repair at the workshop
 * (pickup → receive → repair → return) and an on-site electrical safety test on the technician's afternoon visit.
 *
 * After each stage of the story the database is copied to backend/data/film-stages/<stage>/ so each scene can be
 * captured from the exact state it needs (restore a stage, start the film servers, act in the UI).
 */
const DATA = resolve(SERVER_ROOT, 'data');
const file = resolve(DATA, 'film-demo.db.gz');
const uploadDir = resolve(DATA, 'film-uploads');
const stagesDir = resolve(DATA, 'film-stages');
const credFile = resolve(DATA, 'film-credentials.txt');
if (!file.endsWith('film-demo.db.gz')) throw new Error('Refusing: wrong target');
rmSync(file, { force: true });
rmSync(`${file}.lock`, { force: true });
rmSync(uploadDir, { recursive: true, force: true });
rmSync(stagesDir, { recursive: true, force: true });
mkdirSync(uploadDir, { recursive: true });
mkdirSync(stagesDir, { recursive: true });

// Keep the film password across reseeds (stored only in the git-ignored credentials file).
const prev = existsSync(credFile) ? /Password for every film account: (\S+)/.exec(readFileSync(credFile, 'utf8'))?.[1] : undefined;
const password = prev ?? `Film-${randomBytes(9).toString('base64url')}-7`;
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (d: number) => new Date(Date.now() + d * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const PDF = Buffer.from('%PDF-1.4\n% FICTIONAL DEMONSTRATION SCAN - NOT A REAL RECORD\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const ASSETS = resolve(SERVER_ROOT, '..', 'film', 'v2', 'assets');
const asset = (name: string) => (existsSync(resolve(ASSETS, name)) ? readFileSync(resolve(ASSETS, name)) : null);

const config = { ...loadConfig(['node', 'film'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir, databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

/** Copy the persisted snapshot (written ~1.5 s after the last write) and the uploads into film-stages/<name>. */
const mtime = () => (existsSync(file) ? statSync(file).mtimeMs : 0);
const snap = async (name: string) => {
  // The last write happened just before this call; its snapshot is written >= 1.5 s later. Wait for a file newer
  // than this call, then for the file to stay unchanged for 2 s.
  const t0 = Date.now();
  for (let i = 0; i < 60 && mtime() <= t0; i++) await new Promise((r) => setTimeout(r, 250));
  let m = mtime();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const n = mtime();
    if (n === m) break;
    m = n;
  }
  const dir = resolve(stagesDir, name);
  mkdirSync(dir, { recursive: true });
  cpSync(file, resolve(dir, 'film-demo.db.gz'));
  cpSync(uploadDir, resolve(dir, 'film-uploads'), { recursive: true });
  console.log(`  ✓ stage ${name}`);
};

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
    await q.query(`insert into settings (key, value) values ('provider_name', '"BITS Biomedical"') on conflict (key) do update set value = excluded.value`);
    await q.query(`insert into settings (key, value) values ('provider_address', '"Demonstration environment (fictional records)"'), ('provider_contact', '"service@bits-demo.test"') on conflict (key) do update set value = excluded.value`);
    for (const [k, name, title, role] of STAFF) {
      const [row] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, password_hash, must_change_password) values ($1,$2,$3,'provider',$4,false) returning id`, [`${k}@provider.test`, name, title, hash]);
      u[k] = row!.id;
      await q.query(`insert into user_roles (user_id, role, basis) values ($1,$2,'Office order FILM-001 (fictional demonstration)')`, [row!.id, role]);
    }
    for (const kind of ['calibration_certificate', 'test_report', 'service_report', 'service_summary'])
      await q.query(`insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,'Signatory designation FILM-002 (fictional)',$3)`, [u.signatory, kind, u.admin]);

    const mf = async (name: string) => (await q.query<{ id: string }>(`insert into manufacturers (name) values ($1) returning id`, [name]))[0]!.id;
    const meridian = await mf('Meridian Medical');
    const corvex = await mf('Corvex');
    const halden = await mf('Halden Systems');
    const model = async (m: string, name: string, cat: string) => (await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category) values ($1,$2,$3) returning id`, [m, name, cat]))[0]!.id;
    const vp300 = await model(meridian, 'VP-300 Volumetric Infusion Pump', 'Infusion pump');
    const df5 = await model(corvex, 'DF-5 Defibrillator', 'Defibrillator');
    const pm9 = await model(halden, 'PM-9 Patient Monitor', 'Patient monitor');
    const sp20 = await model(meridian, 'SP-20 Syringe Pump', 'Syringe pump');

    // Lakeside Medical Center: an existing client under a service agreement (supporting scenario).
    const [lmc] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('LMC', 'Lakeside Medical Center', 'hospital', 'Harbor Road, Sample City (fictional)') returning id`);
    const [lmcSite] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main Building', 'Harbor Road, Sample City (fictional)') returning id`, [lmc!.id]);
    const [lmcIcu] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'Intensive Care Unit') returning id`, [lmc!.id, lmcSite!.id]);
    const contact = async (org: string, email: string, name: string, title: string, kinds: string[]) => {
      const [c] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, portal_retired_at) values ($1,$2,$3,'client',$4,null,false,now()) returning id`, [email, name, title, org]);
      for (const k of kinds) await q.query(`insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, created_by) values ($1,$2,$3,null,'Designation letter on file (fictional)','2026-01-01',$4)`, [org, c!.id, k, u.coord]);
      return { id: c!.id, name };
    };
    const lmcMark = await contact(lmc!.id, 'm.aquino@lakeside-demo.test', 'Mark Aquino', 'Engineering Supervisor', ['requester', 'receiver']);
    await contact(lmc!.id, 'g.tan@lakeside-demo.test', 'Grace Tan', 'Hospital Administrator', ['approver']);
    const [contract] = await q.query<{ id: string }>(
      `insert into contracts (client_org_id, ref_no, title, service_types, site_id, start_date, end_date, created_by) values ($1,'SA-LMC-2026','Annual service agreement: PM, inspection, safety testing and repairs (fictional)','{pm,inspection,electrical_safety,repair}',$2,'2026-01-01','2026-12-31',$3) returning id`,
      [lmc!.id, lmcSite!.id, u.coord],
    );
    const unit = async (org: string, site: string, dept: string | null, m: string, serial: string, tag: string) =>
      (await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [org, site, dept, m, serial, tag, u.coord]))[0]!.id;
    const lmcMon = await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, pm9, 'PM9-22-1003', 'LMC-ICU-031');
    await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, pm9, 'PM9-22-1007', 'LMC-ICU-034');
    const lmcSyr = await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, sp20, 'SP20-23-0558', 'LMC-ICU-040');
    await unit(lmc!.id, lmcSite!.id, lmcIcu!.id, vp300, 'VP3-23-0890', 'LMC-ICU-041');

    // Reference instruments (company-owned) with certificates; ESA-03 is due soon (the officer's queue).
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

    const [tp] = await q.query<{ id: string }>(
      `insert into training_programs (code, title, description, audience, prerequisites, created_by) values ('MEC-101', 'Medical Equipment Care for Ward Staff', 'Safe handling, cleaning and first-line checks of common ward equipment (fictional course outline for the demonstration).', 'Nurses and biomedical staff', 'None', $1) returning id`,
      [u.coord],
    );
    await q.query(
      `insert into training_sessions (program_id, starts_on, ends_on, schedule_text, venue, delivery_mode, capacity, registration_deadline, fee_text, instructions, status, created_by)
       values ($1, '2027-01-21', '2027-01-21', '8:00 AM – 5:00 PM', 'BITS Training Room (fictional venue)', 'in_person', 24, '2027-01-14', 'Fee confirmed by the training desk', 'Bring a valid ID.', 'open', $2)`,
      [tp!.id, u.coord],
    );
    await q.query(`insert into settings (key, value) values ('email_config', $1) on conflict (key) do update set value = excluded.value`, [
      JSON.stringify({ transport: 'test_sink', sender_address: 'service@bits-demo.test', sender_name: 'BITS Biomedical Service Desk (demo)', reply_to: 'service@bits-demo.test', company_recipients: ['alerts@bits-demo.test'], send_acknowledgments: true, send_internal_alerts: true, send_training: true, send_correspondence: true, gmail_client_id: '', test_fail_next: 0 }),
    ]);
    return { u, vp300, df5, pm9, sp20, lmc: lmc!.id, lmcSite: lmcSite!.id, lmcMark, contract: contract!.id, lmcMon, lmcSyr };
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
      raw: async (p: string, d: unknown) => { const r = await app.request(`/api/v1${p}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(d) }); if (r.status >= 300) throw new Error(`${who} POST ${p} → ${r.status} ${await r.text()}`); return Buffer.from(await r.arrayBuffer()); },
      bytes: async (p: string) => Buffer.from(await (await app.request(`/api/v1${p}`, { headers: { cookie, 'x-bsp-request': '1' } })).arrayBuffer()),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerKind: string, ownerId: string, name: string, kind: string, bytes?: Buffer | null, type = 'application/pdf') => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(bytes ?? Buffer.concat([PDF, Buffer.from(`% ${name} ${++uploads}\n`)]))], name, { type }));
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
  const reviewer = await as('reviewer');
  const outbox = (at = new Date(Date.now() + 1000)) => processOutbox(db, config as never, at, async () => { throw new Error('no network in the film demo'); });
  const log: string[] = [];
  const one = async <T>(sql: string, p: unknown[]) => (await db.tx((q) => q.query<T>(sql, p)))[0]!;

  await admin.put('/admin/settings', { work_acknowledgment_evidence: 'service_sheet' });

  /* ------------------------------------------------------------------ service checklists (Technical reviewer) */
  const publish = async (data: Record<string, unknown>) => {
    const d = await reviewer.post('/procedures', data);
    await reviewer.post(`/procedures/${d.id}/publish`, { change_note: 'First issue (demonstration checklist)' });
    return d.id as string;
  };
  const DEMO = 'DEMONSTRATION CHECKLIST: fictional; limits are placeholders, not an approved method.';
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
      { key: 'ins', label: 'Insulation resistance', quantity: 'insulation_resistance', unit: 'MΩ', limit_text: '≥ 2 MΩ (demo limit)', required: true },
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
  await publish({
    code: 'REP-SYR', title: 'Syringe pump corrective maintenance', service_type: 'repair', equipment_category: 'Syringe pump', body: `${DEMO}\nReproduce the reported fault, diagnose, repair, then verify the function before return.`,
    checklist: [
      { key: 'repro', label: 'Reported fault reproduced or not reproduced (state which)', kind: 'check', required: true },
      { key: 'mech', label: 'Plunger drive and syringe clamp inspected', kind: 'check', required: true },
      { key: 'alarm', label: 'Occlusion and near-empty alarms checked after repair', kind: 'check', required: true },
    ],
  });
  for (const [code, st, title] of [['REP-GEN', 'repair', 'Corrective maintenance work instruction'], ['ASM-GEN', 'assessment', 'Diagnosis / assessment checklist'], ['INS-GEN', 'inspection', 'General inspection checklist']] as const)
    await publish({ code, title, service_type: st, body: `${DEMO}`, checklist: [{ key: 'done', label: 'Work instruction followed', kind: 'check', required: true }] });

  /* ================================================================== STAGE 1: client registered (one unit still to add) */
  const addClient = (d: unknown) => coord.post('/clients', d).catch(() => admin.post('/clients', d));
  const ngh = (await addClient({ code: 'NGH', name: 'Northpoint General Hospital', kind: 'hospital', address: 'Ridge Avenue, Example City (fictional)', contact_phone: '+63 900 000 0100', first_site: 'Main Campus' })).id as string;
  const nghSite = (await coord.get(`/clients/${ngh}`)).sites[0].id as string;
  const designation = (kind: string) => ({ kind, site_id: null, basis: 'Designation letter dated 2 Dec 2026 (fictional)', effective_from: '2026-12-01' });
  const addContact = (full_name: string, position_title: string, email: string, kinds: string[]) => {
    const d = { full_name, position_title, email, designations: kinds.map(designation) };
    return coord.post(`/clients/${ngh}/contacts`, d).catch(() => admin.post(`/clients/${ngh}/contacts`, d));
  };
  await addContact('Engr. Paolo Dizon', 'Biomedical Engineer', 'p.dizon@northpoint-demo.test', ['requester', 'receiver']);
  await addContact('Dr. Liza Ramos', 'Chief Administrative Officer', 'l.ramos@northpoint-demo.test', ['approver']);
  await addContact('Joy Santiago', 'Head Nurse, ICU', 'j.santiago@northpoint-demo.test', ['requester']);
  const dept = async (name: string) => (await coord.post(`/clients/${ngh}/departments`, { site_id: nghSite, name })).id as string;
  const icu = await dept('Intensive Care Unit');
  const er = await dept('Emergency Room');
  await dept('Ward 3');
  const look = await db.tx(async (q) => {
    const auth = async (kind: string, name: string) => (await q.query<{ id: string; user_id: string; full_name: string; email: string }>(`select a.id, a.user_id, u.full_name, u.email from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and u.full_name = $3 limit 1`, [ngh, kind, name]))[0]!;
    return { approver: await auth('approver', 'Dr. Liza Ramos'), receiver: await auth('receiver', 'Engr. Paolo Dizon'), requester: await auth('requester', 'Engr. Paolo Dizon') };
  });
  const reg = async (model_id: string, serial_no: string, asset_tag: string, department_id: string) => (await coord.post('/equipment', { client_org_id: ngh, site_id: nghSite, department_id, model_id, serial_no, asset_tag })).id as string;
  const eq0118 = await reg(base.vp300, 'VP3-24-0118', 'NGH-ICU-0412', icu);
  const eqMon = await reg(base.pm9, 'PM9-23-0410', 'NGH-ICU-0388', icu);
  const eqDef = await reg(base.df5, 'DF5-23-0042', 'NGH-ER-0107', er);
  for (const [m, s, t, d] of [[base.pm9, 'PM9-24-2210', 'NGH-ICU-0420', icu], [base.sp20, 'SP20-24-0931', 'NGH-ICU-0430', icu], [base.vp300, 'VP3-24-0124', 'NGH-ICU-0416', icu], [base.df5, 'DF5-24-0077', 'NGH-ER-0109', er]] as const) await reg(m, s, t, d);
  log.push('Northpoint General Hospital registered: Main Campus, 3 departments, 3 contacts with designations, 7 units');
  await snap('s1-clients');

  /* ================================================================== STAGE 2: the hero unit registered */
  const eq0121 = await reg(base.vp300, 'VP3-24-0121', 'NGH-ICU-0415', icu);
  // The office issues and prints the QR labels of the four units in scope (codes are fixed from here on).
  for (const id of [eq0121, eq0118, eqMon, eqDef]) await coord.get(`/labels/equipment/${id}`);
  await coord.raw('/labels/print', { equipment_ids: [eq0121, eq0118, eqMon, eqDef], layout: 'single_50x30' });
  await snap('s2-request');

  /* ================================================================== STAGE 3: request recorded from an e-mail, quotation awaiting pricing approval */
  const sr = await coord.post('/requests', {
    client_org_id: ngh, site_id: nghSite, channel: 'email',
    channel_evidence: "E-mail from p.dizon@northpoint-demo.test, subject 'Service request: ICU pumps, monitor PM, ER defibrillator'",
    requester_name: 'Engr. Paolo Dizon', requested_by_user_id: look.requester.user_id,
    description: 'Annual flow calibration of two ICU infusion pumps, preventive maintenance of one ICU patient monitor, and an electrical safety test of the ER defibrillator. Work on site at Main Campus.',
    preferred_schedule: 'Weekday mornings this month; ER unit after the morning shift',
    lines: [
      { equipment_id: eq0121, service_type: 'calibration', problem: 'Annual flow calibration', service_location: 'on_site' },
      { equipment_id: eq0118, service_type: 'calibration', problem: 'Annual flow calibration', service_location: 'on_site' },
      { equipment_id: eqMon, service_type: 'pm', problem: 'Scheduled preventive maintenance', service_location: 'on_site' },
      { equipment_id: eqDef, service_type: 'electrical_safety', problem: 'Annual electrical safety test', service_location: 'on_site' },
    ],
  });
  const R1 = sr.id as string;
  await coord.post(`/requests/${R1}/scope`);
  const qn = await coord.post(`/quotations/from-request/${R1}`, {});
  let rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
  const PRICE: Record<string, number> = { calibration: 185000, pm: 160000, electrical_safety: 220000 };
  const lineType = async (id: string) => (await one<{ service_type: string }>('select service_type from request_lines where id = $1', [id])).service_type;
  await coord.put(`/quotations/revisions/${rev.id}`, {
    valid_until: ahead(30), terms: 'Payment within 30 days of completion. On-site service at Main Campus. Fictional demonstration prices.', discount_cents: 0,
    lines: await Promise.all(rev.lines.map(async (l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: PRICE[await lineType(l.request_line_id)] ?? 150000 }))),
  });
  await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
  log.push(`${sr.number} recorded from an e-mail (channel: email) with 4 lines; ${qn.number} awaiting pricing approval`);
  await snap('s3-quote');

  /* ================================================================== STAGE 4: approved, issued, e-mailed; simulated client reply with a PO */
  await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard annual rates' });
  await coord.post(`/quotations/revisions/${rev.id}/issue`);
  rev = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1);
  const ctx = await coord.get(`/communications/context?request_id=${R1}&quotation_id=${qn.id}`);
  const qDocs = (ctx.documents as any[]).filter((d) => !d.job_id).map((d) => d.id);
  const qMail = await coord.post('/correspondence', {
    request_id: R1, quotation_id: qn.id, to: [look.approver.email], cc: [look.requester.email], document_ids: qDocs,
    subject: `Quotation ${qn.number} for ${sr.number}: Northpoint General Hospital`,
    body: 'Dear Dr. Ramos,\n\nPlease find attached our quotation for the calibration of two infusion pumps, the preventive maintenance of one patient monitor and the electrical safety test of one defibrillator.\n\nKind regards,\nCarla Mendoza\nBITS Biomedical Service Desk',
  });
  await coord.post(`/correspondence/${qMail.id}/send`);
  await outbox();
  await coord.post('/communications/demo/inbound', {
    reply_to_id: qMail.id, from_address: look.approver.email, subject: `Re: Quotation ${qn.number} for ${sr.number}: Northpoint General Hospital`,
    body: 'Dear Carla,\n\nThank you. Please find attached our Purchase Order NGH-PO-2026-1187 for the quoted services.\n\nRegards,\nDr. Liza Ramos\nNorthpoint General Hospital',
    with_attachment: true,
  });
  log.push(`${qn.number} approved (Service Manager), issued, e-mailed (test sink); simulated reply with PO received`);
  await snap('s4-authorize');

  /* ================================================================== STAGE 5: authorization recorded → jobs */
  const po = await coord.upload('quotation_revision', rev.id, 'NGH-PO-2026-1187.pdf', 'purchase_order', asset('NGH-PO-2026-1187.pdf'));
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'NGH-PO-2026-1187', evidence_file_id: po.id, confirm_total_cents: rev.total_cents });
  const jobOf = async (rid: string, eq: string) => (await one<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [rid, eq])).id;
  const J = { j1: await jobOf(R1, eq0121), j2: await jobOf(R1, eq0118), j3: await jobOf(R1, eqMon), j4: await jobOf(R1, eqDef) };

  // Lakeside (supporting): workshop repair and an on-site safety test, both authorized against the service agreement.
  const lmcReq = async (equipment_id: string, service_type: string, service_location: string, problem: string, description: string, evidence: string) => {
    const r = await coord.post('/requests', { client_org_id: base.lmc, site_id: base.lmcSite, channel: 'phone', channel_evidence: evidence, requester_name: 'Mark Aquino', requested_by_user_id: base.lmcMark.id, description, lines: [{ equipment_id, service_type, service_location, problem }] });
    await coord.post(`/requests/${r.id}/scope`);
    const d = await coord.get(`/requests/${r.id}`);
    await coord.post(`/requests/${r.id}/authorize-by-contract`, { line_ids: d.lines.map((l: any) => l.id), contract_id: base.contract });
    return { id: r.id as string, number: r.number as string, job: await jobOf(r.id, equipment_id) };
  };
  const wsR = await lmcReq(base.lmcSyr, 'repair', 'provider_workshop', 'Occlusion alarm sounds intermittently during infusion; unit taken out of use by the ICU.', 'Repair of an ICU syringe pump at the BITS workshop under SA-LMC-2026', 'Call from Mark Aquino (Engineering) to the service desk');
  const esR = await lmcReq(base.lmcMon, 'electrical_safety', 'on_site', 'Annual electrical safety test under SA-LMC-2026', 'Annual electrical safety test of an ICU patient monitor, on site', 'Call from Mark Aquino (Engineering) to the service desk');
  log.push(`Authorization recorded (Dr. Liza Ramos, PO NGH-PO-2026-1187, evidence uploaded) → 4 jobs; Lakeside ${wsR.number} (workshop repair) and ${esR.number} (on-site safety test) authorized by SA-LMC-2026`);
  await snap('s5-plan');

  /* ================================================================== STAGE 6: planned — technician, checklist, confirmed visit, Service Sheet */
  const attach = async (id: string) => {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Published checklist for this equipment and service' });
  };
  for (const id of [...Object.values(J), wsR.job, esR.job]) await attach(id);
  for (const id of [J.j1, J.j2, J.j3, esR.job]) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: base.u.tech1 });
  for (const id of [J.j4, wsR.job]) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: base.u.tech2 });
  const vA = await coord.post('/visits', { client_org_id: ngh, site_id: nghSite, planned_date: TODAY, planned_time: '08:30', notes: 'ICU, 3rd floor. Report to the Biomedical Engineering office first.', job_ids: [J.j1, J.j2, J.j3] });
  await coord.post(`/visits/${vA.id}/confirm`, { basis: 'client_phone', client_contact_name: 'Engr. Paolo Dizon', note: 'Agreed by phone with Biomedical Engineering' });
  const vB = await coord.post('/visits', { client_org_id: ngh, site_id: nghSite, planned_date: ahead(6), planned_time: '09:00', notes: 'Emergency Room. Defibrillator available after the morning shift.', job_ids: [J.j4] });
  const sheet = await coord.post('/completion/service-sheets', { job_ids: [J.j1, J.j2, J.j3] });
  // The fictional "signed" scan is made from this exact sheet (film/capture/tools/mkdocs.py; marks are labelled fictional).
  mkdirSync(ASSETS, { recursive: true });
  writeFileSync(resolve(ASSETS, `${sheet.number}.pdf`), await coord.bytes(`/files/${sheet.file_id}`));
  const mk = spawnSync('uv', ['run', '-q', '--with', 'pymupdf', 'python', '-I', resolve(ASSETS, '../../capture/tools/mkdocs.py'), ASSETS], { encoding: 'utf8', shell: true });
  if (mk.status !== 0) throw new Error(`mkdocs failed: ${mk.stderr}`);
  const vC = await coord.post('/visits', { client_org_id: base.lmc, site_id: base.lmcSite, planned_date: TODAY, planned_time: '14:00', notes: 'ICU. Ask for Mark Aquino at Engineering.', job_ids: [esR.job] });
  await coord.post(`/visits/${vC.id}/confirm`, { basis: 'provider_schedule', note: 'Scheduled under SA-LMC-2026' }).catch(() => coord.post(`/visits/${vC.id}/confirm`, { basis: 'client_phone', client_contact_name: 'Mark Aquino', note: 'Agreed by phone' }));
  await coord.post('/completion/service-sheets', { job_ids: [esR.job] });
  log.push(`${vA.number} today 08:30 confirmed by phone, 3 jobs, Service Sheet ${sheet.number}; ${vB.number} in 6 days (tentative) for the defibrillator; ${vC.number} Lakeside 14:00`);
  await snap('s6-field');

  /* ================================================================== STAGE 7: work submitted with the signed Service Sheet */
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const ida = sel.find((x) => x.usable && x.tag === 'IDA-02');
  if (!ida) throw new Error('IDA-02 not selectable');
  const readings = (vals: [string, string, string]) => (['25', '100', '500'] as const).map((nominal, i) => ({ kind: 'calibration_point', quantity: 'flow_rate', point_key: `f${nominal}`, parameter: `Flow rate at ${nominal} mL/h`, unit: 'mL/h', nominal, as_found: vals[i], as_left: vals[i], limit_text: '± 5 % (demo limit)', result: 'pass', instrument_id: ida.instrument_id }));
  const calResult = (vals: [string, string, string], findings: string) => ({
    service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the stated limit (demonstration)', findings,
    work_performed: 'Visual and functional checks; flow measured at 25, 100 and 500 mL/h with IDA-02. No adjustment needed.',
    checklist_answers: ['visual', 'selftest', 'occlusion', 'battery'].map((key) => ({ key, value: 'pass' })),
    readings: readings(vals), references: [{ instrument_id: ida.instrument_id, certificate_id: ida.certificate_id, replacement_reason: '' }],
  });
  const pmResult = { service_date: TODAY, outcome: 'pass', decision_rule: 'All checklist items done and satisfactory', findings: 'Monitor in good condition. SpO₂ sensor cable worn near the connector; replacement advised.', work_performed: 'Cleaned housing, screen and cables; inspected accessories; checked alarms and battery operation.', checklist_answers: ['clean', 'cables', 'alarms', 'battery'].map((key) => ({ key, value: 'pass' })), readings: [], references: [], verification: { status: 'performed', method: 'Power-on self-test and simulated alarm check after PM', summary: 'Monitor powered up, all parameters displayed, alarms audible.', reason: '' } };
  for (const id of [J.j1, J.j2, J.j3]) await tech1.post(`/jobs/${id}/start`);
  const scan = await tech1.upload('completion_form', sheet.id, `${sheet.number}-signed.pdf`, 'signed_completion', asset(`${sheet.number}-signed.pdf`));
  const ev = await tech1.post(`/completion/forms/${sheet.id}/evidence`, { file_id: scan.id, signer_authority_id: look.receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original filed in the NGH job folder, office cabinet A' });
  await tech1.post(`/jobs/${J.j1}/submit`, calResult(['24.9', '100.4', '498.8'], 'Unit in good condition. All flow points within the demonstration limit.'));
  await tech1.post(`/jobs/${J.j2}/submit`, calResult(['25.1', '100.3', '501.2'], 'Unit in good condition. Door latch slightly stiff; advised the ward.'));
  await tech1.post(`/jobs/${J.j3}/submit`, pmResult);
  await ops.post(`/completion/forms/${sheet.id}/evidence/${ev.id}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true } });
  log.push('3 ICU jobs submitted with the signed Service Sheet; the sheet evidence accepted by the Service Manager');
  await snap('s7-review');

  /* ------------------------------------------------------------------ summary + credentials */
  const queues = async (who: Awaited<ReturnType<typeof as>>, name: string) => {
    const w = await who.get('/workspace');
    return `${name}: ${w.summary?.action ?? '?'} need action · ${(w.queues as any[]).filter((x) => x.total).map((x) => `${x.key} ${x.total}`).join(', ')}`;
  };
  for (const [w, n] of [[coord, 'coordinator'], [ops, 'manager'], [tech1, 'tech1'], [reviewer, 'reviewer']] as const) log.push(await queues(w, n));
  const ids = { ngh, nghSite, R1, srNumber: sr.number, quotation: qn.id, quotationNumber: qn.number, revision: rev.id, jobs: J, units: { eq0121, eq0118, eqMon, eqDef }, visits: { vA: vA.id, vB: vB.id, vC: vC.id }, sheet: sheet.id, sheetNumber: sheet.number, lmc: { workshop: wsR, safety: esR, syringe: base.lmcSyr } };
  writeFileSync(resolve(stagesDir, 'ids.json'), JSON.stringify(ids, null, 1));
  writeFileSync(credFile, ['FICTIONAL FILM DEMO ACCOUNTS (backend/data/film-demo.db.gz only; not for real use)', `Password for every film account: ${password}`, '', ...STAFF.map(([k, n, t]) => `${`${k}@provider.test`.padEnd(26)} ${n} — ${t}`), ''].join('\n'));
  console.log(['Film demo v2 created (fictional):', ...log.map((l) => `  - ${l}`), `Stages: ${stagesDir}`, `Credentials: ${credFile}`].join('\n'));
  void randomUUID;
} finally {
  await db.close();
}
