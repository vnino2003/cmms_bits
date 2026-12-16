import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Adds the service-checklist and supporting-file cases to the existing showcase (docs/21, docs/22). Additive and
 * idempotent; every step goes through the real API (audited); no e-mail is sent (one message stays a draft).
 * Run after showcase:role-demo.   npm run showcase:checklist-demo -w backend
 *
 *  - Ambiguous: two published PM checklists fit a defibrillator → the request line waits for the office's choice.
 *  - Missing: an electrosurgical-unit repair has no checklist → the job is not ready; the office asked the reviewer.
 *  - Revision requested: tech1 asks for a change to ES-GEN.
 *  - Started work keeps its version: PM-PMON v2 is published while PM9-A-0003 is in progress on v1.
 *  - Shared template, separate results: the four monitors on PM-PMON each keep their own answers.
 *  - Files: a test report issued from typed readings only (no analyzer file), readable by tech1; an optional
 *    analyzer export on another job; a photo that stays internal; a draft message with one photo ticked (not sent).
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
const MARK = 'Service order SO-1117';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Checklist demo already present: nothing added.');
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
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 400)}`);
      return text ? JSON.parse(text) : null;
    };
    return {
      get: (p: string) => call('GET', p),
      post: (p: string, d: unknown = {}) => call('POST', p, d),
      put: (p: string, d: unknown = {}) => call('PUT', p, d),
      upload: async (ownerId: string, name: string, kind: string, bytes: Buffer = PDF, ownerKind = 'job') => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(bytes)], name));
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
  const reviewer = await as('reviewer');
  const signatory = await as('signatory');
  const tech1 = await as('tech1');
  const tech2 = await as('tech2');
  const log: string[] = [];

  const look = await db.tx(async (q) => {
    const free = `e.status = 'active'
      and not exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))
      and not exists (select 1 from request_lines l join service_requests r on r.id = l.request_id where l.equipment_id = e.id and r.status not in ('completed','declined','withdrawn'))`;
    const [org] = await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`);
    const units = await q.query<{ id: string; site_id: string; category: string; serial_no: string }>(
      `select e.id, e.site_id, m.category, e.serial_no from client_equipment e join models m on m.id = e.model_id where e.client_org_id = $1 and ${free} order by m.category, e.serial_no`,
      [org!.id],
    );
    const jobBySerial = async (serial: string) =>
      (await q.query<{ id: string; status: string }>(`select j.id, j.status from service_jobs j join client_equipment e on e.id = j.equipment_id where e.serial_no = $1 order by j.created_at desc limit 1`, [serial]))[0];
    const [requester] = await q.query<{ user_id: string; full_name: string }>(`select a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = 'requester' and a.revoked_at is null limit 1`, [org!.id]);
    const [approver] = await q.query<{ id: string }>(`select id from client_authorities where client_org_id = $1 and kind = 'approver' and revoked_at is null and effective_from <= $2 and (effective_to is null or effective_to >= $2) limit 1`, [org!.id, TODAY]);
    return {
      org: org!.id,
      defib: units.find((u) => u.category === 'Defibrillator'),
      esu: units.find((u) => u.category === 'Electrosurgical unit'),
      requester,
      approver: approver?.id,
      d1: await jobBySerial('D5-A-0001'),
      d2: await jobBySerial('D5-A-0002'),
      m3: await jobBySerial('PM9-A-0003'),
    };
  });
  if (!look.defib || !look.esu || !look.d1 || !look.d2 || !look.m3 || !look.approver) throw new Error('Run showcase:role-demo first (its jobs and free units are needed)');
  const procs = (await reviewer.get('/procedures')).items as any[];
  const publish = async (data: Record<string, unknown>, note = '') => {
    const d = await reviewer.post('/procedures', data);
    await reviewer.post(`/procedures/${d.id}/publish`, { change_note: note });
    return d.id as string;
  };

  // 1. Ambiguous: two published PM checklists for defibrillators; the office has to choose for this line.
  for (const [code, title] of [['PM-DEFIB-B', 'PM of defibrillators: basic checks'], ['PM-DEFIB-E', 'PM of defibrillators with energy output test']]) {
    await publish({ code, title, service_type: 'pm', equipment_category: 'Defibrillator', body: 'Follow the checklist items in order.', decision_rule: 'Simple acceptance against this checklist',
      checklist: [{ key: 'visual', label: 'Housing, paddles and cables intact', kind: 'check', required: true }, { key: 'selftest', label: 'Self-test passes', kind: 'check', required: true }] });
  }
  const request = (description: string, unit: { id: string; site_id: string }, serviceType: string, location: string, problem = '') =>
    coord.post('/requests', { client_org_id: look.org, site_id: unit.site_id, channel: 'phone', channel_evidence: 'Call from the biomedical engineering office', requester_name: look.requester?.full_name ?? 'Biomedical office', requested_by_user_id: look.requester?.user_id ?? null, description, lines: [{ equipment_id: unit.id, service_type: serviceType, service_location: location, problem }] });
  await request(`${MARK}: PM of a defibrillator (two checklists apply)`, look.defib, 'pm', 'on_site');
  log.push(`${look.defib.serial_no}: PM request whose line waits for the office to choose between two checklists`);

  // 2. Missing: no repair checklist fits an electrosurgical unit; the job is authorized but not ready; the office asked.
  if (!procs.some((p) => p.service_type === 'repair' && p.status === 'active')) {
    const r = await request(`${MARK}: repair of an electrosurgical unit (no checklist yet)`, look.esu, 'repair', 'on_site', 'Error E-14 on start-up');
    await coord.post(`/requests/${r.id}/scope`);
    const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
    const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
    await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: new Date(Date.now() + 30 * 86400_000).toLocaleDateString('en-CA'), terms: 'Payment within 30 days of completion', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 90000 })) });
    try { await coord.post(`/quotations/revisions/${rev.id}/issue`); } catch {
      await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
      await (await as('ops')).post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    }
    const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
    const ev = await coord.upload(rev.id, 'PO-CL-01.pdf', 'purchase_order', PDF, 'quotation_revision');
    const auth = await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver, channel: 'email', decision_date: TODAY, po_number: 'PO-CL-01', evidence_file_id: ev.id, confirm_total_cents: total });
    const job = auth.job_ids[0] as string;
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: (await db.tx((q) => q.query<{ id: string }>(`select id from users where email = 'tech2@provider.test'`)))[0]!.id });
    await coord.post('/procedures/requests', { kind: 'new', job_id: job, reason: 'Repair work instruction for the ESU-2 (error E-14, foot switch) from the manufacturer service manual' });
    log.push(`${look.esu.serial_no}: repair authorized and assigned, NOT ready (no checklist); the coordinator asked the Technical reviewer`);
  }

  // 3. A change requested by a technician.
  const es = procs.find((p) => p.code === 'ES-GEN' && p.status === 'active');
  if (es) {
    await tech1.post('/procedures/requests', { kind: 'revision', procedure_id: es.id, reason: 'Add the patient (applied part) leakage test for BF/CF equipment such as monitors' });
    log.push('ES-GEN: change requested by tech1, waiting for the Technical reviewer');
  }

  // 4. Started work keeps its version: PM-PMON v2 while PM9-A-0003 is in progress on v1.
  const pmon = procs.find((p) => p.code === 'PM-PMON' && p.status === 'active');
  if (pmon && look.m3.status === 'in_progress') {
    await publish({ code: pmon.code, title: pmon.title, service_type: pmon.service_type, equipment_category: pmon.equipment_category, body: pmon.body, decision_rule: pmon.decision_rule,
      checklist: [...pmon.checklist, { key: 'ecg', label: 'ECG reads the simulator rhythm', kind: 'check', required: true }] }, 'Added the ECG check');
    log.push('PM-PMON v2 published (ECG check); PM9-A-0003, already in progress, keeps v1');
  }

  // 5. Files: typed readings only → issued test report readable by tech1; an optional analyzer export elsewhere.
  if (look.d2.status === 'reviewed') {
    await signatory.post(`/jobs/${look.d2.id}/issue-document`, {});
    log.push('D5-A-0002: test report issued from typed readings only (no analyzer file); tech1 sees it read-only');
  }
  await tech2.upload(look.d1.id, 'ESA-01-export-D5-A-0001.csv', 'instrument_output', Buffer.from('ANALYZER EXPORT\ntest,value,unit\nprotective_earth,0.08,ohm\nearth_leakage,110,uA\n', 'utf8'));
  log.push('D5-A-0001: optional analyzer export attached as supporting evidence (not read into the results)');
  if (look.m3.status === 'in_progress') {
    const photo = await tech2.upload(look.m3.id, 'PM9-A-0003-worn-SpO2-cable.pdf', 'photo');
    await coord.post('/correspondence', { job_id: look.m3.id, to: ['biomed@example-general.test'], subject: 'PM9-A-0003: worn SpO2 cable', body: 'Draft only: photo of the worn cable, for your replacement decision.', file_ids: [photo.id] });
    log.push('PM9-A-0003: photo uploaded (internal, not sent); a DRAFT message with it ticked waits (nothing sent)');
  }
  console.log(`Checklist and file demo added:\n${log.map((l) => `  ${l}`).join('\n')}`);
} finally {
  await db.close();
}
