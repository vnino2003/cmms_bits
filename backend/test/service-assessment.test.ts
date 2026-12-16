import { describe, expect, it } from 'vitest';
import { buildJobDocModel, loadJobDocData } from '../src/core/documents';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration, type World } from './helpers';

/* docs/11 decisions D3 (accreditation per parameter and range) and D4 (electrical safety test + test report). */

async function recordScope(w: World, serviceType: string, items: { parameter: string; range_text: string; cmc_text?: string }[]) {
  const quality = await w.as('quality');
  const r = await quality.post('/accreditation', {
    body: 'ANAB (fictional test record)',
    standard: 'ISO/IEC 17025:2017',
    certificate_no: `TEST-${serviceType}`,
    service_type: serviceType,
    scope_text: 'As on the scope schedule (fictional)',
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    statement: 'Accredited results (fictional test statement)',
    items,
  });
  expect(r.status).toBe(201);
  const list = await quality.get('/accreditation');
  return list.body.items.find((s: any) => s.id === r.body.id).items as { id: string; parameter: string }[];
}

async function jobFor(w: World, serviceType: string) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    channel: 'phone',
    channel_evidence: 'Call log (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain,
    description: 'Electrical safety testing',
    lines: [{ equipment_id: w.fx.pumpsA[3], service_type: serviceType, service_location: 'on_site' }],
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  expect((await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
  const tech = await w.as('tech1');
  expect((await tech.post(`/jobs/${jobIds[0]}/start`)).status).toBe(200);
  return jobIds[0]!;
}

describe('electrical safety test and accreditation per parameter (docs/11 D3, D4)', () => {
  it('issues a TEST REPORT that claims accreditation only for the readings under a scope item', async () => {
    const w = await makeWorld();
    const items = await recordScope(w, 'electrical_safety', [{ parameter: 'Protective earth resistance', range_text: '0 to 1 Ω' }]);
    const calItems = await recordScope(w, 'calibration', [{ parameter: 'Flow rate', range_text: '1 to 999 mL/h' }]);
    const jobId = await jobFor(w, 'electrical_safety');
    const tech = await w.as('tech1');

    // The work form only offers items of this service type that are valid on the service date.
    const applicable = await tech.get('/accreditation/applicable?service_type=electrical_safety&date=2026-12-07');
    expect(applicable.body.items.map((i: any) => i.id)).toEqual([items[0]!.id]);

    // The test instrument is the electrical safety analyzer, with a certificate that covers these tests (docs/24).
    const esaCert = await (await w.as('assets')).post(`/instruments/${w.fx.esa}/certificates`, { cert_no: 'EXT-CAL-2026-1101', issuer: 'Example Calibration Lab (fictional)', calibration_date: '2026-11-01', provider_due_date: '2027-11-01', covered_quantities: ['protective_earth_resistance', 'leakage_current', 'insulation_resistance'] });
    const result = {
      service_date: '2026-12-07',
      findings: 'Class I unit; enclosure intact.',
      decision_rule: 'Simple acceptance against the limits of the test method (fictional)',
      outcome: 'pass',
      references: [{ instrument_id: w.fx.esa, certificate_id: esaCert.body.id }],
      readings: [
        { parameter: 'Protective earth resistance', quantity: 'protective_earth_resistance', unit: 'Ω', as_found: '0.12', limit_text: '≤ 0.3 Ω', result: 'pass', scope_item_id: items[0]!.id },
        { parameter: 'Equipment leakage current', quantity: 'leakage_current', unit: 'µA', as_found: '42', limit_text: '≤ 500 µA', result: 'pass' },
      ],
    };
    // A scope item of another service type cannot be claimed.
    const wrong = await tech.post(`/jobs/${jobId}/submit`, { ...result, readings: [{ ...result.readings[0], scope_item_id: calItems[0]!.id }] });
    expect(wrong.status).toBe(422);
    // A test without a limit is incomplete.
    const noLimit = await tech.post(`/jobs/${jobId}/submit`, { ...result, readings: [{ ...result.readings[1], limit_text: '' }] });
    expect(noLimit.status).toBe(422);
    expect(JSON.stringify(noLimit.body)).toContain('limit');

    expect((await tech.post(`/jobs/${jobId}/submit`, result)).status).toBe(200);
    expect((await (await w.as('reviewer')).post(`/jobs/${jobId}/review`, { decision: 'approve' })).status).toBe(200);
    const issued = await (await w.as('signatory')).post(`/jobs/${jobId}/issue-document`, {});
    expect(issued.status).toBe(201);
    expect(issued.body.number).toMatch(/^TST-2026-/);
    const [d] = await w.db.tx((q) => q.query<{ kind: string }>('select kind from documents where id = $1', [issued.body.id]));
    expect(d!.kind).toBe('test_report');

    const model = await w.db.tx(async (q) => buildJobDocModel(q, await loadJobDocData(q, jobId), { number: 'X', revision: 0, draft: true, issuedAt: null, signatory: null }));
    expect(model.title).toBe('Electrical Safety Test Report');
    const table = model.sections.find((s) => s.heading === 'Test results') as any;
    expect(table.columns.map((c: any) => c.label)).toContain('Accredited');
    expect(table.rows.map((r: string[]) => r.at(-1))).toEqual(['Yes', 'No']);
    expect(model.notes.join(' ')).toContain('covers only the results marked "Yes"');
    expect(model.notes.join(' ')).toContain('TEST-electrical_safety');
  }, 90_000);

  it('a calibration with no reading under a scope item claims no accreditation, even when a scope exists for the service', async () => {
    const w = await makeWorld();
    await recordScope(w, 'calibration', [{ parameter: 'Flow rate', range_text: '1 to 999 mL/h' }]);
    const requestId = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, requestId);
    const coord = await w.as('coord');
    expect((await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
    const tech = await w.as('tech1');
    expect((await tech.post(`/jobs/${jobIds[0]}/start`)).status).toBe(200);
    expect((await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w, { decision_rule: 'Simple acceptance (fictional)' }))).status).toBe(200);
    expect((await (await w.as('reviewer')).post(`/jobs/${jobIds[0]}/review`, { decision: 'approve' })).status).toBe(200);
    const model = await w.db.tx(async (q) => buildJobDocModel(q, await loadJobDocData(q, jobIds[0]!), { number: 'X', revision: 0, draft: true, issuedAt: null, signatory: null }));
    expect(model.notes).toContain('No accreditation is claimed for this document.');
    const results = model.sections.find((s) => s.heading === 'Results') as any;
    expect(results.columns.map((c: any) => c.label)).not.toContain('Accredited');
  }, 90_000);
});
