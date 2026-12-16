-- Biomedical service-provider platform: initial schema.
-- One provider, many isolated client organizations. Every client-owned row carries client_org_id.

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table client_orgs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  kind text not null default 'hospital' check (kind in ('hospital', 'clinic', 'laboratory', 'other')),
  address text not null default '',
  contact_phone text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table sites (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  name text not null,
  address text not null default '',
  is_active boolean not null default true,
  unique (client_org_id, name),
  unique (id, client_org_id)
);

create table departments (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  name text not null,
  foreign key (site_id, client_org_id) references sites(id, client_org_id),
  unique (site_id, name),
  unique (id, client_org_id)
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null,
  position_title text not null default '',
  password_hash text,
  kind text not null check (kind in ('provider', 'client')),
  client_org_id uuid references client_orgs(id),
  is_active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  deactivated_at timestamptz,
  check ((kind = 'client') = (client_org_id is not null))
);
create unique index users_email_uq on users (lower(email));

-- Provider roles (several per person). Authority roles carry a recorded basis.
create table user_roles (
  user_id uuid not null references users(id),
  role text not null,
  basis text not null default '',
  granted_by uuid references users(id),
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);

-- Optional provider staff restriction to specific clients (no rows = all clients).
create table user_client_scope (
  user_id uuid not null references users(id),
  client_org_id uuid not null references client_orgs(id),
  primary key (user_id, client_org_id)
);

-- Client authority designations: who may request / approve / receive for an organization.
create table client_authorities (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('admin', 'requester', 'approver', 'receiver', 'viewer')),
  site_id uuid, -- null = all sites of the organization
  basis text not null,
  effective_from date not null,
  effective_to date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users(id),
  revoked_reason text,
  foreign key (site_id, client_org_id) references sites(id, client_org_id)
);
create index client_authorities_user on client_authorities (user_id);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create table invitations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- Files: private storage, served only through the API after an access check.
create table files (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid references client_orgs(id), -- null = provider-owned (e.g. reference certificates)
  owner_kind text not null,
  owner_id uuid not null,
  visibility text not null check (visibility in ('client', 'internal')),
  kind text not null,
  original_name text not null,
  mime text not null,
  size_bytes integer not null,
  sha256 text not null,
  storage_name text not null unique,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users(id),
  removed_reason text
);
create index files_owner on files (owner_kind, owner_id);

