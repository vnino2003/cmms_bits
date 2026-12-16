import { describe, expect, it } from 'vitest';
import { authorizeByQuotation, makeWorld } from './helpers';

describe('company inventory and lab board (docs/14-INVENTORY-AND-LAB.md)', () => {
  it('only instruments/custody managers edit; every change is audited; history is append-only; no deletes', async () => {
    const w = await makeWorld();
    const custody = await w.as('assets');
    const coord = await w.as('coord');
    const tech = await w.as('tech1');
    const ops = await w.as('ops');

    // Reading: coordinators (custody.manage) and Service managers (reports.read). Not a technician or the System admin.
    expect((await tech.get('/inventory')).status).toBe(403);
    expect((await (await w.as('admin')).get('/inventory')).status).toBe(403);
    const list0 = await ops.get('/inventory');
    expect(list0.status).toBe(200);
    expect(list0.body.can_edit).toBe(false);
    // A reference instrument is one company asset linked to its technical record (docs/26): listed once, with its location.
    expect(list0.body.items.filter((i: any) => i.asset_tag === 'IDA-01')).toEqual([expect.objectContaining({ category: 'reference_instrument', instrument_id: expect.any(String), location_name: 'Calibration Lab' })]);

    const item = { asset_tag: 'TL-001', name: 'Torque screwdriver set (fictional)', category: 'tool', location: 'Workshop shelf A' };
    expect((await ops.post('/inventory', item)).status).toBe(403);
    expect((await custody.post('/inventory', { ...item, category: 'spaceship' })).status).toBe(422);
    const created = await custody.post('/inventory', item);
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await custody.post('/inventory', item)).status).not.toBe(201); // asset tag is unique

    expect((await custody.patch(`/inventory/${id}`, { location: 'Workshop shelf B' })).status).toBe(200);
    expect((await ops.patch(`/inventory/${id}`, { location: 'x' })).status).toBe(403);

    // Status changes need a reason; in use on a job needs the job.
    expect((await custody.post(`/inventory/${id}/status`, { status: 'under_repair' })).status).toBe(422);
    expect((await custody.post(`/inventory/${id}/status`, { status: 'in_use_on_job', reason: 'Taken to site' })).status).toBe(422);
    expect((await custody.post(`/inventory/${id}/status`, { status: 'under_repair', reason: 'Bit holder loose' })).status).toBe(200);
    expect((await custody.post(`/inventory/${id}/status`, { status: 'retired', reason: 'Worn out; replaced by TL-002' })).status).toBe(200);
    // Retired is final.
    expect((await custody.post(`/inventory/${id}/status`, { status: 'in_service', reason: 'Back' })).status).toBe(409);
    expect((await custody.patch(`/inventory/${id}`, { notes: 'x' })).status).toBe(409);

    const detail = await custody.get(`/inventory/${id}`);
    expect(detail.body.item.status).toBe('retired');
    expect(detail.body.history.map((h: any) => h.to_status)).toEqual(['retired', 'under_repair', 'in_service']);
    expect(detail.body.history[0].reason).toContain('Worn out');

    await w.db.tx(async (q) => {
      const a = await q.query<{ action: string }>(`select action from audit_logs where record_kind = 'inventory_item' and record_id = $1 order by id`, [id]);
      expect(a.map((x) => x.action)).toEqual(['inventory.created', 'inventory.updated', 'inventory.status_changed', 'inventory.status_changed']);
    });
    await expect(w.db.tx((q) => q.query('delete from inventory_items where id = $1', [id]))).rejects.toThrow();
    await expect(w.db.tx((q) => q.query('update inventory_status_events set reason = $2 where item_id = $1', [id, 'rewritten']))).rejects.toThrow();
  }, 120_000);

  it('lab board lists client units in provider custody with a derived stage, until returned', async () => {
    const w = await makeWorld();
    const coord = await w.as('coord');
    const custody = await w.as('custody');
    const tech = await w.as('tech1');
    const r = await coord.post('/requests', {
      client_org_id: w.fx.orgA,
      site_id: w.fx.siteAMain,
      channel: 'email',
      channel_evidence: 'E-mail (fictional)',
      requester_name: 'Rene Requester',
      requested_by_user_id: w.fx.users.aRequester,
      description: 'Bench calibration',
      lines: [{ equipment_id: w.fx.pumpsA[0], service_type: 'calibration', service_location: 'provider_workshop' }],
    });
    const { jobIds } = await authorizeByQuotation(w, r.body.id);
    const jobId = jobIds[0]!;
    expect((await tech.get('/lab')).status).toBe(403);
    expect((await custody.get('/lab')).body.items).toHaveLength(0);

    await coord.post(`/jobs/${jobId}/assign`, { assignee_user_id: w.fx.users.tech1 });
    await custody.post(`/jobs/${jobId}/custody`, { kind: 'received_from_client', at: '2026-12-04T01:00:00Z', accessories: 'Power cord', condition: 'Scratched', counterparty_name: 'Remy Receiver' });
    let lab = (await custody.get('/lab')).body.items;
    expect(lab).toHaveLength(1);
    expect(lab[0]).toMatchObject({ job_id: jobId, in_lab: true, stage: 'received', days_in_lab: 3 });

    await tech.post(`/jobs/${jobId}/start`);
    lab = (await coord.get('/lab')).body.items;
    expect(lab[0].stage).toBe('in_work');
    expect(lab[0].next_owner).toContain('Technician');

    await custody.post(`/jobs/${jobId}/custody`, { kind: 'returned_to_client', at: '2026-12-07T01:30:00Z', accessories: 'Power cord', condition: 'Scratched', counterparty_name: 'Remy Receiver' });
    lab = (await custody.get('/lab')).body.items;
    expect(lab[0]).toMatchObject({ in_lab: false, stage: 'returned' });
  }, 120_000);
});
