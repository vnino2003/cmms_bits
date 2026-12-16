import { appendFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app';
import { resetLoginLimits } from '../src/auth/routes';
import { loadConfig } from '../src/config';
import { migrate } from '../src/db/migrate';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPgliteDb } from '../src/db/pglite';
import { createPostgresDb } from '../src/db/postgres';
import type { Db } from '../src/db/types';
import { DEMO_USERS, seedFixtures, type Fixture } from '../src/scripts/fixtures';

export const PASSWORD = 'Fictional-Test-Pass-1';

export interface World {
  app: ReturnType<typeof createApp>;
  db: Db;
  fx: Fixture;
  clock: { now: Date };
  config: ReturnType<typeof loadConfig>;
  as: (who: keyof typeof DEMO_USERS) => Promise<Client>;
  /** Forget cached sessions (e.g. after moving the clock past the idle timeout). */
  signOutAll: () => void;
}

export interface Client {
  get: (path: string) => Promise<{ status: number; body: any; raw: Response }>;
  post: (path: string, data?: unknown) => Promise<{ status: number; body: any }>;
  put: (path: string, data?: unknown) => Promise<{ status: number; body: any }>;
  patch: (path: string, data?: unknown) => Promise<{ status: number; body: any }>;
  upload: (ownerKind: string, ownerId: string, bytes: Buffer, name?: string, kind?: string) => Promise<{ status: number; body: any }>;
}

export const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

/**
 * Test database. Default: in-memory PGlite. With BSP_TEST_DATABASE_URL (a throw-away PostgreSQL
 * server you control), each world gets its own fresh database on that server (scenario 41).
 */
async function testDb(): Promise<Db> {
  const admin = process.env.BSP_TEST_DATABASE_URL?.trim();
  if (!admin) return createPgliteDb(null);
  const name = 'bsp_t_' + randomBytes(6).toString('hex');
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`create database ${name}`);
  await c.end();
  const url = new URL(admin);
  url.pathname = '/' + name;
  return createPostgresDb(url.toString());
}

/**
 * completionFormPolicy: suites first written for the earlier completion-form process. docs/34 retired that form; the
 * option now only turns on the company rule that requires the client's receipt of issued documents for closure.
 */
/**
 * signedSheetBeforeSubmit (default true): docs/28 §2a gates the technician's submit on a standalone on-site job until
 * the client-signed Service Sheet is uploaded. Suites about other rules get that sheet prepared and uploaded through
 * the real API (office backup upload) right before such a submit — only when the gate would refuse it. Suites that
 * test the gate itself pass false.
 */
/**
 * confirmedVisitBeforeStart (default true): docs/35 needs a technician and a CONFIRMED visit before an on-site Service
 * Sheet, and a confirmed visit (on or after its date, or an allowed early start) before on-site work starts. Suites about
 * other rules get that through the real API (a visit for today) or, for a visit they planned themselves, a recorded
 * provider confirmation and early start — only when the rule would refuse it. The planning suite passes false.
 */
