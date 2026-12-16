import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../app';
import { resetLoginLimits } from '../auth/routes';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';

/**
 * Visit planning scenarios (docs/35) added to the existing showcase through the real API (audited), dated from today:
 *  - one request with four jobs (mixed calibration and PM) on one confirmed visit and ONE Service Sheet;
 *  - one request split across two dates, with a moved visit (tentative again) and an outdated unsigned sheet,
 *    plus one job not prepared yet (no technician, checklist or visit);
 *  - a confirmed future visit with an authorized early start.
 * Idempotent (exits when present). Never targets provider-demo.db.gz. Try it on a copy first:
 *   DEMO_TRY=<copy>.db.gz npm run showcase:visit-planning -w backend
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
const MARK = 'Planning order PO-VP';
const PDF = Buffer.from('%PDF-1.4\n% SCANNED DOCUMENT\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const TODAY = new Date().toLocaleDateString('en-CA');
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toLocaleDateString('en-CA');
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
  const log: string[] = [];

  /* Idempotent: once added, the scenarios are left as they are (they move on through normal use). */
  const [done] = await db.tx((q) => q.query<{ number: string }>('select number from service_requests where description like $1 limit 1', [`${MARK}%`]));
  if (done) {
    console.log(`Visit planning scenarios already present (${done.number}). Nothing changed.`);
    process.exit(0);
  }
  const look = await db.tx(async (q) => {
    const [org] = await q.query<{ id: string }>(`select id from client_orgs where name = 'St. Clare General Hospital'`);
    if (!org) throw new Error('Showcase client not found');
    const auth = async (kind: string) =>
      (await q.query<{ id: string; user_id: string; full_name: string; site_id: string | null }>(
        `select a.id, a.user_id, u.full_name, a.site_id from client_authorities a join users u on u.id = a.user_id where a.client_org_id = $1 and a.kind = $2 and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) order by a.site_id nulls last limit 1`,
        [org.id, kind, TODAY],
      ))[0];
    const requester = await auth('requester');
    const [site] = await q.query<{ id: string; name: string }>(`select id, name from sites where client_org_id = $1 and ($2::uuid is null or id = $2) order by name limit 1`, [org.id, requester?.site_id ?? null]);
    const user = async (email: string) => (await q.query<{ id: string }>('select id from users where email = $1', [email]))[0]!.id;
    const model = async (like: string) => (await q.query<{ id: string }>(`select id from models where category ilike $1 order by name limit 1`, [like]))[0]?.id;
    return { org: org.id, site: site!.id, siteName: site!.name, pump: await model('%infusion%'), monitor: (await model('%monitor%')) ?? (await model('%infusion%')), requester, approver: await auth('approver'), receiver: await auth('receiver'), tech1: await user('tech1@provider.test'), tech2: await user('tech2@provider.test') };
  });
  if (!look.pump || !look.requester || !look.approver || !look.receiver) throw new Error('Showcase model or client designations not found');

  let serialNo = 0;
  /** One quoted request through the real API; returns its jobs in line order. */
  const request = async (what: string, lines: { model: string; service: string }[], po: string) => {
    const units: string[] = [];
    for (const l of lines) units.push((await coord.post('/equipment', { client_org_id: look.org, site_id: look.site, model_id: l.model, serial_no: `VP26${String(++serialNo).padStart(3, '0')}`, asset_tag: '' })).id);
    const r = await coord.post('/requests', {
      client_org_id: look.org, site_id: look.site, channel: 'email', channel_evidence: 'E-mail from the biomedical engineering office',
      requester_name: look.requester!.full_name, requested_by_user_id: look.requester!.user_id, description: `${MARK}: ${what}`,
      lines: lines.map((l, i) => ({ equipment_id: units[i], service_type: l.service, service_location: 'on_site' })),
    });
    await coord.post(`/requests/${r.id}/scope`);
    const qn = await coord.post(`/quotations/from-request/${r.id}`, {});
    const rev = (await coord.get(`/quotations/${qn.id}`)).revisions[0];
    await coord.put(`/quotations/revisions/${rev.id}`, { valid_until: ahead(30), terms: 'Payment within 30 days of completion', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 180000 })) });
    try {
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    } catch (e) {
      if (!/pricing approval/i.test((e as Error).message)) throw e;
      const ops = await as('ops');
      await coord.post(`/quotations/revisions/${rev.id}/submit-internal`);
      await ops.post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Standard rates' });
      await coord.post(`/quotations/revisions/${rev.id}/issue`);
    }
    const total = (await coord.get(`/quotations/${qn.id}`)).revisions.at(-1).total_cents;
    const file = await coord.upload('quotation_revision', rev.id, `${po}.pdf`, 'purchase_order');
    await coord.post(`/quotations/revisions/${rev.id}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: look.approver!.id, channel: 'email', decision_date: TODAY, po_number: po, evidence_file_id: file.id, confirm_total_cents: total });
    const ws = await coord.get(`/planning/requests/${r.id}`);
    return { id: r.id as string, number: (await coord.get(`/requests/${r.id}`)).request?.number ?? '', jobs: ws.items.map((i: any) => i.id as string), ws };
  };
  /** The office's own choice of checklist: the first published one that fits each job (never forced). */
  const attachChecklists = async (rid: string, ids: string[]) => {
    const ws = await coord.get(`/planning/requests/${rid}`);
    for (const id of ids) {
      if (ws.items.find((i: any) => i.id === id)?.procedure_id) continue;
      const p = ws.checklists.find((c: any) => c.fits.includes(id));
      if (p) await coord.post(`/jobs/${id}/procedure`, { procedure_id: p.id, reason: 'Chosen by the office for this unit' });
    }
  };
  const assign = async (ids: string[], tech: string) => {
    for (const id of ids) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: tech });
  };
  const visit = async (ids: string[], date: string, time: string) => (await coord.post('/visits', { client_org_id: look.org, site_id: look.site, planned_date: date, planned_time: time, notes: 'Biomedical engineering office, ground floor', job_ids: ids }));

  /* 1. One request, four jobs, one confirmed visit; mixed services (calibration and PM) on ONE Service Sheet. */
  {
    const a = await request('calibration of three infusion pumps and preventive maintenance of one patient monitor (one visit)', [
      { model: look.pump, service: 'calibration' }, { model: look.pump, service: 'calibration' }, { model: look.pump, service: 'calibration' }, { model: look.monitor!, service: 'pm' },
    ], 'PO-VP-01');
    await attachChecklists(a.id, a.jobs);
    await assign(a.jobs, look.tech1);
    const v = await visit(a.jobs, ahead(1), '09:00');
    await coord.post(`/visits/${v.id}/confirm`, { basis: 'client_phone', client_contact_name: look.receiver!.full_name, note: 'Agreed by phone with the biomedical engineering office' });
    const sh = await coord.post('/completion/service-sheets', { job_ids: a.jobs });
    log.push(`${a.number}: 4 jobs (3 calibration + 1 PM) in ${v.number} tomorrow 09:00, confirmed by phone; one Service Sheet ${sh.number} for all four (printable now, no job started)`);
  }

  /* 2. One request split across dates; a moved visit makes its prepared sheet outdated; one job not prepared yet. */
  {
    const b = await request('calibration of five infusion pumps (two dates; one unit still in use)', Array.from({ length: 5 }, () => ({ model: look.pump!, service: 'calibration' })), 'PO-VP-02');
    const [j1, j2, j3, j4, j5] = b.jobs as [string, string, string, string, string];
    await attachChecklists(b.id, [j1, j2, j3, j4]);
    await assign([j1, j2], look.tech1);
    await assign([j3, j4], look.tech2);
    const v1 = await visit([j1, j2, j3, j4], ahead(2), '13:00');
    const moved = await coord.post(`/visits/${v1.id}/split`, { job_ids: [j3, j4], planned_date: ahead(6), planned_time: '09:00', reason: 'Two pumps are in use in the ICU that day' });
    await coord.post(`/visits/${v1.id}/confirm`, { basis: 'client_email', client_contact_name: look.receiver!.full_name });
    const sh = await coord.post('/completion/service-sheets', { job_ids: [j1, j2] });
    await coord.post(`/visits/${v1.id}/reschedule`, { planned_date: ahead(3), planned_time: '13:00', reason: 'Client asked to move the visit by one day' });
    log.push(`${b.number}: ${v1.number} moved to ${ahead(3)} after its sheet ${sh.number} was printed → visit tentative again, sheet shown as outdated; ${moved.number} (${ahead(6)}) tentative with 2 jobs; 1 job still unassigned, no checklist, no visit`);
    void j5;
  }

  /* 3. A confirmed future visit, and an authorized early start (recorded with its reason). */
  {
    const c = await request('electrical safety and calibration of two infusion pumps (early start allowed)', [{ model: look.pump, service: 'calibration' }, { model: look.pump, service: 'calibration' }], 'PO-VP-03');
    await attachChecklists(c.id, c.jobs);
    await assign(c.jobs, look.tech2);
    const v = await visit(c.jobs, ahead(4), '08:30');
    await coord.post(`/visits/${v.id}/confirm`, { basis: 'provider_schedule', note: 'On the provider schedule; client to confirm' });
    await coord.post(`/visits/${v.id}/early-start`, { reason: 'Technician is on site this week for another request; ward agreed informally (provider record)' });
    log.push(`${c.number}: ${v.number} on ${ahead(4)} confirmed on the provider schedule only (no client confirmation recorded); early start allowed with a reason`);
  }

  const ws = await coord.get('/workspace');
  const q = (k: string) => ws.queues.find((x: any) => x.key === k)?.total ?? 0;
  console.log(['Visit planning scenarios added (docs/35):', ...log.map((l) => `  - ${l}`), `  Coordinator: ${ws.summary.action} need action, ${ws.summary.waiting} waiting · visits to confirm ${q('visits_to_confirm')} · sheets to prepare ${q('completion_prepare')}`].join('\n'));
} finally {
  await db.close();
}
