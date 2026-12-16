/**
 * Separate receipt sets: the agreed design (contract 1.0-rc3 C5, provider plan §3.7 T1–T10 and §3.10
 * L1/L2/PC15). Hospital people are contacts without a login: sets are
 * acknowledged through reviewed paper evidence or an accepted client-signed completion form, and staff
 * record client concerns on the client's behalf. One engine: the integration adapter calls the same operation.
 */
import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, signCompletion, type World } from './helpers';

async function workshopJobReturned(w: World, pump = 3) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    site_id: w.fx.siteAMain,
    channel: 'email',
    channel_evidence: 'E-mail from the requester (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    description: 'Bench calibration',
    lines: [{ equipment_id: w.fx.pumpsA[pump], service_type: 'calibration', service_location: 'provider_workshop' }],
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  const jobId = jobIds[0]!;
  const custody = await w.as('custody');
  const tech = await w.as('tech1');
  await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
  await custody.post(`/jobs/${jobId}/custody`, { kind: 'received_from_client', at: '2026-12-07T01:00:00Z', accessories: 'Power cord', condition: 'Scratched housing', counterparty_name: 'Remy Receiver' });
  await tech.post(`/jobs/${jobId}/start`);
  expect((await tech.post(`/jobs/${jobId}/submit`, calibrationResult(w))).status).toBe(200);
  expect((await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);
  const doc = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
  expect(doc.status).toBe(201);
  // Intake slip creates NO set (T7): only the certificate set exists before the return.
  const before = (await coord.get(`/jobs/${jobId}`)).body.receipts;
  expect(before.map((x: any) => x.set_kind)).toEqual(['documents']);
  await custody.post(`/jobs/${jobId}/custody`, { kind: 'returned_to_client', at: '2026-12-07T01:30:00Z', accessories: 'Power cord', condition: 'As received', counterparty_name: 'Remy Receiver' });
  const sets = (await coord.get(`/jobs/${jobId}`)).body.receipts;
  return { jobId, requestId: r.body.id as string, docId: doc.body.id as string, docSet: sets.find((x: any) => x.set_kind === 'documents'), unitSet: sets.find((x: any) => x.set_kind === 'unit_return') };
}

