import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashPassword } from '../auth/password';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';
import { DEMO_USERS, seedFixtures } from './fixtures';
import { ROLE_NOTE } from './showcase-accounts';
import { applyRealisticNames } from './showcase-realistic';

/**
 * SHOWCASE demo database (docs/13-ROLE-WORKSPACES.md): a SEPARATE, wholly fictional database for
 * walking through every role and every stage. It never touches provider-demo.db.gz, its uploads, the
 * normal local database or PostgreSQL.
 *
 *   npm run demo:showcase            create it (refuses if it exists)
 *   npm run demo:showcase -- --reset delete and recreate the SHOWCASE database only
 *
 * Writes backend/data/provider-showcase.db.gz, backend/data/showcase-uploads/ and
 * backend/data/showcase-credentials.txt (all git-ignored). The password is random and is written
 * only to that file; it is never printed.
 *
 * Every stage is reached through the real API (in-process), so each record passed the same rules as
 * real work. Names, places, e-mail addresses (*.test) and numbers are invented. E-mail goes to the
 * local test sink only.
 */
// SHOWCASE_DATA_DIR: build the showcase in another folder (then swap it in); default backend/data.
const DATA = process.env.SHOWCASE_DATA_DIR ? resolve(process.env.SHOWCASE_DATA_DIR) : resolve(SERVER_ROOT, 'data');
const file = resolve(DATA, 'provider-showcase.db.gz');
const uploads = resolve(DATA, 'showcase-uploads');
const credFile = resolve(DATA, 'showcase-credentials.txt');
if (!file.endsWith('provider-showcase.db.gz') || file.endsWith('provider-demo.db.gz')) throw new Error('Refusing: wrong target');

if (existsSync(file)) {
  if (!process.argv.includes('--reset')) {
    console.log(`Showcase database already exists: ${file}\nUse "npm run demo:showcase -- --reset" to recreate it (showcase only).`);
    process.exit(0);
  }
  rmSync(file, { force: true });
  rmSync(uploads, { recursive: true, force: true });
}
mkdirSync(uploads, { recursive: true });

// SHOWCASE_KEEP_PASSWORD: a rebuild keeps the password already in the credentials file (never printed).
const kept = process.env.SHOWCASE_KEEP_PASSWORD && existsSync(credFile) ? /Password for every showcase account: (\S+)/.exec(readFileSync(credFile, 'utf8'))?.[1] : undefined;
const password = kept ?? `Show-${randomBytes(9).toString('base64url')}-1`;
/** docs/18: a Service manager authorized for technical review AND holding signatory scopes. */
const EXTRA = { revsign: 'revsign@provider.test' } as const;
type Who = keyof typeof DEMO_USERS | keyof typeof EXTRA;
const EMAIL: Record<Who, string> = { ...DEMO_USERS, ...EXTRA };

const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: uploads, databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });
const now = () => new Date();
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const day = (offset: number) => new Date(Date.now() + offset * 864e5);
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(d);
const TODAY = ymd(now());
/** docs/24: the base instruments have no recorded capabilities, so the reviewer confirms suitability in words. */
const CONFIRM = 'Checked against the instrument calibration certificate: type and range suitable for these readings.';

