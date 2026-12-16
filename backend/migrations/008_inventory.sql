-- Company inventory (docs/14-INVENTORY-AND-LAB.md). Additive only: no existing table or row is changed.
--
-- Provider-owned equipment that is NOT a reference/test instrument: tools, spare and loaner units,
-- lab fixtures, IT and other equipment. Reference instruments keep their own register and
-- certificate logic (reference_instruments); the inventory page lists them as a category read
-- from that table, so nothing is duplicated or kept in sync. Not part of integration-v1.

create table inventory_items (
  id uuid primary key default gen_random_uuid(),
  asset_tag text not null unique,
  name text not null,
  category text not null check (category in ('tool', 'spare_unit', 'loaner_unit', 'lab_fixture', 'it_equipment', 'vehicle', 'other')),
  manufacturer text not null default '',
  model text not null default '',
  serial_no text not null default '',
  owner text not null default 'company' check (owner = 'company'),
  location text not null default '',
  custodian_user_id uuid references users(id),
  status text not null default 'in_service' check (status in ('in_service', 'in_use_on_job', 'out_for_calibration', 'under_repair', 'out_of_service', 'retired')),
  status_job_id uuid references service_jobs(id), -- the job using it, when status = in_use_on_job
  notes text not null default '',
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index inventory_items_status on inventory_items (status);

-- Append-only status history: who, when, why. Every status change writes one row (also audited).
create table inventory_status_events (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references inventory_items(id),
  from_status text,
  to_status text not null,
  reason text not null,
  job_id uuid references service_jobs(id),
  location text,
  custodian_user_id uuid references users(id),
  actor_user_id uuid not null references users(id),
  at timestamptz not null default now()
);
create index inventory_status_events_item on inventory_status_events (item_id, at);
create trigger inventory_status_events_ro before update or delete on inventory_status_events for each row execute function bsp_reject_change();

-- No hard deletes: an item leaves the register by status 'retired' with a reason.
create function bsp_inventory_no_delete() returns trigger language plpgsql as $$
begin
  raise exception 'BSP:immutable' using detail = 'Inventory items are retired with a reason, never deleted';
end $$;
create trigger inventory_items_no_delete before delete on inventory_items for each row execute function bsp_inventory_no_delete();
