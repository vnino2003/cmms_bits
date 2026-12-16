import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, makeWorld, type World } from './helpers';

/** docs/25 §7: pickup and return logistics, separate from the technical job. */

async function workshopJobs(w: World, lines: { pump: number; service_type?: string; location?: string }[]) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    channel: 'phone',
    channel_evidence: 'Call log (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain,
    description: 'Pickup test (fictional)',
    lines: lines.map((l) => ({ equipment_id: w.fx.pumpsA[l.pump], service_type: l.service_type ?? 'calibration', service_location: l.location ?? 'provider_workshop' })),
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  return { requestId: r.body.id as string, jobIds };
}

const lastKinds = (w: World, eq: string) =>
  w.db.tx((q) => q.query<{ kind: string; job_id: string; movement_id: string }>('select kind, job_id, movement_id from custody_events where equipment_id = $1 order by at, created_at', [eq]));

describe('pickup: planned, collected, received', { timeout: 60_000 }, () => {
  it('one pickup for two jobs on one unit; collection is not arrival; receiving writes the intake once', async () => {
    const w = await makeWorld();
    const { requestId, jobIds } = await workshopJobs(w, [{ pump: 0 }, { pump: 0, service_type: 'electrical_safety' }]);
    const [cal, es] = jobIds as [string, string];
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech1 = await w.as('tech1');
    const tech2 = await w.as('tech2');
    const eq = w.fx.pumpsA[0]!;

    // The job exists before the unit arrives and says so.
    expect((await coord.get(`/jobs/${cal}`)).body.readiness).toContain('The unit has not been received at the workshop');
    // A technician cannot arrange logistics.
    expect((await tech1.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: [cal] })).status).toBe(403);
    const pu = await coord.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: [cal, es], collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08', planned_time: '09:00', location: 'ICU biomed room', contact_name: 'Rene Requester (fictional)' });
    expect(pu.status).toBe(201);
    expect(pu.body.status).toBe('scheduled');
    // A repeated submission returns the pickup already open; one open movement per unit.
    expect((await coord.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: [cal] })).body).toMatchObject({ id: pu.body.id, existing: true });
    // The request shows its logistics task.
    expect((await coord.get(`/requests/${requestId}`)).body.movements.map((m: any) => m.id)).toEqual([pu.body.id]);

    // The collector sees the task, not the technical job; another technician sees neither.
    expect((await tech2.get(`/movements/${pu.body.id}`)).body.actions).toContain('collect');
    expect((await tech2.get(`/jobs/${cal}`)).status).toBe(404);
    expect((await tech1.get(`/movements/${pu.body.id}`)).status).toBe(404);
    expect((await tech1.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'x', serial_matches: true })).status).toBe(404);

    // Past dates are refused when re-planning; a change of an agreed date needs a reason.
    expect((await coord.post(`/movements/${pu.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-01' })).status).toBe(422);
    expect((await coord.post(`/movements/${pu.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-09' })).status).toBe(422);
    expect((await coord.post(`/movements/${pu.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-09', planned_time: '10:00', reason: 'Client asked to move it (fictional)' })).status).toBe(200);

    // Collected: in transit, not at the workshop (no custody event, not on the lab board, job still not ready).
    const col = await tech2.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'Rene Requester (fictional)', serial_seen: 'SN-A-0', serial_matches: true, condition: 'Clean', accessories: 'Power cord, pole clamp' });
    expect(col.status).toBe(200);
    expect((await tech2.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'again', serial_matches: true })).body.existing).toBe(true);
    expect(await lastKinds(w, eq)).toEqual([]);
    expect((await coord.get('/lab')).body.items.some((x: any) => x.job_id === cal)).toBe(false);
    expect((await coord.get(`/jobs/${cal}`)).body.readiness).toContain('The unit has not been received at the workshop');
    // Cancelling a unit already on the move is refused; a direct intake too.
    expect((await coord.post(`/movements/${pu.body.id}/cancel`, { reason: 'x' })).status).toBe(409);
    expect((await coord.post(`/custody/units/${eq}/intake`, { job_ids: [cal], at: '2026-12-07T01:30:00Z', counterparty_name: 'x' })).status).toBe(409);

    // Receiving: custody staff only, never before the collection, and recorded once.
    expect((await tech2.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:40:00Z', location: 'Workshop', serial_matches: true })).status).toBe(403);
    expect((await custody.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T00:40:00Z', location: 'Workshop', serial_matches: true })).status).toBe(422);
    const rec = await custody.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:45:00Z', location: 'Workshop bench 2', serial_matches: true, condition: 'Clean', accessories: 'Power cord, pole clamp' });
    expect(rec.status).toBe(200);
    expect(rec.body.slip.number).toMatch(/^RCV-/);
    expect((await custody.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:45:00Z', location: 'Workshop', serial_matches: true })).body.existing).toBe(true);
    const ev = await lastKinds(w, eq);
    expect(ev.map((e) => e.kind)).toEqual(['received_from_client', 'received_from_client']);
    expect(new Set(ev.map((e) => e.movement_id)).size).toBe(1);
    const m = (await coord.get(`/movements/${pu.body.id}`)).body.movement;
    // Actual times are kept separately: collected 09:00, received 09:45 Manila; the plan stays 2026-12-09.
    expect(m).toMatchObject({ status: 'received', planned_date: '2026-12-09', discrepancy_status: 'none' });
    expect(new Date(m.handover_at).toISOString()).toBe('2026-12-07T01:00:00.000Z');
    expect(new Date(m.workshop_at).toISOString()).toBe('2026-12-07T01:45:00.000Z');
    expect((await coord.get('/lab')).body.items.some((x: any) => x.job_id === cal)).toBe(true);
    expect((await coord.get(`/jobs/${cal}`)).body.readiness).not.toContain('The unit has not been received at the workshop');

    // A further authorized job for the unit already here joins the custody episode: no pickup, no new slip.
    const more = await workshopJobs(w, [{ pump: 0, service_type: 'pm' }]);
    const pm = more.jobIds[0]!;
    expect((await lastKinds(w, eq)).filter((e) => e.job_id === pm).map((e) => e.kind)).toEqual(['received_from_client']);
    expect((await w.db.tx((q) => q.query(`select 1 from documents where kind = 'receiving_slip'`))).length).toBe(1);
    expect((await coord.get(`/jobs/${pm}`)).body.readiness).not.toContain('The unit has not been received at the workshop');

    // Return: work not done needs each job confirmed and a reason; then dispatch (left the workshop) and delivery are separate.
    expect((await coord.post('/movements', { direction: 'delivery', equipment_id: eq, reason: 'x' })).status).toBe(422);
    const dl = await coord.post('/movements', { direction: 'delivery', equipment_id: eq, confirm_unfinished_job_ids: [cal, es, pm], reason: 'Client needs the pump back for an emergency (fictional)', collector_user_id: w.fx.users.tech2, planned_date: '2026-12-10' });
    expect(dl.status).toBe(201);
    expect((await custody.post(`/movements/${dl.body.id}/dispatch`, { at: '2026-12-07T02:00:00Z' })).status).toBe(200);
    expect((await coord.get('/lab')).body.items.find((x: any) => x.job_id === cal)?.in_lab).toBe(false);
    expect((await custody.post(`/movements/${dl.body.id}/deliver`, { at: '2026-12-07T02:00:00Z', client_person: 'x' })).status).toBe(403);
    const del = await tech2.post(`/movements/${dl.body.id}/deliver`, { at: '2026-12-07T02:00:00Z', client_person: 'Ward nurse (fictional)' });
    expect(del.status).toBe(200);
    const sets = await w.db.tx((q) => q.query(`select job_id from receipts where set_kind = 'unit_return' and job_id = any($1::uuid[])`, [[cal, es, pm]]));
    expect(sets.length).toBe(3);
    expect((await lastKinds(w, eq)).slice(-3).map((e) => e.kind)).toEqual(['returned_to_client', 'returned_to_client', 'returned_to_client']);
  });

  it('a failed pickup returns to planning; a cancelled one ends; a discrepancy stays visible with an owner', async () => {
    const w = await makeWorld();
    const { jobIds } = await workshopJobs(w, [{ pump: 1 }]);
    const coord = await w.as('coord');
    const tech2 = await w.as('tech2');
    const eq = w.fx.pumpsA[1]!;
    const pu = await coord.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: jobIds, collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08' });
    expect((await tech2.post(`/movements/${pu.body.id}/not-collected`, { reason: 'Unit in use in the ICU (fictional)' })).status).toBe(200);
    let m = (await coord.get(`/movements/${pu.body.id}`)).body;
    expect(m.movement).toMatchObject({ status: 'to_schedule', attempts: 1 });
    expect(m.events.map((e: any) => e.kind)).toEqual(['created', 'not_collected']);
    expect((await tech2.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'x', serial_matches: true })).status).toBe(409);
    await coord.post(`/movements/${pu.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08' });
    // Collected with a serial that does not match the record: flagged, not silently accepted.
    await tech2.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'Ward nurse (fictional)', serial_seen: 'SN-WRONG', serial_matches: false, accessories: 'Power cord' });
    m = (await coord.get(`/movements/${pu.body.id}`)).body;
    expect(m.movement).toMatchObject({ status: 'collected', discrepancy_status: 'open' });
    expect(m.movement.discrepancy_kinds).toContain('serial_mismatch');
    // Received anyway (the unit is physically here) with missing accessories: both facts kept, follow-up owner named.
    expect((await coord.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:30:00Z', location: 'Workshop', serial_matches: false, discrepancy_kinds: ['missing_accessories'] })).status).toBe(422);
    expect(
      (await coord.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:30:00Z', location: 'Workshop', serial_matches: false, accessories: '', discrepancy_kinds: ['missing_accessories'], discrepancy_note: 'Power cord listed at collection is missing', discrepancy_owner_user_id: w.fx.users.custody })).status,
    ).toBe(200);
    m = (await coord.get(`/movements/${pu.body.id}`)).body;
    expect(m.movement).toMatchObject({ status: 'received', discrepancy_status: 'open', discrepancy_owner_user_id: w.fx.users.custody, handover_accessories: 'Power cord', workshop_accessories: '' });
    const queues = (await (await w.as('custody')).get('/workspace')).body.queues;
    expect(queues.find((q: any) => q.key === 'movement_discrepancies').total).toBe(1);
    expect((await (await w.as('custody')).post(`/movements/${pu.body.id}/resolve-discrepancy`, { resolution: 'Client confirmed the cord stays with the ward (fictional)' })).status).toBe(200);

    // A second unit: cancelled before collection.
    const other = await workshopJobs(w, [{ pump: 2 }]);
    const c2 = await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[2], job_ids: other.jobIds });
    expect(c2.body.status).toBe('to_schedule');
    expect((await coord.post(`/movements/${c2.body.id}/cancel`, { reason: 'Client will bring the unit (fictional)' })).status).toBe(200);
    expect((await coord.post(`/custody/units/${w.fx.pumpsA[2]}/intake`, { job_ids: other.jobIds, at: '2026-12-07T01:30:00Z', counterparty_name: 'Ward nurse (fictional)' })).status).toBe(201);
  });

  it('same-person collection and receiving: two events, a recorded reason, or refused by policy', async () => {
    const w = await makeWorld();
    const { jobIds } = await workshopJobs(w, [{ pump: 0 }]);
    const coord = await w.as('coord');
    const eq = w.fx.pumpsA[0]!;
    const pu = await coord.post('/movements', { direction: 'pickup', equipment_id: eq, job_ids: jobIds, collector_user_id: w.fx.users.coord, planned_date: '2026-12-08' });
    expect((await coord.post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'Ward nurse (fictional)', serial_matches: true })).status).toBe(200);
    expect((await coord.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:30:00Z', location: 'Workshop', serial_matches: true })).status).toBe(422);
    await w.db.tx((q) => q.query(`insert into settings (key, value) values ('pickup_independent_receiving_required', 'true'::jsonb) on conflict (key) do update set value = excluded.value`));
    expect((await coord.get(`/movements/${pu.body.id}`)).body.actions).not.toContain('receive');
    expect((await coord.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:30:00Z', location: 'Workshop', serial_matches: true, same_person_reason: 'Alone at the office' })).status).toBe(403);
    await w.db.tx((q) => q.query(`update settings set value = 'false'::jsonb where key = 'pickup_independent_receiving_required'`));
    expect((await coord.post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:30:00Z', location: 'Workshop', serial_matches: true, same_person_reason: 'Only staff member on duty (fictional)' })).status).toBe(200);
    const m = (await coord.get(`/movements/${pu.body.id}`)).body;
    expect(m.movement).toMatchObject({ handover_by: w.fx.users.coord, workshop_by: w.fx.users.coord, same_person_reason: 'Only staff member on duty (fictional)' });
    expect(m.events.map((e: any) => e.kind)).toEqual(['created', 'collected', 'received']);
  });

  it('on-site work gets no pickup; the collector’s hand-over file is readable only by them and the office', async () => {
    const w = await makeWorld();
    const { jobIds } = await workshopJobs(w, [{ pump: 1, location: 'on_site' }]);
    const coord = await w.as('coord');
    expect((await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[1], job_ids: jobIds })).status).toBe(422);
    expect((await coord.get(`/jobs/${jobIds[0]}`)).body.readiness).not.toContain('The unit has not been received at the workshop');
    const ws = await workshopJobs(w, [{ pump: 0 }]);
    const pu = await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[0], job_ids: ws.jobIds, collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08' });
    const tech2 = await w.as('tech2');
    const up = await tech2.upload('unit_movement', pu.body.id, Buffer.from('%PDF-1.4\n% fictional signed hand-over\n%%EOF'), 'handover.pdf', 'handover');
    expect(up.status).toBe(201);
    expect((await tech2.get(`/files/${up.body.id}`)).status).toBe(200);
    expect((await (await w.as('tech1')).get(`/files/${up.body.id}`)).status).toBe(404);
    expect((await (await w.as('tech1')).upload('unit_movement', pu.body.id, Buffer.from('%PDF-1.4\n%%EOF'), 'x.pdf', 'handover')).status).toBe(403);
  });
});
