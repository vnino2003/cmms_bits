import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ACTIVE_ROLES, RETIRED_ROLES, permissionsFor } from '@bsp/shared';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/16: simplified roles, backend read enforcement (not just menus), client workspace data,
 * client equipment browsing / registration, technician drafts, unassessed readings, original
 * instrument output, and signing by scope.
 */
describe('simplified role model', () => {
  it('coordinator holds quotations and agreements; admin holds no client or commercial authority', () => {
    const coord = permissionsFor(['coordinator']);
    expect(coord).toContain('quotations.manage');
    expect(coord).toContain('contracts.manage');
    const admin = permissionsFor(['provider_admin']);
    expect(admin).toContain('users.manage');
    for (const p of ['clients.manage', 'quotations.manage', 'documents.issue', 'jobs.read_all']) expect(admin).not.toContain(p);
  });

  it('six roles; technical review and signing are their own roles, never a manager title (docs/20)', () => {
    expect([...ACTIVE_ROLES]).toEqual(['provider_admin', 'coordinator', 'service_manager', 'technician', 'reviewer', 'signatory', 'asset_officer']);
    // docs/32: company assets and the instrument register are the Asset & instrument officer's, not the coordinator's.
    expect(permissionsFor(['coordinator'])).not.toContain('instruments.manage');
    expect(permissionsFor(['asset_officer'])).toEqual(expect.arrayContaining(['assets.manage', 'instruments.manage']));
    expect(permissionsFor(['asset_officer'])).not.toContain('jobs.review');
    expect([...RETIRED_ROLES].sort()).toEqual(['billing', 'commercial', 'custody', 'ops_manager', 'quality']);
    const mgr = permissionsFor(['service_manager']);
    expect(mgr).toContain('jobs.close');
    expect(mgr).not.toContain('jobs.review');
    expect(mgr).not.toContain('documents.issue');
    // Old authorizations no longer grant anything by themselves: the roles do.
    expect(permissionsFor(['service_manager'], { review: true, signing: true })).toEqual(mgr);
    expect(permissionsFor(['reviewer'])).toEqual(['jobs.read_all', 'jobs.review', 'procedures.manage']);
    expect(permissionsFor(['service_manager'])).not.toContain('procedures.manage');
    expect(permissionsFor(['signatory'])).toEqual(['jobs.read_all', 'documents.issue']);
    expect(permissionsFor(['reviewer'])).not.toContain('jobs.close');
    // The coordinator files evidence and runs billing and custody, but never closes jobs.
    expect(permissionsFor(['coordinator'])).not.toContain('jobs.close');
    expect(permissionsFor(['technician'])).toEqual(['jobs.work']);
    // Retired holders keep exactly what they had until the administrator moves them.
    expect(permissionsFor(['billing'])).toContain('billing.manage');
  });
});

