-- docs/28: the signed Service Sheet. Additive only: no row, signed evidence, hash or issued file is changed.
-- A service sheet is a numbered, frozen, hashed record of the visit/work the client representative acknowledges.
-- It reuses completion_forms / completion_evidence (same upload and review rules) with kind = 'service_sheet'.
-- Every existing form keeps kind = 'completion' and its original meaning (never reinterpreted).
alter table completion_forms add column if not exists kind text not null default 'completion';
alter table completion_forms drop constraint if exists completion_forms_kind_check;
alter table completion_forms add constraint completion_forms_kind_check check (kind in ('completion', 'service_sheet'));
alter table completion_forms add column if not exists visit_id uuid references visits(id);
create index if not exists completion_forms_kind on completion_forms (kind, status);

-- When results are corrected after the client signed a service sheet, the Service manager records whether the
-- correction changes the work the client acknowledged. The signed sheet itself is never edited.
create table if not exists service_sheet_clarifications (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references completion_forms(id),
  job_id uuid not null references service_jobs(id),
  result_version integer not null,
  changes_acknowledged_work boolean not null,
  note text not null,
  decided_by uuid not null references users(id),
  decided_at timestamptz not null default now(),
  unique (form_id, job_id, result_version)
);
