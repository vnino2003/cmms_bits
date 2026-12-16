import { beforeAll, describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/* Per-record history and the audit log as an investigation tool (docs/17 §6). Read-only views. */
describe('record history and audit log', () => {
  let w: World;
  let jobId: string;
  let jobNumber: string;
  let requestId: string;
  beforeAll(async () => {
    w = await makeWorld();
    // Quality manager limited to Hospital B: must not see Hospital A's history through the audit log or a record.
    await w.db.tx((q) => q.query('insert into user_client_scope (user_id, client_org_id) values ($1, $2)', [w.fx.users.quality, w.fx.orgB]));
    requestId = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, requestId);
    jobId = jobIds[0]!;
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobId}/start`);
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    const reviewer = await w.as('reviewer');
    await reviewer.post(`/jobs/${jobId}/review`, { decision: 'return', reason: 'Readings 3 and 4 swapped' });
    await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w));
    await reviewer.post(`/jobs/${jobId}/review`, { decision: 'approve' });
    jobNumber = (await coord.get(`/jobs/${jobId}`)).body.job.number;
  }, 90_000);

  it('a job timeline shows who, role, when, from → to and the reason, newest first', async () => {
    const h = await (await w.as('coord')).get(`/history/job/${jobId}`);
    expect(h.status).toBe(200);
    const items = h.body.items as any[];
    const times = items.map((x) => new Date(x.at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const returned = items.find((x) => x.action === 'job.review_return');
    expect(returned).toMatchObject({ reason: 'Readings 3 and 4 swapped', to: 'returned_for_correction' });
    expect(returned.actor_roles.length).toBeGreaterThan(0);
    expect(items.some((x) => x.action === 'job.review_approve' && x.to === 'reviewed')).toBe(true);
    expect(items.filter((x) => x.action === 'job.result_submitted')).toHaveLength(2);
    expect(items.every((x) => x.record.link_kind === 'job' || x.record.link_kind)).toBe(true);
  });

  it('history needs the same right as the record: other technicians and out-of-scope staff get 404', async () => {
    expect((await (await w.as('tech2')).get(`/history/job/${jobId}`)).status).toBe(404);
    expect((await (await w.as('quality')).get(`/history/job/${jobId}`)).status).toBe(404);
    expect((await (await w.as('quality')).get(`/history/request/${requestId}`)).status).toBe(404);
    expect((await (await w.as('coord')).get(`/history/nonsense/${jobId}`)).status).toBe(404);
  });

  it('request history includes its quotation and lines', async () => {
    const h = await (await w.as('coord')).get(`/history/request/${requestId}`);
    expect(h.status).toBe(200);
    const actions = (h.body.items as any[]).map((x) => x.action);
    expect(actions).toContain('request.submitted');
    expect(actions.some((a) => a.startsWith('quotation.'))).toBe(true);
  });

  it('audit log: filters by record number, kind, person and dates; paginated with a total', async () => {
    const ops = await w.as('ops');
    const byNumber = await ops.get(`/admin/audit?record=${jobNumber}`);
    expect(byNumber.status).toBe(200);
    expect(byNumber.body.total).toBeGreaterThan(3);
    expect(byNumber.body.items.every((x: any) => x.record_ref?.startsWith(jobNumber) || x.record_id === jobId)).toBe(true);
    expect(byNumber.body.items[0]).toMatchObject({ link_kind: 'job', link_id: jobId });
    const page2 = await ops.get(`/admin/audit?record_kind=job&page_size=10&page=2`);
    expect(page2.body.page).toBe(2);
    const reviewer = w.fx.users.reviewer;
    const byActor = await ops.get(`/admin/audit?actor=${reviewer}&action=job.`);
    expect(byActor.body.items.length).toBeGreaterThan(0);
    expect(byActor.body.items.every((x: any) => x.actor_user_id === reviewer && x.action.startsWith('job.'))).toBe(true);
    expect((await ops.get('/admin/audit?from=2000-01-01&to=2000-01-02')).body.total).toBe(0);
    expect((await ops.get('/admin/audit?from=yesterday')).status).toBe(422);
    const facets = await ops.get('/admin/audit/facets');
    expect(facets.body.kinds).toContain('job');
  });

  it('audit log respects client scope; CSV export needs audit.read and is itself audited', async () => {
    const scoped = await (await w.as('quality')).get(`/admin/audit?record=${jobNumber}`);
    expect(scoped.status).toBe(200);
    expect(scoped.body.total).toBe(0);
    expect((await (await w.as('coord')).get('/admin/audit/export.csv')).status).toBe(403);
    const ops = await w.as('ops');
    const csv = await ops.get(`/admin/audit/export.csv?record=${jobNumber}`);
    expect(csv.status).toBe(200);
    expect(csv.raw.headers.get('content-type')).toContain('text/csv');
    const exported = await ops.get('/admin/audit?action=audit.exported');
    expect(exported.body.items[0].data.filters).toEqual({ record: jobNumber });
  });
});
