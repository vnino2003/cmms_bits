/**
 * Business operations behind integration-v1 commands. Each runs inside the caller's transaction
 * together with the inbox row and any outgoing event (all or nothing). Connected requests use the
 * SAME service_requests / request_lines workflow as staff-encoded requests (channel
 * 'hospital_integration'); there is no parallel engine.
 */
import { audit } from '../core/audit';
import { notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import type { Queryable } from '../db/types';
import { assertValid, CONTRACT_VERSION, opaqueRef, ulid } from './contract';

export interface Connection {
  id: string;
  connection_ref: string;
  client_org_id: string;
  hospital_system_id: string;
  contract_release: string;
  status: string;
}

export class ContractError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly retryable = false,
  ) {
    super(message);
  }
}

export interface Envelope {
  contract_version: string;
  message_id: string;
  idempotency_key?: string;
  event_type: string;
  sender_system_id: string;
  recipient_system_id: string;
  connection_id: string;
  correlation_id: string;
  entity_revision: number;
  occurred_at: string;
  data: any;
}

export interface Applied {
  result: 'business_applied' | 'business_pending';
  references: Record<string, string>;
}

/** [C1] Shared service → provider service type. Provider `other` cannot be requested in v1. */
const SERVICE_MAP: Record<string, string> = { corrective: 'repair', pm: 'pm', calibration: 'calibration', inspection: 'inspection' };

export const GATEWAY_EMAIL = 'integration-gateway@system.invalid';
export async function gatewayUserId(q: Queryable): Promise<string> {
  const [u] = await q.query<{ id: string }>(`select id from users where lower(email) = $1`, [GATEWAY_EMAIL]);
  if (!u) throw new Error('integration gateway system user missing (migration 003)');
  return u.id;
}

/** Writes one outgoing event for the connection (validated against the frozen schema first). */
export async function emitEvent(q: Queryable, conn: Connection, providerSystemId: string, eventType: string, correlationId: string, entityRevision: number, data: unknown, at: Date) {
  const envelope = {
    contract_version: CONTRACT_VERSION,
    message_id: ulid(at),
    event_type: eventType,
    sender_system_id: providerSystemId,
    recipient_system_id: conn.hospital_system_id,
    connection_id: conn.connection_ref,
    correlation_id: correlationId,
    entity_revision: entityRevision,
    occurred_at: at.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    data,
  };
  assertValid('envelope', envelope);
  await q.query(`insert into integration_events (connection_id, message_id, event_type, correlation_id, envelope) values ($1,$2,$3,$4,$5)`, [conn.id, envelope.message_id, eventType, correlationId, JSON.stringify(envelope)]);
}

