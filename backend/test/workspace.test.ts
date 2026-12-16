/** Role workspaces: each role gets only its own queues, every query runs, and client isolation holds. */
import { describe, expect, it } from 'vitest';
import { DEMO_USERS } from '../src/scripts/fixtures';
import { authorizeByQuotation, calibrationResult, makeWorld, requestCalibration } from './helpers';

const keys = (b: any) => b.queues.map((q: any) => q.key);

describe('role workspaces', () => {
  it('every staff account gets its own queues; admin is not a reviewer or signatory; new queues for signed forms, training and e-mail', async () => {
    const w = await makeWorld();
    // Some real work so queues have rows: A requests, quote accepted, one job reviewed.
    const requestId = await requestCalibration(w, [0]);
    const { jobIds } = await authorizeByQuotation(w, requestId);
    const coord = await w.as('coord');
    await coord.post(`/jobs/${jobIds[0]}/assign`, { assignee_user_id: w.fx.users.tech1 });
    const tech = await w.as('tech1');
    await tech.post(`/jobs/${jobIds[0]}/start`);
    expect((await tech.post(`/jobs/${jobIds[0]}/submit`, calibrationResult(w))).status).toBe(200);

    // Staff accounts only: hospital people are contacts without a login .
    for (const who of (Object.keys(DEMO_USERS) as (keyof typeof DEMO_USERS)[]).filter((k) => DEMO_USERS[k].endsWith('@provider.test'))) {
      const c = await w.as(who);
      const r = await c.get('/workspace');
      expect(r.status, who).toBe(200);
      for (const q of r.body.queues) {
        expect(typeof q.next).toBe('string');
        expect(q.items.length).toBeLessThanOrEqual(6);
        expect(q.total).toBeGreaterThanOrEqual(q.items.length);
      }
    }

    const admin = (await (await w.as('admin')).get('/workspace')).body;
    expect(keys(admin)).toContain('connections');
    expect(keys(admin)).not.toContain('applications');
    expect(keys(admin)).not.toContain('review');
    expect(keys(admin)).not.toContain('issuance');
    expect(keys(admin)).not.toContain('my_work');

    const tech1 = (await tech.get('/workspace')).body;
    expect(keys(tech1)).toEqual(expect.arrayContaining(['my_work', 'my_corrections']));
    expect(keys(tech1)).not.toContain('review');
    expect(keys(tech1)).not.toContain('quote_internal');

    const reviewer = (await (await w.as('reviewer')).get('/workspace')).body;
    const review = reviewer.queues.find((q: any) => q.key === 'review');
    expect(review.items.map((i: any) => i.id)).toContain(jobIds[0]);
    expect(review.items[0].to).toBe(`/jobs/${review.items[0].id}`);

    const ops = (await (await w.as('ops')).get('/workspace')).body;
    expect(keys(ops)).toEqual(expect.arrayContaining(['to_prepare', 'reassignment', 'overdue', 'holds', 'to_close', 'quote_internal', 'evidence_review']));

    expect(keys((await (await w.as('signatory')).get('/workspace')).body)).toContain('issuance');
    // Service manager: quality and technical control; no review or issue queue without the authorization.
    const quality = keys((await (await w.as('quality')).get('/workspace')).body);
    expect(quality).toEqual(expect.arrayContaining(['complaints', 'invalidated_refs']));
    expect(quality).not.toContain('review');
    expect(quality).not.toContain('issuance');
    // Coordinator: intake to quotation, custody, instruments, billing, training.
    const coordKeys = keys((await (await w.as('coord')).get('/workspace')).body);
    expect(coordKeys).toEqual(expect.arrayContaining(['to_quote', 'quote_client', 'arrivals', 'ready_to_return', 'billing', 'training_pending']));
    expect(coordKeys).not.toContain('instruments_due');
    // docs/32: certificates due and company items out are the Asset & instrument officer's queues.
    const assetKeys = keys((await (await w.as('assets')).get('/workspace')).body);
    expect(assetKeys).toEqual(expect.arrayContaining(['instruments_due', 'assets_out']));
    expect(assetKeys).not.toContain('to_quote');
    expect(coordKeys).not.toContain('to_close');

    expect(keys(ops)).toContain('completion_review');
    expect(keys(admin)).toContain('email_failed');
    expect(keys(admin)).not.toContain('nominations');
    // A technician-scoped workspace never lists another person's training or e-mail queues.
    expect(keys(tech1)).not.toContain('training_pending');
    expect(keys(tech1)).not.toContain('email_failed');
  }, 180_000);
});
