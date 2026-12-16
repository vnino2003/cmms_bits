import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Diagnosis / assessment first (docs/23) in the existing showcase. Additive and idempotent; every step goes through
 * the real API (audited); no e-mail is sent. Run after showcase:checklist-demo.   npm run showcase:assessment-demo -w backend
 *
 *  1. Assessment awaiting assignment      (free assessment, permission recorded by phone)
 *  2. Assessment in progress              (tech1)
 *  3. Reviewed findings awaiting quotation (repair recommended; the coordinator's queue)
 *  4. Repair quotation awaiting the client (prepared from the findings, priced, issued)
 *  5. Accepted: linked repair job          (PO recorded; separate repair job, assigned)
 *  6. Declined repair, assessment completed (workshop: received, report issued, unit returned, receipts and
 *     completion accepted, closed; the unit keeps its open finding)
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
const MARK = 'Service order SO-1121';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Assessment demo already present: nothing added.');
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
      if (r.status >= 300) throw new Error(`${who} ${method} ${path} → ${r.status} ${text.slice(0, 500)}`);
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
  const signatory = await as('signatory');
  const tech1 = await as('tech1');
  const log: string[] = [];

  // Units with no open work, at an organization with a requester, an approver and a receiver in force.
  const look = await db.tx(async (q) => {
    const units = await q.query<{ id: string; site_id: string; client_org_id: string; serial_no: string; category: string; org: string }>(
      `select e.id, e.site_id, e.client_org_id, e.serial_no, m.category, o.name as org from client_equipment e join models m on m.id = e.model_id join client_orgs o on o.id = e.client_org_id
        where e.status = 'active' and o.name = 'St. Clare General Hospital' and e.site_id = (select id from sites where client_org_id = o.id and name = 'Main Campus')
          and not exists (select 1 from service_jobs j where j.equipment_id = e.id and j.status not in ('closed','closed_with_exception','cancelled'))
          and not exists (select 1 from request_lines l join service_requests r on r.id = l.request_id where l.equipment_id = e.id and r.status not in ('completed','declined','withdrawn'))
        order by m.category, e.serial_no limit 6`,
    );
    const auth = async (org: string, kind: string) =>
      (await q.query<{ id: string; user_id: string; full_name: string }>(
        `select a.id, a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4) order by a.site_id nulls last limit 1`,
        [org, kind, TODAY, units[0]?.site_id ?? null],
      ))[0];
    const org = units[0]?.client_org_id ?? '';
    const [tech] = await q.query<{ id: string }>(`select id from users where email = 'tech1@provider.test'`);
    const [tech2] = await q.query<{ id: string }>(`select id from users where email = 'tech2@provider.test'`);
    return { units, requester: await auth(org, 'requester'), approver: await auth(org, 'approver'), receiver: await auth(org, 'receiver'), tech1: tech!.id, tech2: tech2!.id };
  });
  // Register extra fictional units when the hospital has fewer than six without open work (via the API, audited).
  if (look.units.length && look.units.length < 6) {
    const [m] = await db.tx((q) => q.query<{ model_id: string }>('select e.model_id from client_equipment e where e.id = $1', [look.units[0]!.id]));
    for (let i = look.units.length; i < 6; i++) {
      const serial = `NF21A${String(i + 1).padStart(2, '0')}`;
      const e = await coord.post('/equipment', { client_org_id: look.units[0]!.client_org_id, site_id: look.units[0]!.site_id, model_id: m!.model_id, serial_no: serial, asset_tag: '' });
      look.units.push({ ...look.units[0]!, id: e.id, serial_no: serial });
    }
    log.push('Extra fictional units registered for the demo (serial NF21A…)');
  }
  if (look.units.length < 6 || !look.requester || !look.approver || !look.receiver) throw new Error(`Not enough free units or client designations (${look.units.length} units)`);

  // The Technical reviewer publishes the assessment checklist if there is none.
  const procs = (await reviewer.get('/procedures')).items as any[];
  if (!procs.some((p) => p.service_type === 'assessment' && p.status === 'active')) {
    const d = await reviewer.post('/procedures', {
      code: 'ASM-GEN', title: 'Diagnosis / assessment of a faulty unit', service_type: 'assessment',
      body: 'Confirm the reported fault, run the self-test, check the accessories, and record the findings, the recommended work, the parts needed and what was not checked. Do not repair or fit parts.',
      decision_rule: 'No conformity statement: findings and a recommendation',
      checklist: [
        { key: 'fault', label: 'Reported fault reproduced or not', kind: 'text', required: true },
        { key: 'selftest', label: 'Self-test result', kind: 'check', required: true },
        { key: 'safety', label: 'Visible safety hazard found', kind: 'text', required: true },
      ],
    });
    await reviewer.post(`/procedures/${d.id}/publish`, {});
    log.push('ASM-GEN v1 published by the Technical reviewer');
  }

  const SCOPE = 'Visual inspection, self-test and reproduction of the reported fault; rear cover may be opened';
  const assessment = async (u: (typeof look.units)[number], problem: string, location = 'on_site') => {
    const r = await coord.post('/requests', {
      client_org_id: u.client_org_id, site_id: u.site_id, channel: 'phone', channel_evidence: 'Call from the biomedical engineering office: “please check this unit first and send us a repair quotation”',
      requester_name: look.requester!.full_name, requested_by_user_id: look.requester!.user_id,
      description: `${MARK}: check first, then quote the repair (${u.serial_no})`,
      lines: [{ equipment_id: u.id, service_type: 'assessment', service_location: location, problem }],
    });
    await coord.post(`/requests/${r.id}/scope`);
    const lid = (await coord.get(`/requests/${r.id}`)).lines[0].id;
    await coord.put(`/requests/${r.id}/lines/${lid}/assessment-terms`, { arrangement: 'free', scope_conditions: SCOPE, disassembly_allowed: true });
    const c = await coord.post(`/requests/${r.id}/lines/${lid}/assessment-consent`, { authority_id: look.requester!.id, channel: 'phone', consent_date: TODAY, note: 'Free assessment agreed by phone' });
    return c.job_ids[0] as string;
  };
  const answers = [{ key: 'fault', value: 'Reproduced' }, { key: 'selftest', value: 'fail' }, { key: 'safety', value: 'None found' }];
  const assess = async (job: string, recommended: string, part: string) => {
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: look.tech1 });
    await tech1.post(`/jobs/${job}/start`);
    await tech1.post(`/jobs/${job}/submit`, {
      service_date: TODAY, checklist_answers: answers, outcome: 'measurements_only',
      findings: 'Reported fault reproduced; self-test fails at the pressure-sensor step.',
      work_performed: 'Visual inspection, self-test, fault reproduction; rear cover opened to inspect the sensor harness. No repair done.',
      assessment: { conclusion: 'repair_recommended', recommended_work: recommended, parts_needed: [{ description: part, qty: 1 }], limitations: 'Battery capacity and alarm volume not tested.' },
    });
    await reviewer.post(`/jobs/${job}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
  };
  const quote = async (job: string) => {
    const p = await coord.post(`/jobs/${job}/propose-repair`);
    const rev = (await coord.get(`/quotations/${p.quotation_id}`)).revisions.at(-1);
    await coord.put(`/quotations/revisions/${rev.id}`, {
      valid_until: new Date(Date.now() + 30 * 86400_000).toLocaleDateString('en-CA'), terms: 'Payment within 30 days of completion', discount_cents: 0,
      lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: l.qty, unit_price_cents: l.request_line_id ? 450000 : 280000 })),
    });
    try {
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    } catch (e) {
      if (!/pricing approval/i.test((e as Error).message)) throw e;
      await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
      await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard repair rates' });
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    }
    return { qid: p.quotation_id as string, number: p.number as string, rev: rev.id as string };
  };
  const [u1, u2, u3, u4, u5, u6] = look.units as [any, any, any, any, any, any];

  await assessment(u1, 'Unit switches off after a few minutes');
  log.push(`${u1.serial_no}: assessment authorized (free, permission by phone), awaiting assignment`);

  const j2 = await assessment(u2, 'Display flickers');
  await coord.post(`/jobs/${j2}/assign`, { assignee_user_id: look.tech1 });
  await tech1.post(`/jobs/${j2}/start`);
  log.push(`${u2.serial_no}: assessment in progress (tech1)`);

  const j3 = await assessment(u3, 'Pressure alarm at every start');
  await assess(j3, 'Replace the pressure sensor and recalibrate it; verify alarms afterwards', 'Pressure sensor');
  log.push(`${u3.serial_no}: findings reviewed (repair recommended), waiting for the coordinator to prepare the quotation`);

  const j4 = await assessment(u4, 'Battery does not hold charge');
  await assess(j4, 'Replace the battery pack; check the charging circuit', 'Battery pack');
  const q4 = await quote(j4);
  log.push(`${u4.serial_no}: repair quotation ${q4.number} prepared from the findings and sent, awaiting the client`);

  const j5 = await assessment(u5, 'Keypad keys unresponsive');
  await assess(j5, 'Replace the keypad membrane; functional test of every key', 'Keypad membrane');
  const q5 = await quote(j5);
  const total = (await coord.get(`/quotations/${q5.qid}`)).revisions.at(-1).total_cents;
  const po = await coord.upload('quotation_revision', q5.rev, 'PO-ASM-01.pdf', 'purchase_order');
  const acc = await coord.post(`/quotations/revisions/${q5.rev}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver!.id, channel: 'email', decision_date: TODAY, po_number: 'PO-ASM-01', evidence_file_id: po.id, confirm_total_cents: total });
  await coord.post(`/jobs/${acc.job_ids[0]}/assign`, { assignee_user_id: look.tech2 });
  log.push(`${u5.serial_no}: ${q5.number} accepted (PO-ASM-01): separate repair job created and assigned to tech2`);

  // 6. Workshop assessment, repair declined, assessment completed and the unit returned.
  const j6 = await assessment(u6, 'Intermittent power loss', 'provider_workshop');
  await coord.post(`/jobs/${j6}/custody`, { kind: 'received_from_client', at: new Date(Date.now() - 3 * 86400_000).toISOString(), accessories: 'Power cord', condition: 'Housing intact', counterparty_name: look.receiver!.full_name });
  await assess(j6, 'Replace the power supply board', 'Power supply board');
  const q6 = await quote(j6);
  await coord.post(`/quotations/revisions/${q6.rev}/record-client-authorization`, { decision: 'decline', contact_name: look.approver!.full_name, channel: 'email', decision_date: TODAY, note: 'No budget this year; unit to be replaced' });
  await signatory.post(`/jobs/${j6}/issue-document`, {});
  await coord.post(`/jobs/${j6}/custody`, { kind: 'returned_to_client', at: new Date(Date.now() - 3600_000).toISOString(), accessories: 'Power cord', condition: 'As received; NOT repaired', counterparty_name: look.receiver!.full_name });
  for (const set of (await coord.get(`/jobs/${j6}`)).receipts as any[]) {
    const up = await coord.upload('receipt', set.id, 'signed-receipt.pdf', 'signed_receipt');
    const sub = await coord.post(`/receipts/${set.id}/record-paper`, { file_id: up.id, authority_id: look.receiver!.id, signer_name: look.receiver!.full_name, signed_date: TODAY });
    await ops.post(`/receipts/${set.id}/evidence/${sub.evidence_id}/review`, { decision: 'accept', note: 'Full page, designated receiver' });
  }
  const form = await coord.post('/completion/forms', { job_ids: [j6] });
  const scan = await coord.upload('completion_form', form.id, 'signed-completion.pdf', 'signed_completion');
  const ev = await coord.post(`/completion/forms/${form.id}/evidence`, { file_id: scan.id, signer_authority_id: look.receiver!.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original filed at the provider office', received_via: 'office' });
  await ops.post(`/completion/forms/${form.id}/evidence/${ev.id}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true } });
  await ops.post(`/jobs/${j6}/close`);
  log.push(`${u6.serial_no}: ${q6.number} declined; assessment report issued, unit returned (not repaired), receipts and completion accepted, closed; open finding stays on the unit`);

  console.log(`Assessment demo added:\n${log.map((l) => `  ${l}`).join('\n')}`);
} finally {
  await db.close();
}
