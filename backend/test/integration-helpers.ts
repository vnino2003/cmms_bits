/** Shared helpers for integration-v1 tests: a simulated fictional hospital talking HTTP to the real app. */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { check, CONTRACT_DIR, ulid } from '../src/integration/contract';
import type { World } from './helpers';

export const BASE = '/api/integrations/v1';
export const fixture = (p: string) => JSON.parse(readFileSync(join(CONTRACT_DIR, 'fixtures', p), 'utf8'));

export interface Hospital {
  systemId: string;
  connectionRef: string;
  credential: string;
  call: (method: string, path: string, body?: unknown, credential?: string) => Promise<{ status: number; body: any }>;
  submission: (over?: { correlation?: string; site_ref?: string; message_id?: string; key?: string }) => any;
}

export async function raw(w: World, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await w.app.request(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** Provider admin invites; the fictional hospital proposes; admin activates; hospital collects. */
export async function pair(w: World, orgId: string, sites: { site_id: string; site_ref: string }[], systemId: string): Promise<Hospital> {
  const admin = await w.as('admin');
  const inv = await admin.post('/integrations/invitations', { client_org_id: orgId, sites, approval_basis: 'Fictional partnership approval PA-0001 (sandbox)' });
  expect(inv.status).toBe(201);
  const secret = randomBytes(24).toString('base64url');
  const proposal = await raw(w, 'POST', '/pairing/proposals', {
    contract_version: '1.0',
    contract_release: '1.0-rc3',
    invitation: inv.body.invitation,
    pickup_secret_sha256: createHash('sha256').update(secret).digest('hex'),
    hospital: { system_id: systemId, organization_name: 'Hospital (fictional)', installation_label: 'Sandbox CMMS', admin_contact: { name: 'Gil Uy (fictional)', designation: 'IT Administrator' } },
  });
  expect(proposal.status).toBe(201);
  expect(check('api/pairing-proposal-response', proposal.body)).toEqual([]);
  const pending = await raw(w, 'GET', `/pairing/proposals/${proposal.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  expect(pending.body.state).toBe('pending_verification');
  expect(pending.body.credential).toBeUndefined();
  const list = await admin.get('/integrations');
  const p = list.body.proposals.find((x: any) => x.proposal_ref === proposal.body.proposal_id);
  expect((await admin.post(`/integrations/proposals/${p.id}/activate`, { verification_note: 'Called the hospital IT office on its published number (fictional)' })).status).toBe(200);
  const active = await raw(w, 'GET', `/pairing/proposals/${proposal.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  expect(active.status).toBe(200);
  expect(active.body.state).toBe('active');
  expect(check('api/pairing-proposal-response', active.body)).toEqual([]);
  const again = await raw(w, 'GET', `/pairing/proposals/${proposal.body.proposal_id}`, undefined, { 'x-pickup-secret': secret });
  expect(again.body.credential).toBeUndefined(); // shown exactly once
  const credential = active.body.credential as string;
  const connectionRef = active.body.connection_id as string;
  const call = (method: string, path: string, body?: unknown, cred = credential) => raw(w, method, path, body, { authorization: `Bearer ${cred}` });
  const submission = (over: { correlation?: string; site_ref?: string; message_id?: string; key?: string } = {}) => {
    const env = fixture('valid/journey/01-service_request.submitted.json');
    env.message_id = over.message_id ?? ulid();
    env.idempotency_key = over.key ?? `idem-${env.message_id}`;
    env.sender_system_id = systemId;
    env.recipient_system_id = 'provider-sandbox-01';
    env.connection_id = connectionRef;
    env.correlation_id = over.correlation ?? 'case-sandbox-0001';
    env.data.site_ref = over.site_ref ?? sites[0]!.site_ref;
    return env;
  };
  return { systemId, connectionRef, credential, call, submission };
}

