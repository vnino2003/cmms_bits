import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration } from './helpers';

/** docs/26: one company asset, managed locations, custodian vs holder, planned vs actual instrument use. */

describe('company assets and reference instruments', { timeout: 60_000 }, () => {
  it('registers an instrument through the inventory once, with its certificate; duplicates and status conflicts are refused', async () => {
    const w = await makeWorld();
    const custody = await w.as('assets') // docs/32: company assets belong to the Asset & instrument officer;
    const ops = await w.as('ops');
    const tech = await w.as('tech1');

    const loc = await custody.post('/inventory/locations', { name: 'Main Office', kind: 'office' });
    expect(loc.status).toBe(201);
    expect((await custody.post('/inventory/locations', { name: ' main office ' })).body).toMatchObject({ id: loc.body.id, existing: true });
    expect((await tech.post('/inventory/locations', { name: 'Van' })).status).toBe(403);

    const reg = {
      asset_tag: 'IDA-02', name: 'Infusion device analyzer (second)', category: 'reference_instrument', manufacturer: 'Example Metrology (fictional)', model: 'IDA-X', serial_no: 'IDA-77002',
      location_id: loc.body.id, custodian_user_id: w.fx.users.custody,
      instrument: {
        capabilities: [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }],
        certificate: { cert_no: 'EXT-CAL-2026-0901', issuer: 'Example Calibration Lab (fictional)', calibration_date: '2026-09-01', provider_due_date: '2027-09-01', covered_quantities: ['flow_rate'] },
      },
    };
    expect((await ops.post('/inventory', reg)).status).toBe(403);
    const created = await custody.post('/inventory', reg);
    expect(created.status).toBe(201);
    const { id: assetId, instrument_id: instId } = created.body;
    // The same analyzer again (same maker and serial as IDA-01) is flagged; a reused tag is refused.
    const dup = await custody.post('/inventory', { ...reg, asset_tag: 'IDA-09', serial_no: 'IDA-77001', instrument: null });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('possible_duplicate');
    expect((await custody.post('/inventory', { ...reg, serial_no: 'OTHER' })).status).toBe(409);

    // Both views open the same identity: the instrument record shows the asset's location and custodian.
    const inst = (await custody.get(`/instruments/${instId}`)).body;
    expect(inst.asset).toMatchObject({ id: assetId, location_name: 'Main Office', custodian_name: expect.any(String) });
    expect(inst.certificates.map((c: any) => c.cert_no)).toEqual(['EXT-CAL-2026-0901']);
    expect(inst.instrument.capabilities).toHaveLength(1);
    // One technical status: the inventory refuses its own status for an instrument and shows the register's.
    expect((await custody.post(`/inventory/${assetId}/status`, { status: 'under_repair', reason: 'x' })).status).toBe(409);
    expect((await custody.post(`/instruments/${instId}/status`, { status: 'out_for_calibration', reason: 'Sent to the external lab (fictional)' })).status).toBe(200);
    expect((await custody.get('/inventory')).body.items.find((i: any) => i.id === assetId).status).toBe('out_for_calibration');
    expect((await custody.patch(`/inventory/${assetId}`, { serial_no: 'changed' })).status).toBe(409);

    // An instrument registered on the Reference instruments page gets its asset record too.
    const direct = await custody.post('/instruments', { tag: 'THM-01', description: 'Reference thermometer (fictional)', manufacturer: 'Example', serial_no: 'T-1' });
    expect(direct.status).toBe(201);
    expect((await custody.get('/inventory')).body.items.some((i: any) => i.instrument_id === direct.body.id && i.asset_tag === 'THM-01')).toBe(true);
  });

  it('locations and custodians move with a trace; a holder is not technical use; locations merge deliberately', async () => {
    const w = await makeWorld();
    const custody = await w.as('assets');
    const lab = (await custody.get('/inventory/options')).body.locations.find((l: any) => l.name === 'Calibration Lab');
    const store = await custody.post('/inventory/locations', { name: 'Storage', kind: 'storage' });
    const store2 = await custody.post('/inventory/locations', { name: 'Store room', kind: 'storage' });
    const tool = await custody.post('/inventory', { asset_tag: 'TL-9', name: 'Torque driver (fictional)', category: 'tool', location_id: store2.body.id });
    const ida = (await custody.get('/inventory')).body.items.find((i: any) => i.asset_tag === 'IDA-01');
    expect(ida.location_id).toBe(lab.id);

    expect((await custody.patch(`/inventory/${ida.id}`, { location_id: store.body.id, reason: 'Moved for the weekend (fictional)' })).status).toBe(200);
    expect((await custody.patch(`/inventory/${ida.id}`, { custodian_user_id: w.fx.users.coord })).status).toBe(200);
    expect((await custody.post(`/inventory/${ida.id}/checkout`, { holder_user_id: w.fx.users.tech1, note: 'Taken to Hospital A (fictional)' })).status).toBe(200);
    expect((await custody.post(`/inventory/${ida.id}/checkout`, { holder_user_id: w.fx.users.tech2 })).status).toBe(409);
    const d = (await custody.get(`/inventory/${ida.id}`)).body;
    expect(d.movements.map((m: any) => m.kind)).toEqual(expect.arrayContaining(['location', 'custodian', 'checkout']));
    expect(d.item).toMatchObject({ custodian_user_id: w.fx.users.coord, holder_user_id: w.fx.users.tech1 });
    // Holding it is not using it: the instrument's use history stays empty.
    expect((await custody.get(`/instruments/${w.fx.ida}`)).body.usage).toEqual([]);
    expect((await custody.post(`/inventory/${ida.id}/checkin`, {})).status).toBe(200);

    // A location still holding assets cannot be switched off; merging moves them and records it on each.
    expect((await custody.patch(`/inventory/locations/${store2.body.id}`, { is_active: false })).status).toBe(409);
    expect((await custody.post(`/inventory/locations/${store2.body.id}/merge`, { into_id: store.body.id, reason: 'Same room, two names (fictional)' })).body.moved).toBe(1);
    const t = (await custody.get(`/inventory/${tool.body.id}`)).body;
    expect(t.item.location_name).toBe('Storage');
    expect(t.movements[0].reason).toMatch(/merged/);
  });

  it('plans and reserves an instrument without double-booking, and records the actual one used with the reason', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const tech = await w.as('tech1');
    const requestId = await requestCalibration(w, [0, 1]);
    const { jobIds } = await authorizeByQuotation(w, requestId);
    const [a, b] = jobIds as [string, string];
    for (const id of jobIds) await coord.post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users.tech1 });
    expect((await coord.put(`/jobs/${a}/planned-instruments`, { instrument_ids: [w.fx.ida] })).status).toBe(200);
    // No date yet: a plan only, nothing reserved.
    expect((await coord.post(`/jobs/${a}/instrument-reservations`, { instrument_id: w.fx.ida })).status).toBe(422);
    await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-09', job_ids: [a] });
    await coord.post('/visits', { client_org_id: w.fx.orgA, site_id: w.fx.siteAMain, planned_date: '2026-12-09', job_ids: [b] });
    const res = await coord.post(`/jobs/${a}/instrument-reservations`, { instrument_id: w.fx.ida });
    expect(res.status).toBe(201);
    expect(res.body.reserved_for).toBe('2026-12-09');
    // An expired certificate on that date cannot be reserved.
    expect((await coord.post(`/jobs/${a}/instrument-reservations`, { instrument_id: w.fx.esa })).status).toBe(409);
    // Another visit the same day: refused unless the overlap is deliberate.
    const clash = await coord.post(`/jobs/${b}/instrument-reservations`, { instrument_id: w.fx.ida });
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toMatch(/already reserved/);
    expect((await coord.post(`/jobs/${b}/instrument-reservations`, { instrument_id: w.fx.ida, override_reason: 'Morning and afternoon at the same hospital (fictional)' })).status).toBe(201);
    const pa = (await coord.get(`/jobs/${a}`)).body.planned_instruments[0];
    expect(pa).toMatchObject({ tag: 'IDA-01', usable: true, reservation: { reserved_for: '2026-12-09', stale: false } });
    // The plan and the reservation are not use.
    expect((await coord.get(`/instruments/${w.fx.ida}`)).body.usage).toEqual([]);
    expect((await coord.get(`/instruments/${w.fx.ida}`)).body.planned.map((p: any) => p.number).sort()).toHaveLength(2);

    // Actual use: the planned instrument needs no reason; another one does, and both are kept.
    for (const id of jobIds) await tech.post(`/jobs/${id}/start`);
    expect((await tech.post(`/jobs/${a}/submit`, calibrationResult(w))).status).toBe(200);
    await coord.put(`/jobs/${b}/planned-instruments`, { instrument_ids: [w.fx.esa] });
    expect((await coord.get(`/jobs/${b}`)).body.planned_instruments.map((p: any) => p.tag)).toEqual(['ESA-01']);
    const noReason = await tech.post(`/jobs/${b}/submit`, calibrationResult(w));
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.message).toMatch(/not the planned instrument/);
    expect((await tech.post(`/jobs/${b}/submit`, calibrationResult(w, { references: [{ instrument_id: w.fx.ida, certificate_id: w.fx.idaCert, replacement_reason: 'ESA-01 certificate expired; flow needs the IDA (fictional)' }] }))).status).toBe(200);
    const usage = (await coord.get(`/instruments/${w.fx.ida}`)).body.usage;
    expect(usage).toHaveLength(2);
    expect(usage.find((x: any) => x.job_id === a)).toMatchObject({ was_planned: true, replacement_reason: null, performer_name: expect.any(String), version: 1, cert_no: 'EXT-CAL-2026-0110', can_open: true });
    expect(usage.find((x: any) => x.job_id === b)).toMatchObject({ was_planned: false, replacement_reason: expect.stringMatching(/expired/) });
    const rb = (await coord.get(`/jobs/${b}`)).body.results[0];
    expect(rb.references[0]).toMatchObject({ instrument_tag: 'IDA-01', was_planned: false });
    // A technician without the job sees usage in scope but cannot open jobs that are not theirs.
    const other = (await (await w.as('tech2')).get(`/instruments/${w.fx.ida}`)).body.usage;
    expect(other.every((x: any) => x.can_open === false)).toBe(true);
  });
});
