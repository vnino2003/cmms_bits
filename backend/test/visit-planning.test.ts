import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, makeWorld, type World } from './helpers';

/*
 * docs/35 — planning a Service Request: SR workspace, bulk planning (preview → per-record actions), visit confirmation,
 * the Service Sheet rule (technician + ONE confirmed visit), sheet freshness after plan changes, the on-site start
 * window, early starts, splitting a visit, visit history and permissions. Fictional data; fixed clock 2026-12-07.
 */
const TODAY = '2026-12-07';

/** One request, four on-site jobs: calibration ×3 and PM ×1 (different checklists). */
async function mixedRequest(w: World) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain, description: 'Calibration and PM (fictional)',
    lines: [
      { equipment_id: w.fx.pumpsA[0], service_type: 'calibration', service_location: 'on_site' },
      { equipment_id: w.fx.pumpsA[1], service_type: 'calibration', service_location: 'on_site' },
      { equipment_id: w.fx.pumpsA[2], service_type: 'pm', service_location: 'on_site' },
      { equipment_id: w.fx.pumpsA[3], service_type: 'calibration', service_location: 'on_site' },
    ],
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  return { requestId: r.body.id as string, jobIds };
}
const visitFor = async (w: World, jobIds: string[], date = TODAY) => {
  const r = await (await w.as('coord')).post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: date, job_ids: jobIds });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const assign = async (w: World, ids: string[], who: 'tech1' | 'tech2' = 'tech1') => {
  const coord = await w.as('coord');
  for (const id of ids) expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users[who] })).status).toBe(200);
};

