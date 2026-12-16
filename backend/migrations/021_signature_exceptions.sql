-- docs/28 §2a: on a standalone on-site job the technician submits results only after uploading the client-signed
-- Service Sheet. When the client representative is unavailable or refuses to sign, an AUTHORIZED exception lets the
-- technician submit: requested with a reason (technician or office), decided by a Service manager who did not request
-- it. It never counts as signed evidence: closure still needs a signed sheet later or an exception closure. Additive.
create table if not exists signature_exceptions (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null references client_orgs(id),
  reason_kind text not null check (reason_kind in ('signer_unavailable', 'signer_refused', 'other')),
  reason text not null,
  contact_name text not null default '',
  requested_by uuid not null references users(id),
  requested_at timestamptz not null default now(),
  status text not null default 'requested' check (status in ('requested', 'approved', 'declined')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  decision_note text
);
create unique index if not exists signature_exceptions_one_open on signature_exceptions (job_id) where status in ('requested', 'approved');
create index if not exists signature_exceptions_job on signature_exceptions (job_id, requested_at);
