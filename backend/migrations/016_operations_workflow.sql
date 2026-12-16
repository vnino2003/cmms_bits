-- docs/25: job preparation, scheduling from the job, reassignment requests and handovers, request-level messages,
-- equipment intake and return per unit, on-site → workshop arrangement changes. Additive only: no row is changed or removed.

-- A technician (or the office) asks for another technician. The request never changes the assignment by itself.
create table job_reassignment_requests (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null references client_orgs(id),
  origin text not null check (origin in ('technician', 'office')),
  requested_by uuid not null references users(id),
  -- The technician assigned when the request was made (null when the job had none).
  assignee_user_id uuid references users(id),
  reason_kind text not null check (reason_kind in ('unavailable', 'emergency', 'specialist', 'workload', 'other')),
  reason text not null,
  status text not null default 'open' check (status in ('open', 'approved', 'declined', 'withdrawn')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  decision_note text not null default '',
  handover_id uuid,
  created_at timestamptz not null default now()
);
-- One open request per job: a retry or a second click returns the same request.
create unique index job_reassignment_open on job_reassignment_requests (job_id) where status = 'open';
create index job_reassignment_job on job_reassignment_requests (job_id);

-- A change of technician on work that has started. The outgoing technician's draft stays theirs (work_result_drafts
-- is keyed by job and user); the incoming technician may read it and copy it into their own draft.
create table job_handovers (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null references client_orgs(id),
  from_user_id uuid references users(id),
  to_user_id uuid not null references users(id),
  job_status text not null,
  reason text not null,
  remaining_work text not null default '',
  outgoing_draft_saved_at timestamptz,
  result_versions int not null default 0,
  reassignment_request_id uuid references job_reassignment_requests(id),
  handed_over_by uuid not null references users(id),
  created_at timestamptz not null default now()
);
create index job_handovers_job on job_handovers (job_id);
create index job_handovers_from on job_handovers (from_user_id);

-- Optional arrival time agreed with the client (local time of the provider, Asia/Manila), e.g. '08:30'.
alter table visits add column if not exists planned_time text;

-- One physical hand-over of a unit covering several jobs: the per-job events share a movement id.
alter table custody_events add column if not exists movement_id uuid;
alter table custody_events add column if not exists evidence_file_id uuid references files(id);
create index if not exists custody_events_equipment on custody_events (equipment_id, at);

-- Messages: the service request is the main context; a message may also point at one job or quotation of it.
alter table correspondence add column if not exists quotation_id uuid references quotations(id);
alter table correspondence add column if not exists topic text not null default 'general'
  check (topic in ('general', 'clarification', 'scheduling', 'quotation', 'access', 'results', 'follow_up'));

-- On-site work that has to be pulled out to the workshop (or brought back on site), with the client's authorization.
create table job_arrangement_changes (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  client_org_id uuid not null references client_orgs(id),
  from_location text not null,
  to_location text not null,
  authority_id uuid references client_authorities(id),
  authorized_by_name text not null,
  channel text not null,
  decision_date date not null,
  reason text not null,
  evidence_file_id uuid references files(id),
  recorded_by uuid not null references users(id),
  created_at timestamptz not null default now()
);
create index job_arrangement_changes_job on job_arrangement_changes (job_id);
