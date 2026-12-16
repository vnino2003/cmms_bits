import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Operations demo (docs/25, docs/26) in the existing showcase: pickups and returns as logistics tasks, preparation and
 * reassignment, company assets with managed locations and custodians, and planned versus actual reference instruments.
 * Additive and idempotent; every step goes through the real API (audited); no e-mail is sent. Run after
 * showcase:service-demo.   npm run showcase:operations-demo -w backend
 *
 * Fictional units AM23Rxx at St. Clare General Hospital:
 *  01  repair + PM at the workshop: ONE pickup for both jobs, scheduled for tomorrow (collector tech2)
 *  02  calibration at the workshop: collected today by tech1, on the road (not on the Lab Board)
 *  03  PM at the workshop: collected by tech2, received by the coordinator (a different person), accessories missing
 *  04  diagnosis at the workshop: picked up and received, findings reviewed, repair accepted — the repair job is linked
 *      to the same intake (no second pickup)
 *  05  diagnosis at the workshop: repair declined, return delivery scheduled
 *  06  PM on site: no intake or return at all; the technician asked to be replaced (reassignment request)
 *  07  calibration on site: IDA-INV-03 (registered through the Company inventory) planned, reserved and used
 *  08  calibration on site the same day: IDA-INV-03 planned but already reserved for 07's visit; the technician used
 *      IDA-02 instead and said why
 *  09  electrical safety on site: ESA-03 planned (certificate invalidated): shown as not usable on the job
 *  10  PM on site: not prepared yet (no technician, no visit)
 * Company assets: managed locations, a tool kit and a loaner unit with custodians, one handed out.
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
const MARK = 'Service order SO-1130';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Operations demo already present: nothing added.');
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
      patch: (p: string, d: unknown = {}) => call('PATCH', p, d),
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
  const tech2 = await as('tech2');
  const log: string[] = [];

  const look = await db.tx(async (q) => {
    const [org] = await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`);
    // The site where the client's requester is designated (designations can be per site).
    const [rq] = await q.query<{ site_id: string | null }>(`select a.site_id from client_authorities a where a.client_org_id = $1 and a.kind = 'requester' and a.revoked_at is null and a.effective_from <= $2 and (a.effective_to is null or a.effective_to >= $2) order by a.site_id nulls last limit 1`, [org!.id, TODAY]);
    const [site] = await q.query<{ id: string; name: string }>(`select id, name from sites where client_org_id = $1 and ($2::uuid is null or id = $2) order by name limit 1`, [org!.id, rq?.site_id ?? null]);
    const auth = async (kind: string) =>
      (await q.query<{ id: string; user_id: string; full_name: string }>(
        `select a.id, a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4) order by a.site_id nulls last limit 1`,
        [org!.id, kind, TODAY, site!.id],
      ))[0];
    const user = async (email: string) => (await q.query<{ id: string }>('select id from users where email = $1', [email]))[0]!.id;
    const pump = (await q.query<{ id: string }>(`select id from models where category ilike '%infusion%' order by name limit 1`))[0]?.id;
    const defib = (await q.query<{ id: string }>(`select id from models where category = 'Defibrillator' order by name limit 1`))[0]?.id;
    return {
      org: org!.id, site: site!.id, siteName: site!.name, pump, defib,
      requester: await auth('requester'), approver: await auth('approver'), receiver: await auth('receiver'),
      coord: await user('coord@provider.test'), ops: await user('ops@provider.test'), tech1: await user('tech1@provider.test'), tech2: await user('tech2@provider.test'),
    };
  });
  if (!look.pump || !look.defib || !look.requester || !look.approver) throw new Error('Showcase models or client designations not found');

  /* ---------------------------------------------------------------- company assets (docs/26) */
  const loc = async (name: string, kind: string) => (await coord.post('/inventory/locations', { name, kind })).id as string;
  const L = { office: await loc('Main Office', 'office'), lab: await loc('Calibration Lab', 'lab'), workshop: await loc('Workshop', 'workshop'), van: await loc('Service van 1', 'vehicle') };
  const assets = (await coord.get('/inventory')).items as any[];
  const asset = async (tag: string, body: Record<string, unknown>) => assets.find((a) => a.asset_tag === tag)?.id ?? (await coord.post('/inventory', { asset_tag: tag, ...body })).id;
  const kit = await asset('TL-OPS-01', { name: 'Biomed tool kit', category: 'tool', manufacturer: 'ProBench Tools', model: 'BK-40', serial_no: 'BK40-0091', location_id: L.workshop, custodian_user_id: look.ops });
  await asset('LN-OPS-01', { name: 'Loaner infusion pump', category: 'loaner_unit', manufacturer: 'Arcadia Medical', model: 'IP-L', serial_no: 'IPL-2201', location_id: L.office, custodian_user_id: look.coord });
  const kitNow = (await coord.get(`/inventory/${kit}`)).item;
  if (!kitNow.holder_user_id) await coord.post(`/inventory/${kit}/checkout`, { holder_user_id: look.tech1, note: 'Taken for the on-site visits this week' });
  // A reference instrument registered once, through the Company inventory, with its certificate and capabilities.
  let invIda = ((await coord.get('/instruments')).items as any[]).find((i) => i.tag === 'IDA-INV-03')?.id as string | undefined;
  if (!invIda) {
    const r = await coord.post('/inventory', {
      asset_tag: 'IDA-INV-03', name: 'Infusion device analyzer (third)', category: 'reference_instrument', manufacturer: 'Precision Metrology Services', model: 'IDA-X3', serial_no: 'IDAX3-0303',
      location_id: L.lab, custodian_user_id: look.coord,
      instrument: {
        capabilities: [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }],
        certificate: { cert_no: 'EXT-IDA-INV-03-2026', issuer: 'Metro Calibration Laboratory', calibration_date: new Date(Date.now() - 30 * 86400_000).toLocaleDateString('en-CA'), provider_due_date: ahead(330), scope_text: 'Flow 1–1000 mL/h', covered_quantities: ['flow_rate'] },
      },
    });
    invIda = r.instrument_id as string;
  }
  log.push('Company assets: locations Main Office, Calibration Lab, Workshop, Service van 1; TL-OPS-01 (custodian: Service manager, now with tech1), LN-OPS-01, IDA-INV-03 registered through the inventory with its certificate');

  /* ---------------------------------------------------------------- units */
  let n = 0;
  const unit = async (modelId: string) => {
    const serial = `AM23R${String(++n).padStart(2, '0')}`;
    const e = await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: modelId, serial_no: serial, asset_tag: '' });
    return { id: e.id as string, serial };
  };
  const U = { u1: await unit(look.pump), u2: await unit(look.pump), u3: await unit(look.pump), u4: await unit(look.pump), u5: await unit(look.pump), u6: await unit(look.pump), u7: await unit(look.pump), u8: await unit(look.pump), u9: await unit(look.defib), u10: await unit(look.pump) };

  /* ---------------------------------------------------------------- one quoted request (workshop and on-site lines) */
  const lines = [
    { equipment_id: U.u1.id, service_type: 'repair', service_location: 'provider_workshop', problem: 'Door does not latch; needs bench repair' },
    { equipment_id: U.u1.id, service_type: 'pm', service_location: 'provider_workshop', problem: 'PM due; do it while the unit is at the workshop' },
    { equipment_id: U.u2.id, service_type: 'calibration', service_location: 'provider_workshop', problem: 'Annual flow calibration at the workshop' },
    { equipment_id: U.u3.id, service_type: 'pm', service_location: 'provider_workshop', problem: 'PM at the workshop' },
    { equipment_id: U.u6.id, service_type: 'pm', service_location: 'on_site', problem: 'PM on the ward' },
    { equipment_id: U.u7.id, service_type: 'calibration', service_location: 'on_site', problem: 'Annual flow calibration on site' },
    { equipment_id: U.u8.id, service_type: 'calibration', service_location: 'on_site', problem: 'Annual flow calibration on site' },
    { equipment_id: U.u9.id, service_type: 'electrical_safety', service_location: 'on_site', problem: 'Electrical safety test' },
    { equipment_id: U.u10.id, service_type: 'pm', service_location: 'on_site', problem: 'PM on the ward' },
  ];
  const r = await coord.post('/requests', {
    client_org_id: look.org, site_id: look.site, channel: 'email', channel_evidence: 'E-mail from the biomedical engineering office',
    requester_name: look.requester.full_name, requested_by_user_id: look.requester.user_id,
    description: `${MARK}: workshop and on-site work, pickups and instrument plans`, lines,
  });
  await coord.post(`/requests/${r.id}/scope`);
  const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
  const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
  await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion; pickup and return included', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 180000 })) });
  try {
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  } catch (e) {
    if (!/pricing approval/i.test((e as Error).message)) throw e;
    await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
    await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  }
  const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
  const po = await coord.upload('quotation_revision', rev.id, 'PO-OPS-01.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'PO-OPS-01', evidence_file_id: po.id, confirm_total_cents: total });
  const jobsOf = async (unitId: string) => (await db.tx((q) => q.query<{ id: string; service_type: string }>('select id, service_type from service_jobs where request_id = $1 and equipment_id = $2 order by number', [r.id, unitId])));
  const one = async (unitId: string) => (await jobsOf(unitId))[0]!.id;
  const attach = async (id: string) => {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Chosen by the office for this unit' });
  };
  const u1Jobs = (await jobsOf(U.u1.id)).map((j) => j.id);
  const J = { u2: await one(U.u2.id), u3: await one(U.u3.id), u6: await one(U.u6.id), u7: await one(U.u7.id), u8: await one(U.u8.id), u9: await one(U.u9.id), u10: await one(U.u10.id) };
  for (const id of [...u1Jobs, J.u2, J.u3, J.u6, J.u7, J.u8, J.u9]) {
    await attach(id);
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: look.tech1 });
  }

  /* ---------------------------------------------------------------- pickups (docs/25 §7) */
  const pickup = (equipment_id: string, job_ids: string[], collector: string, extra: Record<string, unknown> = {}) =>
    coord.post('/movements', { direction: 'pickup', equipment_id, job_ids, collector_user_id: collector, planned_date: TODAY, location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver?.full_name ?? 'Biomed office', contact_phone: '0917 000 0000', instructions: 'Bring the padded case; ask for the release slip', ...extra });
  // 01: one pickup for both jobs, tomorrow.
  const p1 = await pickup(U.u1.id, u1Jobs, look.tech2, { planned_date: ahead(1), planned_time: '09:30' });
  log.push(`${U.u1.serial}: pickup ${p1.number} scheduled for tomorrow 09:30 (tech2), one trip for the repair and the PM`);
  // 02: collected by tech1, on the road.
  const p2 = await pickup(U.u2.id, [J.u2], look.tech1);
  await tech1.post(`/movements/${p2.id}/collect`, { at: hoursAgo(1), client_person: look.receiver?.full_name ?? 'Ward nurse', serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, pole clamp', notes: 'Released by the biomed office' });
  log.push(`${U.u2.serial}: ${p2.number} collected by tech1 an hour ago — on the road, not on the Lab Board`);
  // 03: collected by tech2, received by the coordinator, an accessory missing.
  const p3 = await pickup(U.u3.id, [J.u3], look.tech2);
  const slip3 = await tech2.upload('unit_movement', p3.id, 'release-slip-AM23R03.pdf', 'handover');
  await tech2.post(`/movements/${p3.id}/collect`, { at: hoursAgo(4), client_person: look.receiver?.full_name ?? 'Ward nurse', serial_matches: true, condition: 'Scuffed side panel', accessories: 'Power cord, pole clamp', evidence_file_id: slip3.id });
  await coord.post(`/movements/${p3.id}/receive`, { at: hoursAgo(2), location: 'Workshop intake bench', serial_matches: true, condition: 'Scuffed side panel, as noted at collection', accessories: 'Power cord', discrepancy_kinds: ['missing_accessories'], discrepancy_note: 'Pole clamp listed at collection but not in the case', discrepancy_owner_user_id: look.ops });
  log.push(`${U.u3.serial}: ${p3.number} collected by tech2, received by the coordinator; pole clamp missing — follow-up: Service manager`);

  /* ---------------------------------------------------------------- diagnosis first (workshop assessments) */
  const SCOPE = 'Visual inspection, self-test and reproduction of the reported fault; rear cover may be opened';
  const assessment = async (u: { id: string; serial: string }, problem: string) => {
    const ar = await coord.post('/requests', {
      client_org_id: look.org, site_id: look.site, channel: 'phone', channel_evidence: 'Call from the biomedical engineering office: “please check it at your workshop and quote the repair”',
      requester_name: look.requester!.full_name, requested_by_user_id: look.requester!.user_id,
      description: `${MARK}: diagnose at the workshop first (${u.serial})`,
      lines: [{ equipment_id: u.id, service_type: 'assessment', service_location: 'provider_workshop', problem }],
    });
    await coord.post(`/requests/${ar.id}/scope`);
    const lid = (await coord.get(`/requests/${ar.id}`)).lines[0].id;
    await coord.put(`/requests/${ar.id}/lines/${lid}/assessment-terms`, { arrangement: 'free', scope_conditions: SCOPE, disassembly_allowed: true });
    const c = await coord.post(`/requests/${ar.id}/lines/${lid}/assessment-consent`, { authority_id: look.requester!.id, channel: 'phone', consent_date: TODAY, note: 'Free assessment and pull-out agreed by phone' });
    const job = c.job_ids[0] as string;
    await attach(job);
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: look.tech1 });
    const p = await pickup(u.id, [job], look.tech2);
    await tech2.post(`/movements/${p.id}/collect`, { at: hoursAgo(6), client_person: look.receiver?.full_name ?? 'Ward nurse', serial_matches: true, accessories: 'Power cord' });
    await coord.post(`/movements/${p.id}/receive`, { at: hoursAgo(5), location: 'Workshop intake bench', serial_matches: true, accessories: 'Power cord' });
    await tech1.post(`/jobs/${job}/start`);
    await tech1.post(`/jobs/${job}/submit`, {
      service_date: TODAY, checklist_answers: [{ key: 'fault', value: 'Reproduced' }, { key: 'selftest', value: 'fail' }, { key: 'safety', value: 'None found' }], outcome: 'measurements_only',
      findings: 'Reported fault reproduced at the bench.', work_performed: 'Self-test and fault reproduction; rear cover opened. No repair done.',
      assessment: { conclusion: 'repair_recommended', recommended_work: 'Replace the door latch assembly; functional test afterwards', parts_needed: [{ description: 'Door latch assembly', qty: 1 }], limitations: 'Battery not tested.' },
    });
    await reviewer.post(`/jobs/${job}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
    const prop = await coord.post(`/jobs/${job}/propose-repair`);
    const prev = (await coord.get(`/quotations/${prop.quotation_id}`)).revisions.at(-1);
    await coord.put(`/quotations/revisions/${prev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion', discount_cents: 0, lines: prev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: l.qty, unit_price_cents: 350000 })) });
    try {
      await coord.post(`/quotations/revisions/${prev.id}/issue`);
    } catch (e) {
      if (!/pricing approval/i.test((e as Error).message)) throw e;
      await coord.post(`/quotations/revisions/${prev.id}/submit-internal`);
      await ops.post(`/quotations/revisions/${prev.id}/internal-decision`, { decision: 'approve', note: 'Standard repair rates' });
      await coord.post(`/quotations/revisions/${prev.id}/issue`);
    }
    return { job, pickup: p, qid: prop.quotation_id as string, number: prop.number as string, rev: prev.id as string };
  };
  // 04: repair accepted — the new repair job joins the unit already at the workshop.
  const a4 = await assessment(U.u4, 'Door alarm keeps sounding');
  const t4 = (await coord.get(`/quotations/${a4.qid}`)).revisions.at(-1).total_cents;
  const po4 = await coord.upload('quotation_revision', a4.rev, 'PO-OPS-02.pdf', 'purchase_order');
  const acc4 = await coord.post(`/quotations/revisions/${a4.rev}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'PO-OPS-02', evidence_file_id: po4.id, confirm_total_cents: t4 });
  await coord.post(`/jobs/${acc4.job_ids[0]}/assign`, { assignee_user_id: look.tech1 });
  log.push(`${U.u4.serial}: diagnosed at the workshop (pickup ${a4.pickup.number}); repair ${a4.number} accepted — repair job linked to the same intake, no second pickup`);
  // 05: repair declined — the unit goes back; return delivery scheduled.
  const a5 = await assessment(U.u5, 'Unit switches off on battery');
  await coord.post(`/quotations/revisions/${a5.rev}/record-client-authorization`, { decision: 'decline', contact_name: look.approver.full_name, channel: 'email', decision_date: TODAY, note: 'Unit to be replaced instead' });
  const d5 = await coord.post('/movements', { direction: 'delivery', equipment_id: U.u5.id, collector_user_id: look.tech2, planned_date: ahead(1), planned_time: '14:00', location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver?.full_name ?? 'Biomed office', instructions: 'Not repaired: hand over with the assessment report' });
  log.push(`${U.u5.serial}: diagnosed, repair ${a5.number} declined — return delivery ${d5.number} scheduled for tomorrow 14:00 (tech2)`);

  /* ---------------------------------------------------------------- on site: no custody; preparation and reassignment */
  await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: ahead(2), location: 'on_site', notes: 'Ward 3', job_ids: [J.u6] });
  await tech1.post(`/jobs/${J.u6}/reassignment-requests`, { reason_kind: 'unavailable', reason: 'On leave that day; tech2 knows this ward' });
  log.push(`${U.u6.serial}: PM on site — no intake or return; tech1 asked to be replaced (reassignment request open)`);
  log.push(`${U.u10.serial}: PM on site, not prepared yet (no technician, no visit, no checklist chosen)`);

  /* ---------------------------------------------------------------- planned versus actual instruments (docs/26 §4) */
  const others = ((await coord.get('/instruments')).items as any[]);
  const idaDemo = others.find((i) => i.tag === 'IDA-02')?.id as string | undefined;
  const esaOld = others.find((i) => i.tag === 'ESA-03')?.id as string | undefined;
  await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: TODAY, location: 'on_site', notes: 'ICU, morning', job_ids: [J.u7] });
  await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: TODAY, location: 'on_site', notes: 'Ward 5, afternoon', job_ids: [J.u8] });
  await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: ahead(1), location: 'on_site', notes: 'ER', job_ids: [J.u9] });
  await coord.put(`/jobs/${J.u7}/planned-instruments`, { instrument_ids: [invIda] });
  await coord.post(`/jobs/${J.u7}/instrument-reservations`, { instrument_id: invIda });
  await coord.put(`/jobs/${J.u8}/planned-instruments`, { instrument_ids: [invIda] });
  try {
    await coord.post(`/jobs/${J.u8}/instrument-reservations`, { instrument_id: invIda });
  } catch (e) {
    if (!/already reserved/.test((e as Error).message)) throw e;
  }
  // A withdrawn instrument cannot even be planned; one in service whose certificate is not valid is planned and shown as not usable.
  let refusedOld = false;
  if (esaOld) await coord.put(`/jobs/${J.u9}/planned-instruments`, { instrument_ids: [esaOld] }).catch(() => (refusedOld = true));
  const expired = others.find((i) => i.status === 'in_service' && !i.validity_on_date?.ok);
  const esaGood = others.find((i) => i.tag === 'ESA-02')?.id as string | undefined;
  if (refusedOld) await coord.put(`/jobs/${J.u9}/planned-instruments`, { instrument_ids: [expired?.id, esaGood].filter(Boolean) });
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const cert = (id: string | undefined) => sel.find((i) => i.instrument_id === id && i.usable);
  const calResult = (instrumentId: string, certificateId: string, replacement_reason = '') => ({
    service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the limit stated in the approved method',
    findings: 'Unit in good condition.', work_performed: 'Flow calibration at two settings; no adjustment needed.',
    checklist_answers: [{ key: 'visual', value: 'pass' }, { key: 'alarm', value: 'pass' }],
    readings: [
      { kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal: '25', as_found: '24.8', as_left: '24.8', limit_text: '± 5 %', result: 'pass', instrument_id: instrumentId },
      { kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal: '500', as_found: '497.1', as_left: '497.1', limit_text: '± 5 %', result: 'pass', instrument_id: instrumentId },
    ],
    references: [{ instrument_id: instrumentId, certificate_id: certificateId, replacement_reason }],
  });
  for (const id of [J.u7, J.u8]) await tech1.post(`/jobs/${id}/start`);
  const ci = cert(invIda);
  if (ci) {
    const checklistKeys = ((await tech1.get(`/jobs/${J.u7}`)).checklist ?? []).map((c: any) => c.key);
    const fit = (body: any) => (checklistKeys.length ? { ...body, checklist_answers: checklistKeys.map((key: string) => ({ key, value: 'pass' })) } : body);
    await tech1.post(`/jobs/${J.u7}/submit`, fit(calResult(invIda!, ci.certificate_id)));
    log.push(`${U.u7.serial}: IDA-INV-03 planned, reserved for today and used as planned (usage recorded with the performer and certificate)`);
    const cd = cert(idaDemo);
    if (cd) {
      await tech1.post(`/jobs/${J.u8}/submit`, fit(calResult(idaDemo!, cd.certificate_id, 'IDA-INV-03 was reserved for the ICU visit at the same time; IDA-02 has the same flow range and coverage')));
      log.push(`${U.u8.serial}: IDA-INV-03 planned but already reserved for the other visit — tech1 used IDA-02 and recorded why (plan and actual kept apart)`);
    }
  }
  log.push(`${U.u9.serial}: ESA-03 (withdrawn, certificate invalidated) refused at planning${expired ? `; ${expired.tag} planned but shown as not usable (certificate not valid)` : ''}${esaGood ? '; ESA-02 planned as the usable one' : ''}`);

  console.log(['Operations demo added:', ...log.map((l) => `  - ${l}`)].join('\n'));
} finally {
  await db.close();
}
