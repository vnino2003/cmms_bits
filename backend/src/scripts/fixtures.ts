import { hashPassword } from '../auth/password';
import type { Queryable } from '../db/types';

/**
 * FICTIONAL demonstration data: one provider, two client hospitals (A with two sites, B with one),
 * every provider responsibility and every client authority. Names, serials, certificates and the
 * procedure are invented for testing; the procedure is NOT a real method and states no real limits.
 */
export const DEMO_USERS = {
  admin: 'admin@provider.test',
  ops: 'ops@provider.test',
  coord: 'coord@provider.test',
  commercial: 'sales@provider.test',
  tech1: 'tech1@provider.test',
  tech2: 'tech2@provider.test',
  reviewer: 'reviewer@provider.test',
  signatory: 'signatory@provider.test',
  quality: 'quality@provider.test',
  custody: 'custody@provider.test',
  billing: 'billing@provider.test',
  assets: 'assets@provider.test',
  aAdmin: 'admin@hospital-a.test',
  aRequester: 'requester@hospital-a.test',
  aApprover: 'approver@hospital-a.test',
  aReceiver: 'receiver@hospital-a.test',
  aAnnex: 'annex@hospital-a.test',
  bRequester: 'requester@hospital-b.test',
  bApprover: 'approver@hospital-b.test',
  bReceiver: 'receiver@hospital-b.test',
} as const;

export interface Fixture {
  users: Record<keyof typeof DEMO_USERS, string>;
  orgA: string;
  orgB: string;
  siteAMain: string;
  siteAAnnex: string;
  siteBMain: string;
  pumpsA: string[];
  pumpsB: string[];
  annexUnit: string;
  modelPump: string;
  ida: string;
  idaCert: string;
  esa: string;
  esaCert: string;
  procCal: string;
  procPm: string;
  contractA: string;
  authorities: Record<string, string>;
  trainingProgram: string;
  trainingSession: string;
}

