import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * Document delivery demo (docs/30) in the showcase. Additive and idempotent; every step through the real API (audited).
 *   npm run showcase:delivery-demo -w backend      (after showcase:service-sheet-demo)
 * One request, three on-site jobs whose certificates reach the client without the company e-mail:
 *  - printed copy handed over (recorded) → closed;  - courier dispatched with a waybill → ready to close;
 *  - Rev 0 handed over, then amended → Rev 1 waits in the coordinator's "Reports to send / hand over".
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
const MARK = 'Service order SO-1211';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Document delivery demo already present: nothing added.');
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
      (await q.query<{ id: string; user_id: string; full_name: string; email: string }>(
        `select a.id, a.user_id, u.full_name, u.email from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4) order by a.site_id nulls last limit 1`,
        [org!.id, kind, TODAY, site!.id],
      ))[0];
    const user = async (email: string) => (await q.query<{ id: string }>('select id from users where email = $1', [email]))[0]!.id;
    const pump = (await q.query<{ id: string }>(`select id from models where category ilike '%infusion%' order by name limit 1`))[0]?.id;
    return { org: org!.id, site: site!.id, siteName: site!.name, pump, requester: await auth('requester'), approver: await auth('approver'), receiver: await auth('receiver'), tech1: await user('tech1@provider.test'), tech2: await user('tech2@provider.test') };
  });
  if (!look.pump || !look.requester || !look.approver || !look.receiver) throw new Error('Showcase model or client designations (requester, approver, receiver) not found');

  /* ---------------------------------------------------------------- three on-site jobs of one request */
  const units: { id: string; serial: string }[] = [];
  for (let n = 1; n <= 3; n++) {
    const serial = `AM26D${String(n).padStart(2, '0')}`;
    units.push({ id: (await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: look.pump, serial_no: serial, asset_tag: '' })).id, serial });
  }
  const r = await coord.post('/requests', {
    client_org_id: look.org, site_id: look.site, channel: 'phone', channel_evidence: 'Call from the biomedical engineering office',
    requester_name: look.requester.full_name, requested_by_user_id: look.requester.user_id,
    description: `${MARK}: calibration of three infusion pumps (reports delivered by hand, courier and after an amendment)`,
    lines: units.map((u) => ({ equipment_id: u.id, service_type: 'calibration', service_location: 'on_site', problem: 'Annual flow calibration' })),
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
  const po = await coord.upload('quotation_revision', rev.id, 'PO-DL-01.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'phone', decision_date: TODAY, po_number: 'PO-DL-01', evidence_file_id: po.id, confirm_total_cents: total });
  const J: string[] = [];
  for (const u of units) J.push((await db.tx((q) => q.query<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [r.id, u.id])))[0]!.id);
  for (const id of J) {
    const d = await coord.get(`/jobs/${id}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${id}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Chosen by the office for this unit' });
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: look.tech1 });
  }
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const ida = sel.find((x) => x.usable && x.tag === 'IDA-02') ?? sel.find((x) => x.usable && /IDA/.test(x.tag));
  if (!ida) throw new Error('No usable infusion analyzer in the showcase');
  const CHECKS = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
  // Each job: sheet signed and uploaded, submitted, sheet accepted, approved, certificate released.
  for (const [i, id] of J.entries()) {
    const f = (await coord.post('/completion/service-sheets', { job_ids: [id] })).id;
    await tech1.post(`/jobs/${id}/start`);
    const scan = await tech1.upload('completion_form', f, `signed-sheet-${units[i]!.serial}.pdf`, 'signed_completion');
    const ev = await tech1.post(`/completion/forms/${f}/evidence`, { file_id: scan.id, signer_authority_id: look.receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY });
    await tech1.post(`/jobs/${id}/submit`, {
      service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the limit stated in the approved method',
      findings: 'Unit in good condition.', work_performed: 'Flow calibration at two settings; no adjustment needed.', checklist_answers: [],
      readings: ['25', '500'].map((nominal) => ({ kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal, as_found: nominal === '25' ? '24.9' : '498.2', as_left: nominal === '25' ? '24.9' : '498.2', limit_text: '± 5 %', result: 'pass', instrument_id: ida.instrument_id })),
      references: [{ instrument_id: ida.instrument_id, certificate_id: ida.certificate_id, replacement_reason: '' }],
    });
    await ops.post(`/completion/forms/${f}/evidence/${ev.id}/review`, { decision: 'accept', checks: CHECKS });
    await reviewer.post(`/jobs/${id}/review`, { decision: 'approve', instrument_confirmation: 'Checked against the instrument calibration certificate: type and range suitable for these readings.' });
    await signatory.post(`/jobs/${id}/issue-document`, {});
  }
  const doc = async (id: string) => (await coord.get(`/jobs/${id}`)).documents.find((x: any) => x.status === 'issued');
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

  // 1. Printed copy handed over to the biomed head at the end of the visit → closed by the Service manager.
  {
    const d = await doc(J[0]!);
    await coord.post('/deliveries', { document_id: d.id, channel: 'hand_delivered', recipient_name: look.receiver.full_name, recipient_contact_id: look.receiver.user_id, recipient_detail: 'Biomedical engineering office', delivered_at: at(0), note: 'Printed copy handed over with the signed service sheet copy' });
    await ops.post(`/jobs/${J[0]}/close`);
    log.push(`${units[0]!.serial}: ${d.number} handed over as a printed copy (recorded by the coordinator) → closed; no client reply needed`);
  }
  // 2. Sent by courier: dispatched with a waybill; receipt not confirmed (not required) → ready for the manager to close.
  {
    const d = await doc(J[1]!);
    await coord.post('/deliveries', { document_id: d.id, channel: 'courier', recipient_name: look.requester.full_name, recipient_detail: 'ICU nurse station, Main Campus', delivered_at: at(0), reference: 'Courier waybill 7781-2290' });
    log.push(`${units[1]!.serial}: ${d.number} dispatched by courier (waybill 7781-2290) — dispatched, not confirmed received → ready to close`);
  }
  // 3. Rev 0 handed over, then amended: Rev 1 needs its own delivery (it is in the coordinator's queue).
  {
    const d0 = await doc(J[2]!);
    await coord.post('/deliveries', { document_id: d0.id, channel: 'hand_delivered', recipient_name: look.receiver.full_name, recipient_contact_id: look.receiver.user_id, delivered_at: at(0) });
    await signatory.post(`/jobs/${J[2]}/issue-document`, { amendment_reason: 'Corrected the asset tag printed on the certificate' });
    const d1 = await doc(J[2]!);
    log.push(`${units[2]!.serial}: ${d0.number} Rev 0 handed over, then amended → Rev ${d1.revision} waits in "Reports to send / hand over" (Rev 0's delivery does not count)`);
  }
  const queue = (await coord.get('/deliveries/queue')).items as any[];
  console.log(['Document delivery demo added:', ...log.map((l) => `  - ${l}`), `  Reports to send / hand over now: ${queue.length} (${queue.map((x) => `${x.number} Rev ${x.revision} · ${x.delivery.state}`).join(', ')})`].join('\n'));
} finally {
  await db.close();
}
