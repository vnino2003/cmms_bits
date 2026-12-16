-- docs/26: one company asset, managed locations, custodian vs holder, planned vs actual instrument use.
-- Additive and deliberate: existing identifiers, certificates, results, documents and history are kept as they are.

-- 1. Managed company locations (never client sites or departments).
create table if not exists company_locations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'other' check (kind in ('office', 'lab', 'workshop', 'storage', 'vehicle', 'other')),
  is_active boolean not null default true,
  merged_into_id uuid references company_locations(id),
  notes text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index if not exists company_locations_name on company_locations (lower(name)) where merged_into_id is null;

-- 2. The asset record links to the technical instrument record (one asset identity, two views).
alter table inventory_items drop constraint if exists inventory_items_category_check;
alter table inventory_items add constraint inventory_items_category_check check (category in ('tool', 'spare_unit', 'loaner_unit', 'lab_fixture', 'it_equipment', 'vehicle', 'other', 'reference_instrument'));
alter table inventory_items add column if not exists instrument_id uuid references reference_instruments(id);
create unique index if not exists inventory_items_instrument on inventory_items (instrument_id) where instrument_id is not null;
alter table inventory_items add column if not exists location_id uuid references company_locations(id);
-- The accountable custodian stays custodian_user_id; the temporary holder is separate (who physically has it now).
alter table inventory_items add column if not exists holder_user_id uuid references users(id);
alter table inventory_items add column if not exists holder_since timestamptz;
alter table inventory_items add column if not exists holder_job_id uuid references service_jobs(id);
alter table inventory_items add column if not exists holder_note text not null default '';
alter table inventory_status_events add column if not exists kind text not null default 'status';
alter table inventory_status_events add column if not exists location_id uuid references company_locations(id);
alter table inventory_status_events add column if not exists holder_user_id uuid references users(id);

-- 3. Existing free-text locations: one managed location per distinct text, matched only when identical apart from
-- letter case and surrounding spaces. Near-duplicates ("Calib lab" / "Calibration Lab") stay separate and are merged
-- deliberately by staff later; the original text stays on each item (inventory_items.location).
insert into company_locations (name, kind, notes)
select min(btrim(location)), 'other', 'Created from existing inventory text (migration 018)'
  from inventory_items where btrim(location) <> ''
 group by lower(btrim(location))
on conflict do nothing;
update inventory_items i set location_id = l.id
  from company_locations l
 where i.location_id is null and btrim(i.location) <> '' and lower(btrim(i.location)) = lower(l.name) and l.merged_into_id is null;

-- 4. Every reference instrument gets its asset record, unless its tag is already used by another asset:
-- those stay unlinked and are listed for an explicit decision (link to that asset or register separately).
insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, instrument_id, notes, created_by)
select r.tag, r.description, 'reference_instrument', r.manufacturer, r.model, r.serial_no, r.id, 'Asset record created for the existing reference instrument (migration 018)',
       coalesce((select a.actor_user_id from audit_logs a where a.action = 'instrument.created' and a.record_id = r.id::text order by a.at limit 1),
                (select u.id from users u where u.kind = 'provider' order by u.created_at limit 1))
  from reference_instruments r
 where not exists (select 1 from inventory_items i where i.instrument_id = r.id)
   and not exists (select 1 from inventory_items i where lower(i.asset_tag) = lower(r.tag))
   and exists (select 1 from users u where u.kind = 'provider');
insert into inventory_status_events (item_id, from_status, to_status, reason, actor_user_id, kind)
select i.id, null, 'in_service', 'Asset record linked to the reference instrument register (migration 018)', i.created_by, 'linked'
  from inventory_items i where i.instrument_id is not null and not exists (select 1 from inventory_status_events e where e.item_id = i.id);

-- 5. Planned vs actual instrument use. The plan stays on the job (planned_instrument_ids, a tentative plan); a confirmed
-- reservation holds the instrument for a date; the result records what was actually used and why it differs.
create table if not exists instrument_reservations (
  id uuid primary key default gen_random_uuid(),
  instrument_id uuid not null references reference_instruments(id),
  job_id uuid not null references service_jobs(id),
  reserved_for date not null,
  status text not null default 'confirmed' check (status in ('confirmed', 'released')),
  override_reason text,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  released_by uuid references users(id),
  released_at timestamptz,
  release_reason text
);
create unique index if not exists instrument_reservations_live on instrument_reservations (instrument_id, job_id) where status = 'confirmed';
create index if not exists instrument_reservations_date on instrument_reservations (instrument_id, reserved_for) where status = 'confirmed';

alter table work_results add column if not exists planned_instrument_ids uuid[];
alter table result_reference_uses add column if not exists was_planned boolean;
alter table result_reference_uses add column if not exists replacement_reason text;
