import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Adds demo work for EVERY role to the existing showcase (docs/20), so each account opens to something to do.
 * Additive and idempotent: nothing is deleted or changed outside the new records; every step goes through the
 * real API (audited, with the same rules as the app). Showcase only; never the demo database.
 *
 *   npm run showcase:role-demo -w backend
 *
 * St. Clare General Hospital, Main Campus:
 *  - Technical reviewer publishes two service checklists (electrical safety, patient-monitor PM); the Service manager approves pricing if needed.
 *  - Coordinator: two requests → quotations → client PO → 8 jobs, assigned to the two technicians.
 *  - Technicians: one job scheduled tomorrow, one in progress, one returned for correction, several submitted.
 *  - Technical reviewer: three results waiting; approves two, returns one (done here, so the queues are realistic).
 *  - Authorized signatory: two reviewed jobs (a test report and a service report) waiting to be issued.
 */
// SHOWCASE_DATA_DIR: build the showcase in another folder (then swap it in); default backend/data.
const DATA = process.env.SHOWCASE_DATA_DIR ? resolve(process.env.SHOWCASE_DATA_DIR) : resolve(SERVER_ROOT, 'data');
// ROLE_DEMO_TRY: a COPY of the showcase database to rehearse on first (uploads then go next to it).
const file = process.env.ROLE_DEMO_TRY ?? resolve(DATA, 'provider-showcase.db.gz');
const credFile = resolve(DATA, 'showcase-credentials.txt');
if (!file.endsWith('.db.gz') || file.endsWith('provider-demo.db.gz')) throw new Error('Refusing: wrong target');
if (!existsSync(file) || !existsSync(credFile)) {
  console.log('No showcase database or credentials file. Create one with: npm run demo:showcase');
  process.exit(0);
}
const password = readFileSync(credFile, 'utf8').split('\n').find((l) => l.includes('Password for every showcase account:'))?.split('Password for every showcase account:')[1]?.trim();
if (!password) throw new Error('The credentials file has no password line');

const MARK = 'Service order SO-1104';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const ymd = (d: Date) => d.toLocaleDateString('en-CA');
const TODAY = ymd(new Date());
const TOMORROW = ymd(new Date(Date.now() + 86400_000));

