import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, type World } from './helpers';

/** docs/24: service-aware work orders, measurement points, instrument suitability and the reviewer's exceptions. */

async function job(w: World, serviceType: string, pump = 3) {
  const coord = await w.as('coord');
  const r = await coord.post('/requests', {
    client_org_id: w.fx.orgA,
    channel: 'phone',
    channel_evidence: 'Call log (fictional)',
    requester_name: 'Rene Requester',
    requested_by_user_id: w.fx.users.aRequester,
    site_id: w.fx.siteAMain,
    description: `${serviceType} (fictional)`,
    lines: [{ equipment_id: w.fx.pumpsA[pump], service_type: serviceType, service_location: 'on_site' }],
  });
  expect(r.status).toBe(201);
  const { jobIds } = await authorizeByQuotation(w, r.body.id);
  expect((await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 })).status).toBe(200);
  expect((await (await w.as('tech1')).post(`/jobs/${jobIds[0]}/start`)).status).toBe(200);
  return jobIds[0]!;
}

/** The reviewer publishes a PM checklist for the pump model with one required and one optional measurement point. */
async function pmTemplate(w: World) {
  const reviewer = await w.as('reviewer');
  const p = await reviewer.post('/procedures', {
    code: 'T-PM-PUMP',
    title: 'Pump PM (fictional)',
    service_type: 'pm',
    model_id: w.fx.modelPump,
    checklist: [{ key: 'clean', label: 'Cleaning', kind: 'check', required: true }],
    measurement_points: [
      { key: 'flow', label: 'Flow check at 100 mL/h', quantity: 'flow_rate', unit: 'mL/h', nominal: '100', limit_text: '± 5 % (fictional)', required: true },
      { key: 'batt', label: 'Battery voltage', quantity: 'voltage', unit: 'V', required: false },
    ],
  });
  expect(p.status).toBe(201);
  expect((await reviewer.post(`/procedures/${p.body.id}/publish`, { change_note: 'Model PM (fictional)' })).status).toBe(200);
  return p.body.id as string;
}

const pm = (w: World, o: Record<string, unknown> = {}) => ({
  service_date: '2026-12-07',
  findings: 'Dust inside; no fault found.',
  work_performed: 'Cleaned, inspected, battery terminals checked.',
  checklist_answers: [{ key: 'clean', value: 'pass' }],
  readings: [],
  outcome: 'pass',
  verification: { status: 'performed', summary: 'Ran at three settings; alarms work' },
  ...o,
});

describe('service-specific fields and checklist measurement points', () => {
  it('a PM needs its required point, drops an empty optional one, and is never a calibration form', async () => {
    const w = await makeWorld();
    await pmTemplate(w);
    const id = await job(w, 'pm');
    const tech = await w.as('tech1');
    const detail = (await tech.get(`/jobs/${id}`)).body.job;
    expect(detail.procedure_code).toBe('T-PM-PUMP');
    expect(detail.procedure_points.map((p: any) => p.key)).toEqual(['flow', 'batt']);

    // The required flow check is missing.
    const missing = await tech.post(`/jobs/${id}/submit`, pm(w));
    expect(missing.status).toBe(422);
    expect(JSON.stringify(missing.body)).toMatch(/Flow check at 100 mL\/h.*is required by the checklist/);
    // A calibration point does not belong to a PM; an answer to another checklist's item is refused.
    const flowCal = { point_key: 'flow', kind: 'calibration_point', parameter: 'Flow', unit: 'mL/h', as_found: '99', result: 'na' };
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, pm(w, { readings: [flowCal] }))).body)).toMatch(/does not belong to this service/);
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, pm(w, { checklist_answers: [{ key: 'clean', value: 'pass' }, { key: 'alarm', value: 'pass' }] }))).body)).toMatch(/do not belong to the attached checklist/);
    // Not applicable needs a reason; a pass needs a limit (the template supplies one, the browser cannot remove it).
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, pm(w, { readings: [{ point_key: 'flow', kind: 'check', parameter: 'Flow', unit: 'mL/h', result: 'na' }] }))).body)).toMatch(/say why it is not applicable/);

    // Flow measured with the infusion analyzer (optional instrument for PM, but checked when named); battery left empty.
    const ok = await tech.post(`/jobs/${id}/submit`, pm(w, {
      readings: [
        { point_key: 'flow', kind: 'check', quantity: 'flow_rate', parameter: 'Flow check at 100 mL/h', unit: 'mL/h', as_found: '99.0', limit_text: '± 5 % (fictional)', result: 'pass', instrument_id: w.fx.ida },
        { point_key: 'batt', kind: 'check', quantity: 'voltage', parameter: 'Battery voltage', unit: 'V', as_found: '' },
      ],
      references: [{ instrument_id: w.fx.ida, certificate_id: w.fx.idaCert }],
    }));
    expect(ok.status).toBe(200);
    const r = (await tech.get(`/jobs/${id}`)).body.results.at(-1);
    expect(r.readings).toHaveLength(1); // the empty optional point is not recorded
    expect(r.readings[0]).toMatchObject({ kind: 'check', point_key: 'flow', required: true, instrument_tag: 'IDA-01', suitability: { status: 'suitable' } });
  }, 120_000);

  it('a repair without any measurement or instrument is complete; units must belong to the quantity', async () => {
    const w = await makeWorld();
    const id = await job(w, 'repair');
    const tech = await w.as('tech1');
    const wrongUnit = await tech.post(`/jobs/${id}/submit`, pm(w, { checklist_answers: [], readings: [{ kind: 'check', quantity: 'voltage', parameter: 'Supply', unit: 'mL/h', as_found: '5', result: 'na' }] }));
    expect(JSON.stringify(wrongUnit.body)).toMatch(/mL\/h is not a unit of Voltage/);
    expect((await tech.post(`/jobs/${id}/submit`, pm(w, { checklist_answers: [] }))).status).toBe(200);
  }, 120_000);
});

