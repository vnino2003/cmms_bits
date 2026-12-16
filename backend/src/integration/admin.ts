/**
 * Provider administration of integration-v1 connections (browser API, /api/v1/integrations).
 * Used by the "Hospital Connections" page and by the sandbox CLI: one set of operations.
 * Every route requires `integrations.manage` (provider administrator), checked here on the server.
 * Pairing never activates by itself: a provider administrator records the partnership approval
 * basis and an independent verification note before activation (contract §9).
 *
 * Secrets: invitations and credentials exist in clear text only in the one response that issues
 * them (invitation here; credential at hospital pickup or rotation). Only hashes and a short hint
 * are stored and returned. No message bodies are returned here.
 */
import { Hono } from 'hono';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requirePerm } from '../core/access';
import { audit } from '../core/audit';
import type { Queryable } from '../db/types';
import { conflict, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv } from '../http/context';
import { body, reqText, uuid } from '../http/validate';
import { CONTRACT_DIGEST, CONTRACT_RELEASE, contractStatus, opaqueRef, sha256 } from './contract';

const siteRef = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/, 'Use letters, digits and . _ : - only');
const idOf = (raw: string, what: string) => {
  if (!uuid.safeParse(raw).success) throw notFound(what);
  return raw;
};

async function connectionOr404(q: Queryable, id: string, lock = false) {
  const [k] = await q.query<any>(`select * from integration_connections where id = $1 ${lock ? 'for update' : ''}`, [id]);
  if (!k) throw notFound('Connection');
  return k;
}

/** Server-side compatibility check of one connection. Reads local state only; makes no outbound call. */
async function compatibility(q: Queryable, k: any, enabled: boolean, now: Date, baseUrl: string) {
  const out: { key: string; label: string; level: 'pass' | 'warn' | 'fail'; detail: string }[] = [];
  const add = (key: string, label: string, level: 'pass' | 'warn' | 'fail', detail: string) => out.push({ key, label, level, detail });
  const cs = contractStatus();
  add('contract', 'Frozen contract loaded', cs.ok ? 'pass' : 'fail', cs.ok ? `integration-v1 ${CONTRACT_RELEASE}, digest verified` : 'The contract folder does not match the frozen digest; the integration API answers 503 unavailable');
  add('api', 'Integration API enabled', enabled ? 'pass' : 'fail', enabled ? `Served at ${baseUrl}` : 'Disabled on this server (production profile or BSP_INTEGRATION=off)');
  add(
    'release',
    'Release pinned and served',
    k.contract_release === CONTRACT_RELEASE ? 'pass' : 'fail',
    k.contract_release === CONTRACT_RELEASE ? `Connection pinned to ${k.contract_release}` : `Connection pinned to ${k.contract_release} but this server serves ${CONTRACT_RELEASE}; the hospital must stop (S8). Pair again on the served release.`,
  );
  add('status', 'Connection status', k.status === 'active' ? 'pass' : 'fail', k.status === 'active' ? 'Active' : `${k.status}${k.status_reason ? `: ${k.status_reason}` : ''}`);
  add('credential', 'Credential collected', k.credential_hash ? 'pass' : 'warn', k.credential_hash ? `Hint ${k.credential_hint}` : 'Activated, but the hospital has not collected its credential yet');
  const [org] = await q.query<{ is_active: boolean }>('select is_active from client_orgs where id = $1', [k.client_org_id]);
  add('client', 'Client organization active', org?.is_active ? 'pass' : 'fail', org?.is_active ? 'Registered and active' : 'The client organization is inactive');
  const [sites] = await q.query<{ total: number; inactive: number }>(
    `select count(*)::int as total, count(*) filter (where not s.is_active)::int as inactive from integration_connection_sites cs join sites s on s.id = cs.site_id where cs.connection_id = $1`,
    [k.id],
  );
  add('sites', 'Agreed sites active', sites!.inactive ? 'warn' : 'pass', sites!.inactive ? `${sites!.inactive} of ${sites!.total} agreed site(s) are inactive; requests for them cannot be handled` : `${sites!.total} agreed site(s)`);
  const seenAge = k.last_seen_at ? (now.getTime() - new Date(k.last_seen_at).getTime()) / 60000 : null;
  add(
    'contact',
    'Recent contact from the hospital',
    seenAge === null ? 'warn' : seenAge > 60 ? 'warn' : 'pass',
    seenAge === null ? 'No authenticated call received yet' : seenAge > 60 ? `Last authenticated call ${Math.round(seenAge / 60)} h ago (poll hint 120 s)` : 'Within the last hour',
  );
  const [f] = await q.query<{ n: number }>(`select count(*)::int as n from integration_failures where connection_id = $1 and reviewed_at is null`, [k.id]);
  add('failures', 'Failed items reviewed', f!.n ? 'warn' : 'pass', f!.n ? `${f!.n} rejected call(s) not yet reviewed` : 'None open');
  const [ev] = await q.query<{ n: number; oldest: Date | null }>(`select count(*)::int as n, min(created_at) as oldest from integration_events where connection_id = $1 and seq > $2`, [k.id, k.acked_seq]);
  const oldAge = ev!.oldest ? (now.getTime() - new Date(ev!.oldest).getTime()) / 60000 : 0;
  add('delivery', 'Events acknowledged', ev!.n && oldAge > 60 ? 'warn' : 'pass', ev!.n ? `${ev!.n} event(s) waiting for the hospital's acknowledgment` : 'All events acknowledged');
  return { result: out.some((x) => x.level === 'fail') ? 'fail' : out.some((x) => x.level === 'warn') ? 'warn' : 'pass', checks: out };
}

