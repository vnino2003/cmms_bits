import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, type World } from './helpers';

/*
 * docs/34: closure asks only for the real obligations.
 *  - Workshop: pickup, receiving and return live in Equipment intake & return. The client-signed return/hand-over form
 *    attached to the delivery IS the client's acknowledgment of the unit: no receipt set, signature or confirmation is
 *    asked anywhere else, and nobody is reminded. Each job shows its own records; shared ones say they are shared.
 *  - Issued documents: a recorded sending or hand-over is enough; the client's receipt is optional history.
 */

async function workshopPair(w: World) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester, description: 'Bench calibration and PM (fictional)',
    lines: [
      { equipment_id: w.fx.pumpsA[2], service_type: 'calibration', service_location: 'provider_workshop' },
      { equipment_id: w.fx.pumpsA[2], service_type: 'pm', service_location: 'provider_workshop' },
    ],
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  return { requestId: r.body.id as string, jobIds: jobIds as [string, string] };
}

describe('closure obligations (docs/34)', { timeout: 180_000 }, () => {
  it('workshop: the signed hand-over on the delivery acknowledges the unit for every job on it; no receipt is chased', async () => {
    const w = await makeWorld();
    const { jobIds } = await workshopPair(w);
    const [cal, pm] = jobIds;
    const eq = w.fx.pumpsA[2]!;
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech1 = await w.as('tech1');
    const tech2 = await w.as('tech2');
    const ops = await w.as('ops');
    // One intake for the unit (both jobs), the work, review and issue for each job.
    expect((await custody.post(`/custody/units/${eq}/intake`, { job_ids: [cal, pm], at: '2026-12-07T00:30:00Z', counterparty_name: 'Ward nurse (fictional)' })).status).toBe(201);
    for (const id of jobIds) {
      await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
      expect((await tech1.post(`/jobs/${id}/start`)).status).toBe(200);
      const result = id === pm ? { service_date: '2026-12-07', procedure_id: w.fx.procPm, findings: 'Clean (fictional).', work_performed: 'PM per checklist.', checklist_answers: [{ key: 'clean', value: 'pass' }, { key: 'battery', value: 'pass' }], outcome: 'pass', verification: { status: 'performed', method: 'Functional test', summary: 'Runs at all rates.' } } : calibrationResult(w);
      const sub = await tech1.post(`/jobs/${id}/submit`, result);
      expect(sub.status, JSON.stringify(sub.body)).toBe(200); // no sheet gate in the workshop
      expect((await (await w.as('reviewer')).post(`/jobs/${id}/review`, { decision: 'approve' })).status).toBe(200);
      expect((await (await w.as('signatory')).post(`/jobs/${id}/issue-document`, {})).status).toBe(201);
    }
    let d = (await coord.get(`/jobs/${cal}`)).body;
    expect(d.unit_return).toMatchObject({ state: 'at_workshop', signed_form: null });
    // The receiving slip is one paper for both jobs: each job shows it, and says it is shared.
    const slip = d.documents.find((x: any) => x.kind === 'receiving_slip');
    expect(slip.shared_with).toEqual([(await coord.get(`/jobs/${pm}`)).body.job.number]);
    // Each job lists only its own report, never the other job's.
    const own = d.documents.filter((x: any) => x.kind !== 'receiving_slip').map((x: any) => x.number);
    const other = (await coord.get(`/jobs/${pm}`)).body.documents.filter((x: any) => x.kind !== 'receiving_slip').map((x: any) => x.number);
    expect(own.some((n: string) => other.includes(n))).toBe(false);
    expect(d.closure_gaps.join(' ')).toMatch(/Unit returned to the client|Send /);

    // Return delivery for both jobs; the collector attaches the client-signed hand-over when delivering.
    const dl = await coord.post('/movements', { direction: 'delivery', equipment_id: eq, collector_user_id: w.fx.users.tech2, planned_date: '2026-12-07', planned_time: '11:00', location: 'ICU biomed room', contact_name: 'Rene Requester (fictional)' });
    expect(dl.status, JSON.stringify(dl.body)).toBe(201);
    w.clock.now = new Date('2026-12-07T03:05:00Z');
    const disp = await custody.post(`/movements/${dl.body.id}/dispatch`, { at: '2026-12-07T03:00:00Z' });
    expect(disp.status, JSON.stringify(disp.body)).toBe(200);
    d = (await coord.get(`/jobs/${cal}`)).body;
    expect(d.unit_return).toMatchObject({ state: 'on_the_way', movement: { id: dl.body.id } });
    const up = await tech2.upload('unit_movement', dl.body.id, Buffer.concat([PDF_BYTES, Buffer.from('% signed hand-over (fictional)\n')]), 'handover.pdf', 'handover');
    expect(up.status).toBe(201);
    w.clock.now = new Date('2026-12-07T03:40:00Z');
    expect((await tech2.post(`/movements/${dl.body.id}/deliver`, { at: '2026-12-07T03:30:00Z', client_person: 'Remy Receiver (fictional)', evidence_file_id: up.body.id })).status).toBe(200);

    // Both jobs: returned, signed form on file (from the delivery), nothing asked about the unit.
    for (const id of jobIds) {
      const x = (await coord.get(`/jobs/${id}`)).body;
      expect(x.unit_return).toMatchObject({ state: 'returned', signed_form: { file_id: up.body.id, source: 'delivery' }, movement: { id: dl.body.id } });
      expect(x.unit_return.movement.jobs).toHaveLength(2);
      expect(x.closure_gaps.join(' ')).not.toMatch(/return|receipt|completion/i);
      expect(x.completion_state.progress.find((s: any) => s.key === 'unit')).toMatchObject({ state: 'done', note: 'Handed over · signed return form on file' });
    }
    // The client is told, not asked to confirm; the open-return list (Equipment intake & return) is empty.
    const [note] = await w.db.tx((q) => q.query<{ title: string }>(`select title from notifications where title like 'Unit returned%' order by created_at desc limit 1`));
    expect(note!.title).toMatch(/nothing to confirm/);
    expect(note!.title).not.toMatch(/please confirm/i);
    expect((await coord.get('/receipts?status=open&set_kind=unit_return')).body.items.filter((x: any) => jobIds.includes(x.job_id))).toEqual([]);
    // No reminder later: the document and unit sets are not chased on this path.
    const { housekeeping } = await import('../src/modules/receipts');
    w.clock.now = new Date('2026-12-20T03:00:00Z');
    expect((await housekeeping(w.db, w.clock.now)).receipt_reminders).toBe(0);
    w.signOutAll();

    // Only the documents' sending is left; recording a hand-over satisfies it (receipt sets stay pending as history).
    const coord2 = await w.as('coord');
    for (const id of jobIds) {
      const x = (await coord2.get(`/jobs/${id}`)).body;
      const doc = x.documents.find((y: any) => y.status === 'issued' && y.kind !== 'receiving_slip');
      expect(x.closure_gaps).toEqual([`Send ${doc.number} Rev ${doc.revision} to the client (company e-mail) or record how it was delivered (hand-over, courier, other)`]);
      expect((await coord2.post('/deliveries', { document_id: doc.id, channel: 'hand_delivered', recipient_name: 'Remy Receiver', recipient_detail: 'With the unit', delivered_at: '2026-12-07T03:30:00Z' })).status).toBe(201);
      const y = (await coord2.get(`/jobs/${id}`)).body;
      expect(y.closure_gaps).toEqual([]);
      expect(y.completion_state.stage).toBe('ready_to_close');
      expect(y.receipts.find((r: any) => r.set_kind === 'documents').status).toBe('pending');
    }
    // The Service manager closes each job on its own.
    const ops2 = await w.as('ops');
    expect((await ops2.post(`/jobs/${cal}/close`)).status).toBe(200);
    expect((await coord2.get(`/jobs/${pm}`)).body.job.status).toBe('reviewed');
    expect((await ops2.post(`/jobs/${pm}/close`)).status).toBe(200);
    void ops;
  });

  it('workshop: a returned unit without a signed form is the one gap; a reviewed signed slip satisfies it', async () => {
    const w = await makeWorld();
    const { jobIds } = await workshopPair(w);
    const [cal] = jobIds;
    const eq = w.fx.pumpsA[2]!;
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech1 = await w.as('tech1');
    await custody.post(`/custody/units/${eq}/intake`, { job_ids: [cal], at: '2026-12-07T00:30:00Z', counterparty_name: 'Ward nurse (fictional)' });
    await coord.post(`/jobs/${cal}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech1.post(`/jobs/${cal}/start`);
    expect((await tech1.post(`/jobs/${cal}/submit`, calibrationResult(w))).status).toBe(200);
    await (await w.as('reviewer')).post(`/jobs/${cal}/review`, { decision: 'approve' });
    await (await w.as('signatory')).post(`/jobs/${cal}/issue-document`, {});
    // The client collects it at the office; the signed slip has not been scanned yet.
    expect((await custody.post(`/jobs/${cal}/custody`, { kind: 'returned_to_client', at: '2026-12-07T01:30:00Z', counterparty_name: 'Remy Receiver' })).status).toBe(201);
    let d = (await coord.get(`/jobs/${cal}`)).body;
    expect(d.unit_return).toMatchObject({ state: 'returned', signed_form: null });
    expect(d.closure_gaps.filter((g: string) => /return/i.test(g))).toEqual(['Signed return form: attach the client-signed hand-over (Equipment intake & return › Signed return form)']);
    expect(d.completion_state.progress.find((s: any) => s.key === 'unit')).toMatchObject({ note: 'Handed over · attach the signed return form' });
    // It is listed under Equipment intake & return › Signed return form; the scan is reviewed by another person.
    const set = (await coord.get('/receipts?status=open&set_kind=unit_return')).body.items.find((x: any) => x.job_id === cal);
    expect(set).toBeTruthy();
    const up = await custody.upload('receipt', set.id, PDF_BYTES, 'slip.pdf', 'signed_receipt');
    const sub = await custody.post(`/receipts/${set.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-07' });
    expect(sub.status).toBe(201);
    expect((await custody.post(`/receipts/${set.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept', note: 'x' })).status).toBe(403); // never one's own upload
    expect((await (await w.as('ops')).post(`/receipts/${set.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept', note: 'Full page, signed' })).status).toBe(200);
    d = (await coord.get(`/jobs/${cal}`)).body;
    expect(d.closure_gaps.filter((g: string) => /return/i.test(g))).toEqual([]);
    expect(d.unit_return.earlier_receipt).toBe(true);
  });

  it('on-site: no unit-return section; workspace and progress name the real obligations only', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester',
      requested_by_user_id: w.fx.users.aRequester, description: 'On-site calibration (fictional)', lines: [{ equipment_id: w.fx.pumpsA[4], service_type: 'calibration', service_location: 'on_site' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const job = jobIds[0]!;
    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech1 = await w.as('tech1');
    await tech1.post(`/jobs/${job}/start`);
    expect((await tech1.post(`/jobs/${job}/submit`, calibrationResult(w))).status).toBe(200); // the helper uploads the signed sheet first
    let d = (await coord.get(`/jobs/${job}`)).body;
    expect(d.unit_return).toBeNull();
    expect(d.completion_state.progress.map((s: any) => s.key)).not.toContain('unit');
    expect(d.completion_state).toMatchObject({ stage: 'for_review', label: 'Signed Service Sheet review' });
    const ops = await w.as('ops');
    const ws = (await ops.get('/workspace')).body.queues.find((q: any) => q.key === 'completion_review');
    expect(ws).toMatchObject({ title: 'Signed Service Sheet review', total: 1 });
    expect(ws.items[0].title).toContain('Signed Service Sheet review');
    const labels = (await ops.get('/workspace')).body.queues.map((q: any) => `${q.title} ${q.next}`).join(' | ');
    expect(labels).not.toMatch(/completion form/i);
    d = (await coord.get(`/jobs/${job}`)).body;
    expect(d.completion_state.progress.map((s: any) => s.label)).toEqual(['Assigned', 'Technician submitted', 'Signed Service Sheet', 'Technical review', 'Report released', 'Report sent / handed over', 'Closed by the Service manager']);
  });
});
