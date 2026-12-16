import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, makeWorld, type World } from './helpers';

/** docs/25: preparation, scheduling from the job, reassignment and handover, request-level messages, unit intake and return. */

async function jobs(w: World, lines: { pump: number; service_type?: string; location?: string }[]) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    channel: 'phone',
    channel_evidence: 'Call log (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain,
    description: 'Operations test (fictional)',
    lines: lines.map((l) => ({ equipment_id: w.fx.pumpsA[l.pump], service_type: l.service_type ?? 'calibration', service_location: l.location ?? 'on_site' })),
  });
  expect(r.status).toBe(201);
  const { jobIds, quotationId } = await authorizeByQuotation(w, r.body.id);
  return { requestId: r.body.id as string, jobIds, quotationId };
}

describe('assignment, reassignment requests and handovers', { timeout: 60_000 }, () => {
  it('assigns normally before the start; after it only the Service manager hands over, keeping the first technician’s work', async () => {
    const w = await makeWorld();
    const { jobIds } = await jobs(w, [{ pump: 0 }]);
    const id = jobIds[0]!;
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    const tech1 = await w.as('tech1');
    const tech2 = await w.as('tech2');
    expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech2 })).status).toBe(200);
    // Ordinary reassignment before the work starts; a stale expected assignee is refused (concurrent change).
    expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1, expected_assignee_user_id: w.fx.users.tech1 })).status).toBe(409);
    expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1, expected_assignee_user_id: w.fx.users.tech2 })).status).toBe(200);
    expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 })).body.existing).toBe(true);
    expect((await tech1.post(`/jobs/${id}/start`)).status).toBe(200);
    expect((await tech1.put(`/jobs/${id}/draft`, { v: 3, form: { findings: 'Half done by tech1 (fictional)' } })).status).toBe(200);

    // Started: no silent dropdown change, and the coordinator cannot hand over.
    const plain = await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech2 });
    expect(plain.status).toBe(409);
    expect(plain.body.error.message).toMatch(/hands it over/);
    expect((await coord.post(`/jobs/${id}/handover`, { to_user_id: w.fx.users.tech2, reason: 'x' })).status).toBe(403);
    expect((await coord.get(`/jobs/${id}`)).body.actions).toContain('request_reassignment');

    // The technician asks; a retry returns the same request; nothing changes yet.
    const ask = await tech1.post(`/jobs/${id}/reassignment-requests`, { reason_kind: 'emergency', reason: 'Family emergency (fictional)' });
    expect(ask.status).toBe(201);
    expect((await tech1.post(`/jobs/${id}/reassignment-requests`, { reason_kind: 'emergency', reason: 'again' })).body.id).toBe(ask.body.id);
    expect((await coord.post(`/jobs/${id}/reassignment-requests`, { reason_kind: 'other', reason: 'second' })).status).toBe(409);
    expect((await coord.get(`/jobs/${id}`)).body.job.assignee_user_id).toBe(w.fx.users.tech1);
    // Declining needs an explanation and only the Service manager decides.
    expect((await coord.post(`/jobs/${id}/reassignment-requests/${ask.body.id}/decline`, { note: 'no' })).status).toBe(403);
    expect((await ops.post(`/jobs/${id}/reassignment-requests/${ask.body.id}/decline`, { note: '' })).status).toBe(422);
    expect((await ops.post(`/jobs/${id}/reassignment-requests/${ask.body.id}/decline`, { note: 'Tomorrow is fine; finish then (fictional)' })).status).toBe(200);
    expect((await ops.post(`/jobs/${id}/reassignment-requests/${ask.body.id}/decline`, { note: 'again' })).status).toBe(409);

    // Asked again, then handed over with the remaining work.
    const ask2 = await tech1.post(`/jobs/${id}/reassignment-requests`, { reason_kind: 'unavailable', reason: 'On leave from tomorrow (fictional)' });
    expect(ask2.status).toBe(201);
    const h = await ops.post(`/jobs/${id}/handover`, { to_user_id: w.fx.users.tech2, reason: 'Leave approved (fictional)', remaining_work: 'Points 3 and 4, then submit', expected_assignee_user_id: w.fx.users.tech1 });
    expect(h.status).toBe(201);
    expect((await ops.post(`/jobs/${id}/handover`, { to_user_id: w.fx.users.tech2, reason: 'retry' })).body).toMatchObject({ id: h.body.id, existing: true });
    const d = (await ops.get(`/jobs/${id}`)).body;
    expect(d.job.assignee_user_id).toBe(w.fx.users.tech2);
    expect(d.reassignment_requests[0]).toMatchObject({ status: 'approved', handover_id: h.body.id });
    expect(d.handovers[0]).toMatchObject({ from_name: expect.any(String), remaining_work: 'Points 3 and 4, then submit', job_status: 'in_progress' });
    expect(d.handovers[0].outgoing_draft_saved_at).toBeTruthy();

    // The first technician keeps their draft and can read the job, but no longer works on it.
    expect((await tech1.get(`/jobs/${id}`)).status).toBe(200);
    expect((await tech1.get(`/jobs/${id}/draft`)).body.draft.payload.form.findings).toMatch(/tech1/);
    expect((await tech1.put(`/jobs/${id}/draft`, { v: 3 })).status).toBe(403);
    // The incoming technician reads the outgoing draft (read only); their own draft starts empty.
    expect((await tech2.get(`/jobs/${id}/handovers/${h.body.id}/draft`)).body.draft.payload.form.findings).toMatch(/tech1/);
    expect((await tech2.get(`/jobs/${id}/draft`)).body.draft).toBeNull();
  });

  it('a hold stays a hold; submitted work is never reassigned', async () => {
    const w = await makeWorld();
    const { jobIds } = await jobs(w, [{ pump: 1 }]);
    const id = jobIds[0]!;
    const coord = await w.as('coord');
    const ops = await w.as('ops');
    const tech1 = await w.as('tech1');
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech1.post(`/jobs/${id}/start`);
    expect((await tech1.post(`/jobs/${id}/hold`, { reason: 'unit_in_use', note: 'Unit in use on the ward (fictional)' })).status).toBe(200);
    const held = (await coord.get(`/jobs/${id}`)).body;
    expect(held.job.assignee_user_id).toBe(w.fx.users.tech1);
    expect(held.actions).not.toContain('assign');
    expect(held.reassignment_requests).toEqual([]);
    // While held, started work is still handed over (not assigned).
    expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech2 })).status).toBe(409);
    await w.db.tx((q) => q.query(`update service_jobs set status = 'awaiting_review' where id = $1`, [id]));
    expect((await ops.post(`/jobs/${id}/handover`, { to_user_id: w.fx.users.tech2, reason: 'x' })).status).toBe(409);
    expect((await tech1.post(`/jobs/${id}/reassignment-requests`, { reason_kind: 'other', reason: 'x' })).status).toBe(409);
  });
});

