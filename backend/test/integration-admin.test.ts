/**
 * Hospital Connections administration (provider side), through the real HTTP app with fictional
 * sandbox hospitals: permission enforcement, invitation expiry/reuse/cancel, release and scope
 * mismatch, two-hospital isolation, revocation/suspension, credential rotation (contract §7),
 * failed-item handling, compatibility check and verified unit mapping. No secret is ever returned
 * by the admin API.
 */
import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { check } from '../src/integration/contract';
import { makeWorld, type World } from './helpers';
import { pair, raw, type Hospital } from './integration-helpers';

const proposalBody = (invitation: string, secret: string, systemId: string, release = '1.0-rc3') => ({
  contract_version: '1.0',
  contract_release: release,
  invitation,
  pickup_secret_sha256: createHash('sha256').update(secret).digest('hex'),
  hospital: { system_id: systemId, organization_name: 'Hospital (fictional)', installation_label: 'Sandbox CMMS', admin_contact: { name: 'Ana Cruz (fictional)', designation: 'IT Administrator' } },
});

describe('Hospital Connections administration', () => {
  let w: World;
  let a: Hospital;
  let b: Hospital;
  const secretsSeen: string[] = [];
  const start = new Date('2026-12-07T02:00:00Z');
  const at = (hours: number) => {
    w.clock.now = new Date(start.getTime() + hours * 3600_000);
    w.signOutAll();
  };
  const admin = () => w.as('admin');
  const conn = async (ref: string) => (await (await admin()).get('/integrations')).body.connections.find((k: any) => k.connection_ref === ref);
  const invite = async (orgId: string, siteId: string, hours = 72) => {
    const r = await (await admin()).post('/integrations/invitations', { client_org_id: orgId, sites: [{ site_id: siteId, site_ref: 'site-main' }], approval_basis: 'Fictional approval (sandbox)', expires_in_hours: hours });
    expect(r.status).toBe(201);
    secretsSeen.push(r.body.invitation);
    return r.body as { id: string; invitation: string };
  };

  beforeAll(async () => {
    w = await makeWorld();
    a = await pair(w, w.fx.orgA, [{ site_id: w.fx.siteAMain, site_ref: 'site-main' }], 'hospital-a-sandbox-01');
    b = await pair(w, w.fx.orgB, [{ site_id: w.fx.siteBMain, site_ref: 'site-main' }], 'hospital-b-sandbox-01');
    secretsSeen.push(a.credential, b.credential);
  }, 60_000);

  it('only integrations.manage may use the page operations (enforced on the server)', async () => {
    const k = await conn(a.connectionRef);
    for (const who of ['coord', 'ops', 'commercial', 'tech1'] as const) {
      const u = await w.as(who);
      expect((await u.get('/integrations')).status).toBe(403);
      expect((await u.get('/integrations/clients')).status).toBe(403);
      expect((await u.get(`/integrations/connections/${k.id}`)).status).toBe(403);
      expect((await u.post('/integrations/invitations', { client_org_id: w.fx.orgA, sites: [{ site_id: w.fx.siteAMain, site_ref: 'x' }], approval_basis: 'x' })).status).toBe(403);
      expect((await u.post(`/integrations/connections/${k.id}/status`, { status: 'suspended', reason: 'x' })).status).toBe(403);
      expect((await u.post(`/integrations/connections/${k.id}/unit-links`, { unit_ref: 'u-1', equipment_id: w.fx.pumpsA[0], basis: 'x' })).status).toBe(403);
      expect((await u.post(`/integrations/connections/${k.id}/check`, {})).status).toBe(403);
    }
    const anon = await w.app.request('/api/v1/integrations', { headers: { 'x-bsp-request': '1' } });
    expect(anon.status).toBe(401);
  });

  it('unauthorized activation: a non-admin cannot activate or reject a pending proposal', async () => {
    const inv = await invite(w.fx.orgA, w.fx.siteAMain);
    const p = await raw(w, 'POST', '/pairing/proposals', proposalBody(inv.invitation, randomBytes(16).toString('hex'), 'hospital-a-other-01'));
    expect(p.status).toBe(201);
    const pid = (await (await admin()).get('/integrations')).body.proposals.find((x: any) => x.proposal_ref === p.body.proposal_id).id;
    for (const who of ['coord', 'ops'] as const) {
      const u = await w.as(who);
      expect((await u.post(`/integrations/proposals/${pid}/activate`, { verification_note: 'x' })).status).toBe(403);
      expect((await u.post(`/integrations/proposals/${pid}/reject`, { reason: 'x' })).status).toBe(403);
    }
    // The proposal shows identity, authorization and scope details for review before activation.
    const shown = (await (await admin()).get('/integrations')).body.proposals.find((x: any) => x.id === pid);
    expect(shown).toMatchObject({ state: 'pending_verification', hospital_system_id: 'hospital-a-other-01', contract_release: '1.0-rc3', approval_basis: 'Fictional approval (sandbox)', client_active: true });
    expect(shown.admin_contact.name).toBe('Ana Cruz (fictional)');
    expect(shown.site_names[0].name).toBeTruthy();
    expect((await (await admin()).post(`/integrations/proposals/${pid}/reject`, { reason: 'Could not verify the system (fictional)' })).status).toBe(200);
    expect((await (await admin()).post(`/integrations/proposals/${pid}/activate`, { verification_note: 'late' })).status).toBe(409);
  });

  it('invitations expire, are single use and can be cancelled', async () => {
    const expiring = await invite(w.fx.orgA, w.fx.siteAMain, 1);
    at(2);
    const late = await raw(w, 'POST', '/pairing/proposals', proposalBody(expiring.invitation, 's1', 'hospital-a-late-01'));
    expect(late.status).toBe(401);
    expect(late.body.error.code).toBe('unauthorized');
    expect((await (await admin()).get('/integrations')).body.invitations.find((i: any) => i.id === expiring.id).state).toBe('expired');
    at(0);

    const once = await invite(w.fx.orgA, w.fx.siteAMain);
    expect((await raw(w, 'POST', '/pairing/proposals', proposalBody(once.invitation, 's2', 'hospital-a-once-01'))).status).toBe(201);
    const reuse = await raw(w, 'POST', '/pairing/proposals', proposalBody(once.invitation, 's3', 'hospital-a-once-02'));
    expect(reuse.status).toBe(401);
    const used = (await (await admin()).get('/integrations')).body.invitations.find((i: any) => i.id === once.id);
    expect(used.state).toBe('used');
    expect(used.proposal_ref).toMatch(/^pp-/);
    expect((await (await admin()).post(`/integrations/invitations/${once.id}/cancel`, { reason: 'x' })).status).toBe(409);

    const cancelled = await invite(w.fx.orgA, w.fx.siteAMain);
    expect((await (await admin()).post(`/integrations/invitations/${cancelled.id}/cancel`, { reason: 'Sent to the wrong contact (fictional)' })).status).toBe(200);
    expect((await raw(w, 'POST', '/pairing/proposals', proposalBody(cancelled.invitation, 's4', 'hospital-a-cancel-01'))).status).toBe(401);
    expect((await (await admin()).get('/integrations')).body.invitations.find((i: any) => i.id === cancelled.id).state).toBe('cancelled');
  });

  it('release mismatch: another release is refused at proposal, activation and resume', async () => {
    const inv = await invite(w.fx.orgB, w.fx.siteBMain);
    const rc2 = await raw(w, 'POST', '/pairing/proposals', proposalBody(inv.invitation, 's5', 'hospital-b-rc2-01', '1.0-rc2'));
    expect(rc2.status).toBe(400);
    expect(rc2.body.error.code).toBe('unsupported_version');
    // The refused proposal did not consume the invitation.
    expect((await (await admin()).get('/integrations')).body.invitations.find((i: any) => i.id === inv.id).state).toBe('open');

    // A proposal stored under another release (e.g. from before a server upgrade) cannot be activated.
    const p = await raw(w, 'POST', '/pairing/proposals', proposalBody(inv.invitation, 's6', 'hospital-b-rc2-01'));
    await w.db.tx((q) => q.query(`update integration_proposals set contract_release = '1.0-rc2' where proposal_ref = $1`, [p.body.proposal_id]));
    const pid = (await (await admin()).get('/integrations')).body.proposals.find((x: any) => x.proposal_ref === p.body.proposal_id).id;
    const act = await (await admin()).post(`/integrations/proposals/${pid}/activate`, { verification_note: 'x' });
    expect(act.status).toBe(409);
    expect(act.body.error.message).toContain('1.0-rc3');
  });

  it('scope mismatch is rejected, recorded as a failed item without payload, and can be reviewed', async () => {
    const k = await conn(a.connectionRef);
    const env = a.submission({ correlation: 'case-admin-scope-01', site_ref: 'site-annex' });
    const r = await a.call('POST', '/messages', env);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('forbidden_scope');
    const d = (await (await admin()).get(`/integrations/connections/${k.id}`)).body;
    const f = d.failures.find((x: any) => x.message_id === env.message_id);
    expect(f).toMatchObject({ code: 'forbidden_scope', http_status: 403, event_type: 'service_request.submitted', correlation_id: 'case-admin-scope-01', reviewed_at: null });
    expect(JSON.stringify(d)).not.toContain(env.data.hospital_reference); // no payload copy
    expect((await conn(a.connectionRef)).open_failures).toBeGreaterThanOrEqual(1);
    const rv = await (await admin()).post(`/integrations/connections/${k.id}/failures/${f.id}/review`, { note: 'Annex is not in the agreement; hospital told to fix its site mapping (fictional)' });
    expect(rv.status).toBe(200);
    expect((await (await admin()).post(`/integrations/connections/${k.id}/failures/${f.id}/review`, { note: 'again' })).status).toBe(409);
    const after = (await (await admin()).get(`/integrations/connections/${k.id}`)).body.failures.find((x: any) => x.id === f.id);
    expect(after.reviewed_by).toBeTruthy();
  });

  it('two-hospital isolation: activity, failures, events and mappings stay per connection', async () => {
    const ka = await conn(a.connectionRef);
    const kb = await conn(b.connectionRef);
    expect((await a.call('POST', '/messages', a.submission({ correlation: 'case-iso-a' }))).status).toBe(200);
    expect((await b.call('POST', '/messages', b.submission({ correlation: 'case-iso-b' }))).status).toBe(200);
    // Hospital B cannot act as A: A's connection id in B's envelope, or A's credential for B.
    expect((await b.call('POST', '/messages', { ...b.submission({ correlation: 'case-iso-x' }), connection_id: a.connectionRef })).body.error.code).toBe('identity_mismatch');
    const evB = (await b.call('GET', '/events?limit=200')).body.events;
    expect(evB.every((e: any) => e.connection_id === b.connectionRef)).toBe(true);
    expect(evB.some((e: any) => e.correlation_id === 'case-iso-a')).toBe(false);

    const da = (await (await admin()).get(`/integrations/connections/${ka.id}`)).body;
    const db = (await (await admin()).get(`/integrations/connections/${kb.id}`)).body;
    expect(da.messages.some((m: any) => m.correlation_id === 'case-iso-a')).toBe(true);
    expect(da.messages.some((m: any) => m.correlation_id === 'case-iso-b')).toBe(false);
    expect(db.messages.some((m: any) => m.correlation_id === 'case-iso-a')).toBe(false);
    expect(db.failures.some((f: any) => f.code === 'forbidden_scope')).toBe(false);
    expect(db.equipment.every((e: any) => !w.fx.pumpsA.includes(e.id))).toBe(true);
    // A's failure cannot be reviewed through B, and A's equipment cannot be mapped to B.
    const fa = da.failures[0];
    expect((await (await admin()).post(`/integrations/connections/${kb.id}/failures/${fa.id}/review`, { note: 'x' })).status).toBe(404);
    expect((await (await admin()).post(`/integrations/connections/${kb.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: w.fx.pumpsA[0], basis: 'x' })).status).toBe(422);
  });

  it('activity view links each message to its case and shows delivery/acknowledgment', async () => {
    const k = await conn(a.connectionRef);
    const d = (await (await admin()).get(`/integrations/connections/${k.id}`)).body;
    const m = d.messages.find((x: any) => x.correlation_id === 'case-iso-a');
    expect(m.result).toBe('business_applied');
    expect(m.request_id).toBeTruthy();
    expect(d.events.find((e: any) => e.correlation_id === 'case-iso-a').acknowledged).toBe(false);
    const page = (await a.call('GET', '/events?limit=200')).body;
    expect((await a.call('POST', '/events/ack', { cursor: page.next_cursor })).status).toBe(204);
    const d2 = (await (await admin()).get(`/integrations/connections/${k.id}`)).body;
    expect(d2.events.every((e: any) => e.acknowledged)).toBe(true);
    expect(d2.connection.last_seen_at).toBeTruthy();
  });

  it('verified unit mapping: unmapped hospital units are listed, linked to registered equipment only, and removable', async () => {
    const k = await conn(a.connectionRef);
    const d = (await (await admin()).get(`/integrations/connections/${k.id}`)).body;
    const unit = d.unmapped_units.find((u: any) => u.unit_ref === 'u-88213');
    expect(unit.unit.serial).toBeTruthy();
    expect(unit.request_number).toMatch(/^SR-/);
    const annexUnit = await w.db.tx((q) => q.query<{ id: string }>(`select id from client_equipment where client_org_id = $1 and site_id = $2 limit 1`, [w.fx.orgA, w.fx.siteAAnnex]));
    if (annexUnit[0]) expect((await (await admin()).post(`/integrations/connections/${k.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: annexUnit[0].id, basis: 'x' })).status).toBe(422);
    const link = await (await admin()).post(`/integrations/connections/${k.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: w.fx.pumpsA[0], basis: 'Asset tag checked on site with hospital biomed (fictional)' });
    expect(link.status).toBe(201);
    expect((await (await admin()).post(`/integrations/connections/${k.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: w.fx.pumpsA[1] ?? w.fx.pumpsA[0], basis: 'x' })).status).toBe(409);
    const d2 = (await (await admin()).get(`/integrations/connections/${k.id}`)).body;
    expect(d2.unit_links.find((l: any) => l.unit_ref === 'u-88213').equipment_id).toBe(w.fx.pumpsA[0]);
    expect(d2.unmapped_units.some((u: any) => u.unit_ref === 'u-88213')).toBe(false);
    expect((await (await admin()).post(`/integrations/connections/${k.id}/unit-links/remove`, { unit_ref: 'u-88213', reason: 'Wrong unit chosen (fictional)' })).status).toBe(200);
    expect((await (await admin()).post(`/integrations/connections/${k.id}/unit-links/remove`, { unit_ref: 'u-88213', reason: 'again' })).status).toBe(404);
    // Inactive equipment is not "verified" and cannot be mapped.
    await w.db.tx((q) => q.query(`update client_equipment set status = 'inactive' where id = $1`, [w.fx.pumpsA[0]]));
    expect((await (await admin()).post(`/integrations/connections/${k.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: w.fx.pumpsA[0], basis: 'x' })).status).toBe(422);
    await w.db.tx((q) => q.query(`update client_equipment set status = 'active' where id = $1`, [w.fx.pumpsA[0]]));
  });

  it('credential rotation (contract §7): new credential once, previous valid 24 h, retire early, admin sees the hint only', async () => {
    const k = await conn(b.connectionRef);
    const r = await b.call('POST', '/credentials/rotate');
    expect(r.status).toBe(200);
    expect(check('api/credential-rotation', r.body)).toEqual([]);
    secretsSeen.push(r.body.credential);
    expect(new Date(r.body.previous_valid_until).getTime() - w.clock.now.getTime()).toBe(24 * 3600_000);
    expect((await b.call('GET', '/health', undefined, r.body.credential)).status).toBe(200);
    expect((await b.call('GET', '/health')).status).toBe(200); // previous, within overlap
    const d = (await (await admin()).get(`/integrations/connections/${k.id}`)).body.connection;
    expect(d.credential_hint).toBe(r.body.credential_hint);
    expect(d.previous_valid_until).toBeTruthy();

    // Lost response: rotating again with the previous credential replaces the lost one, keeps the overlap end.
    const again = await b.call('POST', '/credentials/rotate');
    expect(again.status).toBe(200);
    secretsSeen.push(again.body.credential);
    expect(again.body.previous_valid_until).toBe(r.body.previous_valid_until);
    expect((await b.call('GET', '/health', undefined, r.body.credential)).status).toBe(401);
    expect((await b.call('GET', '/health', undefined, again.body.credential)).status).toBe(200);

    at(25);
    expect((await b.call('GET', '/health')).status).toBe(401); // overlap ended
    expect((await b.call('GET', '/health', undefined, again.body.credential)).status).toBe(200);
    at(0);

    // Early retirement by the provider administrator.
    const third = await b.call('POST', '/credentials/rotate', undefined, again.body.credential);
    secretsSeen.push(third.body.credential);
    expect((await (await admin()).post(`/integrations/connections/${k.id}/retire-previous-credential`, { reason: 'Old credential may be exposed (fictional)' })).status).toBe(200);
    expect((await b.call('GET', '/health', undefined, again.body.credential)).status).toBe(401);
    expect((await b.call('GET', '/health', undefined, third.body.credential)).status).toBe(200);
    const old = b;
    b = { ...old, credential: third.body.credential, call: (m, p, body, cred = third.body.credential) => old.call(m, p, body, cred) };
  });

  it('compatibility check reports real server-side state', async () => {
    const k = await conn(b.connectionRef);
    const r = await (await admin()).post(`/integrations/connections/${k.id}/check`, {});
    expect(r.status).toBe(200);
    const byKey = Object.fromEntries(r.body.checks.map((x: any) => [x.key, x.level]));
    expect(byKey).toMatchObject({ contract: 'pass', api: 'pass', release: 'pass', status: 'pass', credential: 'pass', client: 'pass', contact: 'pass' });
    await w.db.tx((q) => q.query(`update integration_connections set contract_release = '1.0-rc2' where id = $1`, [k.id]));
    const bad = await (await admin()).post(`/integrations/connections/${k.id}/check`, {});
    expect(bad.body.result).toBe('fail');
    expect(bad.body.checks.find((x: any) => x.key === 'release').level).toBe('fail');
    await w.db.tx((q) => q.query(`update integration_connections set contract_release = '1.0-rc3' where id = $1`, [k.id]));
  });

  it('suspend, resume and revoke; a revoked connection is final and its calls are recorded', async () => {
    const k = await conn(b.connectionRef);
    const adm = await admin();
    expect((await adm.post(`/integrations/connections/${k.id}/status`, { status: 'suspended', reason: 'Sandbox pause' })).status).toBe(200);
    expect((await b.call('POST', '/messages', b.submission({ correlation: 'case-susp' }))).body.error.code).toBe('forbidden_scope');
    expect((await adm.post(`/integrations/connections/${k.id}/status`, { status: 'suspended', reason: 'again' })).status).toBe(409);
    expect((await adm.post(`/integrations/connections/${k.id}/status`, { status: 'active', reason: 'Sandbox resume' })).status).toBe(200);
    expect((await b.call('GET', '/capabilities')).status).toBe(200);
    expect((await adm.post(`/integrations/connections/${k.id}/status`, { status: 'revoked', reason: 'Sandbox end of test' })).status).toBe(200);
    const after = await b.call('POST', '/messages', b.submission({ correlation: 'case-rev' }));
    expect(after.status).toBe(401);
    expect((await b.call('GET', '/events')).status).toBe(401);
    expect((await adm.post(`/integrations/connections/${k.id}/status`, { status: 'active', reason: 'x' })).status).toBe(409);
    const d = (await adm.get(`/integrations/connections/${k.id}`)).body;
    expect(d.connection.status).toBe('revoked');
    expect(d.failures.some((f: any) => f.code === 'unauthorized' && f.http_status === 401)).toBe(true);
    expect(d.messages.length).toBeGreaterThan(0); // history kept
    // Hospital A is unaffected.
    expect((await a.call('GET', '/capabilities')).status).toBe(200);
    // The same hospital system may pair again after revocation.
    const again = await pair(w, w.fx.orgB, [{ site_id: w.fx.siteBMain, site_ref: 'site-main' }], 'hospital-b-sandbox-01');
    secretsSeen.push(again.credential);
    expect(again.connectionRef).not.toBe(b.connectionRef);
  });

  it('no admin response ever contains an invitation or credential', async () => {
    const adm = await admin();
    const blobs = [JSON.stringify((await adm.get('/integrations')).body)];
    for (const k of (await adm.get('/integrations')).body.connections) blobs.push(JSON.stringify((await adm.get(`/integrations/connections/${k.id}`)).body));
    const all = blobs.join('\n');
    for (const s of secretsSeen) expect(all).not.toContain(s);
    expect(all).not.toMatch(/bspi_[A-Za-z0-9_-]{20}/);
    expect(all).not.toMatch(/inv_[A-Za-z0-9_-]{20}/);
    expect(all).not.toMatch(/credential_hash|token_hash|pickup_secret/);
    const audit = await w.db.tx((q) => q.query<{ data: any }>(`select data from audit_logs where action like 'integration.%'`));
    const logged = JSON.stringify(audit);
    for (const s of secretsSeen) expect(logged).not.toContain(s);
  });
});
