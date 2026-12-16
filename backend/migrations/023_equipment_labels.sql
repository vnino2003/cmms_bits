-- docs/31: QR identification of registered client equipment. Additive.
-- label_code identifies the PHYSICAL UNIT (not a job), issued once and never changed by ordinary equipment edits.
alter table client_equipment add column if not exists label_code text;
create unique index if not exists client_equipment_label_code_uq on client_equipment (label_code) where label_code is not null;

-- Every printed label (first print and controlled reprints, single or batch); a reprint states why.
create table if not exists equipment_label_prints (
  id uuid primary key default gen_random_uuid(),
  equipment_id uuid not null references client_equipment(id),
  client_org_id uuid not null references client_orgs(id),
  label_code text not null,
  batch_id uuid not null,
  layout text not null check (layout in ('single_50x30', 'sheet_a4_3x8')),
  reprint boolean not null default false,
  reason text not null default '',
  printed_by uuid not null references users(id),
  printed_at timestamptz not null default now()
);
create index if not exists equipment_label_prints_unit on equipment_label_prints (equipment_id, printed_at);

-- Identifiers that other parties already put on the unit (e.g. the hospital's own QR or asset sticker). Matched only
-- EXACTLY and only to resolve the unit; never opened as a link. Removal keeps the row (removed_at) for history.
create table if not exists equipment_external_ids (
  id uuid primary key default gen_random_uuid(),
  equipment_id uuid not null references client_equipment(id),
  client_org_id uuid not null references client_orgs(id),
  scheme text not null check (scheme in ('hospital_qr', 'hospital_asset_tag', 'manufacturer_udi', 'other')),
  value text not null,
  note text not null default '',
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  removed_by uuid references users(id),
  removed_at timestamptz
);
create unique index if not exists equipment_external_ids_uq on equipment_external_ids (client_org_id, value) where removed_at is null;
create index if not exists equipment_external_ids_unit on equipment_external_ids (equipment_id);
