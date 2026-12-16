import { describe, expect, it } from 'vitest';
import { renderPdf, type DocModel } from '../src/pdf/render';
import { sampleModel } from '../src/core/docTemplates';
import { authorizeByQuotation, makeWorld, type World } from './helpers';

/*
 * docs/33: company-maintained document content. Publishing makes append-only revisions; issued documents record the
 * content revision used and are never re-rendered; preview stores nothing; accreditation wording cannot be typed in.
 * Also: generated documents open for the people who handled the work (custody slip for the job's readers and the
 * collector), and layouts hold with long content.
 */

const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;
const content = (extra: string[] = [], form_ref = '') => ({ extra_statements: extra, form_ref, footer_note: '' });

async function pickupSlip(w: World) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'Call log (fictional)', requester_name: 'Rene Requester', requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain, description: 'Template test (fictional)', lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'calibration', service_location: 'provider_workshop' }],
  });
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  const pu = await coord.post('/movements', { direction: 'pickup', equipment_id: w.fx.pumpsA[0], job_ids: jobIds, collector_user_id: w.fx.users.tech2, planned_date: '2026-12-08' });
  expect((await (await w.as('tech2')).post(`/movements/${pu.body.id}/collect`, { at: '2026-12-07T01:00:00Z', client_person: 'Rene (fictional)', serial_matches: true })).status).toBe(200);
  const rec = await (await w.as('custody')).post(`/movements/${pu.body.id}/receive`, { at: '2026-12-07T01:45:00Z', location: 'Workshop', serial_matches: true });
  expect(rec.status).toBe(200);
  const [doc] = await w.db.tx((q) => q.query<{ id: string; file_id: string; template_revision: string }>(`select id, file_id, template_revision from documents where kind = 'receiving_slip'`));
  return { jobId: jobIds[0]!, doc: doc! };
}