describe('roles, access and client equipment', () => {
  let w: World;
  let jobA: string;
  beforeAll(async () => {
    w = await makeWorld();
    const req = await requestCalibration(w, [0]);
    jobA = (await authorizeByQuotation(w, req)).jobIds[0]!;
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobA}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await (await w.as('tech1')).post(`/jobs/${jobA}/start`);
  }, 60_000);

  /* ---------- Role migration ---------- */
  it('the upgrade to four roles is recorded once', async () => {
    const rows = await w.db.tx((q) => q.query<{ action: string }>(`select action from audit_logs where action = 'roles.model_four_roles'`));
    expect(rows).toHaveLength(1);
  });

  it('retired roles cannot be granted again', async () => {
    const admin = await w.as('admin');
    const r = await admin.put(`/admin/users/${w.fx.users.tech2}/roles`, { roles: ['technician', 'billing'], basis: 'x' });
    expect(r.status).toBe(422);
  });

  it('a signatory scope is recorded by the System admin, only for a holder of the Authorized signatory role', async () => {
    const admin = await w.as('admin');
    // A Service manager title does not let one grant authority.
    expect((await (await w.as('quality')).post(`/admin/users/${w.fx.users.signatory}/signatory-scopes`, { doc_kind: 'quotation', basis: 'Office order (fictional)' })).status).toBe(403);
    expect((await admin.post(`/admin/users/${w.fx.users.coord}/signatory-scopes`, { doc_kind: 'calibration_certificate', basis: 'Office order (fictional)' })).status).toBe(422);
    expect((await admin.post(`/admin/users/${w.fx.users.reviewer}/signatory-scopes`, { doc_kind: 'calibration_certificate', basis: 'Office order (fictional)' })).status).toBe(422);
    expect((await admin.post(`/admin/users/${w.fx.users.signatory}/signatory-scopes`, { doc_kind: 'calibration_certificate', basis: 'Again' })).status).toBe(409);
  });

  it('the staff list hides emails from people who do not manage accounts', async () => {
    const coordView = (await (await w.as('coord')).get('/admin/users')).body.items as any[];
    expect(coordView.length).toBeGreaterThan(0);
    expect(coordView.every((x) => x.email == null)).toBe(true);
    const adminView = (await (await w.as('admin')).get('/admin/users')).body.items as any[];
    expect(adminView.some((x) => typeof x.email === 'string')).toBe(true);
  });

  /* ---------- Direct API access ---------- */
  it('a technician cannot read office lists or other jobs by direct API calls', async () => {
    const tech2 = await w.as('tech2');
    for (const path of ['/requests', '/quotations', '/receipts', `/clients/${w.fx.orgA}`, '/complaints']) {
      expect([403, 404]).toContain((await tech2.get(path)).status);
    }
    expect((await tech2.get(`/jobs/${jobA}`)).status).toBe(404);
    expect((await tech2.get(`/equipment/${w.fx.pumpsA[0]}`)).status).toBe(404);
    expect((await tech2.get('/jobs')).body.items).toHaveLength(0);
    expect((await tech2.get('/equipment')).body.items).toHaveLength(0);
    expect((await tech2.get('/documents')).body.items).toHaveLength(0);
  });

  it('the assigned technician keeps contextual access to their job’s unit', async () => {
    const tech1 = await w.as('tech1');
    expect((await tech1.get(`/jobs/${jobA}`)).status).toBe(200);
    expect((await tech1.get(`/equipment/${w.fx.pumpsA[0]}`)).status).toBe(200);
    const list = (await tech1.get('/equipment')).body.items as any[];
    expect(list.map((e) => e.id)).toEqual([w.fx.pumpsA[0]]);
    expect((await tech1.get(`/equipment/${w.fx.pumpsA[1]}`)).status).toBe(404);
  });

  it('the admin manages accounts, not client records', async () => {
    const admin = await w.as('admin');
    expect((await admin.get(`/clients/${w.fx.orgA}`)).status).toBe(403);
    expect((await admin.get('/requests')).status).toBe(403);
    expect((await admin.post('/equipment', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, model_id: w.fx.modelPump, serial_no: 'X-1' })).status).toBe(403);
  });

  /* ---------- Client workspace ---------- */
  it('the client workspace returns real counts and only what the reader may see', async () => {
    const coord = (await (await w.as('coord')).get(`/clients/${w.fx.orgA}`)).body;
    expect(coord.counts.jobs).toBeGreaterThanOrEqual(1);
    expect(coord.counts.active_equipment).toBe(11);
    expect(coord.may.quotations).toBe(true);
    const fresh = (await (await w.as('coord')).get(`/clients/${w.fx.orgB}`)).body;
    expect(fresh.counts.jobs).toBe(0);
    // Workspace tabs filter by client on the server.
    const jobsB = (await (await w.as('coord')).get(`/jobs?client_org_id=${w.fx.orgB}`)).body.items;
    expect(jobsB).toHaveLength(0);
    expect((await (await w.as('coord')).get(`/jobs?client_org_id=not-a-uuid`)).status).toBe(422);
  });

  /* ---------- Equipment browsing ---------- */
  it('filters, sorts and paginates on the server', async () => {
    const coord = await w.as('coord');
    const p1 = (await coord.get(`/equipment?client_org_id=${w.fx.orgA}&page_size=4&sort=serial&dir=asc`)).body;
    expect(p1.total).toBe(11);
    expect(p1.pages).toBe(3);
    expect(p1.items).toHaveLength(4);
    expect(p1.items[0].serial_no).toBe('IPA-0001');
    const p3 = (await coord.get(`/equipment?client_org_id=${w.fx.orgA}&page_size=4&page=3&sort=serial&dir=asc`)).body;
    expect(p3.items).toHaveLength(3);
    expect((await coord.get(`/equipment?site_id=${w.fx.siteAAnnex}`)).body.items.map((e: any) => e.serial_no)).toEqual(['IPA-ANX-01']);
    expect((await coord.get('/equipment?q=a-bme-105')).body.items.map((e: any) => e.serial_no)).toEqual(['IPA-0005']);
    expect((await coord.get(`/equipment?client_org_id=${w.fx.orgB}`)).body.total).toBe(2);
    const facets = (await coord.get(`/equipment/facets?client_org_id=${w.fx.orgA}`)).body;
    expect(facets.sites.length).toBe(2);
    expect((await coord.get('/equipment?page_size=500')).status).toBe(422);
  });

  it('service views (open job, at the workshop, no service yet) agree with their counts and the unit facts', async () => {
    const coord = await w.as('coord');
    const all = (await coord.get('/equipment?page_size=100')).body;
    expect(all.view_counts.all).toBe(all.total);
    for (const view of ['open_job', 'in_lab', 'no_service'] as const) {
      const r = (await coord.get(`/equipment?view=${view}&page_size=100`)).body;
      expect(r.total, view).toBe(all.view_counts[view]);
      expect(r.view_counts, view).toEqual(all.view_counts);
      if (view === 'open_job') for (const e of r.items) expect(e.open_jobs).toBeGreaterThan(0);
      if (view === 'no_service') for (const e of r.items) expect(e.last_service_date).toBeNull();
    }
    expect((await coord.get('/equipment?view=due_soon')).status).toBe(422);
  });

  it('the overview pipeline counts open jobs by stage, and the stages add up to the open total', async () => {
    const coord = await w.as('coord');
    const d = (await coord.get('/dashboard')).body.jobs;
    const n = (k: string) => Number(d[k] ?? NaN);
    for (const k of ['ready_to_schedule', 'scheduled', 'in_progress']) expect(Number.isFinite(n(k)), k).toBe(true);
    const all = (await coord.get('/jobs?queue=open')).body.items as { status: string }[];
    expect(n('in_progress')).toBe(all.filter((j) => j.status === 'in_progress').length);
    expect(n('ready_to_schedule') + n('scheduled') + n('in_progress') + n('on_hold') + n('awaiting_review') + n('returned') + n('reviewed_not_closed')).toBe(n('open_jobs'));
  });

  it('unit history lists every job on the unit and opens only readable ones', async () => {
    const d = (await (await w.as('coord')).get(`/equipment/${w.fx.pumpsA[0]}`)).body;
    expect(d.jobs.map((j: any) => j.id)).toContain(jobA);
    expect(d.jobs.find((j: any) => j.id === jobA).can_open).toBe(true);
    const jobs = (await (await w.as('coord')).get(`/jobs?equipment_id=${w.fx.pumpsA[0]}`)).body.items;
    expect(jobs.map((j: any) => j.id)).toEqual([jobA]);
  });

  /* ---------- Registration ---------- */
  it('rejects a site or department of another client', async () => {
    const coord = await w.as('coord');
    const base = { client_org_id: w.fx.orgB, model_id: w.fx.modelPump, serial_no: 'NEW-1' };
    expect((await coord.post('/equipment', { ...base, site_id: w.fx.siteAMain })).status).toBe(422);
    const dept = (await w.db.tx((q) => q.query<{ id: string }>(`select id from departments where site_id = $1`, [w.fx.siteAMain])))[0]!.id;
    expect((await coord.post('/equipment', { ...base, site_id: w.fx.siteBMain, department_id: dept })).status).toBe(422);
    expect((await coord.post('/equipment', { ...base, site_id: w.fx.siteBMain })).status).toBe(201);
  });

  it('prevents duplicates and warns about the same serial at another client', async () => {
    const coord = await w.as('coord');
    const dup = await coord.post('/equipment', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, model_id: w.fx.modelPump, serial_no: 'ipa-0001' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('duplicate_unit');
    expect(dup.body.error.fields.equipment_id).toBe(w.fx.pumpsA[0]);
    const other = await coord.post('/equipment', { client_org_id: w.fx.orgB, site_id: w.fx.siteBMain, model_id: w.fx.modelPump, serial_no: 'IPA-0002' });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('serial_at_other_client');
    const confirmed = await coord.post('/equipment', { client_org_id: w.fx.orgB, site_id: w.fx.siteBMain, model_id: w.fx.modelPump, serial_no: 'IPA-0002', confirm_other_client: true });
    expect(confirmed.status).toBe(201);
  });

  /* ---------- Technician draft, attachments, unassessed readings ---------- */
  it('progress is saved on the server for the assigned technician only', async () => {
    const tech1 = await w.as('tech1');
    expect((await tech1.put(`/jobs/${jobA}/draft`, { form: { findings: 'half done' }, chosen: [], step: 'readings' })).status).toBe(200);
    const got = (await tech1.get(`/jobs/${jobA}/draft`)).body;
    expect(got.draft.payload.form.findings).toBe('half done');
    expect([403, 404]).toContain((await (await w.as('tech2')).put(`/jobs/${jobA}/draft`, { form: {} })).status);
  });

  it('original analyzer output (CSV) is kept byte-for-byte and only as instrument output', async () => {
    const tech1 = await w.as('tech1');
    const csv = Buffer.from('parameter,value\nflow_100,99.2\nflow_500,497.5\n', 'utf8');
    expect((await tech1.upload('job', jobA, csv, 'ida-export.csv', 'photo')).status).toBe(422);
    const up = await tech1.upload('job', jobA, csv, 'ida-export.csv', 'instrument_output');
    expect(up.status).toBe(201);
    expect(up.body.sha256).toBe(createHash('sha256').update(csv).digest('hex'));
    const dl = await tech1.get(`/files/${up.body.id}`);
    expect(dl.status).toBe(200);
    expect(Buffer.compare(Buffer.from(dl.body), csv)).toBe(0);
    expect(dl.raw.headers.get('content-disposition') ?? '').toContain('attachment');
    // A binary file named .csv is refused; an attachment is never an import (readings unchanged).
    expect((await tech1.upload('job', jobA, Buffer.from([0, 1, 2, 3]), 'bad.csv', 'instrument_output')).status).toBe(422);
    expect((await tech2Get(w, `/files/${up.body.id}`))).toBe(404);
  });

  it('a reading without Pass / Fail / N/A cannot be submitted', async () => {
    const tech1 = await w.as('tech1');
    const base = calibrationResult(w);
    const readings = (base.readings as any[]).map((r, i) => (i === 1 ? { ...r, result: undefined } : r));
    const r = await tech1.post(`/jobs/${jobA}/submit`, { ...base, readings });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('not assessed');
    expect((await tech1.post(`/jobs/${jobA}/submit`, base)).status).toBe(200);
    // Submitting clears the draft.
    expect((await tech1.get(`/jobs/${jobA}/draft`)).body.draft).toBeNull();
  });

  /* ---------- Review → issuance by scope ---------- */
  it('issuing needs a signatory scope: the manager title alone does not sign', async () => {
    await (await w.as('reviewer')).post(`/jobs/${jobA}/review`, { decision: 'approve' });
    expect((await (await w.as('tech1')).post(`/jobs/${jobA}/issue-document`, {})).status).toBe(403);
    expect((await (await w.as('ops')).post(`/jobs/${jobA}/issue-document`, {})).status).toBe(403);
    expect((await (await w.as('signatory')).post(`/jobs/${jobA}/issue-document`, {})).status).toBe(201);
  });
});

async function tech2Get(w: World, path: string) {
  return (await (await w.as('tech2')).get(path)).status;
}

