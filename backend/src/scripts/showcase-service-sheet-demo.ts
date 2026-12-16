import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * Default standalone on-site journey (docs/28) in the showcase. Additive and idempotent; every step goes through the
 * real API (audited). Outgoing mail goes to the local test mailbox only (nothing leaves this computer).
 *   npm run showcase:service-sheet-demo -w backend      (run after the earlier showcase scripts)
 *
 * First the company switches to the Service Sheet process (jobs already on a completion form keep it). Then one request
 * whose jobs each close on their own:
 *  - complete on-site journey → closed;  - submission blocked without the signed sheet (draft saved);
 *  - coordinator backup upload;  - technical correction after signing;  - signed scan returned;
 *  - report sending failed;  - report queued in the outbox;  - signature exception approved;
 *  - workshop unit returned with the signed hand-over → closed.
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
const MARK = 'Service order SO-1208';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('Service sheet demo already present: nothing added.');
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

  /* ---------------------------------------------------------------- the company moves to the Service Sheet process */
  const admin = await as('admin');
  await admin.put('/admin/settings', { work_acknowledgment_evidence: 'service_sheet' });
  log.push('Company setting: the signed Service Sheet is the work acknowledgment from now on (jobs already on a completion form keep it)');

  /* ---------------------------------------------------------------- units and one quoted request (several jobs, each closes on its own) */
  const PLAN = [
    { key: 'closed', where: 'on_site' },
    { key: 'blocked', where: 'on_site' },
    { key: 'backup', where: 'on_site' },
    { key: 'correction', where: 'on_site' },
    { key: 'returned', where: 'on_site' },
    { key: 'failed', where: 'on_site' },
    { key: 'queued', where: 'on_site' },
    { key: 'exception', where: 'on_site' },
    { key: 'workshop', where: 'provider_workshop' },
  ] as const;
  const units: { id: string; serial: string }[] = [];
  for (let n = 1; n <= PLAN.length; n++) {
    const serial = `AM25S${String(n).padStart(2, '0')}`;
    units.push({ id: (await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: look.pump, serial_no: serial, asset_tag: '' })).id, serial });
  }
  const r = await coord.post('/requests', {
    client_org_id: look.org, site_id: look.site, channel: 'email', channel_evidence: 'E-mail from the biomedical engineering office',
    requester_name: look.requester.full_name, requested_by_user_id: look.requester.user_id,
    description: `${MARK}: annual calibration of infusion pumps (on site, one unit at the workshop)`,
    lines: units.map((u, i) => ({ equipment_id: u.id, service_type: 'calibration', service_location: PLAN[i]!.where, problem: 'Annual flow calibration' })),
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
  const po = await coord.upload('quotation_revision', rev.id, 'PO-SS-01.pdf', 'purchase_order');
  await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver.id, channel: 'email', decision_date: TODAY, po_number: 'PO-SS-01', evidence_file_id: po.id, confirm_total_cents: total });
  const J: Record<string, string> = {};
  const S: Record<string, string> = {};
  for (const [i, u] of units.entries()) {
    J[PLAN[i]!.key] = (await db.tx((q) => q.query<{ id: string }>('select id from service_jobs where request_id = $1 and equipment_id = $2', [r.id, u.id])))[0]!.id;
    S[PLAN[i]!.key] = u.serial;
  }
  const techOf = (k: string) => (k === 'backup' ? { id: look.tech2, api: tech2 } : { id: look.tech1, api: tech1 });
  for (const k of Object.keys(J)) {
    const d = await coord.get(`/jobs/${J[k]}`);
    if (!d.job.procedure_id && d.procedure_best?.length) await coord.post(`/jobs/${J[k]}/procedure`, { procedure_id: d.procedure_best[0], reason: 'Chosen by the office for this unit' });
    await coord.post(`/jobs/${J[k]}/assign`, { assignee_user_id: techOf(k).id });
  }

  /* ---------------------------------------------------------------- helpers */
  const signer = { signer_authority_id: look.receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY };
  const sheet = async (who: typeof tech1, k: string) => (await who.post('/completion/service-sheets', { job_ids: [J[k]] })).id as string;
  const upload = async (who: typeof tech1, f: string, name: string, extra: Record<string, unknown> = {}) => {
    const scan = await who.upload('completion_form', f, name, 'signed_completion');
    return (await who.post(`/completion/forms/${f}/evidence`, { file_id: scan.id, ...signer, original_custody: 'Original filed in the job folder, office cabinet B', ...extra })).id as string;
  };
  const CHECKS = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
  const accept = (f: string, ev: string) => ops.post(`/completion/forms/${f}/evidence/${ev}/review`, { decision: 'accept', checks: CHECKS });
  const sel = (await tech1.get(`/instruments/selectable?service_date=${TODAY}`)).items as any[];
  const ida = sel.find((x) => x.usable && x.tag === 'IDA-02') ?? sel.find((x) => x.usable && /IDA/.test(x.tag));
  if (!ida) throw new Error('No usable infusion analyzer in the showcase');
  const result = (findings = 'Unit in good condition.') => ({
    service_date: TODAY, outcome: 'pass', decision_rule: 'Simple acceptance: reading within the limit stated in the approved method',
    findings, work_performed: 'Flow calibration at two settings; no adjustment needed.',
    checklist_answers: [],
    readings: ['25', '500'].map((nominal) => ({ kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal, as_found: nominal === '25' ? '24.9' : '498.2', as_left: nominal === '25' ? '24.9' : '498.2', limit_text: '± 5 %', result: 'pass', instrument_id: ida.instrument_id })),
    references: [{ instrument_id: ida.instrument_id, certificate_id: ida.certificate_id, replacement_reason: '' }],
  });
  const CONFIRM = 'Checked against the instrument calibration certificate: type and range suitable for these readings.';
  const approve = (k: string) => reviewer.post(`/jobs/${J[k]}/review`, { decision: 'approve', instrument_confirmation: CONFIRM });
  const issue = (k: string) => signatory.post(`/jobs/${J[k]}/issue-document`, {});
  const send = async (k: string) => {
    const d = await coord.get(`/jobs/${J[k]}`);
    const draft = await coord.post('/correspondence', { request_id: r.id, to: [look.requester!.email], subject: `Calibration certificate for ${S[k]}`, body: 'Please find the certificate attached.', document_ids: d.documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id) });
    await coord.post(`/correspondence/${draft.id}/send`);
  };
  const outbox = (at = new Date(Date.now() + 1000)) => processOutbox(db, config as never, at, async () => { throw new Error('no network in the showcase'); });
  // Every on-site submission below is AFTER the signed sheet upload (or an approved exception): the server refuses otherwise.
  const visitAndSubmit = async (k: string, who = techOf(k).api, opts: { uploader?: typeof tech1; extra?: Record<string, unknown>; findings?: string } = {}) => {
    const f = await sheet(coord, k);
    await who.post(`/jobs/${J[k]}/start`);
    const ev = await upload(opts.uploader ?? who, f, `signed-sheet-${S[k]}.pdf`, opts.extra ?? {});
    await who.post(`/jobs/${J[k]}/submit`, result(opts.findings));
    return { f, ev };
  };

  /* ---------------------------------------------------------------- 1. the complete normal on-site journey → closed */
  {
    const { f, ev } = await visitAndSubmit('closed');
    await accept(f, ev);
    await approve('closed');
    await issue('closed');
    await send('closed');
    await outbox();
    await ops.post(`/jobs/${J.closed}/close`);
    log.push(`${S.closed}: sheet signed and uploaded by tech1 → submitted → sheet accepted, review approved → certificate released → sent → Service manager's completion check → closed`);
  }
  /* ---------------------------------------------------------------- 2. submission blocked without the signed sheet; the draft is saved */
  {
    await sheet(coord, 'blocked');
    await tech1.post(`/jobs/${J.blocked}/start`);
    await tech1.put(`/jobs/${J.blocked}/draft`, { findings: 'Readings taken; waiting for the biomed head to sign the sheet', work_performed: 'Flow calibration at two settings' });
    let refused = '';
    try {
      await tech1.post(`/jobs/${J.blocked}/submit`, result());
    } catch (e) {
      refused = (e as Error).message.match(/"message":"([^"]+)"/)?.[1] ?? 'refused';
    }
    if (!refused) throw new Error('The submission should have been refused without the signed sheet');
    log.push(`${S.blocked}: draft saved; submit refused by the server — "${refused.slice(0, 90)}…"`);
  }
  /* ---------------------------------------------------------------- 3. coordinator backup upload (copy came by e-mail) */
  {
    await visitAndSubmit('backup', tech2, { uploader: coord, extra: { received_via: 'email', note: 'Scanned copy e-mailed by the biomed office' } });
    log.push(`${S.backup}: assigned to tech2; the signed copy came by e-mail, the coordinator uploaded it (backup) → tech2 submitted → sheet and results each wait for their own review`);
  }
  /* ---------------------------------------------------------------- 4. technical correction after the client signed */
  {
    const { f, ev } = await visitAndSubmit('correction');
    await accept(f, ev);
    await reviewer.post(`/jobs/${J.correction}/review`, { decision: 'return', reason: 'The 500 mL/h point was recorded with the wrong analyzer channel; re-enter it' });
    await tech1.post(`/jobs/${J.correction}/submit`, result('Unit in good condition; 500 mL/h point re-entered from the analyzer channel 2 printout.'));
    log.push(`${S.correction}: sheet accepted; result returned and corrected (v2) after the client signed → the Service manager decides whether that changes the acknowledged work`);
  }
  /* ---------------------------------------------------------------- 5. signed evidence returned for correction */
  {
    const { f, ev } = await visitAndSubmit('returned');
    await ops.post(`/completion/forms/${f}/evidence/${ev}/review`, { decision: 'return', note: 'Printed name of the signer is missing under the signature: upload the complete copy' });
    await approve('returned');
    log.push(`${S.returned}: results approved, but the Service manager returned the signed scan (printed name missing) → the technician uploads a corrected copy`);
  }
  /* ---------------------------------------------------------------- 6–7. release and dispatch: failed, queued */
  for (const k of ['failed', 'queued']) {
    const { f, ev } = await visitAndSubmit(k);
    await accept(f, ev);
    await approve(k);
    await issue(k);
  }
  {
    // The company outbox fails for good on this message (the test mailbox simulates a transport failure).
    const ec = (await admin.get('/email/config')).config;
    await admin.put('/email/config', { ...ec, test_fail_next: 6, current_password: password });
    await send('failed');
    for (let i = 0; i < 6; i++) await outbox(new Date(Date.now() + (i + 1) * 3 * 86400_000));
    await admin.put('/email/config', { ...(await admin.get('/email/config')).config, test_fail_next: 1, current_password: password });
    await send('queued');
    await outbox(); // first attempt fails: it stays queued for a retry (the outbox sends it on its next run)
    log.push(`${S.failed}: certificate released; sending FAILED — shown as failed, never as sent; the coordinator resends`);
    log.push(`${S.queued}: certificate released; message in the outbox (queued for a retry) — not sent yet`);
  }
  /* ---------------------------------------------------------------- 8. signature exception (signer unavailable) */
  {
    await sheet(coord, 'exception');
    await tech1.post(`/jobs/${J.exception}/start`);
    const x = await tech1.post(`/completion/jobs/${J.exception}/signature-exception`, { reason_kind: 'signer_unavailable', reason: 'Biomedical office closed for an emergency drill; no designated receiver on duty during the visit', contact_name: 'Ward 3 charge nurse' });
    await ops.post(`/completion/signature-exceptions/${x.id}/decide`, { decision: 'approve', note: 'Second visit not possible this week; the coordinator obtains the signature by e-mail' });
    await tech1.post(`/jobs/${J.exception}/submit`, result());
    log.push(`${S.exception}: no signer available → exception asked by tech1, approved by the Service manager → submitted (not a client signature; still needed later or an exception closure)`);
  }
  /* ---------------------------------------------------------------- 9. workshop unit: no sheet gate; the hand-over acknowledges the return */
  {
    const k = 'workshop';
    const p = await coord.post('/movements', { direction: 'pickup', equipment_id: units[8]!.id, job_ids: [J[k]], collector_user_id: look.tech2, planned_date: TODAY, location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver!.full_name, instructions: 'Padded case' });
    await tech2.post(`/movements/${p.id}/collect`, { at: minutesAgo(300), client_person: look.receiver!.full_name, serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, pole clamp' });
    await coord.post(`/movements/${p.id}/receive`, { at: minutesAgo(280), location: 'Workshop intake bench', serial_matches: true, condition: 'Housing intact', accessories: 'Power cord, pole clamp' });
    await tech1.post(`/jobs/${J[k]}/start`);
    await tech1.post(`/jobs/${J[k]}/submit`, result());
    await approve(k);
    await issue(k);
    await send(k);
    await outbox();
    const d = await coord.post('/movements', { direction: 'delivery', equipment_id: units[8]!.id, collector_user_id: look.tech2, planned_date: TODAY, planned_time: '15:00', location: `${look.siteName}, Biomedical engineering office`, contact_name: look.receiver!.full_name, instructions: 'Hand over to the biomed office' });
    await coord.post(`/movements/${d.id}/dispatch`, { at: minutesAgo(60), condition: 'Calibrated; housing intact', accessories: 'Power cord, pole clamp' });
    const handover = await tech2.upload('unit_movement', d.id, 'signed-hand-over.pdf', 'handover');
    await tech2.post(`/movements/${d.id}/deliver`, { at: minutesAgo(30), client_person: look.receiver!.full_name, condition: 'As dispatched', evidence_file_id: handover.id });
    await ops.post(`/jobs/${J[k]}/close`);
    log.push(`${S.workshop}: workshop — picked up, received, calibrated (no sheet needed), released, sent, returned with the client's signed hand-over (${d.number}) → closed`);
  }

  const rows = await Promise.all(Object.keys(J).map(async (k) => {
    const d = await coord.get(`/jobs/${J[k]}`);
    const now = (d.progress as any[]).filter((s) => s.state === 'current' || s.state === 'blocked').map((s) => `${s.label}: ${s.note}`).join(' | ');
    return `${S[k]} ${d.job.number}: ${d.completion_state?.lifecycle?.label} — ${now || 'done'}`;
  }));
  const req = await coord.get(`/requests/${r.id}`);
  console.log(['Service sheet journey added:', ...log.map((l) => `  - ${l}`), '  Now:', ...rows.map((x) => `    ${x}`), `  Request ${req.request?.number ?? req.number}: ${req.request?.status ?? req.status} (completed only when every job is resolved)`].join('\n'));
} finally {
  await db.close();
}