export async function applyServiceRequestSubmitted(q: Queryable, conn: Connection, env: Envelope, providerSystemId: string, at: Date): Promise<Applied> {
  const d = env.data;
  // A known correlation_id returns the existing case: never a second request.
  const [known] = await q.query<{ local_id: string }>(`select local_id from integration_refs where connection_id = $1 and kind = 'case' and external_ref = $2`, [conn.id, env.correlation_id]);
  if (known) {
    const [r] = await q.query<{ number: string }>(`select number from service_requests where id = $1`, [known.local_id]);
    return { result: 'business_applied', references: { provider_request: r!.number } };
  }
  // [C7] site_ref must be one of the connection's agreed sites.
  const [site] = await q.query<{ site_id: string }>(
    `select cs.site_id from integration_connection_sites cs join sites s on s.id = cs.site_id where cs.connection_id = $1 and cs.site_ref = $2 and s.is_active and s.client_org_id = $3`,
    [conn.id, d.site_ref, conn.client_org_id],
  );
  if (!site) throw new ContractError(403, 'forbidden_scope', 'site_ref is not one of the sites agreed for this connection', { '$.data.site_ref': 'not an agreed site' });
  if ((d.files ?? []).length) throw new ContractError(422, 'validation_failed', 'File attachments are not available in this provider build yet (see capabilities)', { '$.data.files': 'must be empty for now' });
  const seen = new Set<string>();
  for (const [i, l] of (d.lines as any[]).entries()) {
    if (seen.has(l.line_ref)) throw new ContractError(422, 'validation_failed', 'line_ref values must be unique', { [`$.data.lines[${i}].line_ref`]: 'duplicate' });
    seen.add(l.line_ref);
  }

  const actor = await gatewayUserId(q);
  const number = await nextNumber(q, 'request', at);
  const r = d.requester;
  const evidence = `Hospital CMMS message ${env.message_id} via connection ${conn.connection_ref}; hospital reference ${d.hospital_reference}; requester ${r.name}${r.designation ? `, ${r.designation}` : ''} (capacity ${r.capacity}, stated by the hospital)`;
  const [req] = await q.query<{ id: string }>(
    `insert into service_requests (number, client_org_id, site_id, requested_by_user_id, requester_name, encoded_by_user_id, channel, channel_evidence, description, preferred_schedule, idempotency_key)
     values ($1,$2,$3,null,$4,$5,'hospital_integration',$6,$7,$8,$9) returning id`,
    [number, conn.client_org_id, site.site_id, r.name, actor, evidence.slice(0, 1000), d.description, d.preferred_schedule ?? '', `int:${conn.id}:${env.correlation_id}`],
  );
  await q.query(`insert into integration_refs (connection_id, kind, external_ref, local_id, data) values ($1,'case',$2,$3,$4)`, [
    conn.id,
    env.correlation_id,
    req!.id,
    JSON.stringify({ hospital_reference: d.hospital_reference, contact: d.contact, requester: r, message_id: env.message_id }),
  ]);
  const c = d.contact;
  await q.query(`insert into request_messages (request_id, client_org_id, author_user_id, visibility, body) values ($1,$2,$3,'internal',$4)`, [
    req!.id,
    conn.client_org_id,
    actor,
    `Received from the hospital CMMS (connection ${conn.connection_ref}). Hospital reference ${d.hospital_reference}. Contact: ${c.name}${c.designation ? `, ${c.designation}` : ''}${c.phone ? `, ${c.phone}` : ''}${c.email ? `, ${c.email}` : ''}. Units are hospital snapshots until a coordinator links them.`,
  ]);

  const outLines: { line_ref: string; provider_line_ref: string; equipment_match: 'linked' | 'pending_review' }[] = [];
  for (const l of d.lines as any[]) {
    // Units link only through a verified unit_ref mapping; serial/model matches are never auto-linked.
    const [m] = await q.query<{ local_id: string }>(
      `select ir.local_id from integration_refs ir join client_equipment e on e.id = ir.local_id
        where ir.connection_id = $1 and ir.kind = 'unit' and ir.external_ref = $2 and e.client_org_id = $3 and e.status <> 'inactive'`,
      [conn.id, l.unit.unit_ref, conn.client_org_id],
    );
    const u = l.unit;
    const snapshot = {
      manufacturer: u.manufacturer ?? '',
      model: u.model ?? '',
      serial_no: u.serial ?? '',
      description: [u.name, u.asset_no ? `asset ${u.asset_no}` : '', u.department_name ? `dept. ${u.department_name}` : ''].filter(Boolean).join(', ').slice(0, 500),
    };
    const [line] = await q.query<{ id: string }>(
      `insert into request_lines (request_id, client_org_id, equipment_id, unknown_equipment, service_type, problem, service_location) values ($1,$2,$3,$4,$5,$6,'on_site') returning id`,
      [req!.id, conn.client_org_id, m?.local_id ?? null, m ? null : JSON.stringify(snapshot), SERVICE_MAP[l.service], l.fault_or_scope ?? ''],
    );
    const providerLineRef = opaqueRef('pl');
    await q.query(`insert into integration_refs (connection_id, kind, external_ref, local_id, data) values ($1,'line',$2,$3,$4), ($1,'provider_line',$5,$3,'{}')`, [
      conn.id,
      `${env.correlation_id}/${l.line_ref}`,
      line!.id,
      JSON.stringify({ line_ref: l.line_ref, unit: u, service: l.service }),
      providerLineRef,
    ]);
    outLines.push({ line_ref: l.line_ref, provider_line_ref: providerLineRef, equipment_match: m ? 'linked' : 'pending_review' });
  }

  await emitEvent(q, conn, providerSystemId, 'service_request.received', env.correlation_id, 1, { provider_reference: number, lines: outLines }, at);
  await notify(q, await providerUsersWith(q, 'requests.manage', conn.client_org_id), `New service request ${number} (hospital CMMS)`, `/requests/${req!.id}`, 'request', req!.id, conn.client_org_id);
  await audit(q, actor, 'request.submitted', 'request', req!.id, conn.client_org_id, { number, channel: 'hospital_integration', connection: conn.connection_ref, message_id: env.message_id, lines: outLines.length });
  return { result: 'business_applied', references: { provider_request: number } };
}
