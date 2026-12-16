import { describe, expect, it } from 'vitest';
import { makeWorld, PDF_BYTES, type World } from './helpers';

/** docs/23: diagnosis / assessment before the repair quotation; consent is not repair authorization. */
const q1 = (w: World, sql: string, p: unknown[] = []) => w.db.tx((q) => q.query<any>(sql, p));

async function assessmentRequest(w: World, unit: number) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call: please check this pump first and send a repair quotation (fictional)',
    requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain,
    description: 'Check first, then quote the repair (fictional)',
    lines: [{ equipment_id: w.fx.pumpsA[unit], service_type: 'assessment', service_location: 'on_site', problem: 'Occlusion alarm at every start (fictional)' }],
  });
  expect(r.status).toBe(201);
  expect((await coord.post(`/requests/${r.body.id}/scope`)).status).toBe(200);
  const line = (await coord.get(`/requests/${r.body.id}`)).body.lines[0];
  return { rid: r.body.id as string, lid: line.id as string };
}
const consent = (w: World) => ({ authority_id: w.fx.authorities['aRequester:requester'], channel: 'phone', consent_date: '2026-12-07', note: 'Agreed by phone (fictional)' });
const findings = (w: World, over: Record<string, unknown> = {}) => ({
  service_date: '2026-12-07',
  findings: 'Occlusion sensor reads high at rest; door latch worn (fictional).',
  work_performed: 'Self-test, occlusion sensor check, visual inspection. No repair done.',
  outcome: 'measurements_only',
  assessment: { conclusion: 'repair_recommended', recommended_work: 'Replace the occlusion sensor and the door latch; verify flow afterwards', parts_needed: [{ description: 'Occlusion sensor (fictional part)', qty: 1 }], limitations: 'Battery capacity not tested.' },
  ...over,
});

async function assessedJob(w: World, unit: number) {
  const coord = await w.as('coord');
  const { rid, lid } = await assessmentRequest(w, unit);
  await coord.put(`/requests/${rid}/lines/${lid}/assessment-terms`, { arrangement: 'free', scope_conditions: 'Visual check, self-test and occlusion test; opening the rear cover allowed', disassembly_allowed: true });
  const c = await coord.post(`/requests/${rid}/lines/${lid}/assessment-consent`, consent(w));
  expect(c.status).toBe(201);
  const job = c.body.job_ids[0] as string;
  await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
  const tech = await w.as('tech1');
  expect((await tech.post(`/jobs/${job}/start`)).status).toBe(200);
  expect((await tech.post(`/jobs/${job}/submit`, findings(w))).status).toBe(200);
  expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
  return { rid, lid, job };
}

async function priceAndIssue(w: World, quotationId: string) {
  const sales = await w.as('commercial');
  const rev = (await sales.get(`/quotations/${quotationId}`)).body.revisions.at(-1);
  expect((await sales.put(`/quotations/revisions/${rev.id}`, { valid_until: '2026-12-31', terms: 'Fictional', discount_cents: 0, lines: rev.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: l.qty, unit_price_cents: 150000 })) })).status).toBe(200);
  expect((await sales.post(`/quotations/revisions/${rev.id}/issue`)).status).toBe(200);
  return rev.id as string;
}

