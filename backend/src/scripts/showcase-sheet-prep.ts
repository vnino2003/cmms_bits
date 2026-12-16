import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * Service sheet preparation update (docs/31) for the existing showcase. Idempotent (a job that already has a sheet is
 * left as it is); every step through the real API (audited); sheets and signatures are dated today, never backdated.
 *   npm run showcase:sheet-prep -w backend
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
const MARK = 'Service order SO-1214';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const config = { ...loadConfig(['node', 'showcase'], { BSP_PROFILE: 'test' }), localDbFile: file, uploadDir: process.env.DEMO_TRY ? `${file}.uploads` : resolve(DATA, 'showcase-uploads'), databaseUrl: null as never };
const db = await openDb({ databaseUrl: null as never, localDbFile: file, databaseSsl: false as never });

try {
  await migrate(db);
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
  const NOTE = 'Prepared for the visit (showcase update)';
  // Look up existing showcase jobs by serial and request (no new requests; nothing historical is re-dated).
  const job = async (serial: string) =>
    (await db.tx((q) => q.query<{ id: string; number: string; status: string; request_number: string }>(
      `select j.id, j.number, j.status, sr.number as request_number from service_jobs j join client_equipment e on e.id = j.equipment_id join service_requests sr on sr.id = j.request_id
        where e.serial_no = $1 and j.service_location = 'on_site' and j.status not in ('closed','closed_with_exception','cancelled') order by j.created_at desc limit 1`,
      [serial],
    )))[0];
  const sheetOf = async (jobId: string) =>
    (await db.tx((q) => q.query<{ id: string; number: string; status: string }>(
      `select cf.id, cf.number, cf.status from completion_forms cf join completion_form_jobs fj on fj.form_id = cf.id where fj.job_id = $1 and cf.kind = 'service_sheet' and cf.status <> 'void' order by cf.generated_at desc limit 1`,
      [jobId],
    )))[0];
  /** Prepare one sheet for these jobs unless one of them already has a sheet (idempotent). */
  const prepare = async (serials: string[], label: string) => {
    const js = (await Promise.all(serials.map(job))).filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (js.length !== serials.length) { log.push(`${label}: skipped (job not found or no longer open)`); return null; }
    const existing = await sheetOf(js[0]!.id);
    if (existing) { log.push(`${label}: already prepared (${existing.number}) — left as it is`); return { sheet: existing, jobs: js, fresh: false }; }
    const r = await coord.post('/completion/service-sheets', { job_ids: js.map((x) => x.id), reason: NOTE });
    log.push(`${label}: ${r.number} prepared by the coordinator for ${js.map((x) => `${x.number} (${serials[js.indexOf(x)]})`).join(', ')}`);
    return { sheet: { id: r.id as string, number: r.number as string, status: 'open' }, jobs: js, fresh: true };
  };
  const [receiver] = await db.tx((q) => q.query<{ id: string; full_name: string }>(
    `select a.id, u.full_name from client_authorities a join users u on u.id = a.user_id join client_orgs o on o.id = a.client_org_id
      where o.name = 'St. Clare General Hospital' and a.kind = 'receiver' and a.site_id is null and a.revoked_at is null limit 1`,
  ));
  if (!receiver) throw new Error('No designated receiver at St. Clare General Hospital');
  const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const uploadSigned = async (formId: string, tag: string) => {
    const scan = await tech1.upload('completion_form', formId, `signed-sheet-${tag}.pdf`, 'signed_completion');
    return tech1.post(`/completion/forms/${formId}/evidence`, { file_id: scan.id, signer_authority_id: receiver.id, signer_capacity: 'Biomedical Engineer', signed_date: TODAY, original_custody: 'Original handed to the office' });
  };

  // 1. ONE paper for five jobs done together (same request, Annex Clinic, no separate visits) — for tech1 to upload.
  await prepare(['SV22K01', 'SV22K02', 'SV22K03', 'SV22K04', 'SV22K05'], 'Shared sheet (SR-2026-00031, Annex Clinic)');
  // 2. Separate visits → separate papers.
  await prepare(['AM23R06'], 'Visit VIS-2026-00003 (AM23R06)');
  await prepare(['AM23R09'], 'Visit VIS-2026-00006 (AM23R09)');
  // 3. A single sheet ready for tech1 to upload.
  await prepare(['PM9-A-0005'], 'Single sheet (PM9-A-0005)');
  // 4. Uploaded by tech1, waiting for the Service manager's review (visit today).
  const pending = await prepare(['IPA-0008'], 'Uploaded sheet (IPA-0008)');
  if (pending?.fresh) {
    await uploadSigned(pending.sheet.id, 'IPA-0008');
    log.push(`  ${pending.sheet.number}: tech1 uploaded the signed copy (${receiver.full_name}, ${TODAY}) — waiting for the Service manager's review`);
  }
  // 5. Uploaded, then returned by the Service manager: tech1 uploads a corrected copy.
  const back = await prepare(['IPA-0009'], 'Returned sheet (IPA-0009)');
  if (back?.fresh) {
    const ev = await uploadSigned(back.sheet.id, 'IPA-0009');
    await ops.post(`/completion/forms/${back.sheet.id}/evidence/${ev.id}/review`, { decision: 'return', note: 'Bottom of the page is cut off (signature date not visible): upload the complete page' });
    log.push(`  ${back.sheet.number}: returned by the Service manager — tech1 uploads a corrected copy`);
  }
  // 6. Deliberately NOT prepared: IPA-0010 (tech1) and PM9-A-0003 (tech2) show "No service sheet prepared yet"; new requests
  //    (AM27Q…) stay with the coordinator to prepare.
  log.push('Not prepared on purpose: IPA-0010 (tech1), PM9-A-0003 (tech2), AM27Q01/AM27Q02 (coordinator to prepare)');
  console.log(['Service sheet preparation update:', ...log.map((l) => `  - ${l}`)].join('\n'));
} finally {
  await db.close();
}