describe('document templates (docs/33)', { timeout: 120_000 }, () => {
  it('administrators publish append-only revisions; others cannot; unsafe content is refused', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    expect((await (await w.as('coord')).get('/document-templates')).status).toBe(403);
    expect((await (await w.as('coord')).post('/document-templates/CAL-TPL', { content: content(['x']), note: 'Try it' })).status).toBe(403);

    const list = await admin.get('/document-templates');
    expect(list.status).toBe(200);
    expect(list.body.templates.find((t: any) => t.key === 'CAL-TPL')).toMatchObject({ revision: 0, issued: true });

    // A reason is required; accreditation wording is printed only from the recorded scope.
    expect((await admin.post('/document-templates/CAL-TPL', { content: content(['Keep with the equipment file.']), note: '' })).status).toBe(422);
    expect((await admin.post('/document-templates/CAL-TPL', { content: content(['Calibration accredited to ISO/IEC 17025.']), note: 'Add claim' })).status).toBe(422);
    expect((await admin.post('/document-templates/NOPE', { content: content(), note: 'Unknown key' })).status).toBe(404);

    expect((await admin.post('/document-templates/CAL-TPL', { content: content(['Keep with the equipment file.']), note: 'First company statement' })).body.revision).toBe(1);
    expect((await admin.post('/document-templates/CAL-TPL', { content: content(['Keep with the equipment file.'], 'BITS-QF-07 rev A'), note: 'Form approved' })).body.revision).toBe(2);

    // Letterhead: colour format and a real image only.
    expect((await admin.post('/document-templates/BRAND', { content: { accent: 'green', tagline: '', logo: null }, note: 'Bad colour' })).status).toBe(422);
    expect((await admin.post('/document-templates/BRAND', { content: { accent: '#0b5cad', tagline: '', logo: { mime: 'image/png', data: Buffer.from('not an image').toString('base64') } }, note: 'Bad logo' })).status).toBe(422);
    expect((await admin.post('/document-templates/BRAND', { content: { accent: '#0b5cad', tagline: 'Biomedical services', logo: { mime: 'image/png', data: PNG_1x1 } }, note: 'New letterhead' })).status).toBe(201);

    // History is kept, newest first; earlier content stays readable.
    const after = (await admin.get('/document-templates')).body;
    expect(after.templates.find((t: any) => t.key === 'CAL-TPL').history.map((h: any) => h.revision)).toEqual([2, 1]);
    expect((await admin.get('/document-templates/CAL-TPL/revisions/1')).body.content.form_ref).toBe('');
    // Append-only in the database itself.
    await expect(w.db.tx((q) => q.query(`update document_template_revisions set note = 'changed' where template_key = 'CAL-TPL'`))).rejects.toThrow(/append-only/);
    await expect(w.db.tx((q) => q.query(`delete from document_template_revisions where template_key = 'CAL-TPL'`))).rejects.toThrow(/append-only/);
    // Audited, without the logo bytes.
    const [a] = await w.db.tx((q) => q.query<{ data: any }>(`select data from audit_logs where action = 'document_template.published' and data->>'key' = 'BRAND'`));
    expect(JSON.stringify(a!.data)).not.toContain(PNG_1x1);
  });

  it('preview renders sample data with the proposed content and stores nothing', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    const before = (await w.db.tx((q) => q.query('select 1 from document_template_revisions'))).length;
    for (const long of [false, true]) {
      const r = await admin.post('/document-templates/TST-TPL/preview', { content: content(['Preview statement.']), long });
      expect(r.status).toBe(200);
      expect(String(r.body).startsWith('%PDF')).toBe(true);
      expect(pageCount(r.body as Buffer)).toBeGreaterThanOrEqual(long ? 2 : 1);
    }
    expect((await admin.post('/document-templates/BRAND/preview', { content: { accent: '#123456', tagline: '', logo: null } })).status).toBe(200);
    expect((await w.db.tx((q) => q.query('select 1 from document_template_revisions'))).length).toBe(before);
  });

  it('an issued document records the content revision it used; the stored PDF never changes afterwards', async () => {
    const w = await makeWorld();
    const admin = await w.as('admin');
    expect((await admin.post('/document-templates/RCV-TPL', { content: content(['Check the accessories listed before signing.']), note: 'Accessories reminder' })).status).toBe(201);
    const { doc } = await pickupSlip(w);
    expect(doc.template_revision).toBe('3.1');
    const coord = await w.as('coord');
    const first = (await coord.get(`/files/${doc.file_id}`)).body as Buffer;
    // A later revision does not touch the issued slip.
    expect((await admin.post('/document-templates/RCV-TPL', { content: content(['Changed wording.']), note: 'Wording change' })).status).toBe(201);
    expect(Buffer.compare((await coord.get(`/files/${doc.file_id}`)).body as Buffer, first)).toBe(0);
  });

  it('a custody slip opens for the collector and the job readers, not for unrelated technicians', async () => {
    const w = await makeWorld();
    const { jobId, doc } = await pickupSlip(w);
    expect((await (await w.as('tech2')).get(`/files/${doc.file_id}`)).status).toBe(200); // the collector
    expect((await (await w.as('tech1')).get(`/files/${doc.file_id}`)).status).toBe(404); // not assigned yet
    expect((await (await w.as('coord')).post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
    expect((await (await w.as('tech1')).get(`/files/${doc.file_id}`)).status).toBe(200); // now the job's technician
  });

  it('layout holds with long content: long titles fit, tables continue, statements and signatures stay together', async () => {
    const long = { ...sampleModel('SRV-TPL', true), title: 'Service Completion and Receipt Form with a Very Long Title' } as DocModel;
    const pdf = await renderPdf(long);
    expect(pageCount(pdf)).toBeGreaterThanOrEqual(2);
    const short = await renderPdf(sampleModel('QTN-TPL', false));
    expect(pageCount(short)).toBe(1);
  });
});
