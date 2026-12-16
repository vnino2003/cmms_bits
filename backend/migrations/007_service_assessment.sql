-- docs/11 decisions D1, D3, D4 (8 Dec 2026). Additive only: no existing row is changed or removed.

-- D3: an accreditation scope is held per parameter and range, exactly as on the accreditation body's
-- scope schedule. A measurement can carry the accreditation statement only through one of these items.
create table accreditation_scope_items (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references accreditation_scopes(id),
  position integer not null default 0,
  parameter text not null,
  range_text text not null,
  cmc_text text not null default '', -- calibration and measurement capability / expanded uncertainty, as stated on the scope
  method_text text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text
);
create index accreditation_scope_items_scope on accreditation_scope_items (scope_id);

-- D1: post-service verification stated on repair and PM results (null on results recorded before this).
alter table work_results add column verification jsonb;
