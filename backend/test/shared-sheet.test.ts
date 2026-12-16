import { describe, expect, it } from 'vitest';
import { PDF_BYTES, authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/28, docs/31: one Service Sheet may cover several jobs of ONE request, site and visit. The office prepares it;
 * any technician assigned to an included job uploads the signed copy once; it then counts for every included job.
 * Evidence review, technical review, issue, delivery and closure stay per job.
 */
const TODAY = '2026-12-07';
const checks = { complete_page: true, matches_form_number: true, signature_and_date_present: true, matches_jobs_and_equipment: true };
let scans = 0;
const scan = (w: World, who: 'tech1' | 'tech2' | 'coord', formId: string) =>
  w.as(who).then((c) => c.upload('completion_form', formId, Buffer.concat([PDF_BYTES, Buffer.from(`% scan ${++scans}`)]), 'signed-sheet.pdf', 'signed_completion'));
const signed = async (w: World, who: 'tech1' | 'tech2' | 'coord', formId: string, extra: Record<string, unknown> = {}) => {
  const f = await scan(w, who, formId);
  return (await w.as(who)).post(`/completion/forms/${formId}/evidence`, { file_id: f.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Biomedical Engineer', signed_date: TODAY, ...extra });
};

async function jobs(w: World, pumps: number[], techs: ('tech1' | 'tech2')[]) {
  const rid = await requestCalibration(w, pumps);
  const { jobIds } = await authorizeByQuotation(w, rid);
  const coord = await w.as('coord');
  for (const [i, id] of jobIds.entries()) expect((await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users[techs[i] ?? 'tech1'] })).status).toBe(200);
  return jobIds;
}
const visit = async (w: World, jobIds: string[], date = TODAY) =>
  (await (await w.as('coord')).post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: date, location: 'on_site', job_ids: jobIds })).body.id as string;