export const integrationAdminRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    requirePerm(me(c), 'integrations.manage');
    return tx(c, async (q) => {
      const connections = await q.query(
        `select k.id, k.connection_ref, k.hospital_system_id, k.contract_release, k.status, k.status_reason, k.credential_hint, k.credential_issued_at, k.credential_rotated_at,
                k.previous_valid_until, k.activated_at, k.approval_basis, k.last_seen_at, k.client_org_id, o.name as client_name, o.code as client_code, o.is_active as client_active,
                k.credential_hash is not null as credential_collected,
                (select count(*)::int from integration_events e where e.connection_id = k.id) as events,
                (select count(*)::int from integration_events e where e.connection_id = k.id and e.seq > k.acked_seq) as unacked_events,
                (select count(*)::int from integration_inbox i where i.connection_id = k.id) as messages,
                (select max(i.received_at) from integration_inbox i where i.connection_id = k.id) as last_message_at,
                (select count(*)::int from integration_failures f where f.connection_id = k.id and f.reviewed_at is null) as open_failures,
                (select json_build_object('code', f.code, 'message', f.message, 'occurred_at', f.occurred_at, 'operation', f.operation) from integration_failures f
                  where f.connection_id = k.id and f.reviewed_at is null order by f.occurred_at desc limit 1) as last_failure,
                (select coalesce(json_agg(json_build_object('site_ref', s.site_ref, 'name', s.name, 'active', st.is_active) order by s.site_ref), '[]')
                   from integration_connection_sites s join sites st on st.id = s.site_id where s.connection_id = k.id) as sites
           from integration_connections k join client_orgs o on o.id = k.client_org_id order by k.activated_at desc`,
      );
      const proposals = await q.query(
        `select p.id, p.proposal_ref, p.state, p.hospital_system_id, p.organization_name, p.installation_label, p.admin_contact, p.contract_release, p.created_at, p.decided_at, p.decision_note,
                p.client_org_id, o.name as client_name, o.code as client_code, o.is_active as client_active, p.credential_delivered_at is not null as credential_collected,
                i.sites as invited_sites, i.approval_basis, i.expires_at as invitation_expires_at, i.created_at as invited_at, iu.full_name as invited_by, du.full_name as decided_by,
                (select k.connection_ref from integration_connections k where k.client_org_id = p.client_org_id and k.hospital_system_id = p.hospital_system_id and k.status <> 'revoked' limit 1) as live_connection_ref,
                (select json_agg(json_build_object('site_id', s.id, 'name', s.name, 'active', s.is_active)) from sites s
                   where s.id in (select (x->>'site_id')::uuid from jsonb_array_elements(i.sites) x)) as site_names
           from integration_proposals p join client_orgs o on o.id = p.client_org_id join integration_invitations i on i.id = p.invitation_id
           left join users iu on iu.id = i.created_by left join users du on du.id = p.decided_by
          order by (p.state = 'pending_verification') desc, p.created_at desc limit 200`,
      );
      const now = svc(c).now();
      const invitations = (
        await q.query<any>(
          `select i.id, i.client_org_id, o.name as client_name, i.sites, i.approval_basis, i.expires_at, i.used_at, i.cancelled_at, i.cancel_reason, i.created_at, u.full_name as created_by,
                  (select p.proposal_ref from integration_proposals p where p.invitation_id = i.id) as proposal_ref,
                  (select json_agg(json_build_object('site_id', s.id, 'name', s.name)) from sites s where s.id in (select (x->>'site_id')::uuid from jsonb_array_elements(i.sites) x)) as site_names
             from integration_invitations i join client_orgs o on o.id = i.client_org_id left join users u on u.id = i.created_by
            order by i.created_at desc limit 100`,
        )
      ).map((i) => ({ ...i, state: i.cancelled_at ? 'cancelled' : i.used_at ? 'used' : new Date(i.expires_at) <= now ? 'expired' : 'open' }));
      return c.json({
        contract: { release: CONTRACT_RELEASE, digest: CONTRACT_DIGEST, loaded: contractStatus().ok, enabled: svc(c).config.integrationEnabled, provider_system_id: svc(c).config.integrationSystemId },
        connections,
        proposals,
        invitations,
      });
    });
  })
  // Registered, active client organizations and their active sites: the only ones that can be invited.
  .get('/clients', async (c) => {
    requirePerm(me(c), 'integrations.manage');
    return tx(c, async (q) => {
      const items = await q.query(
        `select o.id, o.code, o.name, o.kind,
                coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name) order by s.name) from sites s where s.client_org_id = o.id and s.is_active), '[]') as sites
           from client_orgs o where o.is_active order by o.name`,
      );
      return c.json({ items });
    });
  })
  .post('/invitations', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const input = await body(
      c,
      z.object({
        client_org_id: uuid,
        sites: z.array(z.object({ site_id: uuid, site_ref: siteRef })).min(1).max(200),
        approval_basis: reqText(1000),
        expires_in_hours: z.number().int().min(1).max(168).default(72),
      }),
    );
    return tx(c, async (q) => {
      const [org] = await q.query<{ is_active: boolean }>('select is_active from client_orgs where id = $1', [input.client_org_id]);
      if (!org?.is_active) throw invalid('Choose an active client organization');
      const refs = new Set(input.sites.map((s) => s.site_ref));
      if (refs.size !== input.sites.length) throw invalid('Each site needs its own site_ref');
      if (new Set(input.sites.map((s) => s.site_id)).size !== input.sites.length) throw invalid('A site is listed twice');
      for (const s of input.sites) {
        const [site] = await q.query('select 1 from sites where id = $1 and client_org_id = $2 and is_active', [s.site_id, input.client_org_id]);
        if (!site) throw invalid('A site does not belong to this client organization');
      }
      const token = `inv_${randomBytes(30).toString('base64url')}`;
      const expires = new Date(svc(c).now().getTime() + input.expires_in_hours * 3600_000);
      const [inv] = await q.query<{ id: string }>(
        `insert into integration_invitations (client_org_id, sites, approval_basis, token_hash, expires_at, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
        [input.client_org_id, JSON.stringify(input.sites), input.approval_basis, sha256(token), expires, u.id],
      );
      await audit(q, u.id, 'integration.invitation_created', 'integration_invitation', inv!.id, input.client_org_id, { sites: input.sites, expires_at: expires.toISOString() }, clientIp(c));
      // Shown once; share it through an approved channel. Only its hash is stored.
      return c.json({ id: inv!.id, invitation: token, expires_at: expires.toISOString(), contract_release: CONTRACT_RELEASE, provider_system_id: svc(c).config.integrationSystemId }, 201);
    });
  })
  .post('/invitations/:id/cancel', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Invitation');
    const input = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [i] = await q.query<any>(`select client_org_id, used_at, cancelled_at from integration_invitations where id = $1 for update`, [id]);
      if (!i) throw notFound('Invitation');
      if (i.used_at) throw conflict('This invitation was already used; decide the proposal instead');
      if (i.cancelled_at) throw conflict('This invitation was already cancelled');
      await q.query(`update integration_invitations set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1`, [id, svc(c).now(), u.id, input.reason]);
      await audit(q, u.id, 'integration.invitation_cancelled', 'integration_invitation', id, i.client_org_id, { reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/proposals/:id/activate', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Proposal');
    const input = await body(c, z.object({ verification_note: reqText(2000) }));
    return tx(c, async (q) => {
      const [p] = await q.query<any>(
        `select p.*, i.sites, i.approval_basis from integration_proposals p join integration_invitations i on i.id = p.invitation_id where p.id = $1 for update of p`,
        [id],
      );
      if (!p) throw notFound('Proposal');
      if (p.state !== 'pending_verification') throw conflict('This proposal was already decided');
      // [S8] Only the release this server serves can be activated.
      if (p.contract_release !== CONTRACT_RELEASE) throw conflict(`The proposal asks for release ${p.contract_release}; this server serves ${CONTRACT_RELEASE} only. Reject it.`);
      const [org] = await q.query<{ is_active: boolean }>('select is_active from client_orgs where id = $1', [p.client_org_id]);
      if (!org?.is_active) throw invalid('The client organization is no longer active');
      const [live] = await q.query(`select 1 from integration_connections where client_org_id = $1 and hospital_system_id = $2 and status <> 'revoked'`, [p.client_org_id, p.hospital_system_id]);
      if (live) throw conflict('This hospital system already has a live connection for this client');
      const sites = p.sites as { site_id: string; site_ref: string }[];
      const ref = opaqueRef('conn');
      const [conn] = await q.query<{ id: string }>(
        `insert into integration_connections (connection_ref, client_org_id, hospital_system_id, contract_release, approval_basis, verification_note, activated_by, activated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [ref, p.client_org_id, p.hospital_system_id, p.contract_release, p.approval_basis, input.verification_note, u.id, svc(c).now()],
      );
      for (const s of sites) {
        const [site] = await q.query<{ name: string }>('select name from sites where id = $1 and client_org_id = $2 and is_active', [s.site_id, p.client_org_id]);
        if (!site) throw invalid('An invited site is no longer active');
        await q.query(`insert into integration_connection_sites (connection_id, site_id, site_ref, name) values ($1,$2,$3,$4)`, [conn!.id, s.site_id, s.site_ref, site.name]);
      }
      await q.query(`update integration_proposals set state = 'active', connection_id = $2, decided_by = $3, decided_at = $4, decision_note = $5 where id = $1`, [p.id, conn!.id, u.id, svc(c).now(), input.verification_note]);
      await audit(q, u.id, 'integration.connection_activated', 'integration_connection', conn!.id, p.client_org_id, { connection_ref: ref, hospital_system_id: p.hospital_system_id, contract_release: p.contract_release }, clientIp(c));
      return c.json({ id: conn!.id, connection_ref: ref });
    });
  })
  .post('/proposals/:id/reject', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Proposal');
    const input = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const [p] = await q.query<{ state: string; client_org_id: string }>(`select state, client_org_id from integration_proposals where id = $1 for update`, [id]);
      if (!p) throw notFound('Proposal');
      if (p.state !== 'pending_verification') throw conflict('This proposal was already decided');
      await q.query(`update integration_proposals set state = 'rejected', decided_by = $2, decided_at = $3, decision_note = $4 where id = $1`, [id, u.id, svc(c).now(), input.reason]);
      await audit(q, u.id, 'integration.proposal_rejected', 'integration_proposal', id, p.client_org_id, { reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .get('/connections/:id', async (c) => {
    requirePerm(me(c), 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id);
      const [info] = await q.query<any>(
        `select o.name as client_name, o.code as client_code, o.is_active as client_active, au.full_name as activated_by_name,
                p.proposal_ref, p.organization_name, p.installation_label, p.admin_contact
           from client_orgs o left join users au on au.id = $2 left join integration_proposals p on p.connection_id = $3 where o.id = $1`,
        [k.client_org_id, k.activated_by, k.id],
      );
      const sites = await q.query(
        `select cs.site_ref, cs.name, s.is_active as active from integration_connection_sites cs join sites s on s.id = cs.site_id where cs.connection_id = $1 order by cs.site_ref`,
        [id],
      );
      // Every list below is filtered by this connection only.
      const messages = await q.query(
        `select i.message_id, i.event_type, i.correlation_id, i.result->>'result' as result, i.result->'references' as references, i.received_at, r.local_id as request_id
           from integration_inbox i left join integration_refs r on r.connection_id = i.connection_id and r.kind = 'case' and r.external_ref = i.correlation_id
          where i.connection_id = $1 order by i.received_at desc limit 50`,
        [id],
      );
      const events = await q.query(
        `select e.seq, e.message_id, e.event_type, e.correlation_id, e.created_at, e.seq <= $2 as acknowledged from integration_events e where e.connection_id = $1 order by e.seq desc limit 50`,
        [id, k.acked_seq],
      );
      const failures = await q.query(
        `select f.id, f.operation, f.message_id, f.event_type, f.correlation_id, f.http_status, f.code, f.message, f.occurred_at, f.reviewed_at, f.review_note, u.full_name as reviewed_by
           from integration_failures f left join users u on u.id = f.reviewed_by where f.connection_id = $1 order by f.occurred_at desc limit 100`,
        [id],
      );
      const unitLinks = await q.query(
        `select r.external_ref as unit_ref, r.local_id as equipment_id, r.data->>'basis' as basis, r.created_at, u.full_name as linked_by,
                e.serial_no, e.asset_tag, e.status as equipment_status, m.name as model, mf.name as manufacturer, s.name as site_name
           from integration_refs r join client_equipment e on e.id = r.local_id join models m on m.id = e.model_id join manufacturers mf on mf.id = m.manufacturer_id
           join sites s on s.id = e.site_id left join users u on u.id::text = r.data->>'by'
          where r.connection_id = $1 and r.kind = 'unit' order by r.external_ref`,
        [id],
      );
      // Hospital units seen in this connection's requests that have no verified mapping yet (latest snapshot each).
      const unmapped = await q.query(
        `select distinct on (r.data->'unit'->>'unit_ref') r.data->'unit'->>'unit_ref' as unit_ref, r.data->'unit' as unit, r.created_at as last_seen, sr.number as request_number, sr.id as request_id
           from integration_refs r left join request_lines l on l.id = r.local_id left join service_requests sr on sr.id = l.request_id
          where r.connection_id = $1 and r.kind = 'line'
            and not exists (select 1 from integration_refs u where u.connection_id = r.connection_id and u.kind = 'unit' and u.external_ref = r.data->'unit'->>'unit_ref')
          order by r.data->'unit'->>'unit_ref', r.created_at desc limit 200`,
        [id],
      );
      // Registered (verified = active) equipment of this client at the agreed sites only.
      const equipment = await q.query(
        `select e.id, e.serial_no, e.asset_tag, e.description, m.name as model, mf.name as manufacturer, m.category, s.name as site_name
           from client_equipment e join models m on m.id = e.model_id join manufacturers mf on mf.id = m.manufacturer_id join sites s on s.id = e.site_id
          where e.client_org_id = $1 and e.status = 'active' and e.site_id in (select site_id from integration_connection_sites where connection_id = $2)
          order by s.name, mf.name, m.name, e.serial_no limit 1000`,
        [k.client_org_id, id],
      );
      const connection = {
        id: k.id,
        connection_ref: k.connection_ref,
        hospital_system_id: k.hospital_system_id,
        contract_release: k.contract_release,
        status: k.status,
        status_reason: k.status_reason,
        approval_basis: k.approval_basis,
        verification_note: k.verification_note,
        activated_at: k.activated_at,
        credential_collected: !!k.credential_hash,
        credential_hint: k.credential_hint,
        credential_issued_at: k.credential_issued_at,
        credential_rotated_at: k.credential_rotated_at,
        previous_valid_until: k.previous_credential_hash ? k.previous_valid_until : null,
        last_seen_at: k.last_seen_at,
        acked_seq: Number(k.acked_seq),
        ...info,
      };
      return c.json({ connection, sites, messages, events, failures, unit_links: unitLinks, unmapped_units: unmapped, equipment });
    });
  })
  .post('/connections/:id/check', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id);
      const r = await compatibility(q, k, svc(c).config.integrationEnabled, svc(c).now(), svc(c).config.integrationBaseUrl);
      await audit(q, u.id, 'integration.compatibility_checked', 'integration_connection', id, k.client_org_id, { result: r.result }, clientIp(c));
      return c.json({ ...r, checked_at: svc(c).now().toISOString() });
    });
  })
  .post('/connections/:id/status', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    const input = await body(c, z.object({ status: z.enum(['active', 'suspended', 'revoked']), reason: reqText(1000) }));
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id, true);
      if (k.status === 'revoked') throw conflict('A revoked connection cannot change; pair again');
      if (k.status === input.status) throw conflict(`The connection is already ${input.status}`);
      if (input.status === 'active' && k.contract_release !== CONTRACT_RELEASE) throw conflict(`Pinned to ${k.contract_release}, but this server serves ${CONTRACT_RELEASE}; it cannot be resumed`);
      // History is never deleted: suspension/revocation only stops traffic. Revocation also ends any rotation overlap.
      await q.query(
        `update integration_connections set status = $2, status_reason = $3 ${input.status === 'revoked' ? ', previous_credential_hash = null, previous_valid_until = null' : ''} where id = $1`,
        [id, input.status, input.reason],
      );
      await audit(q, u.id, `integration.connection_${input.status}`, 'integration_connection', id, k.client_org_id, { reason: input.reason, from: k.status }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/connections/:id/retire-previous-credential', async (c) => {
    // Ends the 24 h overlap of a hospital-initiated rotation early (e.g. the old credential may be exposed).
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    const input = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id, true);
      if (!k.previous_credential_hash || !(new Date(k.previous_valid_until) > svc(c).now())) throw conflict('There is no previous credential in its overlap period');
      await q.query(`update integration_connections set previous_credential_hash = null, previous_valid_until = null where id = $1`, [id]);
      await audit(q, u.id, 'integration.previous_credential_retired', 'integration_connection', id, k.client_org_id, { reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/connections/:id/failures/:fid/review', async (c) => {
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    const fid = idOf(c.req.param('fid'), 'Failed item');
    const input = await body(c, z.object({ note: reqText(1000) }));
    return tx(c, async (q) => {
      const [f] = await q.query<any>(
        `select f.reviewed_at, k.client_org_id from integration_failures f join integration_connections k on k.id = f.connection_id where f.id = $1 and f.connection_id = $2 for update of f`,
        [fid, id],
      );
      if (!f) throw notFound('Failed item');
      if (f.reviewed_at) throw conflict('Already reviewed');
      await q.query(`update integration_failures set reviewed_at = $2, reviewed_by = $3, review_note = $4 where id = $1`, [fid, svc(c).now(), u.id, input.note]);
      await audit(q, u.id, 'integration.failure_reviewed', 'integration_connection', id, f.client_org_id, { failure: fid, note: input.note }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/connections/:id/unit-links', async (c) => {
    // Verified unit mapping (hospital unit_ref → registered client equipment). Never inferred from serial/model.
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    const input = await body(c, z.object({ unit_ref: siteRef, equipment_id: uuid, basis: reqText(500) }));
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id);
      if (k.status === 'revoked') throw conflict('A revoked connection cannot get new mappings');
      const [e] = await q.query(
        `select 1 from client_equipment where id = $1 and client_org_id = $2 and status = 'active' and site_id in (select site_id from integration_connection_sites where connection_id = $3)`,
        [input.equipment_id, k.client_org_id, id],
      );
      if (!e) throw invalid("That unit is not registered equipment of this connection's client at an agreed site");
      const [dup] = await q.query(`select 1 from integration_refs where connection_id = $1 and kind = 'unit' and external_ref = $2`, [id, input.unit_ref]);
      if (dup) throw conflict('This hospital unit is already mapped; remove the mapping first');
      await q.query(`insert into integration_refs (connection_id, kind, external_ref, local_id, data) values ($1,'unit',$2,$3,$4)`, [id, input.unit_ref, input.equipment_id, JSON.stringify({ basis: input.basis, by: u.id })]);
      await audit(q, u.id, 'integration.unit_linked', 'client_equipment', input.equipment_id, k.client_org_id, { connection: k.connection_ref, unit_ref: input.unit_ref, basis: input.basis }, clientIp(c));
      return c.json({ ok: true }, 201);
    });
  })
  .post('/connections/:id/unit-links/remove', async (c) => {
    // Removes a mapping for future messages; lines already received keep the equipment they were linked to.
    const u = me(c);
    requirePerm(u, 'integrations.manage');
    const id = idOf(c.req.param('id'), 'Connection');
    const input = await body(c, z.object({ unit_ref: siteRef, reason: reqText(500) }));
    return tx(c, async (q) => {
      const k = await connectionOr404(q, id);
      const [r] = await q.query<{ local_id: string; data: any }>(`delete from integration_refs where connection_id = $1 and kind = 'unit' and external_ref = $2 returning local_id, data`, [id, input.unit_ref]);
      if (!r) throw notFound('Mapping');
      await audit(q, u.id, 'integration.unit_unlinked', 'client_equipment', r.local_id, k.client_org_id, { connection: k.connection_ref, unit_ref: input.unit_ref, reason: input.reason, former_basis: r.data?.basis ?? null }, clientIp(c));
      return c.json({ ok: true });
    });
  });