describe('assessment before the repair quotation (docs/23)', () => {
  it('records consent and scope (no zero-value quotation), enforces stages, and never treats findings as repair approval', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const sales = await w.as('commercial');
    const tech = await w.as('tech1');
    const { rid, lid } = await assessmentRequest(w, 0);
    // Not quoted at zero, not authorized without terms; the technician cannot record terms or consent.
    expect((await sales.post(`/quotations/from-request/${rid}`, {})).status).toBe(422);
    expect((await coord.post(`/requests/${rid}/lines/${lid}/assessment-consent`, consent(w))).status).toBe(422);
    expect((await tech.put(`/requests/${rid}/lines/${lid}/assessment-terms`, { arrangement: 'free', scope_conditions: 'x' })).status).toBe(403);
    expect((await coord.put(`/requests/${rid}/lines/${lid}/assessment-terms`, { arrangement: 'free', scope_conditions: 'Visual check and self-test only; no disassembly', disassembly_allowed: false })).status).toBe(200);
    const c = await coord.post(`/requests/${rid}/lines/${lid}/assessment-consent`, consent(w));
    expect(c.status).toBe(201);
    expect((await coord.post(`/requests/${rid}/lines/${lid}/assessment-consent`, consent(w))).status).toBe(409); // retry
    const job = c.body.job_ids[0];
    const [jr] = await q1(w, 'select authorization_basis, quotation_revision_id, contract_id from service_jobs where id = $1', [job]);
    expect(jr).toMatchObject({ authorization_basis: 'assessment_consent', quotation_revision_id: null, contract_id: null });
    expect((await q1(w, 'select * from assessment_consents where request_line_id = $1', [lid]))[0]).toMatchObject({ arrangement: 'free', given_by_name: expect.any(String), disassembly_allowed: false });

    await coord.post(`/jobs/${job}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await tech.post(`/jobs/${job}/start`);
    // An assessment has findings and a conclusion, no pass/fail; it does not extend into repair on the spot.
    expect((await tech.post(`/jobs/${job}/submit`, findings(w, { assessment: null }))).status).toBe(422);
    expect((await tech.post(`/jobs/${job}/submit`, findings(w, { outcome: 'pass' }))).status).toBe(422);
    expect((await tech.post(`/jobs/${job}/variation`, { reason: 'Sensor bad', lines: [{ description: 'Replace sensor', qty: 1, unit_price_cents: 0 }] })).status).toBe(422);
    expect((await tech.post(`/jobs/${job}/submit`, findings(w))).status).toBe(200);
    expect((await sales.post(`/jobs/${job}/propose-repair`)).status).toBe(409); // not reviewed yet
    expect((await (await w.as('reviewer')).post(`/jobs/${job}/review`, { decision: 'approve' })).status).toBe(200);
    // No repair job exists, and none can start from the findings alone.
    expect((await q1(w, `select count(*)::int as n from service_jobs where request_id = $1 and service_type = 'repair'`, [rid]))[0].n).toBe(0);
    // The coordinator is told and the queue shows it.
    const note = await q1(w, `select n.title from notifications n join users u on u.id = n.user_id where u.email = 'sales@provider.test' and n.record_id = $1`, [job]);
    expect(note.map((n: any) => n.title).join()).toMatch(/prepare the repair quotation/);
    const queues = (await sales.get('/workspace')).body;
    expect(JSON.stringify(queues)).toMatch(/Reviewed assessments: prepare the repair quotation/);

    // The quotation is prepared from the reviewed findings, without retyping; retrying returns the same one.
    expect((await tech.post(`/jobs/${job}/propose-repair`)).status).toBe(403);
    const p = await sales.post(`/jobs/${job}/propose-repair`);
    expect(p.status).toBe(201);
    expect((await sales.post(`/jobs/${job}/propose-repair`)).body).toMatchObject({ quotation_id: p.body.quotation_id, existing: true });
    const rev = (await sales.get(`/quotations/${p.body.quotation_id}`)).body.revisions[0];
    expect(rev.lines.map((l: any) => l.description).join('\n')).toMatch(/Replace the occlusion sensor[\s\S]*Part: Occlusion sensor/);
    expect(rev.scope_notes).toMatch(/reviewed diagnosis \/ assessment/);
    const revId = await priceAndIssue(w, p.body.quotation_id);
    expect((await coord.get(`/jobs/${job}`)).body.assessment.state).toBe('awaiting_client');

    // Declined: the proposed repair is cancelled, the assessment can be completed, and the unit keeps an open finding.
    const d = await sales.post(`/quotations/revisions/${revId}/record-client-authorization`, { decision: 'decline', contact_name: 'Rene Requester', channel: 'phone', decision_date: '2026-12-07', note: 'Budget not available this year (fictional)' });
    expect(d.status).toBe(200);
    const after = (await coord.get(`/jobs/${job}`)).body;
    expect(after.assessment.state).toBe('repair_declined');
    expect(after.events.some((e: any) => e.kind === 'repair_declined')).toBe(true);
    const unit = (await coord.get(`/equipment/${w.fx.pumpsA[0]}`)).body;
    expect(unit.open_findings).toHaveLength(1);
    expect(unit.open_findings[0]).toMatchObject({ conclusion: 'repair_recommended', follow_status: 'cancelled', repair_job_id: null });
    // The assessment report is issued by the Authorized signatory, never by the performer.
    expect((await tech.post(`/jobs/${job}/issue-document`, {})).status).toBe(403);
    expect((await (await w.as('signatory')).post(`/jobs/${job}/issue-document`, {})).status).toBe(201);
  }, 180_000);

  it('accepting the repair quotation creates a separate repair job linked to the assessment', async () => {
    const w = await makeWorld();
    const sales = await w.as('commercial');
    const { rid, job } = await assessedJob(w, 1);
    const p = await sales.post(`/jobs/${job}/propose-repair`);
    const revId = await priceAndIssue(w, p.body.quotation_id);
    // A revision request keeps it pending (no job).
    const rr = await sales.post(`/quotations/revisions/${revId}/record-client-authorization`, { decision: 'request_revision', contact_name: 'Rene Requester', channel: 'email', decision_date: '2026-12-07', note: 'Please quote the latch separately (fictional)' });
    expect(rr.status).toBe(200);
    expect((await sales.get(`/jobs/${job}`)).body.assessment.state).toBe('revision_requested');
    const r2 = await sales.post(`/quotations/${p.body.quotation_id}/revise`, {});
    expect(r2.status).toBeLessThan(300);
    const rev2 = await priceAndIssue(w, p.body.quotation_id);
    const total = (await sales.get(`/quotations/${p.body.quotation_id}`)).body.revisions.at(-1).total_cents;
    const ev = await sales.upload('quotation_revision', rev2, PDF_BYTES, 'po-repair.pdf', 'purchase_order');
    const acc = await sales.post(`/quotations/revisions/${rev2}/record-client-authorization`, { decision: 'accept', method: 'purchase_order', authority_id: w.fx.authorities['aApprover:approver'], channel: 'email', decision_date: '2026-12-07', po_number: 'PO-REPAIR-1', evidence_file_id: ev.body.id, confirm_total_cents: total });
    expect(acc.status).toBe(200);
    expect(acc.body.job_ids).toHaveLength(1);
    const repair = (await sales.get(`/jobs/${acc.body.job_ids[0]}`)).body;
    expect(repair.job.service_type).toBe('repair');
    expect(repair.job.authorization_basis).toBe('quotation');
    expect(repair.assessment.origin.id).toBe(job);
    const a = (await sales.get(`/jobs/${job}`)).body;
    expect(a.assessment.state).toBe('repair_authorized');
    expect(a.assessment.follow_up.repair_job_id).toBe(acc.body.job_ids[0]);
    // The unit still shows the open finding until the repair job is closed.
    expect((await sales.get(`/equipment/${(await q1(w, 'select equipment_id from service_jobs where id = $1', [job]))[0].equipment_id}`)).body.open_findings[0].repair_job_id).toBe(acc.body.job_ids[0]);
    expect((await q1(w, 'select status from service_requests where id = $1', [rid]))[0].status).toBe('in_delivery');
  }, 180_000);

  it('a diagnostic fee goes through the normal quotation; consent never authorizes repair; connected cases are refused', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const sales = await w.as('commercial');
    const { rid, lid } = await assessmentRequest(w, 2);
    await coord.put(`/requests/${rid}/lines/${lid}/assessment-terms`, { arrangement: 'diagnostic_fee', scope_conditions: 'Full functional test; rear cover may be opened', disassembly_allowed: true });
    expect((await coord.post(`/requests/${rid}/lines/${lid}/assessment-consent`, consent(w))).status).toBe(422);
    const qn = await sales.post(`/quotations/from-request/${rid}`, {});
    expect(qn.status).toBe(201);
    const rev = (await sales.get(`/quotations/${qn.body.id}`)).body.revisions[0];
    expect(rev.lines[0].description).toMatch(/^Diagnostic fee .*Repair, parts and other work are not included/);
    // A repair line cannot be authorized by consent to assess.
    const add = await coord.post(`/requests/${rid}/lines`, { lines: [{ equipment_id: w.fx.pumpsA[3], service_type: 'repair', service_location: 'on_site' }] });
    expect(add.status).toBe(201);
    const repairLine = (await coord.get(`/requests/${rid}`)).body.lines.find((l: any) => l.service_type === 'repair');
    expect((await coord.post(`/requests/${rid}/lines/${repairLine.id}/assessment-consent`, consent(w))).status).toBe(422);
    // Connected hospital case: assessment lines are not part of integration-v1.
    await q1(w, `update service_requests set channel = 'hospital_integration' where id = $1`, [rid]);
    expect((await coord.post(`/requests/${rid}/lines`, { lines: [{ equipment_id: w.fx.pumpsA[4], service_type: 'assessment', service_location: 'on_site' }] })).status).toBe(422);
  }, 180_000);
});