try {
  await migrate(db);
  const fx = await db.tx((q) => seedFixtures(q, password));
  // Realistic names on the seeded master data, before any frozen record exists (showcase-realistic.ts).
  await db.tx((q) => applyRealisticNames(q));
  // The earlier process: the company used the generic completion form until the Service Sheet switch
  // (showcase-service-sheet-demo.ts changes the setting through the admin API). Jobs on a form keep it.
  await db.tx((q) => q.query(`insert into settings (key, value) values ('work_acknowledgment_evidence', '"completion_form"') on conflict (key) do update set value = excluded.value`));

  /* ---------- Fictional names, a third hospital, more units, a combined reviewer+signatory ---------- */
  const extra = await db.tx(async (q) => {
    const hash = await hashPassword(password);
    await q.query(`update settings set value = '"BITS Biomedical"' where key = 'provider_name'`);
    await q.query(`update client_orgs set name = 'St. Clare General Hospital' where id = $1`, [fx.orgA]);
    await q.query(`update client_orgs set name = 'Valley View Medical Center' where id = $1`, [fx.orgB]);
    const [c] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('HOSP-C', 'Bayside Doctors Hospital', 'hospital', 'Parañaque City') returning id`);
    const [cMain] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main Building', 'Parañaque City') returning id`, [c!.id]);
    const [cOr] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'Operating Rooms') returning id`, [c!.id, cMain!.id]);
    const [cEr] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'Emergency') returning id`, [c!.id, cMain!.id]);
    const auth: Record<string, string> = {};
    for (const [email, name, title, kinds] of [
      ['requester@hospital-c.test', 'Dina Dela Cruz', 'OR Nurse Supervisor', ['requester']],
      ['approver@hospital-c.test', 'Paolo Serrano', 'Hospital Administrator', ['approver']],
      ['receiver@hospital-c.test', 'Rhea Domingo', 'Biomedical Engineer', ['receiver']],
    ] as [string, string, string, string[]][]) {
      const [u] = await q.query<{ id: string }>(
        `insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, portal_retired_at) values ($1,$2,$3,'client',$4,null,false,now()) returning id`,
        [email, name, title, c!.id],
      );
      for (const k of kinds) {
        const [a] = await q.query<{ id: string }>(
          `insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, created_by) values ($1,$2,$3,null,'Designation letter','2026-01-01',$4) returning id`,
          [c!.id, u!.id, k, fx.users.coord],
        );
        auth[k] = a!.id;
      }
    }
    const [mf] = await q.query<{ id: string }>(`insert into manufacturers (name) values ('Northfield Medical') returning id`);
    const [mon] = await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category) values ($1, 'PM-9 Patient Monitor', 'Patient monitor') returning id`, [mf!.id]);
    const [esu] = await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category) values ($1, 'ESU-2 Electrosurgical Unit', 'Electrosurgical unit') returning id`, [mf!.id]);
    const unit = async (org: string, site: string, dept: string | null, model: string, sn: string, tag: string) =>
      (await q.query<{ id: string }>(`insert into client_equipment (client_org_id, site_id, department_id, model_id, serial_no, asset_tag) values ($1,$2,$3,$4,$5,$6) returning id`, [org, site, dept, model, sn, tag]))[0]!.id;
    const monitorsC = [await unit(c!.id, cMain!.id, cEr!.id, mon!.id, 'PM9-C-0001', 'C-BME-201'), await unit(c!.id, cMain!.id, cEr!.id, mon!.id, 'PM9-C-0002', 'C-BME-202')];
    const esuC = await unit(c!.id, cMain!.id, cOr!.id, esu!.id, 'ESU2-C-0101', 'C-BME-301');
    const monitorB = await unit(fx.orgB, fx.siteBMain, null, mon!.id, 'PM9-B-0007', 'B-MON-7');

    // More of St. Clare General Hospital's units, across departments and models (enough to filter and page).
    const [defib] = await q.query<{ id: string }>(`select id from models where name = 'D-5 Defibrillator'`);
    const deptA: Record<string, string> = {};
    for (const name of ['Emergency', 'Operating Rooms', 'Ward 3']) {
      deptA[name] = (await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,$3) returning id`, [fx.orgA, fx.siteAMain, name]))[0]!.id;
    }
    for (let i = 1; i <= 8; i++) await unit(fx.orgA, fx.siteAMain, i <= 4 ? deptA['Emergency']! : deptA['Ward 3']!, mon!.id, `PM9-A-${String(i).padStart(4, '0')}`, `A-MON-${300 + i}`);
    for (let i = 1; i <= 5; i++) await unit(fx.orgA, fx.siteAMain, i <= 3 ? deptA['Emergency']! : deptA['Operating Rooms']!, defib!.id, `D5-A-${String(i).padStart(4, '0')}`, `A-DEF-${400 + i}`);
    await unit(fx.orgA, fx.siteAMain, deptA['Operating Rooms']!, esu!.id, 'ESU2-A-0001', 'A-ESU-501');
    await q.query(`update client_equipment set status = 'inactive' where serial_no = 'PM9-A-0008' and client_org_id = $1`, [fx.orgA]);

    // A NEW client with no service history yet: contacts and a few registered units only.
    const [d] = await q.query<{ id: string }>(`insert into client_orgs (code, name, kind, address) values ('HOSP-D', 'Riverbend Community Hospital', 'hospital', 'Marikina City') returning id`);
    const [dMain] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Main Hospital', 'Marikina City') returning id`, [d!.id]);
    const [dOpd] = await q.query<{ id: string }>(`insert into sites (client_org_id, name, address) values ($1, 'Outpatient Clinic', 'Marikina City') returning id`, [d!.id]);
    const [dIcu] = await q.query<{ id: string }>(`insert into departments (client_org_id, site_id, name) values ($1,$2,'ICU') returning id`, [d!.id, dMain!.id]);
    for (const [email, name, title, kind] of [
      ['purchasing@hospital-d.test', 'Marco Mercado', 'Purchasing Officer', 'approver'],
      ['biomed@hospital-d.test', 'Lia Lanuza', 'Biomedical Technician', 'receiver'],
    ] as [string, string, string, string][]) {
      const [u] = await q.query<{ id: string }>(
        `insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, portal_retired_at) values ($1,$2,$3,'client',$4,null,false,now()) returning id`,
        [email, name, title, d!.id],
      );
      await q.query(`insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, created_by) values ($1,$2,$3,null,'Designation letter','2026-11-01',$4)`, [d!.id, u!.id, kind, fx.users.coord]);
    }
    await unit(d!.id, dMain!.id, dIcu!.id, mon!.id, 'PM9-D-0001', 'RCH-ICU-01');
    await unit(d!.id, dMain!.id, dIcu!.id, mon!.id, 'PM9-D-0002', 'RCH-ICU-02');
    await unit(d!.id, dOpd!.id, null, defib!.id, 'D5-D-0001', 'RCH-OPD-01');

    // Fictional names for the showcase (roles come from the four-role fixtures, docs/18).
    await q.query(`update users set full_name = 'Sam Santos' where id = $1`, [fx.users.commercial]);

    // One Service manager authorized for review and holding signatory scopes.
    const [rs] = await q.query<{ id: string }>(`insert into users (email, full_name, position_title, kind, password_hash, must_change_password) values ($1,'Vera Manalo','Service Manager (technical; authorized signatory)','provider',$2,false) returning id`, [EXTRA.revsign, hash]);
    await q.query(`insert into user_roles (user_id, role, basis) values ($1,'service_manager','Designation')`, [rs!.id]);
    await q.query(`insert into staff_authorizations (user_id, kind, basis, granted_by) values ($1,'technical_review','Designation',$2)`, [rs!.id, fx.users.admin]);
    for (const k of ['calibration_certificate', 'test_report', 'service_report', 'service_summary']) {
      await q.query(`insert into signatory_scopes (user_id, doc_kind, basis, granted_by) values ($1,$2,'Signatory designation',$3)`, [rs!.id, k, fx.users.admin]);
    }
    // A web inquiry still to be handled (written as the public form would store it).
    const [inq] = await q.query<{ id: string }>(
      `insert into inquiries (reference, organization_name, site_name, address, contact_name, contact_position, contact_email, contact_phone, preferred_location, preferred_schedule, message, idempotency_key, submit_ip, kind)
       values ('INQ-SHOW-0001', 'Lakeside Family Clinic', 'Main', 'Laguna', 'Lena Abad', 'Clinic Administrator', 'lena@lakeside-clinic.test', '+63 900 000 0000', 'on_site', 'Within the month', 'Please quote calibration and electrical safety testing for our infusion pumps and two monitors.', 'showcase-inq-1', '127.0.0.1', 'quotation') returning id`,
    );
    await q.query(`insert into inquiry_lines (inquiry_id, position, service_type, equipment_description, manufacturer, model, serial_no, qty, problem) values ($1,1,'calibration','Infusion pump','Arcadia Medical','IP-100','',4,''),($1,2,'electrical_safety','Patient monitor','Northfield Medical','PM-9','',2,'')`, [inq!.id]);
    return { orgC: c!.id, siteC: cMain!.id, authC: auth, monitorsC, esuC, monitorB };
  });

  /* ---------- In-process API client (the same as the test helpers) ---------- */
  const app = createApp({ config: config as never, db, log: () => {}, now });
  resetLoginLimits();
  const cookies = new Map<Who, string>();
  const as = async (who: Who) => {
    if (!cookies.has(who)) {
      const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: EMAIL[who], password }) });
      if (res.status !== 200) throw new Error(`login ${who} failed ${res.status}`);
      cookies.set(who, res.headers.get('set-cookie')!.split(';')[0]!);
    }
    const cookie = cookies.get(who)!;
    const call = async (method: string, path: string, data?: unknown) => {
      const res = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await res.text();
      let body: any = text;
      try { body = JSON.parse(text); } catch { /* not json */ }
      if (res.status >= 300) throw new Error(`${who} ${method} ${path} → ${res.status} ${text.slice(0, 400)}`);
      return body;
    };
    return {
      get: (p: string) => call('GET', p),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerKind: string, ownerId: string, name: string, kind: string, bytes: Buffer = PDF) => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(bytes)], name));
        fd.set('owner_kind', ownerKind);
        fd.set('owner_id', ownerId);
        fd.set('kind', kind);
        const res = await app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
        if (res.status !== 201) throw new Error(`upload ${name} → ${res.status} ${await res.text()}`);
        return (await res.json()) as { id: string };
      },
    };
  };
  const coord = await as('coord');
  /** A second service coordinator prepares quotations; pricing approval (when the policy requires it) is the Service manager's. */
  const sales = await as('commercial');
  const tech = await as('tech1');
  const custody = await as('custody');
  const ops = await as('ops');

  interface O { org: string; site: string; requester: string | null; name: string; approver: string; receiver: string; receiverName: string }
  const orgs: Record<'A' | 'B' | 'C', O> = {
    A: { org: fx.orgA, site: fx.siteAMain, requester: fx.users.aRequester, name: 'Rene Castillo', approver: fx.authorities['aApprover:approver']!, receiver: fx.authorities['aReceiver:receiver']!, receiverName: 'Remy Dizon' },
    B: { org: fx.orgB, site: fx.siteBMain, requester: fx.users.bRequester, name: 'Ben Torres', approver: fx.authorities['bApprover:approver']!, receiver: fx.authorities['bReceiver:receiver']!, receiverName: 'Bianca Ramos' },
    C: { org: extra.orgC, site: extra.siteC, requester: null, name: 'Dina Dela Cruz', approver: extra.authC.approver!, receiver: extra.authC.receiver!, receiverName: 'Rhea Domingo' },
  };
  let poNo = 0;

  const request = async (o: O, description: string, lines: { equipment_id: string; service_type: string; service_location: string; problem?: string }[]) =>
    (await coord.post('/requests', {
      client_org_id: o.org,
      site_id: o.site,
      channel: 'phone',
      channel_evidence: 'Call log',
      requester_name: o.name,
      requested_by_user_id: o.requester,
      description,
      lines,
    })).id as string;

  /** Scope → quotation → (optionally) internal approval → issue → client PO recorded. Returns job ids. */
  const quote = async (o: O, requestId: string, price: number, stop?: 'draft' | 'pending_internal' | 'issued') => {
    await coord.post(`/requests/${requestId}/scope`);
    const created = await sales.post(`/quotations/from-request/${requestId}`, {});
    const detail = await sales.get(`/quotations/${created.id}`);
    const rev = detail.revisions[0];
    await sales.put(`/quotations/revisions/${rev.id}`, {
      valid_until: ymd(day(45)),
      terms: '50% upon acceptance, balance on completion',
      discount_cents: 0,
      lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: price })),
    });
    if (stop === 'draft') return { jobIds: [] as string[] };
    if (stop === 'pending_internal') {
      await sales.post(`/quotations/revisions/${rev.id}/submit-internal`);
      return { jobIds: [] as string[] };
    }
    await sales.post(`/quotations/revisions/${rev.id}/issue`);
    if (stop === 'issued') return { jobIds: [] as string[] };
    const seen = await sales.get(`/quotations/${created.id}`);
    const total = seen.revisions.at(-1).total_cents;
    const po = `PO-SHOW-${String(++poNo).padStart(3, '0')}`;
    const ev = await sales.upload('quotation_revision', rev.id, `${po}.pdf`, 'purchase_order');
    const r = await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, {
      decision: 'accept', method: 'purchase_order', authority_id: o.approver, channel: 'email', decision_date: TODAY, po_number: po, evidence_file_id: ev.id, confirm_total_cents: total,
    });
    return { jobIds: r.job_ids as string[] };
  };
  const authorizedJob = async (o: O, description: string, line: { equipment_id: string; service_type: string; service_location: string; problem?: string }, price = 250000) =>
    (await quote(o, await request(o, description, [line]), price)).jobIds[0]!;

  const receive = (jobId: string, daysAgo: number, o: O, accessories = 'Power cord') =>
    custody.post(`/jobs/${jobId}/custody`, { kind: 'received_from_client', at: day(-daysAgo).toISOString(), accessories, condition: 'Housing intact; minor scuffs', counterparty_name: o.receiverName });
  const returnUnit = (jobId: string, o: O) =>
    custody.post(`/jobs/${jobId}/custody`, { kind: 'returned_to_client', at: new Date(Date.now() - 3600_000).toISOString(), accessories: 'Power cord', condition: 'As received', counterparty_name: o.receiverName });
  const setProcAndStart = async (jobId: string, procedure: string | null) => {
    await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: fx.users.tech1 });
    if (procedure) await coord.post(`/jobs/${jobId}/procedure`, { procedure_id: procedure, client_agreed_interval: null });
    await tech.post(`/jobs/${jobId}/start`);
  };
  const calResult = (refs: { instrument_id: string; certificate_id: string }[]) => ({
    service_date: TODAY,
    procedure_id: fx.procCal,
    findings: 'Unit operational on arrival; flow verified at two settings.',
    work_performed: 'Flow calibration per the approved method; no adjustment needed.',
    checklist_answers: [{ key: 'visual', value: 'pass' }, { key: 'alarm', value: 'pass' }],
    readings: [
      { parameter: 'Flow rate', unit: 'mL/h', nominal: '100', as_found: '99.4', as_left: '99.4', limit_text: 'per approved method', result: 'pass' },
      { parameter: 'Flow rate', unit: 'mL/h', nominal: '500', as_found: '497.8', as_left: '497.8', limit_text: 'per approved method', result: 'pass' },
    ],
    outcome: 'pass',
    decision_rule: 'Simple acceptance against the limit stated in the approved method',
    references: refs,
  });
  const IDA = [{ instrument_id: fx.ida, certificate_id: fx.idaCert }];

  /* ---------- A current certificate for the safety analyzer (the fixture's one has expired) ---------- */
  const esaCert = await custody.post(`/instruments/${fx.esa}/certificates`, {
    cert_no: 'EXT-CAL-2026-0702', issuer: 'Metro Calibration Laboratory', calibration_date: '2026-07-02', valid_until_stated: '2027-07-02', provider_due_date: '2027-07-02', scope_text: 'Earth resistance 0–2 Ω; leakage current 0–10 mA',
  });
  const ESA = [{ instrument_id: fx.esa, certificate_id: esaCert.id as string }];

  /* ---------- Requests at every stage ---------- */
  // New request (coordinator to scope)
  await request(orgs.B, 'Preventive maintenance of two infusion pumps', fx.pumpsB.map((id) => ({ equipment_id: id, service_type: 'pm', service_location: 'on_site' })));
  // Scoped, waiting for a quotation
  { const r = await request(orgs.C, 'Calibration of two patient monitors', extra.monitorsC.map((id) => ({ equipment_id: id, service_type: 'inspection', service_location: 'on_site' }))); await coord.post(`/requests/${r}/scope`); }
  // Quotation awaiting internal pricing approval
  await quote(orgs.A, await request(orgs.A, 'Repair: pump does not power on', [{ equipment_id: fx.pumpsA[5]!, service_type: 'repair', service_location: 'provider_workshop', problem: 'Does not power on after a fall' }]), 480000, 'pending_internal');
  // Quotation issued, with the client
  await quote(orgs.B, await request(orgs.B, 'Electrical safety test of a patient monitor', [{ equipment_id: extra.monitorB, service_type: 'electrical_safety', service_location: 'on_site' }]), 180000, 'issued');

  // Authorized, waiting for assignment (coordinator queue)
  await authorizedJob(orgs.A, 'Calibration of an infusion pump', { equipment_id: fx.pumpsA[6]!, service_type: 'calibration', service_location: 'on_site' });

  // Scheduled today for the technician (visit)
  {
    const j = await authorizedJob(orgs.A, 'PM of an infusion pump', { equipment_id: fx.pumpsA[7]!, service_type: 'pm', service_location: 'on_site', problem: 'Annual preventive maintenance' });
    await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 });
    await coord.post('/visits', { client_org_id: orgs.A.org, site_id: orgs.A.site, planned_date: TODAY, location: 'on_site', notes: 'Report to the ICU nurse station', job_ids: [j] });
  }
  // In progress on site: calibration with procedure set (for walking through the technician step flow)
  for (const pump of [fx.pumpsA[8]!, fx.pumpsA[9]!]) {
    const j = await authorizedJob(orgs.A, 'Calibration of an infusion pump', { equipment_id: pump, service_type: 'calibration', service_location: 'on_site', problem: 'Annual calibration due' });
    await setProcAndStart(j, fx.procCal);
  }
  // In the lab: received, not started
  { const j = await authorizedJob(orgs.C, 'Repair of an electrosurgical unit', { equipment_id: extra.esuC, service_type: 'repair', service_location: 'provider_workshop', problem: 'Error E-14 on start-up; foot switch unresponsive' }, 650000); await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 }); await receive(j, 1, orgs.C, 'Power cord, foot switch, return electrode cable'); }
  // In the lab: waiting for parts (repair, on hold)
  {
    const j = await authorizedJob(orgs.A, 'Repair of an infusion pump', { equipment_id: fx.pumpsA[1]!, service_type: 'repair', service_location: 'provider_workshop', problem: 'Door latch broken' }, 320000);
    await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 });
    await receive(j, 9, orgs.A);
    await tech.post(`/jobs/${j}/start`);
    await tech.post(`/jobs/${j}/hold`, { reason: 'waiting_parts', note: 'Door latch assembly ordered from the distributor' });
  }
  // In the lab: diagnosis found more work → variation, waiting for client approval
  {
    const j = await authorizedJob(orgs.B, 'Repair of an infusion pump', { equipment_id: fx.pumpsB[0]!, service_type: 'repair', service_location: 'provider_workshop', problem: 'Occlusion alarm sounds intermittently' }, 300000);
    await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 });
    await receive(j, 5, orgs.B);
    await tech.post(`/jobs/${j}/start`);
    await tech.post(`/jobs/${j}/variation`, { reason: 'Pressure sensor out of tolerance; replacement needed', lines: [{ description: 'Pressure sensor replacement', qty: 1, unit_price_cents: 210000 }] });
  }
  // In the lab: awaiting technical review (workshop calibration)
  { const j = await authorizedJob(orgs.A, 'Bench calibration of an infusion pump', { equipment_id: fx.pumpsA[2]!, service_type: 'calibration', service_location: 'provider_workshop' }); await receive(j, 3, orgs.A); await setProcAndStart(j, fx.procCal); await tech.post(`/jobs/${j}/submit`, calResult(IDA)); }
  // Reviewed, waiting for the signatory (on site, not in the lab)
  { const j = await authorizedJob(orgs.A, 'Calibration of an infusion pump', { equipment_id: fx.pumpsA[4]!, service_type: 'calibration', service_location: 'on_site' }); await setProcAndStart(j, fx.procCal); await tech.post(`/jobs/${j}/submit`, calResult(IDA)); await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM }); }

  // Electrical safety test with an issued TEST REPORT (Hospital C), receipt pending
  {
    const j = await authorizedJob(orgs.C, 'Electrical safety test of a patient monitor', { equipment_id: extra.monitorsC[0]!, service_type: 'electrical_safety', service_location: 'on_site' }, 150000);
    await setProcAndStart(j, null);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Class I unit; enclosure and mains cord intact.',
      work_performed: 'Electrical safety test per the provider test method.',
      decision_rule: 'Simple acceptance against the limits of the test method',
      outcome: 'pass',
      references: ESA,
      readings: [
        { parameter: 'Protective earth resistance', unit: 'Ω', as_found: '0.11', limit_text: '≤ 0.3 Ω (test method)', result: 'pass' },
        { parameter: 'Earth leakage current', unit: 'µA', as_found: '120', limit_text: '≤ 500 µA (test method)', result: 'pass' },
        { parameter: 'Enclosure (touch) current', unit: 'µA', as_found: '18', limit_text: '≤ 100 µA (test method)', result: 'pass' },
      ],
    });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
  }

  // Repair in the lab with post-service verification (D1): issued service report, ready for return
  const repairReady = await (async () => {
    const j = await authorizedJob(orgs.A, 'Repair of an infusion pump', { equipment_id: fx.pumpsA[3]!, service_type: 'repair', service_location: 'provider_workshop', problem: 'Battery does not hold charge' }, 380000);
    await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 });
    await receive(j, 12, orgs.A);
    await tech.post(`/jobs/${j}/start`);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Battery pack swollen; holds charge for under 5 minutes.',
      work_performed: 'Replaced the battery pack; cleaned contacts; full charge cycle.',
      parts: [{ description: 'Battery pack, IP-100', qty: 1 }],
      outcome: 'pass',
      verification: { status: 'performed', method: 'Functional test on battery for 30 minutes at 100 mL/h', summary: 'Runs on battery for 30 minutes; low-battery alarm sounds at threshold.' },
      references: IDA,
    });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
    return j;
  })();

  // Closed: repair with D1 verification, returned, receipts acknowledged, client-signed completion form accepted
  const closed = await (async () => {
    const j = await authorizedJob(orgs.A, 'Repair of an infusion pump', { equipment_id: fx.annexUnit, service_type: 'repair', service_location: 'provider_workshop', problem: 'Keypad unresponsive' }, 260000);
    await coord.post(`/jobs/${j}/assign`, { assignee_user_id: fx.users.tech1 });
    await receive(j, 20, orgs.A);
    await tech.post(`/jobs/${j}/start`);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Keypad membrane worn; three keys unresponsive.',
      work_performed: 'Replaced the keypad membrane.',
      parts: [{ description: 'Keypad membrane, IP-100', qty: 1 }],
      outcome: 'pass',
      verification: { status: 'performed', method: 'Functional test of every key and of an infusion at 50 mL/h', summary: 'All keys respond; infusion runs; alarms sound.' },
      references: IDA,
    });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
    await returnUnit(j, orgs.A);
    const sets = (await coord.get(`/jobs/${j}`)).receipts as any[];
    for (const set of sets) {
      const up = await custody.upload('receipt', set.id, 'signed-receipt.pdf', 'signed_receipt');
      const sub = await custody.post(`/receipts/${set.id}/record-paper`, { file_id: up.id, authority_id: orgs.A.receiver, signer_name: orgs.A.receiverName, signed_date: TODAY });
      await ops.post(`/receipts/${set.id}/evidence/${sub.evidence_id}/review`, { decision: 'accept', note: 'Full page, designated receiver' });
    }
    const f = await coord.post('/completion/forms', { job_ids: [j] });
    const scan = await custody.upload('completion_form', f.id, 'signed-completion.pdf', 'signed_completion');
    const ev = await custody.post(`/completion/forms/${f.id}/evidence`, { file_id: scan.id, signer_authority_id: orgs.A.receiver, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original filed at the provider office', received_via: 'office' });
    await ops.post(`/completion/forms/${f.id}/evidence/${ev.id}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true } });
    await ops.post(`/jobs/${j}/close`);
    return j;
  })();

  /* ---------- docs/16: one unit with several jobs (IPA-0001, St. Clare General Hospital) ---------- */
  // Job 1: on-site calibration. Manual readings + the analyzer's original CSV export; the reviewer RETURNS
  // version 1 for correction, version 2 is approved, and the certificate is issued by a scoped signatory.
  const historyUnit = fx.pumpsA[0]!;
  {
    const j = await authorizedJob(orgs.A, 'Calibration of an infusion pump', { equipment_id: historyUnit, service_type: 'calibration', service_location: 'on_site', problem: 'Annual calibration' });
    await setProcAndStart(j, fx.procCal);
    const csv = Buffer.from('ANALYZER EXPORT\nparameter,nominal_ml_h,measured_ml_h\nflow,100,99.4\nflow,500,497.8\n', 'utf8');
    await tech.upload('job', j, 'IDA-01-export-IPA-0001.csv', 'instrument_output', csv);
    await tech.upload('job', j, 'IDA-01-printout-IPA-0001.pdf', 'instrument_output');
    const v1 = calResult(IDA);
    await tech.post(`/jobs/${j}/submit`, { ...v1, readings: v1.readings.map((r, i) => (i === 1 ? { ...r, as_found: '497.0', as_left: '497.0' } : r)) });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'return', reason: 'The 500 mL/h reading does not match the attached analyzer export (497.8). Correct it from the original output.' });
    await tech.post(`/jobs/${j}/submit`, calResult(IDA));
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
  }
  // Job 2 on the same unit: preventive maintenance with an issued service report.
  {
    const j = await authorizedJob(orgs.A, 'Preventive maintenance of an infusion pump', { equipment_id: historyUnit, service_type: 'pm', service_location: 'on_site', problem: 'Semi-annual PM' }, 150000);
    await setProcAndStart(j, null);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Door seal slightly worn; housing and mains cord intact.',
      work_performed: 'Cleaned, inspected, checked alarms and battery run-time per the provider PM checklist.',
      outcome: 'pass',
      decision_rule: 'Simple acceptance against the provider PM checklist',
      checklist_answers: [{ key: 'clean', value: 'pass' }, { key: 'battery', value: 'pass' }],
      readings: [{ parameter: 'Battery run-time', unit: 'min', as_found: '62', as_left: '62', limit_text: '≥ 30 min (PM checklist)', result: 'pass' }],
      recommendation: 'Replace the door seal at the next PM.',
      verification: { status: 'performed', method: 'Functional check of alarms and a 10-minute infusion at 100 mL/h', summary: 'Alarms sound; infusion runs normally.' },
      references: IDA,
    });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
  }

  /* ---------- A reviewed FAILURE with a separately authorized follow-up (IPB-2, Sample Valley) ---------- */
  {
    const j = await authorizedJob(orgs.B, 'Electrical safety test of an infusion pump', { equipment_id: fx.pumpsB[1]!, service_type: 'electrical_safety', service_location: 'on_site' }, 120000);
    await setProcAndStart(j, null);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Mains cord strain relief cracked; earth resistance above the limit.',
      work_performed: 'Electrical safety test per the provider test method. Unit tagged “Do not use”.',
      decision_rule: 'Simple acceptance against the limits of the test method',
      outcome: 'fail',
      safety_concern: 'Protective earth above the limit: risk of electric shock. Unit tagged out of service.',
      recommendation: 'Replace the mains cord and retest before clinical use.',
      references: ESA,
      readings: [
        { parameter: 'Protective earth resistance', unit: 'Ω', as_found: '0.62', limit_text: '≤ 0.3 Ω (test method)', result: 'fail' },
        { parameter: 'Earth leakage current', unit: 'µA', as_found: '140', limit_text: '≤ 500 µA (test method)', result: 'pass' },
      ],
    });
    await tech.upload('job', j, 'ESA-01-report-IPB-2.pdf', 'instrument_output');
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
    // The repair is NOT done under the failed test: it is a new request, quoted and authorized separately.
    const follow = await authorizedJob(orgs.B, 'Follow-up repair after a failed electrical safety test', { equipment_id: fx.pumpsB[1]!, service_type: 'repair', service_location: 'provider_workshop', problem: 'Failed protective earth test: replace the mains cord, then retest' }, 90000);
    await coord.post(`/jobs/${follow}/assign`, { assignee_user_id: fx.users.tech1 });
  }

  /* ---------- Signed completion evidence uploaded, awaiting review by another person (Bayside) ---------- */
  {
    const j = await authorizedJob(orgs.C, 'Electrical safety test of a patient monitor', { equipment_id: extra.monitorsC[1]!, service_type: 'electrical_safety', service_location: 'on_site' }, 150000);
    await setProcAndStart(j, null);
    await tech.post(`/jobs/${j}/submit`, {
      service_date: TODAY,
      findings: 'Class I unit; enclosure and mains cord intact.',
      work_performed: 'Electrical safety test per the provider test method.',
      decision_rule: 'Simple acceptance against the limits of the test method',
      outcome: 'pass',
      references: ESA,
      readings: [
        { parameter: 'Protective earth resistance', unit: 'Ω', as_found: '0.09', limit_text: '≤ 0.3 Ω (test method)', result: 'pass' },
        { parameter: 'Earth leakage current', unit: 'µA', as_found: '95', limit_text: '≤ 500 µA (test method)', result: 'pass' },
      ],
    });
    await (await as('reviewer')).post(`/jobs/${j}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
    await (await as('signatory')).post(`/jobs/${j}/issue-document`, {});
    const f = await coord.post('/completion/forms', { job_ids: [j] });
    const scan = await custody.upload('completion_form', f.id, 'signed-completion-bayside.pdf', 'signed_completion');
    await custody.post(`/completion/forms/${f.id}/evidence`, { file_id: scan.id, signer_authority_id: orgs.C.receiver, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original with the technician, to be filed at the office', received_via: 'office' });
  }

  /* ---------- Company inventory in several statuses ---------- */
  const staff = (await custody.get('/inventory/options')).staff as { id: string; full_name: string }[];
  const tomas = staff.find((s) => s.full_name.startsWith('Tomas'))!.id;
  const cora = staff.find((s) => s.full_name.startsWith('Cora'))!.id;
  const items: [string, string, string, string, string, string, string | null, [string, string, string | null][]][] = [
    ['TL-0001', 'Torque screwdriver set', 'tool', 'ProBench Tools', 'TS-12', 'Workshop cabinet A', cora, []],
    ['TL-0002', 'Digital multimeter', 'tool', 'Fluxtek Instruments', 'DM-300', 'Field kit 1', tomas, [['in_use_on_job', 'Taken to St. Clare General Hospital for on-site work', 'job']]],
    ['LN-0001', 'Loaner infusion pump', 'loaner_unit', 'Arcadia Medical', 'IP-100', 'Loaner shelf', null, [['in_use_on_job', 'Lent to the client while their pump is repaired', 'job']]],
    ['SP-0001', 'Spare patient monitor', 'spare_unit', 'Northfield Medical', 'PM-9', 'Store room', cora, []],
    ['FX-0001', 'Test lung (lab fixture)', 'lab_fixture', 'LabGear', 'TL-1', 'Workshop bench 2', null, [['out_for_calibration', 'Sent for annual check at the external lab', null]]],
    ['IT-0001', 'Workshop laptop', 'it_equipment', 'Corelite', 'WL-14', 'Workshop', cora, [['under_repair', 'Screen hinge broken; with the IT supplier', null]]],
    ['VH-0001', 'Service van', 'vehicle', 'Metro Motors', 'Van 2.5', 'Parking', null, []],
    ['TL-0003', 'Crimping tool', 'tool', 'ProBench Tools', 'CR-2', 'Workshop cabinet A', null, [['out_of_service', 'Jaw misaligned; awaiting decision on repair', null]]],
    ['TL-0004', 'Old soldering station', 'tool', 'ProBench Tools', 'SS-1', 'Store room', null, [['retired', 'Temperature control failed; replaced by a newer station', null]]],
  ];
  const someJob = repairReady;
  for (const [tag, name, category, manufacturer, model, location, custodian, changes] of items) {
    const it = await custody.post('/inventory', { asset_tag: tag, name, category, manufacturer, model, serial_no: `${tag}-SN`, location, custodian_user_id: custodian, notes: '' });
    for (const [status, reason, job] of changes) await custody.post(`/inventory/${it.id}/status`, { status, reason, job_id: job ? someJob : null });
  }
  void closed;
} finally {
  await db.close();
}

const lines = [
  'FICTIONAL SHOWCASE ACCOUNTS (provider-showcase.db.gz only; not the demo database; not for real use)',
  `Password for every showcase account: ${password}`,
  '',
  ...Object.entries(EMAIL)
    .filter(([, e]) => e.endsWith('@provider.test'))
    .map(([k, e]) => `${e.padEnd(30)} ${ROLE_NOTE[k] ?? k}`),
];
writeFileSync(credFile, lines.join('\n') + '\n');
console.log(`Showcase database created: ${file}\nUploads: ${uploads}\nAccounts and password written to ${credFile} (git-ignored; not printed here).\nStart it with: npm run showcase:ui`);
