import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { processOutbox } from '../core/mail';
import { migrate, openDb } from '../db/migrate';

/**
 * QR label demo (docs/31) in the showcase. Additive and idempotent; every step through the real API (audited).
 *   npm run showcase:qr-demo -w backend      (after showcase:delivery-demo)
 * Four labelled units: two open jobs on one unit, one job on another, a unit only tech2 works on, and a unit whose
 * hospital QR is mapped; one batch print and one controlled reprint; a mismatched scan inside a job.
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
  if ((await db.tx((q) => q.query('select 1 from service_requests where description like $1', [`${MARK}%`]))).length) {
    console.log('QR demo already present: nothing added.');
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

  /* ---------------------------------------------------------------- QR-labelled units (docs/31) */
  const admin = await as('admin');
  void admin;
  const units: { id: string; serial: string }[] = [];
  for (let n = 1; n <= 4; n++) {
    const serial = `AM27Q${String(n).padStart(2, '0')}`;
    units.push({ id: (await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: look.pump, serial_no: serial, asset_tag: `SCGH-IP-${700 + n}` })).id, serial });
  }
  // Two requests on the same first unit → two open jobs for tech1 on ONE unit (calibration + electrical safety).
  const order = async (desc: string, lines: { equipment_id: string; service_type: string }[]) => {
    const r = await coord.post('/requests', {
      client_org_id: look.org, site_id: look.site, channel: 'phone', channel_evidence: 'Call from the biomedical engineering office',
      requester_name: look.requester!.full_name, requested_by_user_id: look.requester!.user_id, description: `${MARK}: ${desc}`,
      lines: lines.map((l) => ({ ...l, service_location: 'on_site', problem: 'Scheduled service' })),
    });
    await coord.post(`/requests/${r.id}/scope`);
    const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
    const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
    await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 120000 })) });
    try {
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    } catch (e) {
      if (!/pricing approval/i.test((e as Error).message)) throw e;
      await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
      await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    }
    const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
    const po = await coord.upload('quotation_revision', rev.id, `PO-QR-${desc.length}.pdf`, 'purchase_order');
    const auth = await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver!.id, channel: 'phone', decision_date: TODAY, po_number: `PO-QR-${desc.length}`, evidence_file_id: po.id, confirm_total_cents: total });
    return auth.job_ids as string[];
  };
  const a = await order('calibration of two infusion pumps', [{ equipment_id: units[0]!.id, service_type: 'calibration' }, { equipment_id: units[1]!.id, service_type: 'calibration' }]);
  const b = await order('electrical safety test of an infusion pump', [{ equipment_id: units[0]!.id, service_type: 'electrical_safety' }]);
  const c = await order('calibration of an infusion pump (tech2)', [{ equipment_id: units[2]!.id, service_type: 'calibration' }]);
  for (const id of [...a, ...b]) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: look.tech1 });
  for (const id of c) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: look.tech2 });
  log.push(`${units[0]!.serial}: two open jobs for tech1 on one unit (calibration and electrical safety) — a scan lists both`);
  log.push(`${units[1]!.serial}: one open job for tech1 — a scan offers "Open job"`);
  log.push(`${units[2]!.serial}: only tech2 has a job on it — tech1's scan says it is not among their jobs (nothing else shown)`);

  // Labels: one batch sheet, then a controlled reprint of one label.
  const codes: Record<string, string> = {};
  for (const u of units) codes[u.serial] = (await coord.get(`/labels/equipment/${u.id}`)).display;
  // The print answers with the PDF (status checked first); the helper's JSON parse of it is expected to fail.
  const pdfOk = (e: unknown) => { if (!(e instanceof SyntaxError)) throw e; };
  await coord.post('/labels/print', { equipment_ids: units.map((u) => u.id), layout: 'sheet_a4_3x8' }).catch(pdfOk);
  await coord.post('/labels/print', { equipment_ids: [units[1]!.id], layout: 'single_50x30', reason: 'First label smudged during cleaning; reprinted' }).catch(pdfOk);
  log.push(`Labels printed as one A4 batch (${units.map((u) => `${u.serial} ${codes[u.serial]}`).join(', ')}); ${units[1]!.serial} reprinted once with a reason`);

  // The hospital already had its own QR on the fourth unit: mapped, so scanning it finds the unit.
  await coord.post(`/labels/equipment/${units[3]!.id}/external`, { scheme: 'hospital_qr', value: 'SCGH-BME:IP-704', note: 'Hospital biomed QR sticker on the back panel' });
  log.push(`${units[3]!.serial}: the hospital's own QR "SCGH-BME:IP-704" mapped to it (exact match; never opened as a link)`);

  // In tech1's calibration job on the second unit, tech1 first scanned the WRONG unit's label (mismatch recorded), then the right one.
  await tech1.post('/scan/resolve', { text: `BITS1:EQ:${codes[units[0]!.serial]!.replace(/^EQ |-/g, '')}`, job_id: a[1] });
  await tech1.post('/scan/resolve', { text: `BITS1:EQ:${codes[units[1]!.serial]!.replace(/^EQ |-/g, '')}`, job_id: a[1] });
  log.push(`${units[1]!.serial}: in its job tech1 first scanned ${units[0]!.serial} (mismatch warned and noted), then the right unit (confirmed); the job was not started or changed`);
  log.push('Unknown code to try: BITS1:EQ:ZZZZZZZZ (or any text that is not a BITS label or a mapped identifier)');
  console.log(['QR demo added:', ...log.map((l) => `  - ${l}`)].join('\n'));
} finally {
  await db.close();
}