describe('shared service sheet (docs/31)', { timeout: 150_000 }, () => {
  it('one paper for jobs done together: different technicians, one upload, each job continues on its own', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const [j1, j2, j3] = await jobs(w, [0, 1, 2], ['tech1', 'tech1', 'tech2']);
    await visit(w, [j1!, j2!, j3!]);
    const coord = await w.as('coord');
    // Office readiness: all three are suggested; none has a sheet yet.
    const cand = (await coord.get(`/completion/service-sheets/candidates/${j1}`)).body.items;
    expect(cand.map((x: any) => [x.number, x.suggested, x.has_sheet])).toEqual(expect.arrayContaining([[expect.any(String), true, false]]));
    expect(cand.filter((x: any) => x.suggested)).toHaveLength(3);
    // Missing preparation: the technician is told the office prepares it.
    const tech1 = await w.as('tech1');
    expect((await tech1.post(`/jobs/${j1}/start`)).status).toBe(200);
    let r = await tech1.post(`/jobs/${j1}/submit`, calibrationResult(w));
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/office \(Service coordinator\) prepares/);
    expect((await coord.get('/workspace')).body.queues.find((q: any) => q.key === 'completion_prepare').items.some((i: any) => i.id === j1)).toBe(true);
    // One sheet for the three jobs.
    const sh = await coord.post('/completion/service-sheets', { job_ids: [j1, j2, j3] });
    expect(sh.status).toBe(201);
    // tech2 (assigned to j3 only) uploads the signed copy once.
    const up = await signed(w, 'tech2', sh.body.id);
    expect(up.status).toBe(201);
    // A second upload of the same paper by tech1 is refused (no duplicates).
    const dup = await signed(w, 'tech1', sh.body.id);
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/already waiting for review/);
    // The upload counts for tech1's jobs too; tech1 still cannot open tech2's job.
    expect((await tech1.post(`/jobs/${j1}/submit`, calibrationResult(w))).status).toBe(200);
    expect((await tech1.get(`/jobs/${j3}`)).status).toBe(404);
    // A different authorized person (Service manager) reviews it once; it is accepted for every listed job.
    const ops = await w.as('ops');
    expect((await ops.post(`/completion/forms/${sh.body.id}/evidence/${up.body.id}/review`, { decision: 'accept', checks })).status).toBe(200);
    for (const id of [j1, j2, j3]) {
      const d = (await coord.get(`/jobs/${id}`)).body;
      expect(d.progress.find((s: any) => s.key === 'signed').state).toBe('done');
      // Accepting the shared paper closes nothing: each job keeps its own review, report, delivery and closure.
      expect(['in_progress', 'ready_to_schedule', 'scheduled', 'awaiting_review']).toContain(d.job.status);
    }
    expect((await (await w.as('coord')).get(`/jobs/${j1}`)).body.job.status).toBe('awaiting_review');
  });

  it('separate visits get separate papers; jobs of another visit cannot be added', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const [j1, j2] = await jobs(w, [0, 1], ['tech1', 'tech1']);
    await visit(w, [j1!]);
    await visit(w, [j2!], '2026-12-09');
    const coord = await w.as('coord');
    const cand = (await coord.get(`/completion/service-sheets/candidates/${j1}`)).body.items;
    const other = cand.find((x: any) => x.id === j2);
    expect(other.suggested).toBe(false);
    expect(other.gaps.join(' ')).toMatch(/Another visit/);
    const mixed = await coord.post('/completion/service-sheets', { job_ids: [j1, j2] });
    expect(mixed.status).toBe(422);
    expect(mixed.body.error.message).toMatch(/different visits/);
    expect((await coord.post('/completion/service-sheets', { job_ids: [j1] })).status).toBe(201);
    expect((await coord.post('/completion/service-sheets', { job_ids: [j2] })).status).toBe(201);
    const c2 = (await coord.get(`/completion/service-sheets/candidates/${j1}`)).body.items;
    expect(c2.find((x: any) => x.id === j1).has_sheet).toBe(true);
  });

  it('upload prerequisites: eligible signer, dates, the exact form, returned evidence, no outsiders', async () => {
    const w = await makeWorld({ signedSheetBeforeSubmit: false });
    const [j1] = await jobs(w, [0], ['tech1']);
    await visit(w, [j1!]);
    const coord = await w.as('coord');
    const sh = await coord.post('/completion/service-sheets', { job_ids: [j1] });
    // Signers offered are this client's receivers for the site.
    const form = (await (await w.as('tech1')).get(`/completion/forms/${sh.body.id}`)).body;
    expect(form.signers.length).toBeGreaterThan(0);
    expect(form.signers.every((x: any) => x.authority_id !== w.fx.authorities['bReceiver:receiver'])).toBe(true);
    // Another client's contact, a future date, a date before the sheet existed: refused.
    expect((await signed(w, 'tech1', sh.body.id, { signer_authority_id: w.fx.authorities['bReceiver:receiver'] })).status).toBe(422);
    expect((await signed(w, 'tech1', sh.body.id, { signed_date: '2026-12-20' })).status).toBe(422);
    expect((await signed(w, 'tech1', sh.body.id, { signed_date: '2026-11-01' })).status).toBe(422);
    // An ordinary job attachment is not a signed sheet.
    const tech1 = await w.as('tech1');
    const photo = await tech1.upload('job', j1!, PDF_BYTES, 'photo.pdf', 'photo');
    expect((await tech1.post(`/completion/forms/${sh.body.id}/evidence`, { file_id: photo.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Engineer', signed_date: TODAY })).status).toBe(422);
    // A technician with no job on the sheet cannot see or upload it.
    expect((await (await w.as('tech2')).get(`/completion/forms/${sh.body.id}`)).status).toBe(403);
    const foreignScan = await scan(w, 'tech2', sh.body.id);
    expect([403, 404]).toContain(foreignScan.status); // not even the file goes onto someone else's sheet
    // Returned evidence: the same scan cannot be sent again; a corrected copy can.
    const f1 = await scan(w, 'tech1', sh.body.id);
    const ev = await tech1.post(`/completion/forms/${sh.body.id}/evidence`, { file_id: f1.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Engineer', signed_date: TODAY });
    expect(ev.status).toBe(201);
    expect((await (await w.as('ops')).post(`/completion/forms/${sh.body.id}/evidence/${ev.body.id}/review`, { decision: 'return', note: 'Printed name missing' })).status).toBe(200);
    expect((await tech1.post(`/completion/forms/${sh.body.id}/evidence`, { file_id: f1.body.id, signer_authority_id: w.fx.authorities['aReceiver:receiver'], signer_capacity: 'Engineer', signed_date: TODAY })).status).toBe(422);
    expect((await signed(w, 'tech1', sh.body.id)).status).toBe(201);
  });
});
