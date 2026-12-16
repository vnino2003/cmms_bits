import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, makeWorld, requestCalibration, type World } from './helpers';

/** Service checklists (internally "procedures"): docs/21. */
const pumpModel = async (w: World) =>
  (await w.db.tx((q) => q.query<{ model_id: string }>('select model_id from client_equipment where id = $1', [w.fx.pumpsA[0]])))[0]!.model_id;

const template = (over: Record<string, unknown> = {}) => ({
  title: 'Checklist (fictional)',
  service_type: 'calibration',
  body: 'Fictional instructions.',
  decision_rule: 'Simple acceptance (fictional)',
  checklist: [{ key: 'visual', label: 'Visual inspection', kind: 'check', required: true }],
  ...over,
});

describe('service checklists are controlled by the Technical reviewer (docs/21)', () => {
  it('only the reviewer drafts and publishes; a draft is not used and a published version is never edited', async () => {
    const w = await makeWorld();
    for (const who of ['ops', 'coord', 'tech1'] as const) expect((await (await w.as(who)).post('/procedures', { ...template(), code: 'T-CAL-1' })).status).toBe(403);
    const reviewer = await w.as('reviewer');
    const d = await reviewer.post('/procedures', { ...template(), code: 'T-CAL-1', model_id: await pumpModel(w) });
    expect(d.status).toBe(201);
    expect(d.body.status).toBe('draft');
    // Others do not see drafts; nothing can be attached from a draft.
    expect((await (await w.as('coord')).get('/procedures')).body.items.some((p: any) => p.id === d.body.id)).toBe(false);
    expect((await reviewer.get('/procedures')).body.items.find((p: any) => p.id === d.body.id).status).toBe('draft');
    expect((await reviewer.put(`/procedures/${d.body.id}`, template({ title: 'Edited draft (fictional)' }))).status).toBe(200);
    expect((await reviewer.post('/procedures', { ...template(), code: 'T-CAL-1' })).status).toBe(409); // one draft at a time
    expect((await reviewer.post(`/procedures/${d.body.id}/publish`, {})).status).toBe(200);
    expect((await reviewer.put(`/procedures/${d.body.id}`, template())).status).toBe(409);
    // A later version needs a note saying what changed.
    const v2 = await reviewer.post('/procedures', { ...template(), code: 'T-CAL-1' });
    expect(v2.body.revision).toBe(2);
    expect((await reviewer.post(`/procedures/${v2.body.id}/publish`, {})).status).toBe(422);
    expect((await reviewer.post(`/procedures/${v2.body.id}/publish`, { change_note: 'Added a step (fictional)' })).status).toBe(200);
  }, 90_000);

  it('the most specific checklist is preselected; with several the office chooses; a job cannot start without one', async () => {
    const w = await makeWorld();
    const reviewer = await w.as('reviewer');
    const coord = await w.as('coord');
    const model = await pumpModel(w);
    const a = await reviewer.post('/procedures', { ...template(), code: 'T-CAL-MODEL-A', model_id: model });
    await reviewer.post(`/procedures/${a.body.id}/publish`, {});
    // One model checklist: it is preselected over the general one, and both are offered.
    let rid = await requestCalibration(w, [3]);
    let line = (await coord.get(`/requests/${rid}`)).body.lines[0];
    expect(line.procedure_state).toBe('preselected');
    expect(line.procedure_suggested).toBe(a.body.id);
    expect(line.procedure_options.map((p: any) => p.tier)).toEqual(['model', 'general']);
    // A second model checklist makes it ambiguous: the scope is accepted but the line and its job wait for a choice.
    const b = await reviewer.post('/procedures', { ...template(), code: 'T-CAL-MODEL-B', model_id: model });
    await reviewer.post(`/procedures/${b.body.id}/publish`, {});
    rid = await requestCalibration(w, [4]);
    line = (await coord.get(`/requests/${rid}`)).body.lines[0];
    expect(line.procedure_state).toBe('choose');
    const { jobIds } = await authorizeByQuotation(w, rid);
    let job = (await coord.get(`/jobs/${jobIds[0]}`)).body;
    expect(job.job.procedure_id).toBeNull();
    expect(job.readiness).toContain('No service checklist attached');
    expect(job.procedure_best.sort()).toEqual([a.body.id, b.body.id].sort());
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    expect((await tech.post(`/jobs/${jobIds[0]}/start`)).status).toBe(422);
    // A checklist written for another model does not fit.
    expect((await coord.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: w.fx.procPm })).status).toBe(422);
    expect((await coord.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: b.body.id })).status).toBe(200);
    job = (await coord.get(`/jobs/${jobIds[0]}`)).body;
    expect(job.readiness).toEqual([]);
    expect((await tech.post(`/jobs/${jobIds[0]}/start`)).status).toBe(200);
  }, 120_000);

  it('when none applies the office asks the reviewer; publishing the answer resolves the request', async () => {
    const w = await makeWorld();
    const reviewer = await w.as('reviewer');
    const coord = await w.as('coord');
    // The reviewer narrows the inspection checklist to defibrillators: no inspection checklist fits a pump any more.
    const narrowed = await reviewer.post('/procedures', { ...template({ service_type: 'inspection', checklist: [], equipment_category: 'Defibrillator' }), code: 'DEMO-INS-GEN' });
    await reviewer.post(`/procedures/${narrowed.body.id}/publish`, { change_note: 'For defibrillators only (fictional)' });
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain,
      description: 'Inspection (fictional)', lines: [{ equipment_id: w.fx.pumpsA[2], service_type: 'inspection', service_location: 'on_site' }],
    });
    const line = (await coord.get(`/requests/${r.body.id}`)).body.lines[0];
    expect(line.procedure_state).toBe('none');
    const scope = await coord.post(`/requests/${r.body.id}/scope`);
    expect(scope.body.procedure_gaps[0]).toMatch(/no published service checklist applies/);
    const ask = await coord.post('/procedures/requests', { kind: 'new', request_line_id: line.id, reason: 'Pumps need an inspection checklist (fictional)' });
    expect(ask.status).toBe(201);
    expect((await coord.post('/procedures/requests', { kind: 'new', request_line_id: line.id, reason: 'Again' })).status).toBe(409);
    const queue = (await reviewer.get('/workspace')).body.queues.find((x: any) => x.key === 'checklist_requests');
    expect(queue.total).toBe(1);
    // Only the reviewer answers a request for a new checklist.
    expect((await coord.post(`/procedures/requests/${ask.body.id}/resolve`, { decision: 'resolved', note: 'x' })).status).toBe(403);
    const p = await reviewer.post('/procedures', { ...template({ service_type: 'inspection', equipment_category: 'Infusion pump', checklist: [] }), code: 'T-INS-IP' });
    await reviewer.post(`/procedures/${p.body.id}/publish`, { resolves: [ask.body.id] });
    const req = (await reviewer.get('/procedures')).body.requests.find((x: any) => x.id === ask.body.id);
    expect(req.status).toBe('resolved');
    expect(req.result_procedure_id).toBe(p.body.id);
  }, 120_000);

  it('started work keeps its version; a change needs a reason; the technician reports a problem instead of editing', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const reviewer = await w.as('reviewer');
    const tech = await w.as('tech1');
    const rid = await requestCalibration(w, [4, 5]);
    const { jobIds } = await authorizeByQuotation(w, rid);
    for (const id of jobIds) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech.post(`/jobs/${jobIds[0]}/start`);
    // The technician cannot change the checklist or the office arrangements; they report a problem.
    expect((await tech.post(`/jobs/${jobIds[1]}/procedure`, { procedure_id: w.fx.procCal })).status).toBe(403);
    expect((await tech.put(`/jobs/${jobIds[1]}/arrangements`, { arrangements: 'x' })).status).toBe(403);
    const issue = await tech.post('/procedures/requests', { kind: 'job_issue', job_id: jobIds[1], reason: 'This unit has a newer firmware; the alarm step differs (fictional)' });
    expect(issue.status).toBe(201);
    expect((await coord.get(`/jobs/${jobIds[1]}`)).body.readiness).toContain('A reported problem with the checklist is still open');
    expect((await tech.post(`/jobs/${jobIds[1]}/start`)).status).toBe(422);
    // A new version: the job not started moves to it, the started one keeps its version.
    const v2 = await reviewer.post('/procedures', { ...template(), code: 'DEMO-CAL-IP', title: 'DEMO infusion pump flow calibration v2 (fictional)' });
    await reviewer.post(`/procedures/${v2.body.id}/publish`, { change_note: 'Alarm step for newer firmware (fictional)', resolves: [issue.body.id] });
    const started = (await coord.get(`/jobs/${jobIds[0]}`)).body.job;
    expect(started.procedure_id).toBe(w.fx.procCal);
    expect(started.procedure_newer.id).toBe(v2.body.id);
    expect((await coord.get(`/jobs/${jobIds[1]}`)).body.job.procedure_id).toBe(v2.body.id);
    expect((await tech.post(`/jobs/${jobIds[1]}/start`)).status).toBe(200);
    // Moving started work to the new version is explicit: a reason, an event on the job, an audit entry.
    expect((await coord.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: v2.body.id })).status).toBe(422);
    expect((await coord.post(`/jobs/${jobIds[0]}/procedure`, { procedure_id: v2.body.id, reason: 'Client asked for the new alarm step (fictional)' })).status).toBe(200);
    const events = (await coord.get(`/jobs/${jobIds[0]}`)).body.events;
    expect(events.some((e: any) => e.kind === 'checklist_changed' && /new alarm step/.test(e.note))).toBe(true);
    // Office arrangements and planned instruments are the office's; the technician sees them.
    expect((await coord.put(`/jobs/${jobIds[1]}/arrangements`, { arrangements: 'Ask for Nurse Ana at the ICU desk (fictional)' })).status).toBe(200);
    expect((await coord.put(`/jobs/${jobIds[1]}/planned-instruments`, { instrument_ids: [w.fx.ida] })).status).toBe(200);
    const seen = (await tech.get(`/jobs/${jobIds[1]}`)).body;
    expect(seen.job.arrangements).toMatch(/Nurse Ana/);
    expect(seen.planned_instruments.map((i: any) => i.tag)).toEqual(['IDA-01']);
  }, 120_000);
});
