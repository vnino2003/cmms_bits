import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Service-aware work orders and instrument suitability (docs/24) in the existing showcase. Additive and idempotent;
 * every step goes through the real API (audited); no e-mail is sent. Run after showcase:assessment-demo.
 *   npm run showcase:service-demo -w backend
 *
 * Instruments: an infusion analyzer (two capabilities), a safety analyzer, an NIBP simulator and an SpO2
 * simulator (one job needs both), an old safety analyzer whose certificate is invalidated. The instruments already in
 * the showcase keep their "capabilities not recorded" state (legacy data).
 *
 * Jobs, one request, one client PO, all assigned to tech1:
 *  A. PM of an infusion pump: optional flow check with the infusion analyzer, submitted, returned for a correction
 *  B. Repair of an infusion pump: started, empty repair form (reported fault, diagnosis, corrective work, parts)
 *  C. Calibration of an infusion pump with the legacy IDA-01 (capabilities not recorded): awaiting the reviewer's
 *     confirmation of the instrument
 *  D. Calibration of a patient monitor: NIBP and SpO2 points, both simulators planned by the office, none ticked yet
 *  E. Electrical safety test of a defibrillator: tests from the checklist; the infusion analyzer is not suitable, the
 *     old analyzer is not usable
 *  F. Inspection: started, simple checks, no measurement unless taken
 * Diagnosis / assessment is demonstrated by showcase:assessment-demo.
 */
