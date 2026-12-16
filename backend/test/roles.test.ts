import { beforeAll, describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/18: four roles. Former duties moved deliberately; review and signing are explicit authorizations
 * recorded by the System admin; a manager title grants neither; separation holds when a manager does a
 * job personally; quotation pricing approval is by policy, not for every quotation.
 */
describe('roles: moving retired holders; reviewer and signatory roles', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
  }, 60_000);

  it('a holder of a retired role keeps exactly their former access until the admin moves them, with a gains/losses preview', async () => {
    // Simulate an account from before the four-role model: Bea still holds the retired Billing officer role.
    await w.db.tx((q) => q.query(`update user_roles set role = 'billing' where user_id = $1`, [w.fx.users.billing]));
    w.signOutAll();
    const bea = await w.as('billing');
    const me = (await bea.get('/me')).body;
    expect(me.roles).toEqual(['billing']);
    expect(me.permissions).toContain('billing.manage');
    expect(me.permissions).not.toContain('quotations.manage'); // nothing granted silently

    const admin = await w.as('admin');
    expect((await (await w.as('coord')).get(`/admin/users/${w.fx.users.billing}/move-preview`)).status).toBe(403);
    const p = (await admin.get(`/admin/users/${w.fx.users.billing}/move-preview`)).body;
    expect(p.retired).toEqual(['billing']);
    expect(p.suggested_roles).toEqual(['coordinator']);
    expect(p.gains).toContain('quotations.manage');
    expect(p.loses).toEqual([]);
    expect((await admin.post(`/admin/users/${w.fx.users.billing}/move-role`, { roles: ['coordinator'], basis: '' })).status).toBe(422);
    expect((await admin.post(`/admin/users/${w.fx.users.billing}/move-role`, { roles: ['coordinator'], basis: 'Office order 2026-12 (fictional)' })).status).toBe(200);
    w.signOutAll();
    expect((await (await w.as('billing')).get('/me')).body.roles).toEqual(['coordinator']);
    const [a] = await w.db.tx((q) => q.query<{ data: any }>(`select data from audit_logs where action = 'user.role_moved' and record_id = $1`, [w.fx.users.billing]));
    expect(a!.data).toMatchObject({ before: ['billing'], after: ['coordinator'] });
  });

  it('Technical reviewer is a role (docs/20): granted by the System admin with a basis, never to oneself; a manager title alone does not review', async () => {
    const admin = await w.as('admin');
    expect((await w.as('reviewer').then((r) => r.get('/me'))).body.permissions).toContain('jobs.review');
    expect((await (await w.as('ops')).get('/me')).body.permissions).not.toContain('jobs.review');
    // The old authorization route answers clearly instead of granting.
    expect((await admin.post(`/admin/users/${w.fx.users.ops}/review-authorization`, { basis: 'Office order (fictional)' })).status).toBe(422);
    // Granting the role needs a basis; nobody changes their own roles.
    expect((await admin.put(`/admin/users/${w.fx.users.ops}/roles`, { roles: ['service_manager', 'reviewer'], basis: '' })).status).toBe(422);
    expect((await admin.put(`/admin/users/${w.fx.users.admin}/roles`, { roles: ['provider_admin', 'reviewer'], basis: 'Self' })).status).toBe(403);
    expect((await (await w.as('reviewer')).put(`/admin/users/${w.fx.users.ops}/roles`, { roles: ['service_manager', 'reviewer'], basis: 'x' })).status).toBe(403);
    expect((await admin.put(`/admin/users/${w.fx.users.ops}/roles`, { roles: ['service_manager', 'reviewer'], basis: 'Office order (fictional)' })).status).toBe(200);
    w.signOutAll();
    expect((await (await w.as('ops')).get('/me')).body.permissions).toContain('jobs.review');
    expect((await (await w.as('admin')).put(`/admin/users/${w.fx.users.ops}/roles`, { roles: ['service_manager'], basis: '' })).status).toBe(200);
    w.signOutAll();
    expect((await (await w.as('ops')).get('/me')).body.permissions).not.toContain('jobs.review');
  });

  it('Authorized signatory is a role that comes with its signing scope; removing the role revokes the scope', async () => {
    const admin = await w.as('admin');
    const scopes = () => w.db.tx((q) => q.query<{ doc_kind: string }>('select doc_kind from signatory_scopes where user_id = $1 and revoked_at is null order by doc_kind', [w.fx.users.custody]));
    expect((await admin.put(`/admin/users/${w.fx.users.custody}/roles`, { roles: ['coordinator', 'signatory'], basis: 'Signatory designation (fictional)' })).status).toBe(200);
    expect((await scopes()).map((x) => x.doc_kind)).toEqual(['calibration_certificate', 'service_report', 'service_summary', 'test_report']);
    w.signOutAll();
    expect((await (await w.as('custody')).get('/me')).body.permissions).toContain('documents.issue');
    // A scope is recorded only for a holder of the role.
    expect((await (await w.as('admin')).post(`/admin/users/${w.fx.users.ops}/signatory-scopes`, { doc_kind: 'test_report', basis: 'x' })).status).toBe(422);
    expect((await (await w.as('admin')).put(`/admin/users/${w.fx.users.custody}/roles`, { roles: ['coordinator'], basis: '' })).status).toBe(200);
    expect(await scopes()).toEqual([]);
    w.signOutAll();
    expect((await (await w.as('custody')).get('/me')).body.permissions).not.toContain('documents.issue');
  });
});

