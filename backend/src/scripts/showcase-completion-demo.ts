import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Service completion demo (docs/27) in the existing showcase. Additive and idempotent; every step goes through the
 * real API (audited); no e-mail is sent. Run after showcase:operations-demo.   npm run showcase:completion-demo -w backend
 *
 * Fictional units AM24Cxx at St. Clare General Hospital, calibration jobs:
 *  01  on site: form generated, waiting for tech1 to upload the signed copy; the DOCUMENT receipt set was signed and
 *      accepted separately (acknowledgment is not completion)
 *  02  on site: tech1 uploaded the signed copy → for the Service manager's review
 *  03  on site (tech2): the signed copy reached the office by e-mail; the coordinator uploaded it as backup → for review
 *  04  on site: tech1 uploaded, the Service manager returned it (page cut off) → tech1 uploads a corrected copy
 *  05  on site: tech1 uploaded, the Service manager accepted and closed the job (on-site completion)
 *  06  on site: accepted → ready to close
 *  07  workshop: picked up, calibrated, delivered, signed copy accepted, closed (workshop completion)
 *  08  workshop: return delivery NOT delivered; the unit is with the collector on the way back (not at the workshop)
 *  09  workshop: not delivered, confirmed back at the workshop, return re-arranged for tomorrow 14:00 (tech2), which
 *      overlaps another delivery: the schedule warns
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
const MARK = 'Service order SO-1202';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Completion demo already present: nothing added.');
    process.exit(0);
  }
  const app = createApp({ config: config as never, db, log: () => {}, now: () => new Date() });
  resetLoginLimits();
  let uploads = 0;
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
        // Each scan differs, so no two pieces of evidence share a hash.
        fd.set('file', new File([new Uint8Array(Buffer.concat([PDF, Buffer.from(`% ${name} ${++uploads}\n`)]))], name));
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
  const tech2 = await as('tech2');
  const log: string[] = [];

  const look = await db.tx(async (q) => {
    const [org] = await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`);
    const [rq] = await q.query<{ site_id: string | null }>(`select a.site_id from client_authorities a where a.client_org_id = $1 and a.kind = 'requester' and a.revoked_at is null and a.effective_from <= $2 and (a.effective_to is null or a.effective_to >= $2) order by a.site_id nulls last limit 1`, [org!.id, TODAY]);
    const [site] = await q.query<{ id: string; name: string }>(`select id, name from sites where client_org_id = $1 and ($2::uuid is null or id = $2) order by name limit 1`, [org!.id, rq?.site_id ?? null]);
    const auth = async (kind: string) =>
      (await q.query<{ id: string; user_id: string; full_name: string }>(
        `select a.id, a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4) order by a.site_id nulls last limit 1`,
        [org!.id, kind, TODAY, site!.id],
      ))[0];
    const user = async (email: string) => (await q.query<{ id: string }>('select id from users where email = $1', [email]))[0]!.id;
    const pump = (await q.query<{ id: string }>(`select id from models where category ilike '%infusion%' order by name limit 1`))[0]?.id;
    return { org: org!.id, site: site!.id, siteName: site!.name, pump, requester: await auth('requester'), approver: await auth('approver'), receiver: await auth('receiver'), tech1: await user('tech1@provider.test'), tech2: await user('tech2@provider.test') };
  });
  if (!look.pump || !look.requester || !look.approver || !look.receiver) throw new Error('Showcase model or client designations (requester, approver, receiver) not found');

  /* ---------------------------------------------------------------- units and one quoted request */
  const units: { id: string; serial: string }[] = [];
  for (let n = 1; n <= 9; n++) {
    const serial = `AM24C${String(n).padStart(2, '0')}`;
    units.push({ id: (await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: look.pump, serial_no: serial, asset_tag: '' })).id, serial });
  }
  const where = (i: number) => (i >= 6 ? 'provider_workshop' : 'on_site');
  const r = await coord.post('/requests', {
    client_org_id: look.org, site_id: look.site, channel: 'email', channel_evidence: 'E-mail from the biomedical engineering office',
    requester_name: look.requester.full_name, requested_by_user_id: look.requester.user_id,
    description: `${MARK}: calibrations on site and at the workshop, through signed completion`,
    lines: units.map((u, i) => ({ equipment_id: u.id, service_type: 'calibration', service_location: where(i), problem: 'Annual flow calibration' })),
  });
  await coord.post(`/requests/${r.id}/scope`);
  const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
  const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
  await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion; pickup and return included', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 150000 })) });
  try {
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  } catch (e) {
    if (!/pricing approval/i.test((e as Error).message)) throw e;
    await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
    await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
    await coord.post(`/quotations/revisions/${rev.id}/issue`);
  }
  const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
  const po = await coord.upload('quotation_revision', rev.id, 'PO-CMP-01.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'PO-CMP-01', evidence_file_id: po.id, confirm_total_cents: total });
  const J: string[] = [];
  for (const u of units) J.push((await db.tx((q) => q.query<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [r.id, u.id])))[0]!.id);
  const techOf = (i: number) => (i === 2 ? { id: look.tech2, api: tech2 } : { id: look.tech1, api: tech1 });
  for (const [i, id] of J.entries()) {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Chosen by the office for this unit' });
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: techOf(i).id });
  }

  /* ---------------------------------------------------------------- workshop units come in first */
  const pickupAndReceive = async (i: number) => {
    const p = await coord.post('/movements', { direction: 'pickup', equipment_id: units[i]!.id, job_ids: [J[i]], collector_user_id: look.tech2, planned_date: TODAY, location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver!.full_name, instructions: 'Padded case' });
    await tech2.post(`/movements/${p.id}/collect`, { at: minutesAgo(300), client_person: look.receiver!.full_name, serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, pole clamp' });
    await coord.post(`/movements/${p.id}/receive`, { at: minutesAgo(280), location: 'Workshop intake bench', serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, pole clamp' });
  };
  for (const i of [6, 7, 8]) await pickupAndReceive(i);

  /* ---------------------------------------------------------------- calibrate, review, issue */
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const ida = sel.find((i) => i.usable && i.tag === 'IDA-02') ?? sel.find((i) => i.usable && /IDA/.test(i.tag));
  if (!ida) throw new Error('No usable infusion analyzer in the showcase');
  for (const [i, id] of J.entries()) {
    const t = techOf(i).api;
    await t.post(`/jobs/${id}/start`);
    const keys = ((await t.get(`/jobs/${id}`)).checklist ?? []).map((c: any) => c.key);
    await t.post(`/jobs/${id}/submit`, {
      service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the limit stated in the approved method',
      findings: 'Unit in good condition.', work_performed: 'Flow calibration at two settings; no adjustment needed.',
      checklist_answers: (keys.length ? keys : ['visual', 'alarm']).map((key: string) => ({ key, value: 'pass' })),
      readings: ['25', '500'].map((nominal) => ({ kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal, as_found: nominal === '25' ? '24.9' : '498.2', as_left: nominal === '25' ? '24.9' : '498.2', limit_text: '± 5 %', result: 'pass', instrument_id: ida.instrument_id })),
      references: [{ instrument_id: ida.instrument_id, certificate_id: ida.certificate_id, replacement_reason: '' }],
    });
    await reviewer.post(`/jobs/${id}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
    await signatory.post(`/jobs/${id}/issue-document`, {});
  }

  /* ---------------------------------------------------------------- workshop returns (logistics, separate from completion) */
  const delivery = async (i: number) => {
    const d = await coord.post('/movements', { direction: 'delivery', equipment_id: units[i]!.id, collector_user_id: look.tech2, planned_date: TODAY, planned_time: '15:00', location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver!.full_name, instructions: 'Hand over with the certificate' });
    await coord.post(`/movements/${d.id}/dispatch`, { at: minutesAgo(60), condition: 'Calibrated; housing intact', accessories: 'Power cord, pole clamp' });
    return d;
  };
  const d7 = await delivery(6);
  await tech2.post(`/movements/${d7.id}/deliver`, { at: minutesAgo(30), client_person: look.receiver!.full_name, condition: 'As dispatched' });
  const d8 = await delivery(7);
  await tech2.post(`/movements/${d8.id}/not-delivered`, { at: minutesAgo(25), reason: 'Biomed office closed for a fire drill; nobody authorized to receive' });
  log.push(`${units[7]!.serial}: return ${d8.number} NOT delivered — the unit is with tech2 on the way back, not at the workshop until receiving confirms it`);
  const d9 = await delivery(8);
  await tech2.post(`/movements/${d9.id}/not-delivered`, { at: minutesAgo(40), reason: 'Ward asked to deliver tomorrow afternoon instead' });
  await coord.post(`/movements/${d9.id}/back-at-workshop`, { at: minutesAgo(10), condition: 'As dispatched', accessories: 'Power cord, pole clamp', notes: 'Shelf B' });
  const re9 = await coord.post(`/movements/${d9.id}/schedule`, { collector_user_id: look.tech2, planned_date: ahead(1), planned_time: '14:00', location: `${look.siteName}, Ward 3`, contact_name: look.receiver!.full_name, contact_phone: '', instructions: 'Second attempt; call before leaving', reason: '' });
  log.push(`${units[8]!.serial}: return ${d9.number} not delivered, confirmed back at the workshop by the coordinator, re-arranged for tomorrow 14:00 (tech2)${re9?.warnings?.length ? ` — schedule warning: ${re9.warnings[0]}` : ''}`);

  /* ---------------------------------------------------------------- completion */
  const form = async (i: number) => (await coord.post('/completion/forms', { job_ids: [J[i]] })).id as string;
  const signer = { signer_authority_id: look.receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY };
  const upload = async (who: typeof tech1, f: string, name: string, extra: Record<string, unknown> = {}) => {
    const scan = await who.upload('completion_form', f, name, 'signed_completion');
    return (await who.post(`/completion/forms/${f}/evidence`, { file_id: scan.id, ...signer, original_custody: 'Original filed in the job folder, office cabinet B', ...extra })).id as string;
  };
  const accept = (f: string, ev: string) => ops.post(`/completion/forms/${f}/evidence/${ev}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true } });

  // 01: the documents receipt set is acknowledged on its own; completion still waits for the signed form.
  await form(0);
  for (const set of ((await coord.get(`/jobs/${J[0]}`)).receipts as any[]).filter((x) => x.set_kind === 'documents')) {
    const up = await coord.upload('receipt', set.id, 'signed-document-receipt.pdf', 'signed_receipt');
    const sub = await coord.post(`/receipts/${set.id}/record-paper`, { file_id: up.id, authority_id: look.receiver.id, signer_name: look.receiver.full_name, signed_date: TODAY });
    await ops.post(`/receipts/${set.id}/evidence/${sub.evidence_id}/review`, { decision: 'accept', note: 'Full page, designated receiver' });
  }
  log.push(`${units[0]!.serial}: document receipt set signed and accepted on its own; completion form waiting for tech1 to upload the signed copy`);
  // 02: technician upload, waiting for review.
  await upload(tech1, await form(1), 'signed-completion-02.pdf');
  log.push(`${units[1]!.serial}: tech1 uploaded the signed copy — for the Service manager's review`);
  // 03: the copy reached the office by e-mail; the coordinator uploads as backup and says so.
  await upload(coord, await form(2), 'signed-completion-03-email.pdf', { received_via: 'email', note: 'Scanned copy e-mailed by the biomed office' });
  log.push(`${units[2]!.serial}: assigned to tech2; the signed copy came by e-mail, so the coordinator uploaded it (backup) — for review`);
  // 04: returned for correction.
  const f4 = await form(3);
  const e4 = await upload(tech1, f4, 'signed-completion-04-cut.pdf');
  await ops.post(`/completion/forms/${f4}/evidence/${e4}/review`, { decision: 'return', note: 'The bottom of the page with the date is cut off: scan the whole page again' });
  log.push(`${units[3]!.serial}: tech1's scan returned by the Service manager (page cut off) — tech1 uploads a corrected copy`);
  // 05: accepted and closed (on site).
  const f5 = await form(4);
  await accept(f5, await upload(tech1, f5, 'signed-completion-05.pdf'));
  await ops.post(`/jobs/${J[4]}/close`);
  log.push(`${units[4]!.serial}: on-site completion — tech1 uploaded, the Service manager accepted and closed`);
  // 06: accepted, ready to close.
  const f6 = await form(5);
  await accept(f6, await upload(tech1, f6, 'signed-completion-06.pdf'));
  log.push(`${units[5]!.serial}: signed copy accepted — ready for the Service manager to close`);
  // 07: workshop completion — delivered, signed, accepted, closed.
  const f7 = await form(6);
  await accept(f7, await upload(tech1, f7, 'signed-completion-07.pdf'));
  await ops.post(`/jobs/${J[6]}/close`);
  log.push(`${units[6]!.serial}: workshop completion — picked up, calibrated, delivered (${d7.number}), signed copy accepted, closed`);

  const stages = await Promise.all(J.map(async (id, i) => `${units[i]!.serial} ${(await coord.get(`/jobs/${id}`)).completion_state?.stage}`));
  console.log(['Completion demo added:', ...log.map((l) => `  - ${l}`), `  Stages: ${stages.join(', ')}`].join('\n'));
} finally {
  await db.close();
}
