import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, PDF_BYTES, requestCalibration, type World } from './helpers';

/** docs/22: uploads are internal evidence; sending is deliberate; analyzer output is optional unless the checklist requires it. */
const outbox = (w: World) => w.db.tx((q) => q.query<any>('select * from email_outbox order by created_at'));
const fileRow = async (w: World, id: string) => (await w.db.tx((q) => q.query<any>('select * from files where id = $1', [id])))[0];

async function startedJobs(w: World, pumps: number[]) {
  const coord = await w.as('coord');
  const { jobIds } = await authorizeByQuotation(w, await requestCalibration(w, pumps));
  for (const id of jobIds) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
  return jobIds;
}

describe('supporting files are internal; sharing is a deliberate send (docs/22)', () => {
  it('a staff upload is internal even if "client" is asked for, and nothing is sent until a file is ticked in a message', async () => {
    const w = await makeWorld();
    const [a, b] = await startedJobs(w, [3, 4]);
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${a}/start`);
    const before = (await outbox(w)).length;
    // An old client could still post visibility=client: it is ignored for staff uploads.
    const fd = new FormData();
    fd.set('file', new File([new Uint8Array(PDF_BYTES)], 'photo-of-label.pdf'));
    fd.set('owner_kind', 'job'); fd.set('owner_id', a!); fd.set('kind', 'photo'); fd.set('visibility', 'client');
    const login = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: 'tech1@provider.test', password: 'Fictional-Test-Pass-1' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const up = await w.app.request('/api/v1/files', { method: 'POST', headers: { cookie, 'x-bsp-request': '1' }, body: fd });
    expect(up.status).toBe(201);
    const photo = (await up.json()).id as string;
    expect((await fileRow(w, photo)).visibility).toBe('internal');
    const other = (await tech.upload('job', b!, PDF_BYTES, 'other-job.pdf', 'supporting')).body.id as string;
    expect((await outbox(w)).length).toBe(before);
    expect((await (await w.as('coord')).get(`/jobs/${a}`)).body.files.find((f: any) => f.id === photo).sent).toBeNull();

    // The coordinator ticks the photo in a message to a named recipient: that, and only that, sends it.
    const coord = await w.as('coord');
    const bad = await coord.post('/correspondence', { job_id: a, to: ['biomed@hospital-a.test'], subject: 'Photo', body: 'As discussed (fictional).', file_ids: [other] });
    expect((await coord.post(`/correspondence/${bad.body.id}/send`)).status).toBe(422); // a file of another job
    const draft = await coord.post('/correspondence', { job_id: a, to: ['biomed@hospital-a.test'], subject: 'Photo of the label', body: 'As discussed (fictional).', file_ids: [photo] });
    expect((await outbox(w)).length).toBe(before); // a draft sends nothing
    expect((await coord.post(`/correspondence/${draft.body.id}/send`)).status).toBe(200);
    const sent = (await outbox(w)).at(-1);
    expect(sent.attachments.map((x: any) => x.file_id)).toEqual([photo]);
    const seen = (await coord.get(`/jobs/${a}`)).body.files.find((f: any) => f.id === photo);
    expect(seen.sent[0].to).toEqual(['biomed@hospital-a.test']);
    expect((await fileRow(w, photo)).visibility).toBe('internal'); // sending does not reclassify the file
    // The technician cannot send messages.
    expect((await tech.post('/correspondence', { job_id: a, to: ['x@hospital-a.test'], subject: 's', body: 'b', file_ids: [photo] })).status).toBe(403);
  }, 120_000);
});

describe('results: typed readings are the record; analyzer output is optional unless the checklist requires it', () => {
  it('submits without an analyzer file; a checklist that requires one asks for it; the technician then reads the issued document', async () => {
    const w = await makeWorld();
    const [a, b] = await startedJobs(w, [3, 4]);
    const tech = await w.as('tech1');
    const reviewer = await w.as('reviewer');
    await tech.post(`/jobs/${a}/start`);
    expect((await tech.post(`/jobs/${a}/submit`, calibrationResult(w))).status).toBe(200); // no analyzer file

    // The reviewer publishes a version that requires the original output: the job not started moves to it.
    const cur = (await reviewer.get('/procedures?service_type=calibration')).body.items.find((p: any) => p.id === w.fx.procCal);
    const v2 = await reviewer.post('/procedures', { code: cur.code, title: cur.title, service_type: 'calibration', body: cur.body, decision_rule: cur.decision_rule, checklist: cur.checklist, requires_original_output: true });
    await reviewer.post(`/procedures/${v2.body.id}/publish`, { change_note: 'The analyzer export is kept with every result (fictional)' });
    await tech.post(`/jobs/${b}/start`);
    const refused = await tech.post(`/jobs/${b}/submit`, calibrationResult(w, { procedure_id: null }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toMatch(/original output/);
    const csv = Buffer.from('FICTIONAL EXPORT\nflow,100,99.2\n', 'utf8');
    expect((await tech.upload('job', b!, csv, 'IDA-export.csv', 'instrument_output')).status).toBe(201);
    expect((await tech.post(`/jobs/${b}/submit`, calibrationResult(w, { procedure_id: null }))).status).toBe(200);

    // Review, then issue by the Authorized signatory; the technician reads the issued PDF but cannot issue.
    expect((await reviewer.post(`/jobs/${a}/review`, { decision: 'approve' })).status).toBe(200);
    expect((await tech.post(`/jobs/${a}/issue-document`, {})).status).toBe(403);
    expect((await (await w.as('signatory')).post(`/jobs/${a}/issue-document`, {})).status).toBe(201);
    const job = (await tech.get(`/jobs/${a}`)).body;
    expect(job.actions).not.toContain('issue_document');
    const doc = job.documents.find((d: any) => d.status === 'issued' && d.kind === 'calibration_certificate');
    expect(doc).toBeTruthy();
    expect((await tech.get(`/files/${doc.file_id}`)).status).toBe(200);
  }, 120_000);
});