/** Paper path for one set: custody uploads the signed copy of THIS set, operations (another person) accepts it. */
async function paperAck(w: World, setId: string, signedDate = '2026-12-07') {
  const custody = await w.as('custody');
  const up = await custody.upload('receipt', setId, PDF_BYTES, 'signed.pdf', 'signed_receipt');
  if (up.status !== 201) return up;
  const sub = await custody.post(`/receipts/${setId}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: signedDate });
  if (sub.status !== 201) return sub;
  return (await w.as('ops')).post(`/receipts/${setId}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept', note: 'Full page, designated receiver' });
}

const ids = (set: any) => set.documents.map((d: any) => d.id);

describe('separate receipt sets (unit return ≠ documents; receipt ≠ acceptance)', () => {
  it('T1/T3/T8/T9: slip set and certificate set are independent; closure needs every set', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobId, docSet, unitSet } = await workshopJobReturned(w);
    expect(unitSet.status).toBe('pending');
    expect(docSet.status).toBe('pending'); // T3: the return did not close or merge the document set
    expect(unitSet.documents).toHaveLength(1);
    expect(unitSet.documents[0].kind).toBe('receiving_slip');

    const coord = await w.as('coord');
    const list = await coord.get('/receipts?status=pending');
    const u = list.body.items.find((x: any) => x.id === unitSet.id);
    expect(u.condition).toBe('As received'); // the return record is shown with the unit set
    expect(list.body.statements.unit_return).toContain('not acceptance of the work');

    // Staff never click "acknowledge" for the client; they record reviewed evidence instead.
    expect((await coord.post(`/receipts/${unitSet.id}/acknowledge`, { confirm_document_ids: ids(unitSet) })).status).toBe(404);
    expect((await paperAck(w, unitSet.id)).status).toBe(200);

    const after = (await coord.get(`/jobs/${jobId}`)).body;
    expect(after.receipts.find((x: any) => x.id === docSet.id).status).toBe('pending'); // T1
    expect(after.closure_gaps.join(' ')).toContain('Receipt of CAL-');
    expect((await (await w.as('ops')).post(`/jobs/${jobId}/close`)).status).toBe(422);

    // T10: the same set again → refused (one result); T8: a concern on the certificate leaves the unit set acknowledged.
    expect((await paperAck(w, unitSet.id)).status).toBe(409);
    // A concern needs who raised it and the channel; it is recorded on the client's behalf.
    expect((await coord.post(`/receipts/${docSet.id}/concern`, { concern: 'Certificate shows the wrong asset tag' })).status).toBe(422);
    expect((await (await w.as('tech1')).post(`/receipts/${docSet.id}/concern`, { concern: 'x', contact_name: 'Remy Receiver', channel: 'phone' })).status).toBe(403);
    const concern = await coord.post(`/receipts/${docSet.id}/concern`, { concern: 'Certificate shows the wrong asset tag', contact_name: 'Remy Receiver', channel: 'phone' });
    expect(concern.status).toBe(200);
    const final = (await coord.get(`/jobs/${jobId}`)).body.receipts;
    expect(final.find((x: any) => x.id === unitSet.id).status).toBe('acknowledged');
    expect(final.find((x: any) => x.id === docSet.id).status).toBe('concern_raised');
    // A concern is not resolved: closure still refused, with a reason that says so.
    const c2 = await (await w.as('ops')).post(`/jobs/${jobId}/close`);
    expect(c2.body.error.details.join(' ')).toContain('concern');
  }, 120_000);

  it('T2/T4: amendment replaces only its own set; the unit set is untouched', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobId, docSet, unitSet } = await workshopJobReturned(w, 4);
    expect((await paperAck(w, docSet.id)).status).toBe(200);
    const coord = await w.as('coord');
    expect((await (await w.as('ops')).post(`/jobs/${jobId}/close`)).status).toBe(422); // T2: unit set still pending
    const amended = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, { amendment_reason: 'Corrected asset tag' });
    expect(amended.status).toBe(201);
    const sets = (await coord.get(`/jobs/${jobId}`)).body.receipts;
    const old = sets.find((x: any) => x.id === docSet.id);
    expect(old.status).toBe('acknowledged'); // decided history kept
    expect(old.replaced_by_id).toBeTruthy();
    const fresh = sets.find((x: any) => x.set_kind === 'documents' && x.id !== docSet.id);
    expect(fresh.status).toBe('pending');
    expect(sets.find((x: any) => x.id === unitSet.id).status).toBe('pending'); // T4
    // Amending again while the Rev 1 set is pending: Rev 1 set is superseded; evidence for it is refused.
    await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, { amendment_reason: 'Second correction' });
    const stale = await paperAck(w, fresh.id);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('stale_revision');
  }, 120_000);

  it('late receipt after a provider exception keeps the exception; withdrawal resolves an undecided set (R9, R10, PC15)', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobId, docSet, unitSet, docId } = await workshopJobReturned(w, 5);
    const { housekeeping } = await import('../src/modules/receipts');
    // Relative to when the sets were requested (database time), so the test does not depend on today's date.
    const [req] = await w.db.tx((q) => q.query<{ at: Date }>('select requested_at as at from receipts where id = $1', [unitSet.id]));
    w.clock.now = new Date(new Date(req!.at).getTime() + 11 * 86400000);
    const lateDay = new Date(w.clock.now.getTime() - 86400000 + 8 * 3600000).toISOString().slice(0, 10);
    await housekeeping(w.db, w.clock.now);
    w.signOutAll();
    // docs/34: returned units are no longer chased with reminders (the signed return form acknowledges them); this set
    // is treated as one reminded under the earlier process, which is what the exception rule needs.
    await w.db.tx((q) => q.query('update receipts set reminder_count = greatest(reminder_count, 1) where id = $1', [unitSet.id]));
    const coord = await w.as('coord');
    expect((await (await w.as('ops')).post(`/receipts/${unitSet.id}/close-without-receipt`, { reason: 'Receiver unreachable after reminders' })).status).toBe(200);
    // The other set is untouched by the exception.
    expect((await coord.get(`/jobs/${jobId}`)).body.receipts.find((x: any) => x.id === docSet.id).status).toBe('pending');
    // The signed slip arrives late: reviewed evidence acknowledges it, and the exception stays on record.
    expect((await paperAck(w, unitSet.id, lateDay)).status).toBe(200);
    const row = (await coord.get(`/jobs/${jobId}`)).body.receipts.find((x: any) => x.id === unitSet.id);
    expect(row.status).toBe('acknowledged');
    expect(row.late).toBe(true);
    expect(row.exception_reason).toBe('Receiver unreachable after reminders');

    // Withdrawal of the certificate: its pending set cannot stay pending (R10).
    const quality = await w.as('quality');
    const wd = await quality.post(`/documents/${docId}/withdraw`, { reason: 'Wrong reference certificate cited' });
    expect(wd.status).toBe(200);
    expect(wd.body.receipt_sets_withdrawn).toBe(1);
    expect((await paperAck(w, docSet.id, lateDay)).status).toBe(409);
  }, 120_000);

  it('paper evidence: uploader cannot accept it; returned evidence is kept; acceptance acknowledges only that set', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobId, docSet, unitSet } = await workshopJobReturned(w, 6);
    const coord = await w.as('coord');
    const up = await coord.upload('receipt', docSet.id, PDF_BYTES, 'signed.pdf', 'signed_receipt');
    expect(up.status).toBe(201);
    const sub = await coord.post(`/receipts/${docSet.id}/record-paper`, { file_id: up.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-07' });
    expect(sub.status).toBe(201);
    expect((await coord.post(`/receipts/${docSet.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'accept' })).status).toBe(403);
    const ops = await w.as('ops');
    expect((await ops.post(`/receipts/${docSet.id}/evidence/${sub.body.evidence_id}/review`, { decision: 'return', note: 'Second page missing' })).status).toBe(200);
    // Returned: set still pending; a new complete scan is submitted and accepted by another person.
    const up2 = await coord.upload('receipt', docSet.id, PDF_BYTES, 'signed-full.pdf', 'signed_receipt');
    const sub2 = await coord.post(`/receipts/${docSet.id}/record-paper`, { file_id: up2.body.id, authority_id: w.fx.authorities['aReceiver:receiver'], signer_name: 'Remy Receiver', signed_date: '2026-12-07' });
    expect(sub2.status).toBe(201);
    expect((await ops.post(`/receipts/${docSet.id}/evidence/${sub2.body.evidence_id}/review`, { decision: 'accept', note: 'Complete' })).status).toBe(200);
    const sets = (await coord.get(`/jobs/${jobId}`)).body.receipts;
    expect(sets.find((x: any) => x.id === docSet.id).status).toBe('acknowledged');
    expect(sets.find((x: any) => x.id === docSet.id).method).toBe('paper');
    expect(sets.find((x: any) => x.id === unitSet.id).status).toBe('pending');
    const rows = await w.db.tx((q) => q.query<{ status: string }>('select status from receipt_evidence where receipt_id = $1 order by submitted_at', [docSet.id]));
    expect(rows.map((r) => r.status)).toEqual(['returned', 'accepted']);
  }, 120_000);

  it('connected case: provider-recorded receipt decisions stay read-only; a signed completion form never acknowledges the connected set', async () => {
    const w = await makeWorld({ completionFormPolicy: true });
    const { jobId, requestId, docSet } = await workshopJobReturned(w, 7);
    await w.db.tx((q) => q.query(`update service_requests set channel = 'hospital_integration' where id = $1`, [requestId]));
    const coord = await w.as('coord');
    const r = await paperAck(w, docSet.id);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('connected_case');
    const concern = await coord.post(`/receipts/${docSet.id}/concern`, { concern: 'x', contact_name: 'Remy Receiver', channel: 'phone' });
    expect(concern.status).toBe(409);
    const list = await coord.get('/receipts?status=pending');
    expect(list.body.items.find((x: any) => x.id === docSet.id).connected_case).toBe(true);
    // docs/34: a connected workshop job needs the hospital's receipt (frozen behaviour) and the signed return form; never
    // a completion form, and the provider's own evidence never acknowledges the connected set.
    const gaps = (await coord.get(`/jobs/${jobId}`)).body.closure_gaps.join(' ');
    expect(gaps).toContain('Receipt of CAL-');
    expect(gaps).toContain('Signed return form');
    expect(gaps).not.toMatch(/completion form/i);
    await signCompletion(w, [jobId]);
    const after = (await coord.get(`/jobs/${jobId}`)).body;
    expect(after.receipts.find((x: any) => x.id === docSet.id).status).toBe('pending');
  }, 120_000);
});