describe('instrument suitability (docs/24)', () => {
  it('an infusion analyzer cannot record a leakage test; the safety analyzer can; out of range is refused', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const esaCert = (await (await w.as('assets')).post(`/instruments/${w.fx.esa}/certificates`, { cert_no: 'ESA-2026-11', issuer: 'Lab (fictional)', calibration_date: '2026-11-01', provider_due_date: '2027-11-01', covered_quantities: ['leakage_current', 'protective_earth_resistance'] })).body.id;
    const id = await job(w, 'electrical_safety');
    const tech = await w.as('tech1');
    const test = (instrument: string, value = '42') => ({
      service_date: '2026-12-07',
      findings: 'Class I; enclosure intact.',
      decision_rule: 'Simple acceptance (fictional)',
      outcome: 'pass',
      readings: [{ kind: 'safety_test', quantity: 'leakage_current', parameter: 'Equipment leakage', unit: 'µA', as_found: value, limit_text: '≤ 500 µA', result: 'pass', instrument_id: instrument }],
      references: [
        { instrument_id: w.fx.ida, certificate_id: w.fx.idaCert },
        { instrument_id: w.fx.esa, certificate_id: esaCert },
      ],
    });
    const wrong = await tech.post(`/jobs/${id}/submit`, test(w.fx.ida));
    expect(wrong.status).toBe(422);
    expect(JSON.stringify(wrong.body)).toMatch(/IDA-01 is not recorded as measuring Leakage current/);
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, test(w.fx.esa, '20000'))).body)).toMatch(/outside the recorded range of ESA-01/);
    // Two instruments confirmed: each test names the one that measured it (no guessing between them).
    const unnamed = test(w.fx.esa);
    delete (unnamed.readings[0] as any).instrument_id;
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, unnamed)).body)).toMatch(/choose the instrument that measured it/);
    expect((await tech.post(`/jobs/${id}/submit`, test(w.fx.esa))).status).toBe(200);
  }, 120_000);

  it('a certificate that does not cover the quantity, or is invalidated, is refused; exceptions never cover an invalid certificate', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    // A newer IDA certificate that records flow only (pressure not covered).
    const flowOnly = (await (await w.as('assets')).post(`/instruments/${w.fx.ida}/certificates`, { cert_no: 'IDA-2026-12', issuer: 'Lab (fictional)', calibration_date: '2026-12-01', provider_due_date: '2027-12-01', covered_quantities: ['flow_rate'] })).body.id;
    const [a] = (await authorizeByQuotation(w, (await coord.post('/requests', { client_org_id: w.fx.orgA, channel: 'phone', channel_evidence: 'x', requester_name: 'R', requested_by_user_id: w.fx.users.aRequester, site_id: w.fx.siteAMain, description: 'cal', lines: [{ equipment_id: w.fx.pumpsA[3], service_type: 'calibration', service_location: 'on_site' }] })).body.id)).jobIds;
    await coord.post(`/jobs/${a}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${a}/start`);
    const pressure = { kind: 'calibration_point', quantity: 'pressure', parameter: 'Occlusion pressure', unit: 'kPa', nominal: '100', as_found: '98', as_left: '98', limit_text: '± 10 kPa (fictional)', result: 'pass' };
    // The older certificate is no longer the one in force on the service date.
    expect(JSON.stringify((await tech.post(`/jobs/${a}/submit`, calibrationResult(w))).body)).toMatch(/use certificate IDA-2026-12/);
    const notCovered = await tech.post(`/jobs/${a}/submit`, calibrationResult(w, { references: [{ instrument_id: w.fx.ida, certificate_id: flowOnly }], readings: [...calibrationResult(w).readings, pressure] }));
    expect(JSON.stringify(notCovered.body)).toMatch(/certificate in use does not cover Pressure/);
    // Invalidated: refused whatever the exception.
    await (await w.as('ops')).post(`/instruments/certificates/${flowOnly}/invalidate`, { reason: 'Out of tolerance found (fictional)' });
    const ex = await (await w.as('reviewer')).post(`/jobs/${a}/instrument-exceptions`, { instrument_id: w.fx.ida, quantity: 'flow_rate', reason: 'x' });
    expect(ex.status).toBe(409); // the instrument is withdrawn
    expect(JSON.stringify((await tech.post(`/jobs/${a}/submit`, calibrationResult(w, { references: [{ instrument_id: w.fx.ida, certificate_id: flowOnly }] }))).body)).toMatch(/withdrawn|not valid/);
  }, 120_000);

  it('incomplete legacy data needs the reviewer’s confirmation; only the reviewer may record an exception', async () => {
    const w = await makeWorld();
    // A legacy instrument: no capabilities, a certificate without recorded coverage.
    await w.db.tx((q) => q.query('update reference_instruments set capabilities = null where id = $1', [w.fx.ida]));
    await w.db.tx((q) => q.query('update instrument_certificates set covered_quantities = null where id = $1', [w.fx.idaCert]));
    const id = await job(w, 'calibration');
    const tech = await w.as('tech1');
    expect((await tech.post(`/jobs/${id}/submit`, calibrationResult(w))).status).toBe(200); // usable, not silently "suitable"
    const r = (await tech.get(`/jobs/${id}`)).body.results.at(-1);
    expect(r.readings[0].suitability).toEqual({ status: 'unverified', reasons: ['Capabilities not recorded', 'Certificate coverage not recorded'], exception: null });
    const reviewer = await w.as('reviewer');
    const unconfirmed = await reviewer.post(`/jobs/${id}/review`, { decision: 'approve' });
    expect(unconfirmed.status).toBe(422);
    expect(JSON.stringify(unconfirmed.body)).toMatch(/Confirm the instruments/);
    expect((await reviewer.post(`/jobs/${id}/review`, { decision: 'approve', instrument_confirmation: 'Checked certificate EXT-CAL-2026-0110: covers flow 1–1000 mL/h (fictional)' })).status).toBe(200);
    const rev = (await reviewer.get(`/jobs/${id}`)).body.results.at(-1).reviews.at(-1);
    expect(rev.instrument_confirmation).toMatch(/covers flow/);

    // Recording capabilities later does not rewrite the submitted snapshot (historical record).
    expect((await tech.put(`/instruments/${w.fx.ida}/capabilities`, { capabilities: [] })).status).toBe(403);
    expect((await reviewer.put(`/instruments/${w.fx.ida}/capabilities`, { capabilities: [{ quantity: 'flow_rate', unit: 'mmHg', range_min: 1, range_max: 1000 }] })).status).toBe(422);
    expect((await reviewer.put(`/instruments/${w.fx.ida}/capabilities`, { capabilities: [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }] })).status).toBe(200);
    expect((await tech.get(`/jobs/${id}`)).body.results.at(-1).readings[0].suitability.status).toBe('unverified');
  }, 120_000);

  it('an exception: not by the technician or the office; recorded by the reviewer; shown on the result', async () => {
    const w = await makeWorld();
    const id = await job(w, 'calibration');
    const tech = await w.as('tech1');
    const high = calibrationResult(w, { readings: [{ kind: 'calibration_point', quantity: 'flow_rate', parameter: 'Flow rate', unit: 'mL/h', nominal: '1100', as_found: '1098', as_left: '1098', limit_text: 'per method', result: 'pass' }] });
    expect(JSON.stringify((await tech.post(`/jobs/${id}/submit`, high)).body)).toMatch(/outside the recorded range of IDA-01/);
    const ask = { instrument_id: w.fx.ida, quantity: 'flow_rate', reason: 'Certificate EXT-CAL-2026-0110 page 2 covers up to 1200 mL/h; register to be corrected (fictional)' };
    expect((await tech.post(`/jobs/${id}/instrument-exceptions`, ask)).status).toBe(403);
    expect((await (await w.as('coord')).post(`/jobs/${id}/instrument-exceptions`, ask)).status).toBe(403);
    const reviewer = await w.as('reviewer');
    expect((await reviewer.post(`/jobs/${id}/instrument-exceptions`, ask)).status).toBe(201);
    expect((await reviewer.post(`/jobs/${id}/instrument-exceptions`, ask)).status).toBe(409); // retry: one live exception
    expect((await tech.post(`/jobs/${id}/submit`, high)).status).toBe(200);
    const d = (await reviewer.get(`/jobs/${id}`)).body;
    expect(d.instrument_exceptions).toHaveLength(1);
    expect(d.results.at(-1).readings[0].suitability).toMatchObject({ status: 'unsuitable', exception: ask.reason });
    expect((await reviewer.post(`/jobs/${id}/review`, { decision: 'approve' })).status).toBe(422); // still confirmed in words
  }, 120_000);
});
