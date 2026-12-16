-- docs/30: delivery of an issued report/certificate by a channel other than the company e-mail (printed copy handed
-- over, external e-mail, courier, other approved channel). One row per recorded dispatch/hand-over of ONE exact issued
-- document revision (documents.id is per revision, so an amendment always needs its own delivery). A record is
-- dispatch, never the client's confirmed receipt (receipt sets stay separate). Corrections void a record with a reason;
-- nothing is deleted. Additive.
create table if not exists document_deliveries (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id),
  client_org_id uuid not null references client_orgs(id),
  job_id uuid references service_jobs(id),
  channel text not null check (channel in ('hand_delivered', 'external_email', 'courier', 'other')),
  recipient_name text not null,
  recipient_contact_id uuid references users(id),
  recipient_detail text not null default '',
  delivered_at timestamptz not null,
  reference text not null default '',
  evidence_file_id uuid references files(id),
  note text not null default '',
  recorded_by uuid not null references users(id),
  recorded_at timestamptz not null default now(),
  status text not null default 'recorded' check (status in ('recorded', 'voided')),
  void_reason text,
  voided_by uuid references users(id),
  voided_at timestamptz
);
create index if not exists document_deliveries_document on document_deliveries (document_id, status);
create index if not exists document_deliveries_job on document_deliveries (job_id);
