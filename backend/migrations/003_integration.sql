-- integration-v1 (contract 1.0-rc3, digest 80ddf896…c6a69): provider-hosted API for connected hospital CMMS.
-- Additive only. Connected requests enter the SAME service_requests/request_lines workflow
-- (channel 'hospital_integration'); these tables hold connections, delivery and id mapping only.

-- System actor for records created from a connected hospital's message. It cannot sign in
-- (no password, inactive); the human requester is the hospital's asserted actor.
insert into users (email, full_name, position_title, kind, password_hash, is_active, must_change_password)
values ('integration-gateway@system.invalid', 'Integration gateway (system)', 'System actor for connected hospital messages', 'provider', null, false, false)
on conflict do nothing;

-- Single-use pairing invitation, created by a provider administrator for one verified client org.
create table integration_invitations (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  sites jsonb not null, -- [{site_id, site_ref}] agreed at invitation time
  approval_basis text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

create table integration_connections (
  id uuid primary key default gen_random_uuid(),
  connection_ref text not null unique,
  client_org_id uuid not null references client_orgs(id),
  hospital_system_id text not null,
  contract_release text not null,
  status text not null default 'active' check (status in ('active', 'suspended', 'revoked')),
  credential_hash text unique,
  credential_hint text,
  credential_issued_at timestamptz,
  approval_basis text not null,
  verification_note text not null,
  activated_by uuid not null references users(id),
  activated_at timestamptz not null default now(),
  status_reason text,
  acked_seq bigint not null default 0
);
-- One live connection per hospital system and client organization.
create unique index integration_connections_live on integration_connections (client_org_id, hospital_system_id) where status <> 'revoked';

-- Pairing proposal sent by the hospital with the invitation. Never activates by itself.
create table integration_proposals (
  id uuid primary key default gen_random_uuid(),
  proposal_ref text not null unique,
  invitation_id uuid not null unique references integration_invitations(id),
  client_org_id uuid not null references client_orgs(id),
  hospital_system_id text not null,
  organization_name text not null,
  installation_label text not null,
  admin_contact jsonb not null,
  contract_release text not null,
  pickup_secret_sha256 text not null,
  state text not null default 'pending_verification' check (state in ('pending_verification', 'active', 'rejected', 'expired')),
  connection_id uuid references integration_connections(id),
  credential_delivered_at timestamptz,
  decided_by uuid references users(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);

-- Agreed sites of a connection (C7): the hospital addresses them only by site_ref.
create table integration_connection_sites (
  connection_id uuid not null references integration_connections(id),
  site_id uuid not null references sites(id),
  site_ref text not null,
  name text not null,
  primary key (connection_id, site_ref),
  unique (connection_id, site_id)
);

-- External id mapping per connection. kind: case (correlation_id -> request), line (line_ref -> request line),
-- provider_line (our opaque provider_line_ref -> request line), unit (verified unit_ref -> client equipment).
create table integration_refs (
  connection_id uuid not null references integration_connections(id),
  kind text not null check (kind in ('case', 'line', 'provider_line', 'unit')),
  external_ref text not null,
  local_id uuid not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (connection_id, kind, external_ref)
);
create index integration_refs_local on integration_refs (connection_id, kind, local_id);

-- Inbox: every applied command, with its stored result (dedupe by message_id and idempotency_key).
create table integration_inbox (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references integration_connections(id),
  message_id text not null,
  idempotency_key text not null,
  body_sha256 text not null,
  event_type text not null,
  correlation_id text not null,
  result jsonb not null,
  received_at timestamptz not null default now(),
  unique (connection_id, message_id),
  unique (connection_id, idempotency_key)
);

-- Outgoing events, written in the same transaction as the business change. Cursor = seq.
create table integration_events (
  seq bigint generated always as identity primary key,
  connection_id uuid not null references integration_connections(id),
  message_id text not null unique,
  event_type text not null,
  correlation_id text not null,
  envelope jsonb not null,
  created_at timestamptz not null default now()
);
create index integration_events_conn on integration_events (connection_id, seq);

create trigger integration_inbox_immutable before update or delete on integration_inbox for each row execute function bsp_reject_change();
create trigger integration_events_immutable before update or delete on integration_events for each row execute function bsp_reject_change();