describe('scheduling from the job (one visit model)', { timeout: 60_000 }, () => {
  it('creates one visit, refuses a second date, adds and removes jobs, and locks the date once work starts', async () => {
    const w = await makeWorld();
    const { jobIds } = await jobs(w, [{ pump: 0 }, { pump: 1 }]);
    const [a, b] = jobIds as [string, string];
    const coord = await w.as('coord');
    const ctx = await coord.get(`/jobs/${a}/schedule-context`);
    expect(ctx.status).toBe(200);
    expect(ctx.body.unscheduled.map((x: any) => x.id)).toContain(b);
    expect((await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-01', job_ids: [a] })).status).toBe(422);
    expect((await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-09', planned_time: '25:00', job_ids: [a] })).status).toBe(422);
    const v = await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-09', planned_time: '08:30', job_ids: [a] });
    expect(v.status).toBe(201);
    // No second, conflicting visit for the same job.
    const dup = await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-10', job_ids: [a] });
    expect(dup.status).toBe(409);
    // The other job joins the same visit from its own page; moving the visit moves both.
    expect((await coord.post(`/visits/${v.body.id}/jobs`, { job_id: b })).status).toBe(200);
    expect((await coord.post(`/visits/${v.body.id}/reschedule`, { planned_date: '2026-12-11', planned_time: '13:00', reason: 'Client asked (fictional)' })).status).toBe(200);
    for (const id of [a, b]) expect((await coord.get(`/jobs/${id}`)).body.visit).toMatchObject({ number: v.body.number, planned_time: '13:00', jobs: expect.arrayContaining([expect.objectContaining({ id: a }), expect.objectContaining({ id: b })]) });
    // Taking one out before the start: ready to schedule again.
    expect((await coord.post(`/visits/${v.body.id}/jobs/${b}/remove`, { reason: 'Unit moved to another ward (fictional)' })).status).toBe(200);
    expect((await coord.get(`/jobs/${b}`)).body.job).toMatchObject({ status: 'ready_to_schedule', visit_id: null });
    // Work started on the remaining job: its visit date is fixed.
    await coord.post(`/jobs/${a}/assign`, { assignee_user_id: w.fx.users.tech1 });
    expect((await (await w.as('tech1')).post(`/jobs/${a}/start`)).status).toBe(200);
    expect((await coord.post(`/visits/${v.body.id}/reschedule`, { planned_date: '2026-12-12', reason: 'x' })).status).toBe(409);
    expect((await coord.post(`/visits/${v.body.id}/jobs/${a}/remove`, { reason: 'x' })).status).toBe(409);
    // A technician cannot schedule.
    expect((await (await w.as('tech1')).get(`/jobs/${a}/schedule-context`)).status).toBe(403);
  });
});

describe('request-level messages', { timeout: 60_000 }, () => {
  it('keeps the request as the context, links a job of it, and shows earlier job messages without moving them', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await jobs(w, [{ pump: 0 }]);
    const other = await jobs(w, [{ pump: 2 }]);
    const coord = await w.as('coord');
    const legacy = await coord.post('/correspondence', { job_id: jobIds[0], to: ['biomed@hospital-a.test'], subject: 'Earlier job message', body: 'Kept on the job (fictional)' });
    expect(legacy.status).toBe(201);
    const m = await coord.post('/correspondence', { request_id: requestId, job_id: jobIds[0], topic: 'scheduling', to: ['biomed@hospital-a.test'], subject: 'Visit date', body: 'Is Thursday possible? (fictional)' });
    expect(m.status).toBe(201);
    expect((await coord.post('/correspondence', { request_id: requestId, job_id: other.jobIds[0], to: [], subject: 'x', body: 'x' })).status).toBe(422);
    expect((await coord.post('/correspondence', { request_id: requestId, topic: 'gossip', to: [], subject: 'x', body: 'x' })).status).toBe(422);
    const thread = (await coord.get(`/correspondence?request_id=${requestId}`)).body.items;
    expect(thread.map((x: any) => x.subject)).toEqual(['Earlier job message', 'Visit date']);
    expect(thread[1]).toMatchObject({ topic: 'scheduling', job_number: expect.stringMatching(/^JOB-/), request_id: requestId });
    expect(thread[0]).toMatchObject({ request_id: null, job_id: jobIds[0] });
    expect((await coord.get(`/correspondence?job_id=${jobIds[0]}`)).body.items.length).toBe(2);
    expect((await (await w.as('tech1')).get(`/correspondence?request_id=${requestId}`)).status).toBe(403);
  });
});

describe('equipment intake and return per unit', { timeout: 60_000 }, () => {
  it('records one hand-over for the unit, refuses a second arrival, and blocks the return while work is in progress', async () => {
    const w = await makeWorld();
    const { jobIds } = await jobs(w, [{ pump: 0, location: 'provider_workshop' }, { pump: 0, service_type: 'electrical_safety', location: 'provider_workshop' }, { pump: 1 }]);
    const [cal, es, onSite] = jobIds as [string, string, string];
    const coord = await w.as('coord');
    const tech1 = await w.as('tech1');
    const units = (await coord.get('/custody/units')).body.items;
    const unit = units.find((x: any) => x.equipment_id === w.fx.pumpsA[0]);
    expect(unit).toMatchObject({ state: 'expected' });
    expect(unit.jobs.map((j: any) => j.id).sort()).toEqual([cal, es].sort());
    // On-site work never appears as an expected arrival and cannot get custody events.
    expect(units.some((x: any) => x.equipment_id === w.fx.pumpsA[1])).toBe(false);
    expect((await coord.post(`/jobs/${onSite}/custody`, { kind: 'received_from_client', at: '2026-12-07T01:00:00Z', counterparty_name: 'Nurse (fictional)' })).status).toBe(422);
    // One intake for both jobs: one slip, one movement.
    const at = '2026-12-07T01:30:00Z';
    expect((await tech1.post(`/custody/units/${w.fx.pumpsA[0]}/intake`, { job_ids: [cal, es], at, counterparty_name: 'x' })).status).toBe(403);
    const intake = await coord.post(`/custody/units/${w.fx.pumpsA[0]}/intake`, { job_ids: [cal, es], at, counterparty_name: 'Rene Requester (fictional)', condition: 'Housing scratched', accessories: 'Power cord' });
    expect(intake.status).toBe(201);
    const ev = await w.db.tx((q) => q.query<{ movement_id: string }>('select movement_id from custody_events where equipment_id = $1', [w.fx.pumpsA[0]]));
    expect(ev.length).toBe(2);
    expect(new Set(ev.map((e) => e.movement_id)).size).toBe(1);
    const slips = await w.db.tx((q) => q.query(`select 1 from documents where kind = 'receiving_slip'`));
    expect(slips.length).toBe(1);
    // A second physical arrival of the same unit is refused, by the unit route and by the per-job route.
    expect((await coord.post(`/custody/units/${w.fx.pumpsA[0]}/intake`, { job_ids: [cal], at, counterparty_name: 'x' })).status).toBe(409);
    expect((await coord.get('/custody/units?state=in_custody')).body.items.map((x: any) => x.equipment_id)).toContain(w.fx.pumpsA[0]);
    // Work in progress blocks the return.
    await coord.post(`/jobs/${cal}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech1.post(`/jobs/${cal}/start`);
    const blocked = await coord.post(`/custody/units/${w.fx.pumpsA[0]}/return`, { at: '2026-12-07T01:50:00Z', counterparty_name: 'x' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/in progress/);
  });

  it('pull-out of on-site work needs the client approver; back on site needs the unit returned', async () => {
    const w = await makeWorld();
    const { jobIds } = await jobs(w, [{ pump: 2 }]);
    const id = jobIds[0]!;
    const coord = await w.as('coord');
    const base = { to_location: 'provider_workshop', channel: 'email', decision_date: '2026-12-07', reason: 'Fault cannot be fixed on site (fictional)' };
    expect((await coord.post(`/jobs/${id}/arrangement-change`, base)).status).toBe(422);
    expect((await coord.post(`/jobs/${id}/arrangement-change`, { ...base, authority_id: w.fx.authorities['aRequester:requester'] })).status).toBe(422);
    expect((await coord.post(`/jobs/${id}/arrangement-change`, { ...base, authority_id: w.fx.authorities['aApprover:approver'] })).status).toBe(200);
    const d = (await coord.get(`/jobs/${id}`)).body;
    expect(d.job.service_location).toBe('provider_workshop');
    expect(d.arrangement_changes[0]).toMatchObject({ from_location: 'on_site', to_location: 'provider_workshop' });
    expect((await coord.post(`/custody/units/${w.fx.pumpsA[2]}/intake`, { job_ids: [id], at: '2026-12-07T01:30:00Z', counterparty_name: 'Ward nurse (fictional)' })).status).toBe(201);
    expect((await coord.post(`/jobs/${id}/arrangement-change`, { ...base, to_location: 'on_site' })).status).toBe(409);
    expect((await (await w.as('tech1')).post(`/jobs/${id}/arrangement-change`, { ...base, authority_id: w.fx.authorities['aApprover:approver'] })).status).toBe(403);
  });
});
