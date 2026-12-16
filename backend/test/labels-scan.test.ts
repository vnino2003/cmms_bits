import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, makeWorld, requestCalibration, type World } from './helpers';

/*
 * docs/31: QR labels identify the physical unit (permanent code); printing is recorded and reprints need a reason;
 * scan lookups apply scope and only list jobs the viewer may open; scanning never changes a job.
 */
const label = async (w: World, who: 'coord' | 'tech1', id: string) => (await w.as(who)).get(`/labels/equipment/${id}`);
const resolve = async (w: World, who: 'coord' | 'tech1' | 'tech2' | 'ops', text: string, extra: Record<string, unknown> = {}) => (await w.as(who)).post('/scan/resolve', { text, ...extra });

async function jobsOn(w: World, pumps: number[], assignee: 'tech1' | 'tech2' = 'tech1') {
  const rid = await requestCalibration(w, pumps);
  const { jobIds } = await authorizeByQuotation(w, rid);
  for (const id of jobIds) expect((await (await w.as('coord')).post(`/jobs/${id}/assign`, { assignee_user_id: w.fx.users[assignee] })).status).toBe(200);
  return jobIds;
}

describe('equipment QR labels and scanning (docs/31)', { timeout: 120_000 }, () => {
  it('the code is issued once, survives edits, prints are recorded, reprints need a reason, batch works', async () => {
    const w = await makeWorld();
    const unit = w.fx.pumpsA[0]!;
    const l1 = await label(w, 'coord', unit);
    expect(l1.status).toBe(200);
    expect(l1.body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(l1.body.payload).toBe(`BITS1:EQ:${l1.body.code}`);
    expect(l1.body.svg).toContain('<svg');
    expect(JSON.stringify(l1.body.lines)).not.toMatch(/Hospital A/); // no client name on the label
    // Ordinary edits keep the identity.
    expect((await (await w.as('coord')).patch(`/equipment/${unit}`, { asset_tag: 'NEW-TAG-1', reason: 'New hospital asset sticker' })).status).toBe(200);
    expect((await label(w, 'coord', unit)).body.code).toBe(l1.body.code);
    // Technicians do not print.
    expect((await (await w.as('tech1')).post('/labels/print', { equipment_ids: [unit], layout: 'single_50x30' })).status).toBe(403);
    const coord = await w.as('coord');
    const p1 = await coord.post('/labels/print', { equipment_ids: [unit], layout: 'single_50x30' });
    expect(p1.status).toBe(200);
    expect(String(p1.body).startsWith('%PDF')).toBe(true);
    // Preview records nothing; a second real print is a reprint and needs a reason.
    expect((await coord.post('/labels/print', { equipment_ids: [unit], layout: 'single_50x30', preview: true })).status).toBe(200);
    expect((await coord.post('/labels/print', { equipment_ids: [unit], layout: 'single_50x30' })).status).toBe(422);
    expect((await coord.post('/labels/print', { equipment_ids: [unit], layout: 'single_50x30', reason: 'Label damaged by cleaning agent' })).status).toBe(200);
    const batch = await coord.post('/labels/print', { equipment_ids: [w.fx.pumpsA[1], w.fx.pumpsA[2], w.fx.pumpsA[3]], layout: 'sheet_a4_3x8' });
    expect(batch.status).toBe(200);
    const prints = await w.db.tx((q) => q.query<{ equipment_id: string; reprint: boolean; batch_id: string; reason: string }>('select equipment_id, reprint, batch_id, reason from equipment_label_prints order by printed_at'));
    expect(prints).toHaveLength(5);
    expect(prints.filter((p) => p.reprint).map((p) => p.reason)).toEqual(['Label damaged by cleaning agent']);
    expect(new Set(prints.slice(2).map((p) => p.batch_id)).size).toBe(1);
    // The label's own history.
    expect((await label(w, 'coord', unit)).body.prints).toHaveLength(2);
  });

  it('resolve: own label, typed code, unknown code, links never opened, mapped hospital identifiers (exact only)', async () => {
    const w = await makeWorld();
    const [job] = await jobsOn(w, [0]);
    const unit = w.fx.pumpsA[0]!;
    const code = (await label(w, 'coord', unit)).body.code as string;
    let r = await resolve(w, 'coord', `BITS1:EQ:${code}`);
    expect(r.body).toMatchObject({ result: 'unit', how: 'label', unit: { id: unit } });
    expect(r.body.jobs.map((j: any) => j.id)).toEqual([job]);
    r = await resolve(w, 'coord', `eq ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`, { via: 'typed' });
    expect(r.body.unit.id).toBe(unit);
    r = await resolve(w, 'coord', 'BITS1:EQ:ZZZZZZZZ');
    expect(r.body).toMatchObject({ result: 'none' });
    expect(r.body.message).toMatch(/No registered unit/);
    r = await resolve(w, 'coord', 'https://evil.example/steal?eq=1');
    expect(r.body.result).toBe('none');
    expect(r.body.message).toMatch(/not opened/);
    // The hospital's own QR text, mapped once by the office, resolves exactly; a near-miss does not.
    const coord = await w.as('coord');
    expect((await coord.post(`/labels/equipment/${unit}/external`, { scheme: 'hospital_qr', value: 'HOSPA-ASSET:000123' })).status).toBe(201);
    expect((await coord.post(`/labels/equipment/${w.fx.pumpsA[1]}/external`, { scheme: 'hospital_qr', value: 'HOSPA-ASSET:000123' })).status).toBe(409);
    expect((await coord.post(`/labels/equipment/${unit}/external`, { scheme: 'other', value: `BITS1:EQ:${code}` })).status).toBe(422);
    expect((await resolve(w, 'coord', 'HOSPA-ASSET:000123')).body).toMatchObject({ result: 'unit', how: 'external', unit: { id: unit } });
    expect((await resolve(w, 'coord', 'HOSPA-ASSET:0001234')).body.result).toBe('none');
    // Typed serial number (manual fallback).
    const serial = (await coord.get(`/equipment/${unit}`)).body.equipment?.serial_no ?? (await coord.get(`/equipment/${unit}`)).body.serial_no;
    expect((await resolve(w, 'coord', serial, { via: 'typed' })).body.unit?.id).toBe(unit);
  });

  it('technician scope: only units of their own jobs; several jobs on one unit are listed; others see nothing', async () => {
    const w = await makeWorld();
    const unit = w.fx.pumpsA[0]!;
    const first = await jobsOn(w, [0]);
    const second = await jobsOn(w, [0]); // a second open job (another request) on the same unit
    const code = (await label(w, 'coord', unit)).body.code as string;
    const t1 = await resolve(w, 'tech1', `BITS1:EQ:${code}`);
    expect(t1.body.result).toBe('unit');
    expect(t1.body.jobs.map((j: any) => j.id).sort()).toEqual([...first, ...second].sort());
    expect(t1.body.jobs.every((j: any) => j.mine)).toBe(true);
    // tech2 has no job on it: same message as an unknown code, no unit details, no jobs.
    const t2 = await resolve(w, 'tech2', `BITS1:EQ:${code}`);
    expect(t2.body).toMatchObject({ result: 'none', message: 'This code does not match a unit in your jobs.' });
    expect(t2.body.unit).toBeUndefined();
    // A unit with only someone else's job: tech1 sees nothing of it.
    await jobsOn(w, [5], 'tech2');
    const otherCode = (await label(w, 'coord', w.fx.pumpsA[5]!)).body.code as string;
    expect((await resolve(w, 'tech1', `BITS1:EQ:${otherCode}`)).body.result).toBe('none');
    expect((await label(w, 'tech1', w.fx.pumpsA[5]!)).status).toBe(404);
  });

  it('in a job: match or mismatch is reported; nothing about the job changes', async () => {
    const w = await makeWorld();
    const [job] = await jobsOn(w, [0, 1]);
    const right = (await label(w, 'coord', w.fx.pumpsA[0]!)).body.code as string;
    const wrong = (await label(w, 'coord', w.fx.pumpsA[1]!)).body.code as string;
    const before = (await (await w.as('coord')).get(`/jobs/${job}`)).body.job.status;
    let r = await resolve(w, 'tech1', `BITS1:EQ:${wrong}`, { job_id: job });
    expect(r.body).toMatchObject({ result: 'unit', match: false, expected: { id: job } });
    r = await resolve(w, 'tech1', `BITS1:EQ:${right}`, { job_id: job });
    expect(r.body.match).toBe(true);
    const after = (await (await w.as('coord')).get(`/jobs/${job}`)).body;
    expect(after.job.status).toBe(before);
    expect(after.results).toHaveLength(0);
    const events = await w.db.tx((q) => q.query<{ kind: string }>(`select kind from job_events where job_id = $1 and kind like 'unit_scan%' order by at`, [job]));
    expect(events.map((e) => e.kind)).toEqual(['unit_scan_mismatch', 'unit_scan_matched']);
    // Someone else's job cannot be used to probe.
    expect((await resolve(w, 'tech2', `BITS1:EQ:${right}`, { job_id: job })).status).toBe(404);
  });
});
