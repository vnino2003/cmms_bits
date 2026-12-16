-- docs/25 §7: pickup and return logistics for client units (additive; nothing existing is rewritten).
--
-- A unit movement is a logistics task, separate from the technical service job:
--   pickup:   to_schedule -> scheduled -> collected (in transit) -> received (at the workshop)
--   delivery: to_schedule -> scheduled -> dispatched -> delivered (to the client)
--   either may be cancelled before the physical step; a failed attempt goes back to to_schedule.
-- Physical custody at the workshop stays in custody_events (append-only): receiving a pickup writes the
-- received_from_client event on every linked job; dispatch and delivery write dispatched_to_client and
-- returned_to_client. Collection itself writes no custody event: an in-transit unit is not at the workshop.
create table if not exists unit_movements (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  direction text not null check (direction in ('pickup', 'delivery')),
  status text not null check (status in ('to_schedule', 'scheduled', 'collected', 'received', 'dispatched', 'delivered', 'cancelled')),
  equipment_id uuid not null references client_equipment(id),
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null references sites(id),
  request_id uuid references service_requests(id),
  -- plan
  collector_user_id uuid references users(id),
  planned_date date,
  planned_time text,
  location text not null default '',
  contact_name text not null default '',
  contact_phone text not null default '',
  instructions text not null default '',
  release_basis text,
  -- what happened at the client (pickup: collection; delivery: hand-over to the client)
  handover_at timestamptz,
  handover_by uuid references users(id),
  client_person text,
  serial_seen text,
  handover_condition text,
  handover_accessories text,
  handover_evidence_file_id uuid references files(id),
  handover_notes text,
  -- what happened at the workshop (pickup: receiving; delivery: dispatch)
  workshop_at timestamptz,
  workshop_by uuid references users(id),
  workshop_location text,
  workshop_condition text,
  workshop_accessories text,
  workshop_notes text,
  same_person_reason text,
  custody_movement_id uuid,
  -- discrepancy between what was collected and what arrived (or a failed attempt)
  discrepancy_kinds text[] not null default '{}',
  discrepancy_note text,
  discrepancy_owner_user_id uuid references users(id),
  discrepancy_status text not null default 'none' check (discrepancy_status in ('none', 'open', 'resolved')),
  discrepancy_resolution text,
  discrepancy_resolved_by uuid references users(id),
  discrepancy_resolved_at timestamptz,
  attempts int not null default 0,
  cancel_reason text,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One open movement per unit at a time: no two pickups (or a pickup and a delivery) for the same unit.
create unique index if not exists unit_movements_one_open on unit_movements (equipment_id) where status in ('to_schedule', 'scheduled', 'collected', 'dispatched');
create index if not exists unit_movements_collector on unit_movements (collector_user_id, status);

create table if not exists unit_movement_jobs (
  movement_id uuid not null references unit_movements(id),
  job_id uuid not null references service_jobs(id),
  primary key (movement_id, job_id)
);
create index if not exists unit_movement_jobs_job on unit_movement_jobs (job_id);

-- Status history: who did what, when, with the reason. Append-only like custody events.
create table if not exists unit_movement_events (
  id uuid primary key default gen_random_uuid(),
  movement_id uuid not null references unit_movements(id),
  kind text not null,
  from_status text,
  to_status text,
  actor_user_id uuid not null references users(id),
  at timestamptz not null default now(),
  note text not null default '',
  data jsonb not null default '{}'::jsonb
);
create index if not exists unit_movement_events_movement on unit_movement_events (movement_id, at);
create trigger unit_movement_events_ro before update or delete on unit_movement_events for each row execute function bsp_reject_change();