describe('separation of duties when one person holds several roles', () => {
  it('a manager who is also a signatory and did the job cannot issue its document', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    expect((await admin.put(`/admin/users/${w.fx.users.ops}/roles`, { roles: ['service_manager', 'signatory'], basis: 'Office order (fictional)' })).status).toBe(200);
    const rid = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    const job = jobIds[0]!;
    // Oscar (Service manager and Authorized signatory) does the calibration personally.
    expect((await (await w.as('coord')).post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.ops })).status).toBe(200);
    const oscar = await w.as('ops');
    expect((await oscar.post(`/jobs/${job}/start`)).status).toBe(200);
    expect((await oscar.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200);
    // Reviewed independently by Rita, then Oscar may not issue his own work; Sergio (another signatory) can.
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await oscar.post(`/jobs/${job}/issue-document`, {})).status).toBe(403);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
    // The coordinator never closes.
    expect((await (await w.as('coord')).post(`/jobs/${job}/close`)).status).toBe(403);
  }, 90_000);
});

describe('four roles: quotation pricing approval by policy', () => {
  it('within policy the coordinator issues directly; a large discount needs the Service manager, never the preparer', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const rid = await requestCalibration(w, [0, 1]);
    expect((await coord.post(`/requests/${rid}/scope`)).status).toBe(200);
    const q = await coord.post(`/quotations/from-request/${rid}`, {});
    const rev = (await coord.get(`/quotations/${q.body.id}`)).body.revisions[0];
    const edit = (discount_cents: number) =>
      coord.put(`/quotations/revisions/${rev.id}`, {
        valid_until: '2026-12-31',
        terms: '50% upon acceptance (fictional)',
        discount_cents,
        lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 250000 })),
      });
    // 20% discount on a ₱5,000 subtotal: above the default 10% → approval needed, and the reason is shown.
    expect((await edit(100000)).status).toBe(200);
    const d = (await coord.get(`/quotations/${q.body.id}`)).body.revisions[0];
    expect(d.approval_reason).toMatch(/Discount above 10%/);
    const blocked = await coord.post(`/quotations/revisions/${rev.id}/issue`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain('pricing approval');
    expect((await coord.post(`/quotations/revisions/${rev.id}/submit-internal`)).status).toBe(200);
    // A technician cannot approve; the manager can.
    expect((await (await w.as('tech1')).post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: '' })).status).toBe(403);
    expect((await (await w.as('ops')).post(`/quotations/revisions/${rev.id}/internal-decision`, { decision: 'approve', note: 'Long-term client (fictional)' })).status).toBe(200);
    expect((await coord.post(`/quotations/revisions/${rev.id}/issue`)).status).toBe(200);
    // Issuing is not acceptance: no job exists until the client's decision is recorded.
    const req = (await coord.get(`/requests/${rid}`)).body;
    expect(req.lines.every((l: any) => !l.job_id)).toBe(true);
  }, 90_000);

  it('a small discount is issued directly without approval', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const rid = await requestCalibration(w, [2]);
    await coord.post(`/requests/${rid}/scope`);
    const q = await coord.post(`/quotations/from-request/${rid}`, {});
    const rev = (await coord.get(`/quotations/${q.body.id}`)).body.revisions[0];
    await coord.put(`/quotations/revisions/${rev.id}`, {
      valid_until: '2026-12-31',
      terms: 'x',
      discount_cents: 10000,
      lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: 1, unit_price_cents: 250000 })),
    });
    expect((await coord.get(`/quotations/${q.body.id}`)).body.revisions[0].approval_reason).toBeNull();
    expect((await coord.post(`/quotations/revisions/${rev.id}/issue`)).status).toBe(200);
  }, 90_000);
});