export async function seedFixtures(q: Queryable, password: string): Promise<Fixture> {
  const hash = await hashPassword(password);
  await q.query(`insert into settings (key, value) values ('provider_name', '"Demo Biomedical Services (fictional)"'), ('provider_address', '"Unit 1, Example Bldg., Quezon City (fictional)"'), ('provider_contact', '"+63 2 0000 0000"')`);
  const users = {} as Record<keyof typeof DEMO_USERS, string>;
  const provider: [keyof typeof DEMO_USERS, string, string, string[]][] = [
    ['admin', 'Ana Admin', 'IT Administrator', ['provider_admin']],
    // Six roles (docs/20): Technical reviewer and Authorized signatory are their own roles.
    ['ops', 'Oscar Operations', 'Service Manager', ['service_manager']],
    ['coord', 'Carla Coordinator', 'Service Coordinator', ['coordinator']],
    ['commercial', 'Sam Sales', 'Service Coordinator (quotations)', ['coordinator']],
    ['tech1', 'Tomas Technician', 'Biomedical Technician', ['technician']],
    ['tech2', 'Tina Technician', 'Biomedical Technician', ['technician']],
    ['reviewer', 'Rita Reviewer', 'Technical Reviewer', ['reviewer']],
    ['signatory', 'Sergio Signatory', 'Authorized Signatory', ['signatory']],
    ['quality', 'Quinn Quality', 'Service Manager (quality)', ['service_manager']],
    ['custody', 'Cora Custody', 'Service Coordinator (custody)', ['coordinator']],
    ['billing', 'Bea Billing', 'Service Coordinator (billing)', ['coordinator']],
    ['assets', 'Ada Assets', 'Asset & Instrument Officer', ['asset_officer']],
  ];
  for (const [k, name, title, roles] of provider) {
    const [u] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, password_hash, must_change_password) values ($1,$2,$3,'provider',$4,false) returning id`, [DEMO_USERS[k], name, title, hash]);
    users[k] = u!.id;
    for (const r of roles) await q.query(`insert into user_roles (user_id, role, basis) values ($1,$2,'Demo designation (fictional office order)')`, [u!.id, r]);
  }
  const [a] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('HOSP-A', 'Hospital A (fictional)', 'hospital', 'Example City') returning id`);
  const [b] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('HOSP-B', 'Hospital B (fictional)', 'hospital', 'Sample Town') returning id`);
  const [aMain] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main Campus', 'Example City') returning id`, [a!.id]);
  const [aAnnex] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Annex Clinic', 'Example City') returning id`, [a!.id]);
  const [bMain] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main', 'Sample Town') returning id`, [b!.id]);
  const [icu] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'ICU') returning id`, [a!.id, aMain!.id]);

  const authorities: Record<string, string> = {};
  const client: [keyof typeof DEMO_USERS, string, string, string, [string, string | null][]][] = [
    ['aAdmin', 'Alma Admin', 'Hospital Biomedical Head', a!.id, [['admin', null], ['viewer', null]]],
    ['aRequester', 'Rene Requester', 'Head Nurse, ICU', a!.id, [['requester', aMain!.id]]],
    ['aApprover', 'Paz Approver', 'Chief Administrative Officer', a!.id, [['approver', null]]],
    ['aReceiver', 'Remy Receiver', 'Biomedical Engineer', a!.id, [['receiver', null]]],
    ['aAnnex', 'Nina Annex', 'Annex Nurse', a!.id, [['requester', aAnnex!.id], ['receiver', aAnnex!.id]]],
    ['bRequester', 'Ben Requester', 'Nurse Supervisor', b!.id, [['requester', null]]],
    ['bApprover', 'Bert Approver', 'Administrator', b!.id, [['approver', null]]],
    ['bReceiver', 'Bianca Receiver', 'Engineering Staff', b!.id, [['receiver', null]]],
  ];
  for (const [k, name, title, org, auths] of client) {
    const [u] = await q.query<{ id: string }>(
      // Hospital people are named CONTACTS without a login.
      `insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, portal_retired_at) values ($1,$2,$3,'client',$4,null,false,now()) returning id`,
      [DEMO_USERS[k], name, title, org],
    );
    users[k] = u!.id;
    for (const [kind, site] of auths) {
      const [au] = await q.query<{ id: string }>(
        `insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, created_by) values ($1,$2,$3,$4,'Demo designation letter (fictional)','2026-01-01',$5) returning id`,
        [org, u!.id, kind, site, users.coord],
      );
      authorities[`${k}:${kind}`] = au!.id;
    }
  }

  const [mf] = await q.query<{ id: string }>(`insert into manufacturers (name) values ('Acme Medical (fictional)') returning id`);
  const [mf2] = await q.query<{ id: string }>(`insert into manufacturers (name) values ('Delta Devices (fictional)') returning id`);
  const [pump] = await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category) values ($1, 'IP-100 Infusion Pump', 'Infusion pump') returning id`, [mf!.id]);
  await q.query(`insert into models (manufacturer_id, name, category) values ($1, 'D-5 Defibrillator', 'Defibrillator')`, [mf2!.id]);
  const pumpsA: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const [e] = await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag) values ($1,$2,$3,$4,$5,$6) returning id`, [
      a!.id,
      aMain!.id,
      icu!.id,
      pump!.id,
      `IPA-${String(i).padStart(4, '0')}`,
      `A-BME-${100 + i}`,
    ]);
    pumpsA.push(e!.id);
  }
  const [annexUnit] = await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, model_id, serial_no, asset_tag) values ($1,$2,$3,'IPA-ANX-01','A-ANX-1') returning id`, [a!.id, aAnnex!.id, pump!.id]);
  const pumpsB: string[] = [];
  for (let i = 1; i <= 2; i++) {
    const [e] = await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, model_id, serial_no, asset_tag) values ($1,$2,$3,$4,$5) returning id`, [b!.id, bMain!.id, pump!.id, `IPB-${i}`, `B-${i}`]);
    pumpsB.push(e!.id);
  }

  // Capabilities and certificate coverage are recorded (docs/24): an infusion analyzer is not a safety analyzer.
  const [ida] = await q.query<{ id: string }>(
    `insert into reference_instruments (tag, description, manufacturer, model, serial_no, capabilities) values ('IDA-01', 'Infusion device analyzer', 'Example Metrology (fictional)', 'IDA-X', 'IDA-77001', $1) returning id`,
    [JSON.stringify([{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }, { quantity: 'pressure', unit: 'kPa', range_min: 0, range_max: 200 }])],
  );
  const [idaCert] = await q.query<{ id: string }>(
    `insert into instrument_certificates (instrument_id, cert_no, issuer, calibration_date, valid_until_stated, provider_due_date, scope_text, created_by, covered_quantities)
     values ($1, 'EXT-CAL-2026-0110', 'Example Calibration Lab (fictional)', '2026-01-10', null, '2027-01-10', 'Flow 1–1000 mL/h; occlusion pressure 0–200 kPa (fictional)', $2, '{flow_rate,pressure}') returning id`,
    [ida!.id, users.custody],
  );
  const [esa] = await q.query<{ id: string }>(
    `insert into reference_instruments (tag, description, manufacturer, model, serial_no, capabilities) values ('ESA-01', 'Electrical safety analyzer', 'Example Metrology (fictional)', 'ESA-Y', 'ESA-88002', $1) returning id`,
    [JSON.stringify([
      { quantity: 'protective_earth_resistance', unit: 'Ω', range_min: 0, range_max: 2 },
      { quantity: 'insulation_resistance', unit: 'MΩ', range_min: 0, range_max: 500 },
      { quantity: 'leakage_current', unit: 'µA', range_min: 0, range_max: 10000 },
      { quantity: 'voltage', unit: 'V', range_min: 0, range_max: 300 },
    ])],
  );
  const [esaCert] = await q.query<{ id: string }>(
    `insert into instrument_certificates (instrument_id, cert_no, issuer, calibration_date, valid_until_stated, provider_due_date, created_by)
     values ($1, 'EXT-CAL-2025-0630', 'Example Calibration Lab (fictional)', '2025-06-30', '2026-06-30', '2026-06-30', $2) returning id`,
    [esa!.id, users.custody],
  );

  // docs/26: each instrument is also one company asset (location, custodian), linked by id.
  const [lab] = await q.query<{ id: string }>(`insert into company_locations (name, kind, created_by) values ('Calibration Lab', 'lab', $1) returning id`, [users.custody]);
  for (const [iid, tag, name, model, serial] of [[ida!.id, 'IDA-01', 'Infusion device analyzer', 'IDA-X', 'IDA-77001'], [esa!.id, 'ESA-01', 'Electrical safety analyzer', 'ESA-Y', 'ESA-88002']] as const)
    await q.query(
      `insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, location, location_id, custodian_user_id, created_by, instrument_id) values ($1,$2,'reference_instrument','Example Metrology (fictional)',$3,$4,'Calibration Lab',$5,$6,$6,$7)`,
      [tag, name, model, serial, lab!.id, users.custody, iid],
    );

  const [procCal] = await q.query<{ id: string }>(
    `insert into procedures (code, revision, title, service_type, body, decision_rule, checklist, created_by) values ('DEMO-CAL-IP', 1, 'DEMO infusion pump flow calibration (fictional, not a real method)', 'calibration',
      'FICTIONAL DEMONSTRATION PROCEDURE. Replace with the provider''s approved method. Limits are NOT stated here.',
      'Simple acceptance: reading within the limit stated in the approved method (demo)', $1, $2) returning id`,
    [JSON.stringify([
      { key: 'visual', label: 'Visual inspection', kind: 'check', required: true },
      { key: 'alarm', label: 'Occlusion alarm test', kind: 'check', required: true },
    ]), users.reviewer],
  );
  const [procPm] = await q.query<{ id: string }>(
    `insert into procedures (code, revision, title, service_type, body, checklist, created_by) values ('DEMO-PM-IP', 1, 'DEMO infusion pump PM checklist (fictional)', 'pm', 'FICTIONAL DEMONSTRATION CHECKLIST.', $1, $2) returning id`,
    [JSON.stringify([
      { key: 'clean', label: 'Cleaning', kind: 'check', required: true },
      { key: 'battery', label: 'Battery check', kind: 'check', required: true },
    ]), users.reviewer],
  );
  // One general service checklist for each other service, written and published by the Technical reviewer (docs/21),
  // so a job is never started without instructions. Fictional; they apply to any unit of that service.
  for (const [code, st, title] of [
    ['DEMO-REP-GEN', 'repair', 'DEMO corrective maintenance work instruction (fictional)'],
    ['DEMO-INS-GEN', 'inspection', 'DEMO inspection checklist (fictional)'],
    ['DEMO-ES-GEN', 'electrical_safety', 'DEMO electrical safety test checklist (fictional)'],
    ['DEMO-OTH-GEN', 'other', 'DEMO general service work instruction (fictional)'],
    ['DEMO-ASM-GEN', 'assessment', 'DEMO diagnosis / assessment checklist (fictional)'],
  ] as const) {
    await q.query(
      `insert into procedures (code, revision, title, service_type, body, checklist, created_by, published_by, published_at) values ($1, 1, $2, $3, 'FICTIONAL DEMONSTRATION WORK INSTRUCTION.', '[]', $4, $4, now())`,
      [code, title, st, users.reviewer],
    );
  }
  await q.query('update procedures set published_by = $1, published_at = now() where published_at is null', [users.reviewer]);
  // The Authorized signatory signs the document kinds in their scope (docs/20).
  for (const k of ['calibration_certificate', 'test_report', 'service_report', 'service_summary']) {
    await q.query(`insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,'Demo signatory designation (fictional)',$3)`, [users.signatory, k, users.admin]);
  }
  const [contractA] = await q.query<{ id: string }>(
    `insert into contracts (client_org_id, ref_no, title, service_types, site_id, start_date, end_date, created_by) values ($1,'CT-A-2026','Annual PM (fictional)','{pm,inspection}',$2,'2026-01-01','2026-12-31',$3) returning id`,
    [a!.id, aMain!.id, users.commercial],
  );
  // Fictional training program and one open session (capacity 3, for capacity tests and demos).
  const [tp] = await q.query<{ id: string }>(
    `insert into training_programs (code, title, description, audience, prerequisites, created_by) values ('BME-101', 'Medical equipment care basics (fictional demo)',
      'Fictional demonstration course: safe handling, cleaning and first-line checks of common ward equipment. Not a real course outline.', 'Nurses and biomedical staff', 'None', $1) returning id`,
    [users.coord],
  );
  const [ts] = await q.query<{ id: string }>(
    `insert into training_sessions (program_id, starts_on, ends_on, schedule_text, venue, delivery_mode, capacity, registration_deadline, fee_text, instructions, status, created_by)
     values ($1, '2027-01-20', '2027-01-20', '8:00 AM to 5:00 PM', 'Training room (fictional address)', 'in_person', 3, '2027-01-15', 'Fee to be confirmed by the provider (demo)', 'Bring a valid ID.', 'open', $2) returning id`,
    [tp!.id, users.coord],
  );
  // Company e-mail: local test sink only (nothing leaves the machine).
  await q.query(`insert into settings (key, value) values ('email_config', $1)`, [
    JSON.stringify({ transport: 'test_sink', sender_address: 'service@provider.test', sender_name: 'Demo Biomedical Services (fictional)', reply_to: 'service@provider.test', company_recipients: ['alerts@provider.test'], send_acknowledgments: true, send_internal_alerts: true, send_training: true, send_correspondence: true, gmail_client_id: '', test_fail_next: 0 }),
  ]);

  return {
    users,
    orgA: a!.id,
    orgB: b!.id,
    siteAMain: aMain!.id,
    siteAAnnex: aAnnex!.id,
    siteBMain: bMain!.id,
    pumpsA,
    pumpsB,
    annexUnit: annexUnit!.id,
    modelPump: pump!.id,
    ida: ida!.id,
    idaCert: idaCert!.id,
    esa: esa!.id,
    esaCert: esaCert!.id,
    procCal: procCal!.id,
    procPm: procPm!.id,
    contractA: contractA!.id,
    authorities,
    trainingProgram: tp!.id,
    trainingSession: ts!.id,
  };
}
