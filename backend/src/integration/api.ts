/**
 * integration-v1 HTTP API hosted by the provider (contract §7), mounted at /api/integrations/v1.
 * Separate from the browser API: no cookies, no CSRF header, Bearer connection credential only
 * (except the pairing proposal, authenticated by its single-use invitation). Every error uses the
 * contract error body.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { randomBytes } from 'node:crypto';
import type { Queryable } from '../db/types';
import type { AppEnv, Services } from '../http/context';
import { audit } from '../core/audit';
import { applyServiceRequestSubmitted, ContractError, gatewayUserId, type Applied, type Connection, type Envelope } from './apply';
import { assertValid, check, COMMANDS, CONTRACT_RELEASE, CONTRACT_VERSION, contractStatus, opaqueRef, sha256, SUPPORTED_COMMANDS, SUPPORTED_EVENTS } from './contract';

type C = Context<AppEnv>;
const MAX_BODY = 1024 * 1024;
const RETRYABLE = new Set(['rate_limited', 'unavailable']);

const fieldsOf = (errs: string[]) =>
  Object.fromEntries(
    errs.slice(0, 20).map((e) => {
      const i = e.indexOf(': ');
      return [e.slice(0, i).slice(0, 200) || '$', e.slice(i + 2).slice(0, 500) || 'invalid'];
    }),
  );

function errorBody(e: ContractError) {
  return { error: { code: e.code, message: e.message.slice(0, 1000) || e.code, retryable: RETRYABLE.has(e.code) || e.retryable, ...(e.fields && Object.keys(e.fields).length ? { fields: e.fields } : {}) } };
}

async function readJson(c: C): Promise<unknown> {
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > MAX_BODY) throw new ContractError(422, 'validation_failed', 'Body is larger than 1 MB');
  const text = await c.req.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw new ContractError(422, 'validation_failed', 'Body is larger than 1 MB');
  try {
    return JSON.parse(text);
  } catch {
    throw new ContractError(422, 'validation_failed', 'Body must be JSON');
  }
}

/** Canonical body hash for duplicate detection (key order independent). */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}` : JSON.stringify(v);

type Authed = Connection & { via_previous: boolean };
/** Per-request trace so a rejected call of a known connection can be recorded after its transaction rolls back. */
interface Trace {
  connId?: string;
  operation: string;
  messageId?: string;
  eventType?: string;
  correlationId?: string;
}
const traces = new WeakMap<object, Trace>();
const traceOf = (c: C, operation = c.req.method + ' ' + c.req.path.replace(/^.*\/api\/integrations\/v1/, '')): Trace => {
  let t = traces.get(c.req.raw);
  if (!t) traces.set(c.req.raw, (t = { operation: operation.slice(0, 100) }));
  return t;
};

async function authenticate(q: Queryable, c: C, at: Date): Promise<Authed> {
  const h = c.req.header('authorization') ?? '';
  const m = /^Bearer ([A-Za-z0-9._~-]{32,200})$/.exec(h);
  if (!m) throw new ContractError(401, 'unauthorized', 'Missing or malformed connection credential');
  const hash = sha256(m[1]!);
  // The current credential, or the previous one during its rotation overlap (contract §7).
  const [conn] = await q.query<Authed>(
    `select id, connection_ref, client_org_id, hospital_system_id, contract_release, status, (credential_hash is distinct from $1) as via_previous
       from integration_connections where credential_hash = $1 or (previous_credential_hash = $1 and previous_valid_until > $2)`,
    [hash, at],
  );
  if (conn) traceOf(c).connId = conn.id;
  // Unknown and revoked credentials look the same to the caller.
  if (!conn || conn.status === 'revoked') throw new ContractError(401, 'unauthorized', 'Unknown or revoked connection credential');
  // Last contact, throttled to one write a minute.
  await q.query(`update integration_connections set last_seen_at = $2 where id = $1 and (last_seen_at is null or last_seen_at < $2::timestamptz - interval '60 seconds')`, [conn.id, at]);
  return conn;
}
const requireActive = (conn: Connection) => {
  if (conn.status !== 'active') throw new ContractError(403, 'forbidden_scope', 'This connection is suspended');
};

async function providerName(q: Queryable): Promise<string> {
  const [p] = await q.query<{ value: string }>(`select value #>> '{}' as value from settings where key = 'provider_name'`);
  return (p?.value || 'Service provider').slice(0, 200);
}

const cursorOf = (seq: number) => `c_${String(seq).padStart(12, '0')}`;
function seqOf(cursor: string): number {
  const m = /^c_(\d{1,15})$/.exec(cursor);
  if (!m) throw new ContractError(422, 'validation_failed', 'Unknown cursor format', { cursor: 'invalid' });
  return Number(m[1]);
}