describe('the procedure is decided on the request, not by the technician (docs/19)', () => {
  it('scope picks the one fitting procedure; the job carries it; the technician cannot change or override it', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const rid = await requestCalibration(w, [3]);
    const line = (await coord.get(`/requests/${rid}`)).body.lines[0];
    expect(line.procedure_options.map((p: any) => p.id)).toContain(w.fx.procCal);
    expect(line.procedure_suggested).toBe(w.fx.procCal);
    // A procedure of another service type is refused for the line.
    expect((await coord.put(`/requests/${rid}/lines/${line.id}/procedure`, { procedure_id: w.fx.procPm })).status).toBe(422);
    expect((await (await w.as('tech1')).put(`/requests/${rid}/lines/${line.id}/procedure`, { procedure_id: w.fx.procCal })).status).toBe(403);
    const { jobIds } = await authorizeByQuotation(w, rid);
    const job = (await coord.get(`/jobs/${jobIds[0]}`)).body.job;
    expect(job.procedure_id).toBe(w.fx.procCal);
    expect((await coord.get(`/requests/${rid}`)).body.lines[0].procedure_id).toBe(w.fx.procCal);

    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    expect((await tech.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: w.fx.procCal, client_agreed_interval: null })).status).toBe(403);
    await tech.post(`/jobs/${jobIds[0]}/start`);
    const other = await tech.post(`/jobs/${jobIds[0]}/submit`, { ...calibrationResult(w), procedure_id: w.fx.procPm });
    expect(other.status).toBe(422);
    expect((await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w))).status).toBe(200);
    // After submission the office can no longer change it either.
    expect((await coord.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: w.fx.procCal, client_agreed_interval: null })).status).toBe(409);
  }, 90_000);

  it('a new revision moves work that has not started; started work keeps the revision it used', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const rid = await requestCalibration(w, [4, 5]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await (await w.as('tech1')).post(`/jobs/${jobIds[0]}/start`);
    const p = (await coord.get('/procedures?service_type=calibration')).body.items.find((x: any) => x.id === w.fx.procCal);
    const reviewer = await w.as('reviewer');
    const rev = await reviewer.post('/procedures', { code: p.code, title: p.title, service_type: 'calibration', body: 'Rev 2 (fictional)', decision_rule: p.decision_rule, checklist: p.checklist });
    expect(rev.status).toBe(201);
    // A draft changes nothing until it is published.
    expect((await coord.get(`/jobs/${jobIds[1]}`)).body.job.procedure_id).toBe(w.fx.procCal);
    expect((await reviewer.post(`/procedures/${rev.body.id}/publish`, { change_note: 'Method text updated (fictional)' })).status).toBe(200);
    expect((await coord.get(`/jobs/${jobIds[0]}`)).body.job.procedure_id).toBe(w.fx.procCal);
    expect((await coord.get(`/jobs/${jobIds[1]}`)).body.job.procedure_id).toBe(rev.body.id);
  }, 90_000);
});
