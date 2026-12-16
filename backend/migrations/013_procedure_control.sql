-- docs/21: procedures are controlled technical content, kept by the Technical reviewer.
-- Additive only: existing procedures, jobs and results are kept exactly as they are.

-- A new revision is prepared as a draft and only takes effect when the Technical reviewer publishes it.
alter table procedures drop constraint if exists procedures_status_check;
alter table procedures add constraint procedures_status_check check (status in ('draft', 'active', 'retired'));
create unique index if not exists procedures_one_draft_per_code on procedures (code) where status = 'draft';
-- A procedure may be written for one equipment model (manufacturer instructions), a category, or any unit.
alter table procedures add column model_id uuid references models(id);
alter table procedures add column change_note text not null default '';
alter table procedures add column published_by uuid references users(id);
alter table procedures add column published_at timestamptz;

-- Requests to the Technical reviewer: a missing procedure, a revision, or a problem found on a job.
create table procedure_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('new', 'revision', 'job_issue')),
  status text not null default 'open' check (status in ('open', 'resolved', 'declined')),
  service_type text not null,
  equipment_category text not null default '',
  model_id uuid references models(id),
  procedure_id uuid references procedures(id),
  job_id uuid references service_jobs(id),
  request_line_id uuid references request_lines(id),
  reason text not null,
  requested_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  resolved_by uuid references users(id),
  resolved_at timestamptz,
  resolution_note text not null default '',
  result_procedure_id uuid references procedures(id)
);
create index procedure_requests_open on procedure_requests (status, created_at);
create index procedure_requests_job on procedure_requests (job_id);

-- Operational arrangements (contact, access, where to go) are the office's, separate from the procedure.
alter table service_jobs add column arrangements text not null default '';
-- Reference instruments the office plans; the result records what the technician actually used.
alter table service_jobs add column planned_instrument_ids uuid[] not null default '{}';

-- Supporting files are internal. Sending one to the client is a deliberate act: it is ticked in an outgoing
-- message (recipient, record, audit). A file's classification never means it was sent.
alter table correspondence add column file_ids uuid[] not null default '{}';

-- Original analyzer output is optional supporting evidence, unless the approved checklist itself requires it.
alter table procedures add column requires_original_output boolean not null default false;