const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.ROLE_DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  const [done] = await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]));
  if (done) {
    console.log('Role demo already present: nothing added.');
    process.exit(0);
  }
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  const as = async (who: string) => {
    const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: `${who}@provider.test`, password }) });
    if (res.status !== 200) throw new Error(`login ${who} failed ${res.status}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, data?: unknown) => {
      const r = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 400)}`);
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

  /* ---------- What to work on (read-only lookups) ---------- */
  const look = await db.tx(async (q) => {
    const free = `e.status = 'active'
      and not exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))
      and not exists (select 1 from request_lines l join service_requests r on r.id = l.request_id where l.equipment_id = e.id and r.status not in ('completed','declined','withdrawn'))`;
    const [org] = await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`);
    if (!org) throw new Error('St. Clare General Hospital not found');
    const units = await q.query<{ id: string; site_id: string; category: string; serial_no: string }>(
      `select e.id, e.site_id, m.category, e.serial_no from client_equipment e join models m on m.id = e.model_id
        where e.client_org_id = $1 and m.category in ('Defibrillator','Patient monitor') and ${free} order by m.category, e.serial_no`,
      [org.id],
    );
    const site = units[0]?.site_id;
    const onSite = units.filter((u) => u.site_id === site);
    const defibs = onSite.filter((u) => u.category === 'Defibrillator').slice(0, 4);
    const monitors = onSite.filter((u) => u.category === 'Patient monitor').slice(0, 4);
    if (defibs.length < 4 || monitors.length < 4) throw new Error(`Not enough free units (defibrillators ${defibs.length}, monitors ${monitors.length})`);
    const [requester] = await q.query<{ user_id: string; full_name: string }>(
      `select a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = 'requester' and a.revoked_at is null and (a.site_id is null or a.site_id = $2) limit 1`,
      [org.id, site],
    );
    const [approver] = await q.query<{ id: string }>(
      `select a.id from client_authorities a where a.client_org_id = $1 and a.kind = 'approver' and a.revoked_at is null and (a.site_id is null or a.site_id = $2) and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) limit 1`,
      [org.id, site, TODAY],
    );
    const [esa] = await q.query<{ instrument_id: string; certificate_id: string }>(
      `select i.id as instrument_id, c.id as certificate_id from reference_instruments i join instrument_certificates c on c.instrument_id = i.id
        where i.status = 'in_service' and c.status = 'active' and c.calibration_date <= $1 and coalesce(c.provider_due_date, c.valid_until_stated) >= $1
          and (i.description ilike '%safety%' or i.tag ilike 'ESA%') order by c.calibration_date desc limit 1`,
      [TODAY],
    );
    const users = await q.query<{ id: string; email: string }>(`select id, email from users where email in ('tech1@provider.test','tech2@provider.test') and is_active`);
    const procs = await q.query<{ service_type: string; equipment_category: string }>(`select service_type, equipment_category from procedures where status = 'active'`);
    return { org: org.id, site: site!, defibs, monitors, requester, approver: approver?.id, esa, users, procs };
  });
  if (!look.approver || !look.esa) throw new Error('Missing a client approver or a valid electrical safety analyzer certificate');
  const techId = (e: string) => look.users.find((u) => u.email === e)!.id;
  const TECH1 = techId('tech1@provider.test');
  const TECH2 = techId('tech2@provider.test');

  const coord = await as('coord');
  const ops = await as('ops');
  const tech1 = await as('tech1');
  const tech2 = await as('tech2');
  const reviewer = await as('reviewer');
  const log: string[] = [];

  /* ---------- Technical reviewer: service checklists (only when none fits yet), drafted then published ---------- */
  const publishNew = async (data: Record<string, unknown>) => { const d = await reviewer.post('/procedures', data); await reviewer.post(`/procedures/${d.id}/publish`, {}); };
  if (!look.procs.some((p) => p.service_type === 'electrical_safety')) {
    await publishNew({
      code: 'ES-GEN',
      title: 'Electrical safety test of mains-powered medical equipment',
      service_type: 'electrical_safety',
      equipment_category: '',
      body: 'Visual inspection, protective earth resistance, earth leakage and enclosure (touch) current, against the limits of this method.',
      decision_rule: 'Simple acceptance against the limits of this method',
      checklist: [
        { key: 'visual', label: 'Enclosure, mains cord and plug intact', kind: 'check', required: true },
        { key: 'marking', label: 'Class and type markings legible', kind: 'check', required: true },
      ],
    });
    log.push('Service checklist ES-GEN (electrical safety) published');
  }
  if (!look.procs.some((p) => p.service_type === 'pm' && p.equipment_category.toLowerCase() === 'patient monitor')) {
    await publishNew({
      code: 'PM-PMON',
      title: 'Preventive maintenance of patient monitors',
      service_type: 'pm',
      equipment_category: 'Patient monitor',
      body: 'Clean and inspect; check NIBP, SpO2 and ECG against a simulator; check alarms and battery run-time.',
      decision_rule: 'Simple acceptance against this PM checklist',
      checklist: [
        { key: 'visual', label: 'Housing, cables and connectors intact', kind: 'check', required: true },
        { key: 'nibp', label: 'NIBP cycles and reads within the simulator setting', kind: 'check', required: true },
        { key: 'spo2', label: 'SpO2 reads within the simulator setting', kind: 'check', required: true },
        { key: 'alarms', label: 'Audible and visual alarms work', kind: 'check', required: true },
        { key: 'battery', label: 'Runs on battery for 15 minutes', kind: 'check', required: true },
      ],
    });
    log.push('Service checklist PM-PMON (patient-monitor PM) published');
  }

  /* ---------- Coordinator: request → quotation → client PO → jobs ---------- */
  let po = 0;
  const order = async (description: string, units: typeof look.defibs, serviceType: string, price: number) => {
    const r = await coord.post('/requests', {
      client_org_id: look.org,
      site_id: look.site,
      channel: 'email',
      channel_evidence: 'E-mail from the biomedical engineering office',
      requester_name: look.requester?.full_name ?? 'Biomedical engineering office',
      requested_by_user_id: look.requester?.user_id ?? null,
      description,
      lines: units.map((u) => ({ equipment_id: u.id, service_type: serviceType, service_location: 'on_site' })),
    });
    await coord.post(`/requests/${r.id}/scope`);
    const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
    const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
    await coord.put(`/quotations/revisions/${rev.id}`, {
      valid_until: ymd(new Date(Date.now() + 30 * 86400_000)),
      terms: 'Payment within 30 days of completion',
      discount_cents: 0,
      lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: price })),
    });
    try {
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    } catch (e) {
      if (!/pricing approval/i.test((e as Error).message)) throw e;
      await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
      await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard annual rates' });
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
      log.push(`Pricing approved by the Service manager (${description.split(': ')[1]})`);
    }
    const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
    const poNo = `PO-ROLE-${String(++po).padStart(2, '0')}`;
    const ev = await coord.upload('quotation_revision', rev.id, `${poNo}.pdf`, 'purchase_order');
    const auth = await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, {
      decision: 'accept', method: 'purchase_order', authority_id: look.approver, channel: 'email', decision_date: TODAY, po_number: poNo, evidence_file_id: ev.id, confirm_total_cents: total,
    });
    const jobs: Record<string, string> = {};
    for (const j of await db.tx((q) => q.query<{ id: string; equipment_id: string }>('select id, equipment_id from service_jobs where id = any($1::uuid[])', [auth.job_ids]))) jobs[j.equipment_id] = j.id;
    log.push(`${description.split(': ')[1]}: request, quotation and ${poNo} recorded; ${Object.keys(jobs).length} jobs`);
    return units.map((u) => ({ job: jobs[u.id]!, serial: u.serial_no }));
  };
  const D = await order(`${MARK}: annual electrical safety test of four defibrillators`, look.defibs, 'electrical_safety', 120000);
  const M = await order(`${MARK}: preventive maintenance of four patient monitors`, look.monitors, 'pm', 150000);

  const ESA = [{ instrument_id: look.esa.instrument_id, certificate_id: look.esa.certificate_id }];
  const esResult = (earth: string, leak: string) => ({
    service_date: TODAY,
    findings: 'Class I unit; enclosure, mains cord and plug intact.',
    work_performed: 'Electrical safety test per ES-GEN.',
    checklist_answers: [{ key: 'visual', value: 'pass' }, { key: 'marking', value: 'pass' }],
    readings: [
      { parameter: 'Protective earth resistance', unit: 'Ω', as_found: earth, limit_text: '≤ 0.3 Ω (method)', result: 'pass' },
      { parameter: 'Earth leakage current', unit: 'µA', as_found: leak, limit_text: '≤ 500 µA (method)', result: 'pass' },
    ],
    outcome: 'pass',
    decision_rule: 'Simple acceptance against the limits of this method',
    references: ESA,
  });
  const pmResult = (note: string) => ({
    service_date: TODAY,
    findings: note,
    work_performed: 'Cleaned and inspected; NIBP, SpO2, alarms and battery checked per PM-PMON.',
    checklist_answers: ['visual', 'nibp', 'spo2', 'alarms', 'battery'].map((key) => ({ key, value: 'pass' })),
    readings: [{ parameter: 'Battery run-time', unit: 'min', as_found: '48', as_left: '48', limit_text: '≥ 15 min (checklist)', result: 'pass' }],
    outcome: 'pass',
    decision_rule: 'Simple acceptance against this PM checklist',
    verification: { status: 'performed', method: 'Functional check on the simulator after cleaning', summary: 'All parameters read; alarms sound.' },
  });
  const assign = (job: string, tech: string) => coord.post(`/jobs/${job}/assign`, { assignee_user_id: tech });
  // Answer exactly the checklist attached to the job (a fresh showcase may attach a general checklist instead).
  const submitFit = async (t: typeof tech1, job: string, body: Record<string, unknown>) => {
    const keys = (((await t.get(`/jobs/${job}`)).job.procedure_checklist ?? []) as { key: string }[]).map((c) => c.key);
    return t.post(`/jobs/${job}/submit`, { ...body, checklist_answers: keys.map((key) => ({ key, value: 'pass' })) });
  };

  // Defibrillators
  { const [a, b, c, d] = D as [typeof D[0], typeof D[0], typeof D[0], typeof D[0]];
    await assign(a.job, TECH2); await tech2.post(`/jobs/${a.job}/start`); await submitFit(tech2, a.job, esResult('0.08', '110'));
    log.push(`${a.serial}: tech2 submitted → waiting for the Technical reviewer`);
    await assign(b.job, TECH1); await tech1.post(`/jobs/${b.job}/start`); await submitFit(tech1, b.job, esResult('0.10', '135'));
    await reviewer.post(`/jobs/${b.job}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
    log.push(`${b.serial}: tech1 submitted, reviewer approved → waiting for the Authorized signatory (test report)`);
    await assign(c.job, TECH2); await tech2.post(`/jobs/${c.job}/start`); await submitFit(tech2, c.job, esResult('0.12', '0'));
    await reviewer.post(`/jobs/${c.job}/review`, { decision: 'return', reason: 'Earth leakage 0 µA is not plausible for a Class I unit: re-check the analyzer connection and record the measured value.' });
    log.push(`${c.serial}: reviewer returned it → tech2 to correct`);
    await assign(d.job, TECH2);
    await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: TOMORROW, location: 'on_site', notes: 'Report to the biomedical engineering office', job_ids: [d.job] });
    log.push(`${d.serial}: assigned to tech2, visit tomorrow`);
  }
  // Patient monitors
  { const [a, b, c, d] = M as [typeof M[0], typeof M[0], typeof M[0], typeof M[0]];
    await assign(a.job, TECH1); await tech1.post(`/jobs/${a.job}/start`); await submitFit(tech1, a.job, pmResult('Unit clean; SpO2 cable slightly worn.'));
    log.push(`${a.serial}: tech1 submitted → waiting for the Technical reviewer`);
    await assign(b.job, TECH2); await tech2.post(`/jobs/${b.job}/start`); await submitFit(tech2, b.job, pmResult('Unit in good condition.'));
    await reviewer.post(`/jobs/${b.job}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
    log.push(`${b.serial}: tech2 submitted, reviewer approved → waiting for the Authorized signatory (service report)`);
    await assign(c.job, TECH2); await tech2.post(`/jobs/${c.job}/start`);
    log.push(`${c.serial}: tech2 working on it now (in progress)`);
    await assign(d.job, TECH2); await tech2.post(`/jobs/${d.job}/start`); await submitFit(tech2, d.job, pmResult('Fan dusty; cleaned.'));
    log.push(`${d.serial}: tech2 submitted → waiting for the Technical reviewer`);
  }
  console.log(`Role demo added to the showcase:\n${log.map((l) => `  ${l}`).join('\n')}`);
} finally {
  await db.close();
}
