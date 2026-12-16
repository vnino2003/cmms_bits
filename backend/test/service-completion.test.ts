import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/27: Service completion. Stages are derived from records; the assigned technician is the primary uploader,
 * the coordinator the backup; the Service manager reviews (never their own upload) and closes. A failed delivery
 * is not an arrival at the workshop. The schedule reads visits and movements from their own records.
 */

async function reviewedAndIssued(w: World, pumps = [0]) {
  const rid = await requestCalibration(w, pumps);
  const { jobIds } = await authorizeByQuotation(w, rid);
  const coord = await w.as('coord');
  const tech = await w.as('tech1');
  for (const id of jobIds) {
    await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech.post(`/jobs/${id}/start`);
    await tech.post(`/jobs/${id}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${id}/review`, { decision: 'approve' });
  }
  return { requestId: rid, jobIds };
}
const issue = async (w: World, id: string, amendment_reason?: string) => expect((await (await w.as('signatory')).post(`/jobs/${id}/issue-document`, amendment_reason ? { amendment_reason } : {})).status).toBe(201);
const stage = async (w: World, id: string) => (await (await w.as('coord')).get(`/jobs/${id}`)).body.completion_state;
const checks = { complete_page: true, matches_form_number: true, signature_and_date_present: true };
const signer = (w: World) => ({ signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer (fictional)', signed_date: '2026-12-07' });

describe('service completion stages and roles', { timeout: 60_000 }, () => {
  // docs/34: the completion-form process tests were retired with the form. The same rules for the signed Service Sheet
  // (technician upload, office backup channel, return for correction, independent review, never one's own upload) are
  // covered in service-sheet.test.ts.
  it('on-site jobs have no intake or return blockers; workshop jobs wait for the return', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const coord = await w.as('coord');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain,
      description: 'Workshop completion (fictional)', lines: [{ equipment_id: w.fx.pumpsA[2], service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const job = jobIds[0]!;
    const custody = await w.as('custody');
    await custody.post(`/custody/units/${w.fx.pumpsA[2]}/intake`, { job_ids: [job], at: '2026-12-07T01:00:00Z', counterparty_name: 'Ward nurse (fictional)' });
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${job}/start`);
    await tech.post(`/jobs/${job}/submit`, calibrationResult(w));
    await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' });
    await issue(w, job);
    const s = await stage(w, job);
    expect(s).toMatchObject({ stage: 'not_ready', role: 'coordinator' });
    expect(s.blockers.join(' ')).toContain('unit returned to the client');

    // On-site job of the same client: no return blocker at any point.
    const { jobIds: onsite } = await reviewedAndIssued(w, [3]);
    await issue(w, onsite[0]!);
    const o = await stage(w, onsite[0]!);
    // The signed sheet uploaded before submission waits for its review; nothing about a return.
    expect(o.stage).toBe('for_review');
    expect(o.blockers.join(' ')).not.toContain('return');
  });
});

describe('failed delivery: physical location is tracked, not assumed', { timeout: 60_000 }, () => {
  it('not delivered = still with the collector; back at the workshop is confirmed by receiving staff', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech2 = await w.as('tech2');
    const eq = w.fx.pumpsA[4]!;
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain,
      description: 'Failed delivery (fictional)', lines: [{ equipment_id: eq, service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const job = jobIds[0]!;
    await custody.post(`/custody/units/${eq}/intake`, { job_ids: [job], at: '2026-12-07T00:30:00Z', counterparty_name: 'Ward nurse (fictional)' });
    const dl = await coord.post('/movements', { direction: 'delivery', equipment_id: eq, confirm_unfinished_job_ids: [job], reason: 'Client needs it back unrepaired (fictional)', collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08' });
    expect(dl.status).toBe(201);
    await custody.post(`/movements/${dl.body.id}/dispatch`, { at: '2026-12-07T01:00:00Z' });
    // The attempt failed: the unit is with the collector, not at the workshop and not on the lab board.
    const nd = await tech2.post(`/movements/${dl.body.id}/not-delivered`, { reason: 'Ward closed, nobody to receive (fictional)', at: '2026-12-07T01:30:00Z' });
    expect(nd.status).toBe(200);
    expect(nd.body.status).toBe('returning');
    expect((await tech2.post(`/movements/${dl.body.id}/not-delivered`, { reason: 'retry', at: '2026-12-07T01:30:00Z' })).body.existing).toBe(true);
    const kinds = async () => (await w.db.tx((q) => q.query<{ kind: string }>('select kind from custody_events where equipment_id = $1 order by at, created_at', [eq]))).map((x) => x.kind);
    expect(await kinds()).toEqual(['received_from_client', 'dispatched_to_client']);
    expect((await coord.get('/lab')).body.items.find((x: any) => x.job_id === job)?.in_lab).toBe(false);
    const unit = (await coord.get('/custody/units')).body.items.find((x: any) => x.equipment_id === eq || x.id === eq);
    expect(unit.state).toBe('in_transit');
    // The collector cannot confirm the workshop arrival; nothing else can be arranged for the unit meanwhile.
    expect((await tech2.post(`/movements/${dl.body.id}/back-at-workshop`, { at: '2026-12-07T02:00:00Z' })).status).toBe(403);
    expect((await coord.post('/movements', { direction: 'delivery', equipment_id: eq, confirm_unfinished_job_ids: [job], reason: 'x' })).body.existing).toBe(true);
    // Receiving staff confirm it is back: its own custody kind, not a hand-over from the client, no slip.
    const slipsBefore = (await w.db.tx((q) => q.query(`select 1 from documents where kind = 'receiving_slip'`))).length;
    expect((await custody.post(`/movements/${dl.body.id}/back-at-workshop`, { at: '2026-12-07T00:50:00Z' })).status).toBe(422);
    expect((await custody.post(`/movements/${dl.body.id}/back-at-workshop`, { at: '2026-12-07T01:45:00Z', condition: 'As dispatched', notes: 'Back on shelf B (fictional)' })).status).toBe(200);
    expect((await custody.post(`/movements/${dl.body.id}/back-at-workshop`, { at: '2026-12-07T01:45:00Z' })).body.existing).toBe(true);
    expect(await kinds()).toEqual(['received_from_client', 'dispatched_to_client', 'returned_to_workshop']);
    expect((await w.db.tx((q) => q.query(`select 1 from documents where kind = 'receiving_slip'`))).length).toBe(slipsBefore);
    expect((await coord.get('/lab')).body.items.find((x: any) => x.job_id === job)?.in_lab).toBe(true);
    const m = (await coord.get(`/movements/${dl.body.id}`)).body;
    expect(m.movement).toMatchObject({ status: 'to_schedule', attempts: 1 });
    expect(m.events.map((e: any) => e.kind)).toEqual(['created', 'dispatched', 'not_delivered', 'back_at_workshop']);
    // The return is planned again and completes normally.
    expect((await coord.post(`/movements/${dl.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-09' })).status).toBe(200);
    expect((await custody.post(`/movements/${dl.body.id}/dispatch`, { at: '2026-12-07T01:50:00Z' })).status).toBe(200);
    expect((await tech2.post(`/movements/${dl.body.id}/deliver`, { at: '2026-12-07T01:58:00Z', client_person: 'Ward nurse (fictional)' })).status).toBe(200);
    expect((await kinds()).at(-1)).toBe('returned_to_client');
  });
});

describe('schedule: visits and logistics from their own records', { timeout: 60_000 }, () => {
  it('lists visits, pickups and deliveries together and warns about the same person twice', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const coord = await w.as('coord');
    const tech2 = await w.as('tech2');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain,
      description: 'Schedule (fictional)', lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'calibration', service_location: 'provider_workshop' }, { equipment_id: w.fx.pumpsA[1], service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const p1 = await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[0], job_ids: [jobIds[0]], collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08', planned_time: '09:00' });
    const p2 = await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[1], job_ids: [jobIds[1]] });
    const re = await coord.post(`/movements/${p2.body.id}/schedule`, { collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08', planned_time: '09:00' });
    expect(re.status).toBe(200);
    expect(re.body.warnings.join(' ')).toContain(`pickup ${p1.body.number}`);
    const items = (await coord.get('/schedule')).body.items;
    const both = items.filter((i: any) => [p1.body.id, p2.body.id].includes(i.id));
    expect(both.map((i: any) => i.kind)).toEqual(['pickup', 'pickup']);
    expect(both.every((i: any) => i.warnings.some((x: string) => x.includes('same time')))).toBe(true);
    expect(both[0].jobs[0].id).toBe(jobIds[0]);
    // The collector sees their own tasks; another technician sees none of them.
    expect((await tech2.get('/schedule')).body.items.filter((i: any) => i.kind !== 'visit').length).toBe(2);
    expect((await (await w.as('tech1')).get('/schedule')).body.items.filter((i: any) => i.kind !== 'visit').length).toBe(0);
    // No copy is made: the schedule has no table of its own.
    expect((await w.db.tx((q) => q.query(`select 1 from information_schema.tables where table_name in ('schedule_items','calendar_entries')`))).length).toBe(0);
    // Day check used by the dialogs.
    const day = (await coord.get(`/schedule/day?date=2026-12-08&user_ids=${w.fx.users.tech2}&site_id=${w.fx.siteAAnnex}&time=10:00`)).body;
    expect(day.warnings.join(' ')).toContain('Main');
  });
});