describe('visit planning and readiness (docs/35)', { timeout: 180_000 }, () => {
  it('Service Sheet needs a technician and ONE confirmed visit: missing, tentative, confirmed, cancelled, different visits', async () => {
    const w = await makeWorld({ confirmedVisitBeforeStart: false, signedSheetBeforeSubmit: false });
    const { jobIds } = await mixedRequest(w);
    const [a, b, c, d] = jobIds as [string, string, string, string];
    const coord = await w.as('coord');
    // No technician, no visit.
    let r = await coord.post('/completion/service-sheets', { job_ids: [a] });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/No technician assigned/);
    expect(r.body.error.message).toMatch(/Not on a visit/);
    await assign(w, [a, b, c]);
    // Several jobs sharing NO visit do not qualify either.
    r = await coord.post('/completion/service-sheets', { job_ids: [a, b] });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/Not on a visit/);
    // Tentative visit.
    const v1 = await visitFor(w, [a, b, c], '2026-12-10');
    r = await coord.post('/completion/service-sheets', { job_ids: [a, b, c] });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/tentative: confirm the visit first/);
    const cand = (await coord.get(`/completion/service-sheets/candidates/${a}`)).body.items;
    expect(cand.find((x: any) => x.id === a).suggested).toBe(false);
    // A technician cannot confirm; a client confirmation needs the contact's name.
    expect((await (await w.as('tech1')).post(`/visits/${v1}/confirm`, { basis: 'provider_schedule' })).status).toBe(403);
    expect((await coord.post(`/visits/${v1}/confirm`, { basis: 'client_phone' })).status).toBe(422);
    expect((await coord.post(`/visits/${v1}/confirm`, { basis: 'client_phone', client_contact_name: 'Rene Requester', note: 'Agreed 9:00 (fictional)' })).status).toBe(200);
    // Confirmed: one sheet covers the three jobs with different services (calibration + PM).
    r = await coord.post('/completion/service-sheets', { job_ids: [a, b, c] });
    expect(r.status).toBe(201);
    const sheetFile = r.body.file_id as string;
    // PDF: the assigned technician and the office may open it; another technician may not.
    expect((await (await w.as('tech1')).get(`/files/${sheetFile}`)).status).toBe(200);
    expect((await coord.get(`/files/${sheetFile}`)).status).toBe(200);
    expect([403, 404]).toContain((await (await w.as('tech2')).get(`/files/${sheetFile}`)).status);
    // Different visits cannot share one sheet.
    await assign(w, [d], 'tech2');
    const v2 = await visitFor(w, [d], '2026-12-11');
    await coord.post(`/visits/${v2}/confirm`, { basis: 'provider_schedule' });
    r = await coord.post('/completion/service-sheets', { job_ids: [a, d], reason: 'test' });
    expect(r.status).toBe(422);
    // Cancelled visit: its jobs go back to ready to schedule and no longer qualify.
    expect((await coord.post(`/visits/${v2}/cancel`, { reason: 'Client closed the ward that day (fictional)' })).status).toBe(200);
    const dj = (await coord.get(`/jobs/${d}`)).body.job;
    expect(dj.status).toBe('ready_to_schedule');
    expect(dj.visit_id).toBeNull();
    r = await coord.post('/completion/service-sheets', { job_ids: [d] });
    expect(r.status).toBe(422);
    const ev = (await coord.get(`/visits/${v2}/events`)).body.items.map((e: any) => e.kind);
    expect(ev).toEqual(['created', 'confirmed', 'cancelled']);
  });

  it('schedule changes: reschedule makes the visit tentative and the unsigned sheet outdated; a signed sheet is never rewritten', async () => {
    const w = await makeWorld({ confirmedVisitBeforeStart: false, signedSheetBeforeSubmit: false });
    const { requestId, jobIds } = await mixedRequest(w);
    const [a, b, c, d] = jobIds as [string, string, string, string];
    await assign(w, [a, b, c, d]);
    const coord = await w.as('coord');
    const v = await visitFor(w, [a, b], '2026-12-09');
    await coord.post(`/visits/${v}/confirm`, { basis: 'provider_schedule' });
    const s1 = await coord.post('/completion/service-sheets', { job_ids: [a, b] });
    expect(s1.status).toBe(201);
    let ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    expect(ws.items.find((i: any) => i.id === a).sheet.state).toBe('current');
    // Moving the date: the confirmation was for the old date.
    expect((await coord.post(`/visits/${v}/reschedule`, { planned_date: '2026-12-10', reason: 'Client asked for Thursday (fictional)' })).status).toBe(200);
    ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    const ia = ws.items.find((i: any) => i.id === a);
    expect(ia.visit.state).toBe('Tentative');
    expect(ia.sheet.state).toBe('outdated');
    expect(ia.sheet.reasons.join(' ')).toMatch(/moved from 2026-12-09 to 2026-12-10/);
    expect(ia.next.key).toBe('confirm');
    // Confirm again and prepare a new version: the old one is kept (void, replaced) in the history.
    await coord.post(`/visits/${v}/confirm`, { basis: 'client_email', client_contact_name: 'Rene Requester' });
    const s2 = await coord.post('/completion/service-sheets', { job_ids: [a, b] });
    expect(s2.status).toBe(201);
    const forms = (await coord.get(`/jobs/${a}`)).body.completion.filter((f: any) => f.kind === 'service_sheet');
    expect(forms.map((f: any) => f.number)).toEqual(expect.arrayContaining([s1.body.number, s2.body.number]));
    // The client signs s2; then another job joins the visit: s2 stays signed and does not cover it.
    const scan = await coord.upload('completion_form', s2.body.id, Buffer.concat([PDF_BYTES, Buffer.from('% signed s2')]), 'signed.pdf', 'signed_completion');
    expect((await coord.post(`/completion/forms/${s2.body.id}/evidence`, { file_id: scan.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer', signed_date: TODAY, received_via: 'office' })).status).toBe(201);
    expect((await coord.post(`/visits/${v}/jobs`, { job_id: c })).status).toBe(200);
    ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    const sa = ws.items.find((i: any) => i.id === a).sheet;
    expect(sa.state).toBe('signed');
    expect(sa.uncovered).toContain(ws.items.find((i: any) => i.id === c).number);
    expect(ws.items.find((i: any) => i.id === c).next.key).toBe('sheet');
    // A signed sheet's signature never moves to the new job.
    const cs = (await coord.get(`/jobs/${c}`)).body.completion.filter((f: any) => f.kind === 'service_sheet');
    expect(cs).toHaveLength(0);
    void d;
  });

  it('start window: tentative refused, before the date refused, authorized early start with reason, never automatic', async () => {
    const w = await makeWorld({ confirmedVisitBeforeStart: false, signedSheetBeforeSubmit: false });
    const { jobIds } = await mixedRequest(w);
    const [a, b] = jobIds as [string, string];
    await assign(w, [a, b]);
    const coord = await w.as('coord');
    const tech = await w.as('tech1');
    // Assignment alone is not enough on site.
    let r = await tech.post(`/jobs/${a}/start`);
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/Not on a visit/);
    const v = await visitFor(w, [a, b], '2026-12-09');
    r = await tech.post(`/jobs/${a}/start`);
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/tentative/);
    await coord.post(`/visits/${v}/confirm`, { basis: 'provider_schedule' });
    r = await tech.post(`/jobs/${a}/start`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('before_visit_window');
    // The date arriving does not start anything by itself.
    w.clock.now = new Date('2026-12-09T01:00:00Z');
    const [jb] = await w.db.tx((q) => q.query<{ status: string }>('select status from service_jobs where id = $1', [b]));
    expect(jb!.status).toBe('scheduled');
    w.clock.now = new Date('2026-12-07T02:00:00Z');
    // Early start: office only, with a reason; recorded on the visit and the job.
    expect((await tech.post(`/visits/${v}/early-start`, { reason: 'Team already on site for another request' })).status).toBe(403);
    expect((await coord.post(`/visits/${v}/early-start`, { reason: 'short' })).status).toBe(422);
    expect((await coord.post(`/visits/${v}/early-start`, { reason: 'Team already on site for another request (fictional)' })).status).toBe(200);
    expect((await tech.post(`/jobs/${a}/start`)).status).toBe(200);
    const evs = (await coord.get(`/jobs/${a}`)).body.events ?? (await coord.get(`/history/job/${a}`)).body.items;
    expect(JSON.stringify(evs)).toMatch(/Early start allowed/);
    // A started job keeps its visit date: the visit cannot be cancelled with it.
    expect((await coord.post(`/visits/${v}/cancel`, { reason: 'test' })).status).toBe(409);
  });

  it('bulk planning: preview explains each job, checklists are never forced, split keeps history; workspace counts and permissions', async () => {
    const w = await makeWorld({ confirmedVisitBeforeStart: false, signedSheetBeforeSubmit: false });
    const { requestId, jobIds } = await mixedRequest(w);
    const [a, b, c, d] = jobIds as [string, string, string, string];
    const coord = await w.as('coord');
    // Workspace: four jobs, all still to plan (no technician); several stages are counted side by side.
    let ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    expect(ws.items).toHaveLength(4);
    expect(ws.counts.to_plan).toBe(4);
    expect(ws.items.every((i: any) => i.next.key === 'assign' && i.next.mine)).toBe(true);
    expect(ws.technicians.map((t: any) => t.id)).toContain(w.fx.users.tech1);
    // The calibration checklist fits the three calibration jobs, not the PM job.
    const cal = ws.checklists.find((p: any) => p.id === w.fx.procCal);
    expect(cal.fits.sort()).toEqual([a, b, d].sort());
    let p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: [a, c], action: 'checklist', procedure_id: w.fx.procCal })).body;
    expect(p.eligible).toBe(1);
    expect(p.items.find((i: any) => i.job_id === c).problems.join(' ')).toMatch(/different service type/);
    // The per-record endpoint refuses the unsuitable checklist too (nothing silently applied).
    expect((await coord.post(`/jobs/${c}/procedure`, { procedure_id: w.fx.procCal })).status).toBe(422);
    // Assign preview, then assign through the job endpoint.
    p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: jobIds, action: 'assign', assignee_user_id: w.fx.users.tech1, planned_date: TODAY })).body;
    expect(p.eligible).toBe(4);
    await assign(w, jobIds);
    // Schedule preview for one visit; then the visit; then split two jobs to another date.
    p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: jobIds, action: 'schedule', planned_date: '2026-12-09' })).body;
    expect(p.eligible).toBe(4);
    const v = await visitFor(w, jobIds, '2026-12-09');
    ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    expect(ws.counts.tentative).toBe(4);
    p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: [a], action: 'schedule', planned_date: '2026-12-10' })).body;
    expect(p.items[0].problems.join(' ')).toMatch(/Already in visit/);
    const split = await coord.post(`/visits/${v}/split`, { job_ids: [c, d], planned_date: '2026-12-12', planned_time: '13:00', reason: 'PM unit in use that morning (fictional)' });
    expect(split.status).toBe(201);
    ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    expect(ws.visits).toHaveLength(2);
    expect(ws.items.find((i: any) => i.id === c).visit_id).toBe(split.body.visit_id);
    expect(ws.items.find((i: any) => i.id === a).visit_id).toBe(v);
    expect((await coord.get(`/visits/${v}/events`)).body.items.map((e: any) => e.kind)).toContain('jobs_moved_out');
    expect(JSON.stringify((await coord.get(`/jobs/${c}`)).body)).toMatch(/Moved from visit/);
    // Confirm the first visit only: two jobs move on to the sheet, two stay tentative.
    await coord.post(`/visits/${v}/confirm`, { basis: 'provider_schedule' });
    ws = (await coord.get(`/planning/requests/${requestId}`)).body;
    expect(ws.counts.sheet).toBe(2);
    expect(ws.counts.tentative).toBe(2);
    p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: [a, b, c], action: 'sheet' })).body;
    expect(p.eligible).toBe(0);
    expect(p.items.find((i: any) => i.job_id === c).problems.join(' ')).toMatch(/tentative|several visits/);
    p = (await coord.post('/planning/preview', { request_id: requestId, job_ids: [a, b], action: 'sheet' })).body;
    expect(p.eligible).toBe(2);
    // Permissions: no SR workspace for technicians or signatories; no bulk preview for them either.
    expect((await (await w.as('tech1')).get(`/planning/requests/${requestId}`)).status).toBe(403);
    expect((await (await w.as('signatory')).post('/planning/preview', { request_id: requestId, job_ids: [a], action: 'assign' })).status).toBe(403);
    // Unconfirm: back to tentative with a reason (history kept).
    expect((await coord.post(`/visits/${v}/unconfirm`, { reason: 'Client asked to hold the date (fictional)' })).status).toBe(200);
    expect((await coord.get(`/planning/requests/${requestId}`)).body.counts.tentative).toBe(4);
  });
  it('role tasks: needs my action vs waiting, each record counted once, tentative visits to confirm, no reference records', async () => {
    const w = await makeWorld({ confirmedVisitBeforeStart: false, signedSheetBeforeSubmit: false });
    const { requestId, jobIds } = await mixedRequest(w);
    await assign(w, jobIds);
    await visitFor(w, jobIds.slice(0, 2), '2026-12-09');
    const coord = await w.as('coord');
    let ws = (await coord.get('/workspace')).body;
    const conf = ws.queues.find((q: any) => q.key === 'visits_to_confirm');
    expect(conf.mode).toBe('action');
    expect(conf.items.map((i: any) => i.to)).toContain(`/requests/${requestId}#planning`);
    for (const q of ws.queues) expect(['action', 'waiting']).toContain(q.mode);
    const sum = (m: string) => ws.queues.filter((q: any) => q.mode === m && q.key !== 'my_movements').reduce((n: number, q: any) => n + q.total, 0);
    expect(ws.summary.action).toBeGreaterThan(0);
    expect(ws.summary.action).toBeLessThanOrEqual(sum('action'));
    expect(ws.summary.waiting).toBeLessThanOrEqual(sum('waiting'));
    // Several roles: the same request/job may sit in several queues; the summary still counts it once.
    await w.db.tx((q) => q.query("insert into user_roles (user_id, role, basis) values ($1, 'service_manager', 'test: second designation')", [w.fx.users.coord]));
    w.signOutAll();
    const both = (await (await w.as('coord')).get('/workspace')).body;
    const keys = both.queues.map((q: any) => q.key);
    expect(new Set(keys).size).toBe(keys.length);
    const totalAction = both.queues.filter((q: any) => q.mode === 'action').reduce((n: number, q: any) => n + q.total, 0);
    expect(both.summary.action).toBeLessThanOrEqual(totalAction);
    expect(both.summary.action).toBeGreaterThanOrEqual(ws.summary.action);
    // Waiting views are someone else's step; a reviewer sees review as their action, not as waiting.
    const rev = (await (await w.as('reviewer')).get('/workspace')).body;
    expect(rev.queues.some((q: any) => q.key === 'waiting_review')).toBe(false);
    // Technicians: their own work only; no planning queues, no waiting views over other people.
    const tech = (await (await w.as('tech1')).get('/workspace')).body;
    expect(tech.queues.some((q: any) => q.key === 'visits_to_confirm' || q.mode === 'waiting')).toBe(false);
    // Confirming clears the task.
    const vid = (await coord.get(`/planning/requests/${requestId}`)).body.visits[0].id;
    await coord.post(`/visits/${vid}/confirm`, { basis: 'provider_schedule' });
    ws = (await coord.get('/workspace')).body;
    expect(ws.queues.find((q: any) => q.key === 'visits_to_confirm').total).toBe(0);
  });
});