// SHOWCASE_DATA_DIR: build the showcase in another folder (then swap it in); default backend/data.
const DATA = process.env.SHOWCASE_DATA_DIR ? resolve(process.env.SHOWCASE_DATA_DIR) : resolve(SERVER_ROOT, 'data');
const file = process.env.DEMO_TRY ?? resolve(DATA, 'provider-showcase.db.gz');
const credFile = resolve(DATA, 'showcase-credentials.txt');
if (!file.endsWith('.db.gz') || file.endsWith('provider-demo.db.gz')) throw new Error('Refusing: wrong target');
if (!existsSync(file) || !existsSync(credFile)) {
  console.log('No showcase database or credentials file.');
  process.exit(0);
}
const password = readFileSync(credFile, 'utf8').split('\n').find((l) => l.includes('Password for every showcase account:'))?.split('Password for every showcase account:')[1]?.trim();
if (!password) throw new Error('The credentials file has no password line');
const MARK = 'Service order SO-1126';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ago = (days: number) => new Date(Date.now() - days * 86400_000).toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Service forms demo already present: nothing added.');
    process.exit(0);
  }
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  const as = async (who: string) => {
    const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: `${who}@provider.test`, password }) });
    if (res.status !== 200) throw new Error(`login ${who} failed ${res.status}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, data?: unknown) => {
      // A fresh showcase attaches the general checklists of the base data: answer exactly the attached items.
      if (method === 'POST' && /^\/jobs\/[^/]+\/submit$/.test(path) && data && typeof data === 'object') {
        const jd = await (await app.request(`/api/v1${path.replace(/\/submit$/, '')}`, { headers: { cookie, 'x-bsp-request': '1' } })).json();
        const given = ((data as any).checklist_answers ?? []) as { key: string }[];
        data = { ...(data as any), checklist_answers: ((jd.job?.procedure_checklist ?? []) as { key: string }[]).map((c) => given.find((g) => g.key === c.key) ?? { key: c.key, value: 'pass' }) };
      }
      const r = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 600)}`);
      return text ? JSON.parse(text) : null;
    };
    return {
      get: (p: string) => call('GET', p),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerKind: string, ownerId: string, name: string, kind: string) => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(PDF)], name));
        fd.set('owner_kind', ownerKind);
        fd.set('owner_id', ownerId);
        fd.set('kind', kind);
        const r = await app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
        if (r.status !== 201) throw new Error(`upload ${name} → ${r.status} ${await r.text()}`);
        return (await r.json()) as { id: string };
      },
    };
  };
  const coord = await as('coord');
  const ops = await as('ops');
  const reviewer = await as('reviewer');
  const tech1 = await as('tech1');
  const log: string[] = [];

  /* ---------------------------------------------------------------- instruments */
  const existing = (await coord.get('/instruments')).items as any[];
  const instrument = async (tag: string, description: string, model: string, caps: unknown[], covered: string[], note: string) => {
    let i = existing.find((x) => x.tag === tag);
    if (!i) {
      i = { id: (await coord.post('/instruments', { tag, description, manufacturer: 'Precision Metrology Services', model, serial_no: `${tag}-SN` })).id, tag };
      await coord.post(`/instruments/${i.id}/certificates`, { cert_no: `EXT-${tag}-2026`, issuer: 'Metro Calibration Laboratory', calibration_date: ago(60), provider_due_date: ahead(300), scope_text: `${note}`, covered_quantities: covered });
      await reviewer.put(`/instruments/${i.id}/capabilities`, { capabilities: caps, note: `Manufacturer specification and certificate EXT-${tag}-2026` });
    }
    return i.id as string;
  };
  const ida = await instrument('IDA-02', 'Infusion device analyzer', 'IDA-X2', [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }, { quantity: 'pressure', unit: 'kPa', range_min: 0, range_max: 200 }], ['flow_rate', 'pressure'], 'Flow 1–1000 mL/h; occlusion pressure 0–200 kPa');
  const esa = await instrument(
    'ESA-02', 'Electrical safety analyzer', 'ESA-Y2',
    [{ quantity: 'protective_earth_resistance', unit: 'Ω', range_min: 0, range_max: 2 }, { quantity: 'insulation_resistance', unit: 'MΩ', range_min: 0, range_max: 500 }, { quantity: 'leakage_current', unit: 'µA', range_min: 0, range_max: 10000 }, { quantity: 'voltage', unit: 'V', range_min: 0, range_max: 300 }],
    ['protective_earth_resistance', 'insulation_resistance', 'leakage_current', 'voltage'], 'PE resistance, insulation, leakage currents, mains voltage',
  );
  const nibp = await instrument('NIBP-01', 'NIBP simulator', 'NB-3', [{ quantity: 'pressure', unit: 'mmHg', range_min: 0, range_max: 300 }], ['pressure'], 'Static pressure 0–300 mmHg');
  const spo2 = await instrument('SPO2-01', 'SpO2 simulator', 'SP-2', [{ quantity: 'spo2', unit: '%', range_min: 35, range_max: 100 }, { quantity: 'heart_rate', unit: 'bpm', range_min: 30, range_max: 300 }], ['spo2', 'heart_rate'], 'SpO2 35–100 %; pulse rate 30–300 bpm');
  if (!existing.some((x) => x.tag === 'ESA-03')) {
    const old = await instrument('ESA-03', 'Electrical safety analyzer (older unit)', 'ESA-Y1', [{ quantity: 'leakage_current', unit: 'µA', range_min: 0, range_max: 5000 }], ['leakage_current'], 'Leakage currents');
    const cert = (await coord.get(`/instruments/${old}`)).certificates[0];
    await ops.post(`/instruments/certificates/${cert.id}/invalidate`, { reason: 'Found out of tolerance at the 6-monthly check' });
  }
  log.push('Instruments: IDA-02 (flow + pressure), ESA-02, NIBP-01, SPO2-01 with recorded capabilities and coverage; ESA-03 certificate invalidated');

  /* ---------------------------------------------------------------- checklist templates (Technical reviewer) */
  const models = await db.tx(async (q) => ({
    pump: (await q.query<{ id: string }>(`select id from models where category ilike '%infusion%' order by name limit 1`))[0]?.id,
    mon: (await q.query<{ id: string }>(`select id from models where name = 'PM-9 Patient Monitor' limit 1`))[0]?.id,
    defib: (await q.query<{ id: string }>(`select id from models where category = 'Defibrillator' order by name limit 1`))[0]?.id,
  }));
  if (!models.pump || !models.mon || !models.defib) throw new Error('Showcase models not found');
  const procs = (await reviewer.get('/procedures')).items as any[];
  const publish = async (body: Record<string, unknown>) => {
    if (procs.some((p) => p.code === body.code)) return;
    const d = await reviewer.post('/procedures', body);
    await reviewer.post(`/procedures/${d.id}/publish`, {});
  };
  await publish({
    code: 'SVC-PM-IP', title: 'PM of the infusion pump model', service_type: 'pm', model_id: models.pump,
    body: 'Clean, inspect the door latch and tubing guide, test the alarms. Measure the flow only if the unit was opened or a flow complaint is reported.',
    checklist: [
      { key: 'clean', label: 'Cleaned and disinfected', kind: 'check', required: true },
      { key: 'latch', label: 'Door latch and tubing guide', kind: 'check', required: true },
      { key: 'alarms', label: 'Occlusion and air-in-line alarms', kind: 'check', required: true },
    ],
    measurement_points: [
      { key: 'flow100', label: 'Flow check at 100 mL/h', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', limit_text: '± 5 % of setting', required: false },
      { key: 'occl', label: 'Occlusion pressure', quantity: 'pressure', unit: 'kPa', limit_text: 'per manufacturer manual', required: false },
    ],
  });
  await publish({
    code: 'SVC-CAL-PMON', title: 'Calibration of the PM-9 patient monitor: NIBP and SpO2', service_type: 'calibration', model_id: models.mon,
    body: 'Static NIBP points with the NIBP simulator, SpO2 and pulse with the SpO2 simulator.',
    decision_rule: 'Simple acceptance: reading within the limit of the method',
    checklist: [{ key: 'visual', label: 'Visual inspection, cuffs and sensor', kind: 'check', required: true }],
    measurement_points: [
      { key: 'nibp80', label: 'NIBP static 80 mmHg', quantity: 'pressure', unit: 'mmHg', nominal: '80', limit_text: '± 3 mmHg', required: true },
      { key: 'nibp200', label: 'NIBP static 200 mmHg', quantity: 'pressure', unit: 'mmHg', nominal: '200', limit_text: '± 3 mmHg', required: true },
      { key: 'spo2_97', label: 'SpO2 at 97 %', quantity: 'spo2', unit: '%', nominal: '97', limit_text: '± 2 %', required: true },
      { key: 'hr80', label: 'Pulse rate at 80 bpm', quantity: 'heart_rate', unit: 'bpm', nominal: '80', limit_text: '± 3 bpm', required: false },
    ],
  });
  await publish({
    code: 'SVC-ES-DEF', title: 'Electrical safety test of the defibrillator model', service_type: 'electrical_safety', model_id: models.defib,
    body: 'Class I with type CF applied parts; test with the electrical safety analyzer.',
    decision_rule: 'Simple acceptance against the limits of the test method',
    checklist: [{ key: 'cord', label: 'Power cord and plug intact', kind: 'check', required: true }],
    measurement_points: [
      { key: 'pe', label: 'Protective earth resistance', quantity: 'protective_earth_resistance', unit: 'Ω', limit_text: '≤ 0.3 Ω', required: true },
      { key: 'ins', label: 'Insulation resistance', quantity: 'insulation_resistance', unit: 'MΩ', limit_text: '≥ 2 MΩ', required: true },
      { key: 'eqleak', label: 'Equipment leakage current', quantity: 'leakage_current', unit: 'µA', limit_text: '≤ 500 µA', required: true },
      { key: 'apleak', label: 'Applied part leakage current', quantity: 'leakage_current', unit: 'µA', limit_text: '≤ 50 µA', required: true },
    ],
  });
  await publish({
    code: 'SVC-REP-IP', title: 'Corrective maintenance of the infusion pump model', service_type: 'repair', model_id: models.pump,
    body: 'Reproduce the reported fault, diagnose with the service manual, repair, then verify before returning to use.',
    checklist: [
      { key: 'reproduced', label: 'Reported fault reproduced (describe)', kind: 'text', required: true },
      { key: 'post_check', label: 'Functional check after the repair', kind: 'check', required: true },
    ],
  });
  await publish({
    code: 'SVC-INS-PMON', title: 'Inspection of the PM-9 patient monitor', service_type: 'inspection', model_id: models.mon,
    body: 'Housing, cables and sensors, labels, alarms. Record observations and recommendations.',
    checklist: [
      { key: 'housing', label: 'Housing, mounts and labels', kind: 'check', required: true },
      { key: 'cables', label: 'Cables, cuffs and sensors', kind: 'check', required: true },
      { key: 'alarms', label: 'Audible and visual alarms', kind: 'check', required: true },
    ],
    measurement_points: [{ key: 'alarm_db', label: 'Alarm sound level at 1 m (if a complaint was made)', quantity: 'sound_level', unit: 'dB(A)', required: false }],
  });
  log.push('Checklists published by the Technical reviewer: SVC-PM-IP (optional measurements), SVC-CAL-PMON (two instruments), SVC-ES-DEF, SVC-REP-IP, SVC-INS-PMON');

  /* ---------------------------------------------------------------- units, request, authorization */
  const look = await db.tx(async (q) => {
    const org = (await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`))[0]!.id;
    const free = async (modelId: string) =>
      q.query<{ id: string; site_id: string; serial_no: string }>(
        `select e.id, e.site_id, e.serial_no from client_equipment e where e.status = 'active' and e.client_org_id = $1 and e.model_id = $2 and e.serial_no not like 'NF21A%'
           and not exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))
           and not exists (select 1 from request_lines l join service_requests r on r.id = l.request_id where l.equipment_id = e.id and r.status not in ('completed','declined','withdrawn'))
         order by e.serial_no`,
        [org, modelId],
      );
    const auth = async (kind: string) =>
      (await q.query<{ id: string; user_id: string; full_name: string }>(
        `select a.id, a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) limit 1`,
        [org, kind, TODAY],
      ))[0];
    const [site] = await q.query<{ id: string }>(`select id from sites where client_org_id = $1 order by name limit 1`, [org]);
    const [tech] = await q.query<{ id: string }>(`select id from users where email = 'tech1@provider.test'`);
    return { org, site: site!.id, pumps: await free(models.pump!), mons: await free(models.mon!), defibs: await free(models.defib!), requester: await auth('requester'), approver: await auth('approver'), tech1: tech!.id };
  });
  if (!look.requester || !look.approver) throw new Error('No client requester / approver designation in force');
  let n = 0;
  const unitOf = async (list: { id: string; site_id: string; serial_no: string }[], modelId: string) => {
    const u = list.shift();
    if (u) return u;
    const serial = `SV22K${String(++n).padStart(2, '0')}`;
    const e = await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: modelId, serial_no: serial, asset_tag: '' });
    log.push(`Fictional unit ${serial} registered for the demo`);
    return { id: e.id as string, site_id: look.site, serial_no: serial };
  };
  const units = {
    pm: await unitOf(look.pumps, models.pump), repair: await unitOf(look.pumps, models.pump), legacy: await unitOf(look.pumps, models.pump),
    cal: await unitOf(look.mons, models.mon), es: await unitOf(look.defibs, models.defib), ins: await unitOf(look.mons, models.mon),
  };
  const lines = [
    { equipment_id: units.pm.id, service_type: 'pm', service_location: 'on_site', problem: 'Scheduled preventive maintenance' },
    { equipment_id: units.repair.id, service_type: 'repair', service_location: 'on_site', problem: 'Occlusion alarm sounds during normal infusion; nurses report it started last week' },
    { equipment_id: units.legacy.id, service_type: 'calibration', service_location: 'on_site', problem: 'Annual flow calibration' },
    { equipment_id: units.cal.id, service_type: 'calibration', service_location: 'on_site', problem: 'Annual NIBP and SpO2 calibration' },
    { equipment_id: units.es.id, service_type: 'electrical_safety', service_location: 'on_site', problem: 'Electrical safety test after a cord replacement' },
    { equipment_id: units.ins.id, service_type: 'inspection', service_location: 'on_site', problem: 'Incoming inspection after transfer from another ward' },
  ];
  const r = await coord.post('/requests', {
    client_org_id: look.org, site_id: look.site, channel: 'email', channel_evidence: 'E-mail from the biomedical engineering office',
    requester_name: look.requester.full_name, requested_by_user_id: look.requester.user_id,
    description: `${MARK}: one job per service to show the service-aware work order`, lines,
  });
  await coord.post(`/requests/${r.id}/scope`);
  const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
  const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
  await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 150000 })) });
  try {
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  } catch (e) {
    if (!/pricing approval/i.test((e as Error).message)) throw e;
    await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
    await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  }
  const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
  const po = await coord.upload('quotation_revision', rev.id, 'PO-SVC-01.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'PO-SVC-01', evidence_file_id: po.id, confirm_total_cents: total });
  const jobs = ((await coord.get(`/requests/${r.id}`)).lines as any[]).map((l) => ({ unit: l.equipment_id, job: (l.job_id ?? l.jobs?.[0]?.id) as string }));
  const jobFor = async (unitId: string) => jobs.find((x) => x.unit === unitId)?.job ?? (await db.tx((q) => q.query<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [r.id, unitId])))[0]!.id;
  const J = { pm: await jobFor(units.pm.id), repair: await jobFor(units.repair.id), legacy: await jobFor(units.legacy.id), cal: await jobFor(units.cal.id), es: await jobFor(units.es.id), ins: await jobFor(units.ins.id) };
  for (const id of Object.values(J)) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: look.tech1 });
  // Where more than one published checklist fits equally, the office chooses (here: the first of the best tier).
  for (const id of Object.values(J)) {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Chosen by the office for this unit' });
  }
  // The office plans the instruments; the technician still ticks what is actually used.
  await coord.put(`/jobs/${J.cal}/planned-instruments`, { instrument_ids: [nibp, spo2] });
  await coord.put(`/jobs/${J.es}/planned-instruments`, { instrument_ids: [esa] });
  for (const id of Object.values(J)) await tech1.post(`/jobs/${id}/start`);
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const cert = (tag: string) => sel.find((i) => i.tag === tag && i.usable);

  // A. PM with an optional flow check taken with the infusion analyzer: submitted, then returned for a correction.
  const idaC = cert('IDA-02');
  await tech1.post(`/jobs/${J.pm}/submit`, {
    service_date: TODAY, outcome: 'pass',
    findings: 'Dust behind the door; tubing guide slightly worn. No fault found.',
    work_performed: 'Cleaned and disinfected; latch and tubing guide inspected; alarms tested.',
    parts: [{ description: 'Tubing guide clip', qty: 1 }],
    checklist_answers: [{ key: 'clean', value: 'pass' }, { key: 'latch', value: 'pass' }, { key: 'alarms', value: 'pass' }],
    readings: [{ point_key: 'flow100', kind: 'check', quantity: 'flow_rate', parameter: 'Flow check at 100 mL/h', unit: 'mL/h', nominal: '100', as_found: '98.6', limit_text: '± 5 % of setting', result: 'pass', instrument_id: ida }],
    verification: { status: 'performed', method: 'Functional run', summary: 'Ran at 25 and 100 mL/h; alarms sound; no error' },
    references: [{ instrument_id: ida, certificate_id: idaC.certificate_id }],
  });
  await reviewer.post(`/jobs/${J.pm}/review`, { decision: 'return', reason: 'The tubing guide clip was replaced: also record the occlusion pressure check after replacing it' });
  log.push(`${units.pm.serial_no}: PM with an optional flow check (IDA-02, suitable), returned for correction`);

  // B, F: repair and inspection started, empty forms.
  log.push(`${units.repair.serial_no}: repair started (reported fault, diagnosis, corrective work, parts, verification)`);
  log.push(`${units.ins.serial_no}: inspection started (assigned checks, observations, recommendations)`);

  // C. Legacy instrument: capabilities and coverage not recorded. Usable; the reviewer must confirm it.
  const legacy = sel.find((i) => i.usable && !i.capabilities && (i.tag === 'IDA-01' || /infusion/i.test(i.description)));
  if (legacy) {
    await tech1.post(`/jobs/${J.legacy}/submit`, {
      service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the limit stated in the approved method',
      findings: 'Unit in good condition as received.', work_performed: 'Flow calibration at two settings; no adjustment needed.',
      checklist_answers: [{ key: 'visual', value: 'pass' }, { key: 'alarm', value: 'pass' }],
      readings: [
        { kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal: '25', as_found: '24.7', as_left: '24.7', limit_text: '± 5 %', result: 'pass', instrument_id: legacy.instrument_id },
        { kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal: '500', as_found: '496.0', as_left: '496.0', limit_text: '± 5 %', result: 'pass', instrument_id: legacy.instrument_id },
      ],
      references: [{ instrument_id: legacy.instrument_id, certificate_id: legacy.certificate_id }],
    });
    log.push(`${units.legacy.serial_no}: calibration with legacy ${legacy.tag} (capabilities not recorded): awaiting the reviewer's confirmation`);
  } else log.push('No usable legacy infusion analyzer: case C skipped');

  log.push(`${units.cal.serial_no}: calibration needing two instruments (NIBP-01 and SPO2-01 planned, not yet ticked)`);
  log.push(`${units.es.serial_no}: electrical safety test (ESA-02 suitable; IDA-02 not suitable; ESA-03 not usable)`);
  console.log(['Service forms demo added:', ...log.map((l) => `  - ${l}`), `Jobs: ${JSON.stringify(J)}`].join('\n'));
} finally {
  await db.close();
}
