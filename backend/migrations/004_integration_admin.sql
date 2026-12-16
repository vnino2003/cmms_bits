-- integration-v1 administration (provider "Hospital Connections" page). Additive only.
-- Nothing here stores a credential, an invitation or a message payload in clear text.

-- Last authenticated contact from the hospital (throttled), and credential rotation (contract §7
-- POST credentials/rotate: the previous credential stays valid until previous_valid_until).
alter table integration_connections
  add column last_seen_at timestamptz,
  add column previous_credential_hash text unique,
  add column previous_valid_until timestamptz,
  add column credential_rotated_at timestamptz;

-- A provider administrator may withdraw an unused invitation.
alter table integration_invitations
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references users(id),
  add column cancel_reason text;

-- Rejected calls of an authenticated connection, for the administrator to see and review.
-- Only identifiers and the contract error code/message: never the body, never a credential.
create table integration_failures (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references integration_connections(id),
  operation text not null,
  message_id text,
  event_type text,
  correlation_id text,
  http_status integer not null,
  code text not null,
  message text not null,
  occurred_at timestamptz not null,
  reviewed_at timestamptz,
  reviewed_by uuid references users(id),
  review_note text
);
create index integration_failures_conn on integration_failures (connection_id, occurred_at desc);
