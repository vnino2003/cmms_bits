-- docs/16-ROLES-CLIENTS-EQUIPMENT.md. Additive only: no existing table, row or history is changed.

-- 1. Technician work in progress, saved on the server while the job is being done.
--    A draft is NOT a result:
--    - it is never reviewed, reported or shown to anyone but its author and job staff;
--    - it is removed when the result is submitted.
--    The submitted result (work_results) remains the append-only record.
create table work_result_drafts (
  job_id uuid not null references service_jobs(id),
  user_id uuid not null references users(id),
  payload jsonb not null,
  saved_at timestamptz not null default now(),
  primary key (job_id, user_id)
);

-- 2. Role model change, recorded once for the upgraded database.
--    No user_roles row is changed:
--    - people holding the legacy `commercial` or `signatory` role keep exactly their access until an
--      administrator moves them deliberately;
--    - signing authority remains the active signatory scopes.
insert into audit_logs (actor_user_id, action, record_kind, record_id, data)
values (
  null,
  'roles.model_simplified',
  'system',
  'migration-009',
  jsonb_build_object(
    'coordinator_gains', jsonb_build_array('quotations.manage', 'contracts.manage'),
    'provider_admin_loses', jsonb_build_array('clients.manage'),
    'signing_from', 'active signatory scope (documents.issue + jobs.read_all)',
    'legacy_roles_not_grantable', jsonb_build_array('commercial', 'signatory'),
    'legacy_holders', (select coalesce(jsonb_agg(jsonb_build_object('user_id', r.user_id, 'role', r.role)), '[]'::jsonb) from user_roles r where r.role in ('commercial', 'signatory'))
  )
);