export function integrationApi(services: Services) {
  const api = new Hono<AppEnv>();
  const db = services.db;
  const now = () => services.now();
  const systemId = services.config.integrationSystemId;

  /** Keep a record of a rejected call of a known connection (identifiers and error only; never the body or a credential). */
  async function recordFailure(c: C, e: ContractError) {
    const t = traces.get(c.req.raw);
    if (!t?.connId) return;
    const cut = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);
    try {
      await db.tx((q) =>
        q.query(
          `insert into integration_failures (connection_id, operation, message_id, event_type, correlation_id, http_status, code, message, occurred_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [t.connId, t.operation, cut(t.messageId, 64), cut(t.eventType, 64), cut(t.correlationId, 128), e.status, e.code, e.message.slice(0, 500), now()],
        ),
      );
    } catch (err) {
      services.log('integration failure not recorded', { error: (err as Error).message });
    }
  }

  api.onError(async (err, c) => {
    let e: ContractError;
    if (err instanceof ContractError) e = err;
    else if ((err as { code?: string })?.code === '23505') {
      // A concurrent duplicate lost the race: the caller retries with the same message_id and gets the stored result.
      e = new ContractError(503, 'unavailable', 'Concurrent duplicate; retry with the same message_id', undefined, true);
    } else {
      services.log('integration api error', { request_id: c.get('requestId'), error: (err as Error).message });
      e = new ContractError(503, 'unavailable', 'Temporarily unavailable', undefined, true);
    }
    await recordFailure(c, e);
    return c.json(errorBody(e), e.status as 400);
  });

  api.use('*', async (c, next) => {
    const s = contractStatus();
    if (!s.ok) {
      services.log('integration contract not loaded', { problem: s.problem });
      throw new ContractError(503, 'unavailable', 'Integration contract not loaded on this server', undefined, true);
    }
    await next();
  });

  // ---- pairing (contract §9) ------------------------------------------------------------------
  api.post('/pairing/proposals', async (c) => {
    const input: any = await readJson(c);
    const errs = check('api/pairing-proposal-request', input);
    if (errs.length) throw new ContractError(422, 'validation_failed', 'Pairing proposal does not match the contract', fieldsOf(errs));
    // [S8] The connection is pinned to one exact release.
    if (input.contract_release !== CONTRACT_RELEASE || input.contract_version.split('.')[0] !== CONTRACT_VERSION.split('.')[0]) {
      throw new ContractError(400, 'unsupported_version', `This provider serves contract release ${CONTRACT_RELEASE} only`);
    }
    const out = await db.tx(async (q) => {
      // Single use, atomically: two concurrent redeems → exactly one succeeds.
      const [inv] = await q.query<{ id: string; client_org_id: string }>(
        `update integration_invitations set used_at = $2 where token_hash = $1 and used_at is null and cancelled_at is null and expires_at > $2 returning id, client_org_id`,
        [sha256(input.invitation), now()],
      );
      if (!inv) throw new ContractError(401, 'unauthorized', 'Invitation is unknown, expired or already used');
      const ref = opaqueRef('pp');
      const h = input.hospital;
      await q.query(
        `insert into integration_proposals (proposal_ref, invitation_id, client_org_id, hospital_system_id, organization_name, installation_label, admin_contact, contract_release, pickup_secret_sha256)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [ref, inv.id, inv.client_org_id, h.system_id, h.organization_name, h.installation_label, JSON.stringify(h.admin_contact), input.contract_release, input.pickup_secret_sha256],
      );
      return { proposal_id: ref, state: 'pending_verification', provider_system_id: systemId, provider_organization_name: await providerName(q) };
    });
    assertValid('api/pairing-proposal-response', out);
    return c.json(out, 201);
  });

  api.get('/pairing/proposals/:id', async (c) => {
    const secret = c.req.header('x-pickup-secret') ?? '';
    const out = await db.tx(async (q) => {
      const [p] = await q.query<any>(`select * from integration_proposals where proposal_ref = $1 for update`, [c.req.param('id')]);
      // The proposal id alone yields nothing: unknown id and wrong secret answer the same.
      if (!p || !secret || sha256(secret) !== p.pickup_secret_sha256) throw new ContractError(401, 'unauthorized', 'Unknown proposal or wrong pickup secret');
      const body: Record<string, unknown> = { proposal_id: p.proposal_ref, state: p.state, provider_system_id: systemId, provider_organization_name: await providerName(q) };
      if (p.state === 'active' && p.connection_id) {
        const [conn] = await q.query<any>(`select connection_ref from integration_connections where id = $1`, [p.connection_id]);
        body.connection_id = conn.connection_ref;
        body.site_refs = await q.query(`select site_ref, name from integration_connection_sites where connection_id = $1 order by site_ref`, [p.connection_id]);
        if (!p.credential_delivered_at) {
          // The credential exists only from this moment and is shown exactly once; we keep its hash.
          const credential = `bspi_${randomBytes(30).toString('base64url')}`;
          const hint = `bspi…${credential.slice(-4)}`;
          await q.query(`update integration_connections set credential_hash = $2, credential_hint = $3, credential_issued_at = $4 where id = $1`, [p.connection_id, sha256(credential), hint, now()]);
          await q.query(`update integration_proposals set credential_delivered_at = $2 where id = $1`, [p.id, now()]);
          body.credential = credential;
          body.credential_hint = hint;
        }
      }
      return body;
    });
    assertValid('api/pairing-proposal-response', out);
    return c.json(out);
  });

  // ---- connection-authenticated endpoints ----------------------------------------------------
  api.get('/capabilities', async (c) => {
    const out = await db.tx(async (q) => {
      const conn = await authenticate(q, c, now());
      requireActive(conn);
      return {
        provider_system_id: systemId,
        contract_versions: [CONTRACT_VERSION],
        contract_release: conn.contract_release,
        commands: [...SUPPORTED_COMMANDS],
        events: [...SUPPORTED_EVENTS],
        file_limits: { max_bytes: 10485760, mime: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], max_files_per_message: 20, file_ref_ttl_hours: 24 },
        poll_interval_seconds: 120,
        event_retention_days: 30,
        server_time: now().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        portal_decisions_allowed: false,
        site_refs: await q.query(`select site_ref, name from integration_connection_sites where connection_id = $1 order by site_ref`, [conn.id]),
      };
    });
    assertValid('api/capabilities', out);
    return c.json(out);
  });

  api.get('/health', async (c) => {
    const out = await db.tx(async (q) => {
      const conn = await authenticate(q, c, now());
      return { status: 'ok', server_time: now().toISOString().replace(/\.\d{3}Z$/, 'Z'), connection_state: conn.status };
    });
    assertValid('api/health', out);
    return c.json(out);
  });

  api.post('/messages', async (c) => {
    const raw: any = await readJson(c);
    const t = traceOf(c);
    if (raw && typeof raw === 'object') Object.assign(t, { messageId: raw.message_id, eventType: raw.event_type, correlationId: raw.correlation_id });
    const bodyHash = sha256(canonical(raw));
    const at = now();
    const out = await db.tx(async (q) => {
      const conn = await authenticate(q, c, now());
      requireActive(conn);
      const errs = check('envelope', raw);
      if (errs.length) {
        if (errs.some((e) => e.startsWith('$.contract_version'))) throw new ContractError(400, 'unsupported_version', 'Unsupported contract_version');
        throw new ContractError(422, 'validation_failed', 'Message does not match integration-v1', fieldsOf(errs));
      }
      const env = raw as Envelope;
      if (env.connection_id !== conn.connection_ref || env.sender_system_id !== conn.hospital_system_id || env.recipient_system_id !== systemId) {
        throw new ContractError(403, 'identity_mismatch', 'Envelope identity does not match the authenticated connection');
      }
      if (!(COMMANDS as readonly string[]).includes(env.event_type)) throw new ContractError(422, 'validation_failed', 'Only commands can be posted', { '$.event_type': 'not a command' });

      // Duplicate detection before anything else: a repeated message_id returns the stored result.
      const [byId] = await q.query<{ body_sha256: string; result: any }>(`select body_sha256, result from integration_inbox where connection_id = $1 and message_id = $2`, [conn.id, env.message_id]);
      if (byId) {
        if (byId.body_sha256 !== bodyHash) throw new ContractError(409, 'idempotency_conflict', 'This message_id was already used with a different body');
        return { ...byId.result, duplicate: true };
      }
      const [byKey] = await q.query<{ body_sha256: string; result: any; message_id: string }>(`select body_sha256, result, message_id from integration_inbox where connection_id = $1 and idempotency_key = $2`, [conn.id, env.idempotency_key]);
      if (byKey) throw new ContractError(409, 'idempotency_conflict', 'This idempotency_key was already used by another message');

      if (!(SUPPORTED_COMMANDS as readonly string[]).includes(env.event_type)) {
        throw new ContractError(422, 'validation_failed', `${env.event_type} is not available from this provider yet (see capabilities)`, { '$.event_type': 'not supported yet' });
      }
      let applied: Applied;
      switch (env.event_type) {
        case 'service_request.submitted':
          applied = await applyServiceRequestSubmitted(q, conn, env, systemId, at);
          break;
        default:
          throw new ContractError(422, 'validation_failed', 'Unsupported command');
      }
      const result = { message_id: env.message_id, result: applied.result, duplicate: false, references: applied.references };
      assertValid('api/message-result', result);
      await q.query(`insert into integration_inbox (connection_id, message_id, idempotency_key, body_sha256, event_type, correlation_id, result) values ($1,$2,$3,$4,$5,$6,$7)`, [
        conn.id,
        env.message_id,
        env.idempotency_key,
        bodyHash,
        env.event_type,
        env.correlation_id,
        JSON.stringify(result),
      ]);
      return result;
    });
    return c.json(out);
  });

  api.get('/events', async (c) => {
    const after = c.req.query('after');
    const limitRaw = c.req.query('limit') ?? '100';
    if (!/^\d{1,3}$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 200) throw new ContractError(422, 'validation_failed', 'limit must be 1..200', { limit: 'out of range' });
    const limit = Number(limitRaw);
    const out = await db.tx(async (q) => {
      const conn = await authenticate(q, c, now());
      requireActive(conn);
      const from = after ? seqOf(after) : 0;
      const rows = await q.query<{ seq: number; envelope: any }>(`select seq, envelope from integration_events where connection_id = $1 and seq > $2 order by seq limit $3`, [conn.id, from, limit + 1]);
      const page = rows.slice(0, limit);
      return { events: page.map((r) => r.envelope), next_cursor: cursorOf(page.length ? page[page.length - 1]!.seq : from), has_more: rows.length > limit };
    });
    assertValid('api/events-page', out);
    return c.json(out);
  });

  api.post('/events/ack', async (c) => {
    const input: any = await readJson(c);
    const errs = check('api/events-ack', input);
    if (errs.length) throw new ContractError(422, 'validation_failed', 'Ack does not match the contract', fieldsOf(errs));
    const seq = seqOf(input.cursor);
    await db.tx(async (q) => {
      const conn = await authenticate(q, c, now());
      requireActive(conn);
      const [mx] = await q.query<{ m: number | null }>(`select max(seq) as m from integration_events where connection_id = $1`, [conn.id]);
      if (seq > Number(mx?.m ?? 0)) throw new ContractError(422, 'validation_failed', 'Cursor is beyond the last event of this connection', { cursor: 'not issued' });
      await q.query(`update integration_connections set acked_seq = greatest(acked_seq, $2) where id = $1`, [conn.id, seq]);
    });
    return c.body(null, 204);
  });

  // Hospital-initiated credential rotation (contract §7). The new credential is shown once and only its
  // hash is kept; the credential used for this call stays valid for 24 h (sandbox assumption P7).
  // If the hospital lost a rotation response, rotating again with the previous credential during the
  // overlap replaces the lost credential and keeps the original overlap end.
  api.post('/credentials/rotate', async (c) => {
    const at = now();
    const out = await db.tx(async (q) => {
      const conn = await authenticate(q, c, at);
      requireActive(conn);
      const credential = `bspi_${randomBytes(30).toString('base64url')}`;
      const hint = `bspi…${credential.slice(-4)}`;
      let until: Date;
      if (conn.via_previous) {
        const [r] = await q.query<{ previous_valid_until: Date }>(
          `update integration_connections set credential_hash = $2, credential_hint = $3, credential_rotated_at = $4 where id = $1 returning previous_valid_until`,
          [conn.id, sha256(credential), hint, at],
        );
        until = new Date(r!.previous_valid_until);
      } else {
        until = new Date(at.getTime() + 24 * 3600_000);
        await q.query(
          `update integration_connections set previous_credential_hash = credential_hash, previous_valid_until = $5, credential_hash = $2, credential_hint = $3, credential_rotated_at = $4 where id = $1`,
          [conn.id, sha256(credential), hint, at, until],
        );
      }
      await audit(q, await gatewayUserId(q), 'integration.credential_rotated', 'integration_connection', conn.id, conn.client_org_id, { connection_ref: conn.connection_ref, credential_hint: hint, previous_valid_until: until.toISOString(), via_previous: conn.via_previous });
      return { credential, credential_hint: hint, previous_valid_until: until.toISOString().replace(/\.\d{3}Z$/, 'Z') };
    });
    assertValid('api/credential-rotation', out);
    return c.json(out);
  });

  api.all('*', () => {
    throw new ContractError(404, 'not_found', 'Not found');
  });
  return api;
}
