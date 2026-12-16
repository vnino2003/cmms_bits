/**
 * integration-v1 sandbox milestone 1 (provider side), through the real HTTP app:
 * pair one fictional hospital, receive one service request, create exactly one case, deliver the
 * acknowledgment event, dedupe retries, and reject wrong credentials / identity / client scope.
 * All data is fictional. The hospital side is simulated here; the joint test uses the real hospital adapter.
 */
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { check, computeDigest, CONTRACT_DIGEST, CONTRACT_DIR, contractStatus, ulid } from '../src/integration/contract';
import { makeWorld, type World } from './helpers';
import { fixture, pair, raw, type Hospital } from './integration-helpers';

describe('integration-v1 sandbox milestone 1 (provider)', () => {
  let w: World;
  let h: Hospital;
  let requestNumber: string;

  beforeAll(async () => {
    w = await makeWorld();
    h = await pair(w, w.fx.orgA, [{ site_id: w.fx.siteAMain, site_ref: 'site-main' }], 'hospital-a-sandbox-01');
  }, 60_000);

  it('runs against the exact frozen contract folder', () => {
    expect(contractStatus()).toEqual({ ok: true });
    expect(computeDigest()).toBe(CONTRACT_DIGEST);
  });

  it('1. pairs one fictional hospital: capabilities pin release 1.0-rc3 and the agreed site only', async () => {
    const cap = await h.call('GET', '/capabilities');
    expect(cap.status).toBe(200);
    expect(check('api/capabilities', cap.body)).toEqual([]);
    expect(cap.body.contract_release).toBe('1.0-rc3');
    expect(cap.body.site_refs).toEqual([{ site_ref: 'site-main', name: 'Main Campus' }]);
    expect(cap.body.commands).toEqual(['service_request.submitted']);
    const health = await h.call('GET', '/health');
    expect(health.body.connection_state).toBe('active');
  });

  it('2–3. one service request creates exactly one case in the normal request workflow', async () => {
    const r = await h.call('POST', '/messages', h.submission());
    expect(r.status).toBe(200);
    expect(check('api/message-result', r.body)).toEqual([]);
    expect(r.body).toMatchObject({ result: 'business_applied', duplicate: false });
    requestNumber = r.body.references.provider_request;

    const rows = await w.db.tx((q) => q.query<any>(`select id, channel, status, site_id, requester_name from service_requests where channel = 'hospital_integration'`));
    expect(rows).toHaveLength(1);
    expect(rows[0].site_id).toBe(w.fx.siteAMain);
    // Same provider workflow and screens: the coordinator sees it like any request.
    const coord = await w.as('coord');
    const detail = await coord.get(`/requests/${rows[0].id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.request.number).toBe(requestNumber);
    expect(detail.body.lines.map((l: any) => l.service_type).sort()).toEqual(['calibration', 'repair']); // [C1] corrective → repair
    expect(detail.body.lines.every((l: any) => l.equipment_id === null && l.unknown_equipment)).toBe(true); // no auto-link by serial
    // Hospital people have no login; provider staff see the case in the normal workflow (no duplicate engine).
    expect((await coord.get(`/requests/${rows[0].id}`)).status).toBe(200);
    expect((await coord.get(`/requests/${rows[0].id}`)).body.request.client_org_id ?? w.fx.orgA).toBe(w.fx.orgA);
  });

  it('4. the hospital receives the acknowledgment event and can ack it', async () => {
    const page = await h.call('GET', '/events?limit=50');
    expect(page.status).toBe(200);
    expect(check('api/events-page', page.body)).toEqual([]);
    expect(page.body.events).toHaveLength(1);
    const ev = page.body.events[0];
    expect(ev.event_type).toBe('service_request.received');
    expect(ev.correlation_id).toBe('case-sandbox-0001');
    expect(ev.connection_id).toBe(h.connectionRef);
    expect(ev.data.provider_reference).toBe(requestNumber);
    expect(ev.data.lines.map((l: any) => [l.line_ref, l.equipment_match])).toEqual([
      ['hl-1', 'pending_review'],
      ['hl-2', 'pending_review'],
    ]);
    expect(ev.data.lines.every((l: any) => !/^[0-9a-f]{8}-/.test(l.provider_line_ref))).toBe(true); // never a database UUID
    expect((await h.call('POST', '/events/ack', { cursor: page.body.next_cursor })).status).toBe(204);
    const next = await h.call('GET', `/events?after=${page.body.next_cursor}`);
    expect(next.body.events).toHaveLength(0);
    expect(next.body.has_more).toBe(false);
    expect((await h.call('POST', '/events/ack', { cursor: 'c_000000009999' })).status).toBe(422);
  });

  it('5. retries never duplicate the case (same message, new message for the same case, concurrent)', async () => {
    const first = h.submission({ correlation: 'case-sandbox-0002' });
    const a = await h.call('POST', '/messages', first);
    const again = await h.call('POST', '/messages', first);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...a.body, duplicate: true });
    // Same correlation_id under a new message id: the existing case, no second request or event.
    const renewed = await h.call('POST', '/messages', h.submission({ correlation: 'case-sandbox-0002' }));
    expect(renewed.status).toBe(200);
    expect(renewed.body.references).toEqual(a.body.references);
    // Concurrent duplicates of one message.
    const third = h.submission({ correlation: 'case-sandbox-0003' });
    const both = await Promise.all([h.call('POST', '/messages', third), h.call('POST', '/messages', third)]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(both.map((x) => x.body.duplicate).sort()).toEqual([false, true]);

    const counts = await w.db.tx((q) =>
      q.query<any>(`select (select count(*) from service_requests where channel = 'hospital_integration') as requests, (select count(*) from integration_events) as events`),
    );
    expect(counts[0]).toEqual({ requests: 3, events: 3 }); // cases 0001, 0002, 0003 once each
    // Same message_id with another body, or a reused idempotency_key → conflict, nothing applied.
    const tampered = { ...first, data: { ...first.data, description: 'changed' } };
    expect((await h.call('POST', '/messages', tampered)).body.error.code).toBe('idempotency_conflict');
    const reusedKey = h.submission({ correlation: 'case-sandbox-0004', key: first.idempotency_key });
    expect((await h.call('POST', '/messages', reusedKey)).body.error.code).toBe('idempotency_conflict');
  });

  it('6. wrong credentials, identity or client scope are rejected with contract errors', async () => {
    const body = h.submission({ correlation: 'case-sandbox-0005' });
    const noAuth = await raw(w, 'POST', '/messages', body);
    expect(noAuth.status).toBe(401);
    expect(check('api/error', noAuth.body)).toEqual([]);
    expect(noAuth.body.error).toMatchObject({ code: 'unauthorized', retryable: false });
    expect((await h.call('POST', '/messages', body, `bspi_${randomBytes(30).toString('base64url')}`)).status).toBe(401);
    // Envelope must match the authenticated connection.
    const wrongConn = { ...body, connection_id: 'conn-someone-else' };
    expect((await h.call('POST', '/messages', wrongConn)).body.error.code).toBe('identity_mismatch');
    const wrongSender = { ...body, sender_system_id: 'hospital-b-sandbox-01' };
    expect((await h.call('POST', '/messages', wrongSender)).body.error.code).toBe('identity_mismatch');
    // A site of the same client that was not agreed for this connection, and an unknown site.
    const annex = await h.call('POST', '/messages', h.submission({ correlation: 'case-sandbox-0006', site_ref: 'site-annex' }));
    expect(annex.status).toBe(403);
    expect(annex.body.error.code).toBe('forbidden_scope');
    // Contract validation: invalid fixtures are refused with field details.
    const badMoney = fixture('invalid/messages/money-as-float.json');
    Object.assign(badMoney, { sender_system_id: h.systemId, recipient_system_id: 'provider-sandbox-01', connection_id: h.connectionRef });
    const bad = await h.call('POST', '/messages', badMoney);
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(Object.keys(bad.body.error.fields).length).toBeGreaterThan(0);
    const v2 = { ...body, contract_version: '2.0' };
    expect((await h.call('POST', '/messages', v2)).body.error.code).toBe('unsupported_version');
    // Commands not implemented yet are refused, never half-applied.
    const decision = fixture('valid/journey/06-quotation.decision.json');
    Object.assign(decision, { sender_system_id: h.systemId, recipient_system_id: 'provider-sandbox-01', connection_id: h.connectionRef });
    expect((await h.call('POST', '/messages', decision)).body.error.code).toBe('validation_failed');
    const n = await w.db.tx((q) => q.query<any>(`select count(*) as n from service_requests where channel = 'hospital_integration'`));
    expect(n[0].n).toBe(3);
  });

  it('6b. a second hospital sees only its own connection; suspended and revoked connections stop', async () => {
    const hb = await pair(w, w.fx.orgB, [{ site_id: w.fx.siteBMain, site_ref: 'b-main' }], 'hospital-b-sandbox-01');
    expect((await hb.call('GET', '/events')).body.events).toHaveLength(0);
    // B's credential with A's envelope identity → mismatch; nothing of A is reachable.
    const asA = h.submission({ correlation: 'case-b-0001' });
    expect((await hb.call('POST', '/messages', asA)).body.error.code).toBe('identity_mismatch');
    // B cannot address A's site even with its own identity.
    expect((await hb.call('POST', '/messages', hb.submission({ site_ref: 'site-main' }))).body.error.code).toBe('forbidden_scope');

    const admin = await w.as('admin');
    const list = await admin.get('/integrations');
    const connB = list.body.connections.find((k: any) => k.connection_ref === hb.connectionRef);
    expect((await admin.post(`/integrations/connections/${connB.id}/status`, { status: 'suspended', reason: 'Sandbox check' })).status).toBe(200);
    expect((await hb.call('GET', '/events')).body.error.code).toBe('forbidden_scope');
    expect((await hb.call('GET', '/health')).body.connection_state).toBe('suspended');
    expect((await admin.post(`/integrations/connections/${connB.id}/status`, { status: 'revoked', reason: 'Sandbox check' })).status).toBe(200);
    expect((await hb.call('GET', '/health')).status).toBe(401);
    // A's connection is unaffected.
    expect((await h.call('GET', '/health')).body.connection_state).toBe('active');
  });

  it('pairing refuses reused or unknown invitations, other releases and non-admins', async () => {
    const admin = await w.as('admin');
    const inv = await admin.post('/integrations/invitations', { client_org_id: w.fx.orgA, sites: [{ site_id: w.fx.siteAAnnex, site_ref: 'site-annex' }], approval_basis: 'Fictional' });
    const proposal = (over: Record<string, unknown> = {}) => ({
      contract_version: '1.0',
      contract_release: '1.0-rc3',
      invitation: inv.body.invitation,
      pickup_secret_sha256: 'a'.repeat(64),
      hospital: { system_id: 'hospital-c-sandbox-01', organization_name: 'Hospital C (fictional)', installation_label: 'Sandbox', admin_contact: { name: 'X (fictional)', designation: 'IT' } },
      ...over,
    });
    expect((await raw(w, 'POST', '/pairing/proposals', proposal({ contract_release: '1.0-rc2' }))).body.error.code).toBe('unsupported_version');
    expect((await raw(w, 'POST', '/pairing/proposals', proposal())).status).toBe(201);
    expect((await raw(w, 'POST', '/pairing/proposals', proposal())).body.error.code).toBe('unauthorized'); // single use
    expect((await raw(w, 'POST', '/pairing/proposals', proposal({ invitation: `inv_${'x'.repeat(40)}` }))).status).toBe(401);
    expect((await raw(w, 'GET', '/pairing/proposals/pp-unknown', undefined, { 'x-pickup-secret': 'x' })).status).toBe(401);
    // Only integrations.manage may invite.
    expect((await (await w.as('coord')).post('/integrations/invitations', { client_org_id: w.fx.orgA, sites: [{ site_id: w.fx.siteAMain, site_ref: 's' }], approval_basis: 'x' })).status).toBe(403);
  });

  it('a verified unit link (not serial matching) makes the next case line "linked"', async () => {
    const admin = await w.as('admin');
    const list = await admin.get('/integrations');
    const connA = list.body.connections.find((k: any) => k.connection_ref === h.connectionRef);
    expect((await admin.post(`/integrations/connections/${connA.id}/unit-links`, { unit_ref: 'u-88213', equipment_id: w.fx.pumpsA[0], basis: 'Asset list reconciled with the hospital (fictional)' })).status).toBe(201);
    const r = await h.call('POST', '/messages', h.submission({ correlation: 'case-sandbox-0007' }));
    expect(r.status).toBe(200);
    const page = await h.call('GET', '/events?after=c_000000000003');
    const ev = page.body.events.find((e: any) => e.correlation_id === 'case-sandbox-0007');
    expect(ev.data.lines.map((l: any) => l.equipment_match)).toEqual(['linked', 'pending_review']);
  });
});