export async function makeWorld(opts: { completionFormPolicy?: boolean; signedSheetBeforeSubmit?: boolean; confirmedVisitBeforeStart?: boolean } = {}): Promise<World> {
  const db = await testDb();
  await migrate(db);
  const fx = await db.tx((q) => seedFixtures(q, PASSWORD));
  if (opts.completionFormPolicy) await db.tx((q) => q.query(`insert into settings (key, value) values ('document_receipt_required_for_closure', 'true') on conflict (key) do update set value = excluded.value`));
  const config = { ...loadConfig(['node', 'x'], { BSP_PROFILE: 'test' }), uploadDir: mkdtempSync(join(tmpdir(), 'bsp-test-')), localDbFile: null };
  const clock = { now: new Date('2026-12-07T02:00:00Z') }; // 10:00 Manila
  const app = createApp({ config, db, log: process.env.BSP_TEST_LOG ? (...a: unknown[]) => appendFileSync(process.env.BSP_TEST_LOG!, JSON.stringify(a).slice(0, 3000) + '\n') : () => {}, now: () => clock.now });
  resetLoginLimits();
  const cookies = new Map<string, string>();
  const as = async (who: keyof typeof DEMO_USERS): Promise<Client> => {
    if (!cookies.has(who)) {
      const res = await app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: DEMO_USERS[who], password: PASSWORD }) });
      if (res.status !== 200) throw new Error(`login ${who} failed ${res.status} ${await res.text()}`);
      cookies.set(who, res.headers.get('set-cookie')!.split(';')[0]!);
    }
    const cookie = cookies.get(who)!;
    const call = async (method: string, path: string, data?: unknown) => {
      const res = await app.request(`/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: data === undefined ? undefined : JSON.stringify(data) });
      const text = await res.text();
      let body: any = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* binary */
      }
      return { status: res.status, body, raw: res };
    };
    return {
      get: async (p) => {
        const cand = /^\/completion\/service-sheets\/candidates\/([^/?]+)/.exec(p);
        if (opts.confirmedVisitBeforeStart !== false && cand) await ensureConfirmedVisits([cand[1]!], true);
        const res = await app.request(`/api/v1${p}`, { headers: { cookie } });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
        return { status: res.status, body, raw: res };
      },
      post: async (p, d) => {
        if (opts.signedSheetBeforeSubmit !== false && /^\/jobs\/[^/]+\/submit$/.test(p)) await ensureSignedSheet(p.split('/')[2]!);
        if (opts.confirmedVisitBeforeStart !== false && /^\/jobs\/[^/]+\/start$/.test(p)) await ensureConfirmedVisit(p.split('/')[2]!, true);
        if (opts.confirmedVisitBeforeStart !== false && p === '/completion/service-sheets') await ensureConfirmedVisits((d as any)?.job_ids ?? []);
        return call('POST', p, d ?? {});
      },
      put: (p, d) => call('PUT', p, d ?? {}),
      patch: (p, d) => call('PATCH', p, d ?? {}),
      upload: async (ownerKind, ownerId, bytes, name = 'evidence.pdf', kind = 'evidence') => {
        const fd = new FormData();
        fd.set('file', new File([new Uint8Array(bytes)], name));
        fd.set('owner_kind', ownerKind);
        fd.set('owner_id', ownerId);
        fd.set('kind', kind);
        const res = await app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
        return { status: res.status, body: await res.json() };
      },
    };
  };
  /** docs/35 (see confirmedVisitBeforeStart): an on-site job with a technician gets a confirmed visit it can start on. */
  const ensureConfirmedVisit = async (jobId: string, forStart: boolean) => {
    const [j] = await db.tx((q) => q.query<{ id: string; client_org_id: string; site_id: string; service_location: string; assignee_user_id: string | null; visit_id: string | null; status: string; vstatus: string | null }>(
      'select j.id, j.client_org_id, j.site_id, j.service_location, j.assignee_user_id, j.visit_id, j.status, v.status as vstatus from service_jobs j left join visits v on v.id = j.visit_id where j.id = $1', [jobId]));
    if (!j || j.service_location !== 'on_site' || !j.assignee_user_id) return;
    const today = new Date(clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    let visitId = j.visit_id && j.vstatus !== 'cancelled' ? j.visit_id : null;
    if (!visitId && ['ready_to_schedule'].includes(j.status)) {
      const r = await (await as('coord')).post('/visits', { client_org_id: j.client_org_id, site_id: j.site_id, planned_date: today, job_ids: [jobId] });
      if (r.status !== 201) throw new Error('auto visit ' + JSON.stringify(r.body));
      visitId = r.body.id;
    }
    if (!visitId) return;
    await db.tx((q) => q.query(
      `update visits set confirmed_at = coalesce(confirmed_at, now()), confirmation_basis = coalesce(confirmation_basis, 'provider_schedule'),
              early_start_allowed_at = case when $2 and planned_date > $3::date then coalesce(early_start_allowed_at, now()) else early_start_allowed_at end,
              early_start_reason = case when $2 and planned_date > $3::date then coalesce(early_start_reason, 'test world: started before the planned date') else early_start_reason end
        where id = $1 and status <> 'cancelled'`, [visitId, forStart, today]));
  };
  /** Several jobs for one sheet: the ones with no visit share ONE new visit; tentative visits get a provider confirmation. */
  const ensureConfirmedVisits = async (jobIds: string[], existingOnly = false) => {
    const rows = await db.tx((q) => q.query<{ id: string; client_org_id: string; site_id: string; service_location: string; assignee_user_id: string | null; visit_id: string | null; status: string; vstatus: string | null }>(
      'select j.id, j.client_org_id, j.site_id, j.service_location, j.assignee_user_id, j.visit_id, j.status, v.status as vstatus from service_jobs j left join visits v on v.id = j.visit_id where j.id = any($1::uuid[])', [jobIds]));
    const loose = rows.filter((j) => j.service_location === 'on_site' && j.assignee_user_id && (!j.visit_id || j.vstatus === 'cancelled') && j.status === 'ready_to_schedule');
    if (loose.length && !existingOnly) {
      const today = new Date(clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
      const r = await (await as('coord')).post('/visits', { client_org_id: loose[0]!.client_org_id, site_id: loose[0]!.site_id, planned_date: today, job_ids: loose.map((j) => j.id) });
      if (r.status !== 201) throw new Error('auto visit ' + JSON.stringify(r.body));
    }
    for (const j of rows) await ensureConfirmedVisit(j.id, false);
  };
  let sheetScans = 0;
  /** The office prepares the job's service sheet (if none is open) and uploads a signed scan, as the backup uploader. */
  const ensureSignedSheet = async (jobId: string) => {
    const coord = await as('coord');
    const d = (await coord.get(`/jobs/${jobId}`)).body;
    if (!d.submit_blockers?.length || /^Waiting for the Service manager/.test(d.submit_blockers[0])) return;
    let form = (d.completion ?? []).find((f: any) => f.kind === 'service_sheet' && f.status === 'open');
    if (!form) {
      const r = await coord.post('/completion/service-sheets', { job_ids: [jobId] });
      if (r.status !== 201) throw new Error('auto sheet ' + JSON.stringify(r.body));
      form = { id: r.body.id };
    }
    const scan = await coord.upload('completion_form', form.id, Buffer.concat([PDF_BYTES, Buffer.from(`% signed sheet ${++sheetScans}\n`)]), 'signed-sheet.pdf', 'signed_completion');
    if (scan.status !== 201) throw new Error('auto sheet scan ' + JSON.stringify(scan.body));
    const [a] = await db.tx((q) => q.query<{ id: string }>(
      `select a.id from client_authorities a join service_jobs j on j.client_org_id = a.client_org_id where j.id = $1 and a.kind in ('receiver','admin') and a.revoked_at is null and (a.site_id is null or a.site_id = j.site_id) order by a.kind desc limit 1`,
      [jobId],
    ));
    const day = new Date(clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    const ev = await coord.post(`/completion/forms/${form.id}/evidence`, { file_id: scan.body.id, signer_authority_id: a!.id, signer_capacity: 'Biomedical Engineer', signed_date: day, received_via: 'office' });
    if (ev.status !== 201) throw new Error('auto sheet evidence ' + JSON.stringify(ev.body));
  };
  return { app, db, fx, clock, config, as, signOutAll: () => cookies.clear() };
}

/** Hospital A asks (by phone) for calibration of the given pumps; the coordinator encodes it on their behalf. */
export async function requestCalibration(w: World, pumpIdx: number[] = [0, 1]) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    channel: 'phone',
    channel_evidence: 'Call log 2026-12-07 10:05 (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain,
    description: 'Annual calibration of infusion pumps',
    lines: pumpIdx.map((i) => ({ equipment_id: w.fx.pumpsA[i], service_type: 'calibration', service_location: 'on_site' })),
  });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.id as string;
}

/** Scope → quote → issue → client's PO recorded on their behalf (with evidence). Returns job ids. */
export async function authorizeByQuotation(w: World, requestId: string, unitPriceCents = 250000) {
  const coord = await w.as('coord');
  const sales = await w.as('commercial');
  let r = await coord.post(`/requests/${requestId}/scope`);
  if (r.status !== 200) throw new Error('scope ' + JSON.stringify(r.body));
  const created = await sales.post(`/quotations/from-request/${requestId}`, {});
  if (created.status !== 201) throw new Error('quote ' + JSON.stringify(created.body));
  const detail = await sales.get(`/quotations/${created.body.id}`);
  const rev = detail.body.revisions[0];
  r = await sales.put(`/quotations/revisions/${rev.id}`, {
    valid_until: '2026-12-31',
    terms: '50% upon acceptance (fictional)',
    discount_cents: 0,
    lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: unitPriceCents })),
  });
  if (r.status !== 200) throw new Error('edit ' + JSON.stringify(r.body));
  r = await sales.post(`/quotations/revisions/${rev.id}/issue`);
  if (r.status !== 200) throw new Error('issue ' + JSON.stringify(r.body));
  const seen = await sales.get(`/quotations/${created.body.id}`);
  const total = seen.body.revisions.at(-1).total_cents;
  const ev = await sales.upload('quotation_revision', rev.id, PDF_BYTES, 'po-a-001.pdf', 'purchase_order');
  if (ev.status !== 201) throw new Error('po upload ' + JSON.stringify(ev.body));
  r = await sales.post(`/quotations/revisions/${rev.id}/record-client-authorization`, {
    decision: 'accept',
    method: 'purchase_order',
    authority_id: w.fx.authorities['aApprover:approver'],
    channel: 'email',
    decision_date: '2026-12-07',
    po_number: 'PO-A-001',
    evidence_file_id: ev.body.id,
    confirm_total_cents: total,
  });
  if (r.status !== 200) throw new Error('accept ' + JSON.stringify(r.body));
  return { quotationId: created.body.id as string, revisionId: rev.id as string, jobIds: r.body.job_ids as string[] };
}

export const calibrationResult = (w: World, overrides: Record<string, unknown> = {}) => ({
  service_date: '2026-12-07',
  procedure_id: w.fx.procCal,
  findings: 'Unit operational; flow verified at two settings.',
  work_performed: 'Flow calibration; no adjustment needed.',
  checklist_answers: [
    { key: 'visual', value: 'pass' },
    { key: 'alarm', value: 'pass' },
  ],
  readings: [
    { parameter: 'Flow rate', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', as_found: '99.2', as_left: '99.2', limit_text: 'per approved method', result: 'pass' },
    { parameter: 'Flow rate', quantity: 'flow_rate', unit: 'mL/h', nominal: '500', as_found: '497.5', as_left: '497.5', limit_text: 'per approved method', result: 'pass' },
  ],
  outcome: 'pass',
  references: [{ instrument_id: w.fx.ida, certificate_id: w.fx.idaCert }],
  ...overrides,
});

/**
 * Normal closure evidence, the current way (docs/34; the earlier completion form is retired): the signed Service Sheet of
 * an on-site job gets its Signed Service Sheet review (prepared and uploaded first if needed), and — only where the
 * company requires the client's receipt — each open document receipt set is acknowledged on reviewed paper.
 */
export async function signCompletion(w: World, jobIds: string[], opts: { uploader?: keyof typeof DEMO_USERS; reviewer?: keyof typeof DEMO_USERS; accept?: boolean; signedDate?: string } = {}) {
  const coord = await w.as('coord');
  const uploader = await w.as(opts.uploader ?? 'custody');
  const reviewer = await w.as(opts.reviewer ?? 'ops');
  const signedDate = opts.signedDate ?? new Date(w.clock.now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  let out = { formId: '', evidenceId: '', scanId: '' };
  for (const jobId of jobIds) {
    let d = (await coord.get(`/jobs/${jobId}`)).body;
    if (d.job.service_location === 'on_site' && d.completion_state.path === 'service_sheet' && !(d.completion ?? []).some((f: any) => f.kind === 'service_sheet' && f.status === 'accepted')) {
      let form = (d.completion ?? []).find((f: any) => f.kind === 'service_sheet' && f.status === 'open');
      if (!form) {
        const r = await coord.post('/completion/service-sheets', { job_ids: [jobId] });
        if (r.status !== 201) throw new Error('sheet ' + JSON.stringify(r.body));
        d = (await coord.get(`/jobs/${jobId}`)).body;
        form = d.completion.find((f: any) => f.id === r.body.id);
      }
      let ev = form.evidence.find((e: any) => e.status === 'submitted');
      if (!ev) {
        const scan = await uploader.upload('completion_form', form.id, Buffer.concat([PDF_BYTES, Buffer.from(`% sheet ${jobId}\n`)]), 'signed-sheet.pdf', 'signed_completion');
        if (scan.status !== 201) throw new Error('scan ' + JSON.stringify(scan.body));
        const r = await uploader.post(`/completion/forms/${form.id}/evidence`, { file_id: scan.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer', signed_date: signedDate, received_via: 'office' });
        if (r.status !== 201) throw new Error('evidence ' + JSON.stringify(r.body));
        ev = { id: r.body.id, file_id: scan.body.id };
      }
      if (opts.accept !== false) {
        const r = await reviewer.post(`/completion/forms/${form.id}/evidence/${ev.id}/review`, { decision: 'accept', checks: { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true } });
        if (r.status !== 200) throw new Error('review ' + JSON.stringify(r.body));
      }
      out = { formId: form.id, evidenceId: ev.id, scanId: ev.file_id };
    }
    if (opts.accept === false || d.job.request_channel === 'hospital_integration') continue;
    const [rule] = await w.db.tx((q) => q.query<{ value: unknown }>(`select value from settings where key = 'document_receipt_required_for_closure'`));
    if (rule?.value !== true) continue;
    for (const set of (await coord.get(`/jobs/${jobId}`)).body.receipts.filter((x: any) => x.set_kind !== 'unit_return' && x.status === 'pending')) {
      const up = await uploader.upload('receipt', set.id, Buffer.concat([PDF_BYTES, Buffer.from(`% receipt ${set.id}\n`)]), 'signed-receipt.pdf', 'signed_receipt');
      const sub = await uploader.post(`/receipts/${set.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: signedDate });
      if (sub.status !== 201) throw new Error('receipt ' + JSON.stringify(sub.body));
      const r = await reviewer.post(`/receipts/${set.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept', note: 'Full page, designated receiver' });
      if (r.status !== 200) throw new Error('receipt review ' + JSON.stringify(r.body));
    }
  }
  return out;
}