-- Catalog: approved and pending manufacturers/models, with merge.
create table manufacturers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'approved' check (status in ('approved', 'pending', 'merged')),
  merged_into uuid references manufacturers(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index manufacturers_name_uq on manufacturers (lower(name)) where status <> 'merged';

create table models (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references manufacturers(id),
  name text not null,
  category text not null default '',
  status text not null default 'approved' check (status in ('approved', 'pending', 'merged')),
  merged_into uuid references models(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index models_name_uq on models (manufacturer_id, lower(name)) where status <> 'merged';

create table client_equipment (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  department_id uuid,
  model_id uuid not null references models(id),
  serial_no text not null,
  asset_tag text not null default '',
  description text not null default '',
  status text not null default 'active' check (status in ('active', 'pending_review', 'inactive')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (site_id, client_org_id) references sites(id, client_org_id),
  foreign key (department_id, client_org_id) references departments(id, client_org_id),
  unique (id, client_org_id)
);
create unique index client_equipment_serial_uq on client_equipment (client_org_id, model_id, lower(serial_no));

-- Provider-owned reference/test instruments: NOT client equipment.
create table reference_instruments (
  id uuid primary key default gen_random_uuid(),
  tag text not null unique,
  description text not null,
  manufacturer text not null default '',
  model text not null default '',
  serial_no text not null default '',
  status text not null default 'in_service' check (status in ('in_service', 'out_for_calibration', 'withdrawn', 'retired')),
  status_reason text,
  created_at timestamptz not null default now()
);

create table instrument_certificates (
  id uuid primary key default gen_random_uuid(),
  instrument_id uuid not null references reference_instruments(id),
  cert_no text not null,
  issuer text not null,
  calibration_date date not null,
  valid_until_stated date,
  provider_due_date date,
  scope_text text not null default '',
  file_id uuid references files(id),
  status text not null default 'active' check (status in ('active', 'superseded', 'invalidated')),
  invalidated_reason text,
  invalidated_at timestamptz,
  invalidated_by uuid references users(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (instrument_id, cert_no)
);

-- Procedures/checklists: immutable revisions.
create table procedures (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  revision integer not null,
  title text not null,
  service_type text not null,
  body text not null default '',
  decision_rule text not null default '',
  checklist jsonb not null default '[]',
  status text not null default 'active' check (status in ('active', 'retired')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (code, revision)
);

create table competencies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  service_type text not null,
  equipment_category text not null default '', -- '' = all categories
  credential text not null default '',
  credential_no text not null default '',
  valid_until date,
  granted_by uuid references users(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table signatory_scopes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  doc_kind text not null,
  basis text not null,
  granted_by uuid references users(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table accreditation_scopes (
  id uuid primary key default gen_random_uuid(),
  body text not null,
  standard text not null,
  certificate_no text not null,
  service_type text not null,
  scope_text text not null,
  valid_from date not null,
  valid_until date not null,
  evidence_file_id uuid references files(id),
  statement text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table contracts (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  ref_no text not null,
  title text not null,
  service_types text[] not null,
  site_id uuid,
  start_date date not null,
  end_date date not null,
  notes text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (site_id, client_org_id) references sites(id, client_org_id),
  unique (client_org_id, ref_no)
);

create table counters (
  key text not null,
  year integer not null,
  value integer not null,
  primary key (key, year)
);

create table service_requests (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  requested_by_user_id uuid references users(id),
  requester_name text not null,
  encoded_by_user_id uuid not null references users(id),
  channel text not null,
  channel_evidence text not null default '',
  description text not null,
  preferred_schedule text not null default '',
  status text not null default 'submitted',
  status_reason text,
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (site_id, client_org_id) references sites(id, client_org_id),
  unique (id, client_org_id)
);

create table request_lines (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  client_org_id uuid not null,
  equipment_id uuid,
  unknown_equipment jsonb,
  service_type text not null,
  problem text not null default '',
  service_location text not null default 'on_site',
  status text not null default 'pending' check (status in ('pending', 'authorized', 'cancelled')),
  status_reason text,
  authorization_basis text check (authorization_basis in ('quotation', 'contract')),
  quotation_revision_id uuid,
  contract_id uuid references contracts(id),
  created_at timestamptz not null default now(),
  foreign key (request_id, client_org_id) references service_requests(id, client_org_id),
  foreign key (equipment_id, client_org_id) references client_equipment(id, client_org_id),
  -- Unknown equipment keeps its submitted description after the coordinator registers/links it.
  check (equipment_id is not null or unknown_equipment is not null)
);

create table request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references service_requests(id),
  client_org_id uuid not null,
  author_user_id uuid not null references users(id),
  visibility text not null check (visibility in ('client', 'internal')),
  body text not null,
  created_at timestamptz not null default now()
);

create table quotations (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null references client_orgs(id),
  request_id uuid not null,
  is_variation boolean not null default false,
  variation_job_id uuid,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (request_id, client_org_id) references service_requests(id, client_org_id)
);

create table quotation_revisions (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references quotations(id),
  client_org_id uuid not null,
  rev_no integer not null,
  status text not null default 'draft',
  valid_until date not null,
  terms text not null default '',
  scope_notes text not null default '',
  exclusions text not null default '',
  turnaround text not null default '',
  internal_notes text not null default '',
  vat_rate_bp integer not null,
  discount_cents bigint not null default 0,
  subtotal_cents bigint not null default 0,
  vat_cents bigint not null default 0,
  total_cents bigint not null default 0,
  prepared_by uuid references users(id),
  internal_approved_by uuid references users(id),
  internal_approved_at timestamptz,
  issued_by uuid references users(id),
  issued_at timestamptz,
  decided_by_user_id uuid references users(id),
  decided_authority_id uuid references client_authorities(id),
  decided_at timestamptz,
  decision_note text,
  decision_method text check (decision_method in ('in_app', 'purchase_order', 'signed_quotation')),
  po_number text,
  evidence_file_id uuid references files(id),
  recorded_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (quotation_id, rev_no)
);

create table quote_lines (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references quotation_revisions(id),
  request_line_id uuid references request_lines(id),
  description text not null,
  qty integer not null check (qty > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  line_total_cents bigint not null,
  position integer not null default 0
);

alter table request_lines add foreign key (quotation_revision_id) references quotation_revisions(id);

create table visits (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  location text not null default 'on_site',
  planned_date date not null,
  original_planned_date date not null,
  status text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  notes text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (site_id, client_org_id) references sites(id, client_org_id)
);

create table service_jobs (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null,
  site_id uuid not null,
  request_id uuid not null,
  request_line_id uuid not null unique references request_lines(id),
  equipment_id uuid not null,
  service_type text not null,
  service_location text not null,
  visit_id uuid references visits(id),
  assignee_user_id uuid references users(id),
  status text not null default 'ready_to_schedule',
  status_before_hold text,
  hold_reason text,
  hold_note text,
  authorization_basis text not null,
  quotation_revision_id uuid references quotation_revisions(id),
  contract_id uuid references contracts(id),
  procedure_id uuid references procedures(id),
  client_agreed_interval text, -- only printed on certificates when agreed with the client (17025 §7.8.7)
  received_at timestamptz,
  report_due_at timestamptz,
  standing_outcome text,
  needs_reassignment boolean not null default false,
  closed_at timestamptz,
  closed_by uuid references users(id),
  close_reason text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (request_id, client_org_id) references service_requests(id, client_org_id),
  foreign key (equipment_id, client_org_id) references client_equipment(id, client_org_id),
  unique (id, client_org_id)
);
create index service_jobs_client on service_jobs (client_org_id, status);
create index service_jobs_assignee on service_jobs (assignee_user_id, status);

create table job_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null,
  actor_user_id uuid references users(id),
  kind text not null,
  from_status text,
  to_status text,
  note text,
  client_visible boolean not null default false,
  data jsonb not null default '{}',
  at timestamptz not null default now()
);

create table work_results (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null,
  version integer not null,
  performer_user_id uuid not null references users(id),
  service_date date not null,
  backdate_reason text,
  procedure_id uuid references procedures(id),
  procedure_label text not null default '',
  findings text not null,
  work_performed text not null default '',
  parts jsonb not null default '[]',
  checklist_answers jsonb not null default '[]',
  readings jsonb not null default '[]',
  outcome text not null,
  decision_rule text not null default '',
  environment text not null default '',
  recommendation text not null default '',
  safety_concern text not null default '',
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'returned')),
  submitted_at timestamptz not null default now(),
  unique (job_id, version)
);

create table result_reference_uses (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references work_results(id),
  instrument_id uuid not null references reference_instruments(id),
  certificate_id uuid not null references instrument_certificates(id),
  instrument_tag text not null,
  instrument_label text not null,
  cert_no text not null,
  issuer text not null,
  calibration_date date not null,
  effective_due date not null,
  unique (result_id, instrument_id)
);

create table technical_reviews (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references work_results(id),
  job_id uuid not null references service_jobs(id),
  reviewer_user_id uuid not null references users(id),
  decision text not null check (decision in ('approve', 'return')),
  reason text not null default '',
  self_review_exception text,
  at timestamptz not null default now()
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  number text not null,
  revision integer not null default 0,
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  kind text not null,
  template_key text not null,
  template_revision text not null,
  status text not null default 'issued' check (status in ('issued', 'superseded', 'withdrawn')),
  job_id uuid references service_jobs(id),
  visit_id uuid references visits(id),
  quotation_revision_id uuid references quotation_revisions(id),
  result_id uuid references work_results(id),
  supersedes_id uuid references documents(id),
  amendment_reason text,
  file_id uuid not null references files(id),
  sha256 text not null,
  issued_by uuid not null references users(id),
  issued_at timestamptz not null default now(),
  status_reason text,
  status_changed_by uuid references users(id),
  status_changed_at timestamptz,
  unique (number, revision)
);
-- One live (issued) document per job result kind.
create unique index documents_live_job_kind on documents (job_id, kind) where status = 'issued' and job_id is not null;

create table custody_events (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null,
  equipment_id uuid not null,
  kind text not null,
  at timestamptz not null,
  accessories text not null default '',
  condition text not null default '',
  counterparty_name text not null,
  notes text not null default '',
  recorded_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

create table receipts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id), -- one receipt per issued set; amendments create a new one
  client_org_id uuid not null,
  status text not null default 'pending',
  document_ids uuid[] not null default '{}',
  includes_equipment boolean not null default false,
  requested_at timestamptz not null default now(),
  reminder_count integer not null default 0,
  last_reminded_at timestamptz,
  acknowledged_by_user_id uuid references users(id),
  authority_id uuid references client_authorities(id),
  method text check (method in ('in_app', 'paper')),
  statement_text text,
  statement_hash text,
  paper_file_id uuid references files(id),
  paper_signer_name text,
  paper_signed_date date,
  recorded_by uuid references users(id),
  concern_text text,
  exception_reason text,
  decided_at timestamptz
);

create table complaints (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null references client_orgs(id),
  job_id uuid references service_jobs(id),
  document_id uuid references documents(id),
  raised_by uuid not null references users(id),
  description text not null,
  status text not null default 'open',
  containment text not null default '',
  investigation text not null default '',
  resolution text not null default '',
  follow_up_job_id uuid references service_jobs(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references users(id)
);

create table billing_records (
  id uuid primary key default gen_random_uuid(),
  client_org_id uuid not null references client_orgs(id),
  quotation_revision_id uuid not null unique references quotation_revisions(id),
  status text not null default 'not_invoiced',
  invoice_no text,
  invoice_date date,
  invoiced_amount_cents bigint,
  payment_ref text,
  paid_date date,
  notes text not null default '',
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  title text not null,
  link text not null,
  record_kind text not null,
  record_id uuid not null,
  client_org_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user on notifications (user_id, created_at desc);

create table audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid,
  action text not null,
  record_kind text not null,
  record_id text,
  client_org_id uuid,
  data jsonb not null default '{}',
  ip text,
  at timestamptz not null default now()
);

-- Append-only history and evidence.
create function bsp_reject_change() returns trigger language plpgsql as $$
begin
  raise exception 'BSP:immutable' using detail = 'This record is part of the history and cannot be changed';
end $$;

create trigger audit_logs_ro before update or delete on audit_logs for each row execute function bsp_reject_change();
create trigger job_events_ro before update or delete on job_events for each row execute function bsp_reject_change();
create trigger request_messages_ro before update or delete on request_messages for each row execute function bsp_reject_change();
create trigger technical_reviews_ro before update or delete on technical_reviews for each row execute function bsp_reject_change();
create trigger result_refs_ro before update or delete on result_reference_uses for each row execute function bsp_reject_change();
create trigger custody_ro before update or delete on custody_events for each row execute function bsp_reject_change();

-- Work results: content is immutable; only the review status may move.
create function bsp_work_result_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Results cannot be deleted'; end if;
  if (new.findings, new.readings, new.checklist_answers, new.outcome, new.service_date, new.performer_user_id, new.parts, new.decision_rule)
     is distinct from (old.findings, old.readings, old.checklist_answers, old.outcome, old.service_date, old.performer_user_id, old.parts, old.decision_rule) then
    raise exception 'BSP:immutable' using detail = 'A submitted result cannot be edited; submit a corrected version';
  end if;
  return new;
end $$;
create trigger work_results_guard before update or delete on work_results for each row execute function bsp_work_result_guard();

-- Quotation lines are frozen once the revision leaves draft.
create function bsp_quote_line_guard() returns trigger language plpgsql as $$
declare s text;
begin
  select status into s from quotation_revisions where id = coalesce(new.revision_id, old.revision_id);
  if s <> 'draft' then raise exception 'BSP:immutable' using detail = 'An issued quotation revision cannot be changed'; end if;
  return coalesce(new, old);
end $$;
create trigger quote_lines_guard before insert or update or delete on quote_lines for each row execute function bsp_quote_line_guard();

-- Issued documents: bytes, number and links never change; only status may move to superseded/withdrawn.
create function bsp_document_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Issued documents cannot be deleted'; end if;
  if (new.number, new.revision, new.file_id, new.sha256, new.kind, new.job_id, new.result_id, new.issued_by, new.issued_at)
     is distinct from (old.number, old.revision, old.file_id, old.sha256, old.kind, old.job_id, old.result_id, old.issued_by, old.issued_at) then
    raise exception 'BSP:immutable' using detail = 'An issued document cannot be changed; issue an amendment';
  end if;
  if old.status <> 'issued' and new.status <> old.status then
    raise exception 'BSP:immutable' using detail = 'A superseded or withdrawn document cannot change status again';
  end if;
  return new;
end $$;
create trigger documents_guard before update or delete on documents for each row execute function bsp_document_guard();

create function bsp_file_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Files are removed by marking, not deleted'; end if;
  if (new.sha256, new.storage_name, new.size_bytes, new.client_org_id, new.owner_kind, new.owner_id) is distinct from
     (old.sha256, old.storage_name, old.size_bytes, old.client_org_id, old.owner_kind, old.owner_id) then
    raise exception 'BSP:immutable' using detail = 'File identity cannot change';
  end if;
  return new;
end $$;
create trigger files_guard before update or delete on files for each row execute function bsp_file_guard();
