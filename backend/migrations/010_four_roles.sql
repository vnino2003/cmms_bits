-- docs/18-FOUR-ROLES-AND-FIELD-WORK.md. Additive: no row of history is deleted.

-- 1. Explicit staff authorizations. Technical review is no longer a role: it is a dated authorization
--    on a Service manager, recorded with its basis (the company's internal designation) by an
--    administrator who is not the holder. Signing keeps using signatory_scopes (one per document kind).
create table staff_authorizations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('technical_review')),
  basis text not null,
  granted_by uuid references users(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users(id),
  revoke_reason text
);
create unique index staff_authorizations_active_uq on staff_authorizations (user_id, kind) where revoked_at is null;
alter table signatory_scopes add column if not exists revoked_by uuid references users(id);
alter table signatory_scopes add column if not exists revoke_reason text;

-- 2. Four-role model, recorded once for the upgraded database. No user_roles row is changed here:
--    holders of a retired role keep exactly their former access until an administrator moves them,
--    seeing what they gain and lose (POST /admin/users/:id/move-role). Nothing is granted silently.
insert into audit_logs (actor_user_id, action, record_kind, record_id, data)
values (
  null,
  'roles.model_four_roles',
  'system',
  'migration-010',
  jsonb_build_object(
    'active_roles', jsonb_build_array('provider_admin', 'coordinator', 'service_manager', 'technician'),
    'retired_roles', jsonb_build_array('ops_manager', 'commercial', 'reviewer', 'signatory', 'quality', 'custody', 'billing'),
    'coordinator_gains', jsonb_build_array('catalog.manage', 'instruments.manage', 'billing.manage'),
    'coordinator_loses', jsonb_build_array('jobs.close'),
    'provider_admin_gains', jsonb_build_array('authorizations.manage'),
    'review_from', 'active technical_review authorization (jobs.review + jobs.read_all)',
    'signing_from', 'active signatory scope (documents.issue + jobs.read_all), unchanged',
    'competency_management', 'removed from the product; competencies rows kept read-only as history',
    'retired_role_holders', (select coalesce(jsonb_agg(jsonb_build_object('user_id', r.user_id, 'role', r.role)), '[]'::jsonb)
                             from user_roles r where r.role in ('ops_manager', 'commercial', 'reviewer', 'signatory', 'quality', 'custody', 'billing'))
  )
);

-- 3. The catalog review queue is removed. Entries waiting in it become ordinary catalog entries, and
--    units waiting on them become active. Each change is listed in the audit log first.
insert into audit_logs (actor_user_id, action, record_kind, record_id, data)
select null, 'catalog.review_queue_retired', 'system', 'migration-010',
       jsonb_build_object(
         'models', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'manufacturer_id', m.manufacturer_id)), '[]'::jsonb) from models m where m.status = 'pending'),
         'manufacturers', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)), '[]'::jsonb) from manufacturers x where x.status = 'pending'),
         'units_activated', (select coalesce(jsonb_agg(e.id), '[]'::jsonb) from client_equipment e where e.status = 'pending_review')
       );
update manufacturers set status = 'approved' where status = 'pending';
update models set status = 'approved' where status = 'pending';
update client_equipment set status = 'active', updated_at = now() where status = 'pending_review';

-- 4. Equipment categories as maintained records (they were free text on the model). Existing values are
--    kept on the models; this list is what the registration picker offers and what the catalog maintains.
create table equipment_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'active' check (status in ('active', 'merged')),
  merged_into uuid references equipment_categories(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index equipment_categories_name_uq on equipment_categories (lower(regexp_replace(trim(name), '\s+', ' ', 'g'))) where status <> 'merged';
insert into equipment_categories (name)
select min(trim(category)) from models where trim(category) <> '' and status <> 'merged'
group by lower(regexp_replace(trim(category), '\s+', ' ', 'g'));
