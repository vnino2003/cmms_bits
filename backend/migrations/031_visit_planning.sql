-- docs/35: visit confirmation, authorized early start and visit history (planning of Service Requests and their jobs).
-- A visit stays 'planned' | 'done' | 'cancelled'. Confirmation is a separate, explicit, authorized record:
--   confirmed_at null  = tentative (a date was proposed; a Service Sheet may not be prepared, on-site work may not start);
--   confirmed_at set   = the provider confirmed it, with the basis: the provider's own schedule, or a client agreement
--                        recorded with the channel and the client contact's name. Never implied.
alter table visits add column if not exists confirmed_at timestamptz;
alter table visits add column if not exists confirmed_by uuid references users(id);
alter table visits add column if not exists confirmation_basis text;
alter table visits add column if not exists client_contact_name text;
alter table visits add column if not exists confirmation_note text not null default '';
alter table visits add column if not exists early_start_allowed_at timestamptz;
alter table visits add column if not exists early_start_allowed_by uuid references users(id);
alter table visits add column if not exists early_start_reason text;
alter table visits add column if not exists cancel_reason text;

do $$ begin
  alter table visits add constraint visits_confirmation_basis_check
    check (confirmation_basis is null or confirmation_basis in ('provider_schedule', 'client_phone', 'client_email', 'client_in_person', 'client_letter'));
exception when duplicate_object then null; end $$;

-- Visit history (each job keeps its own job_events too).
create table if not exists visit_events (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references visits(id),
  client_org_id uuid not null references client_orgs(id),
  actor_user_id uuid references users(id),
  kind text not null,
  note text,
  data jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists visit_events_visit_idx on visit_events (visit_id, at);

-- Existing planned visits were agreed before confirmation was recorded separately. They are marked confirmed on the
-- provider's schedule (not as a client confirmation), with a note saying so, so open work is not blocked by this change.
update visits
   set confirmed_at = created_at, confirmed_by = created_by, confirmation_basis = 'provider_schedule',
       confirmation_note = 'Recorded as confirmed when visit confirmation was introduced (migration 031); no separate confirmation was kept before.'
 where status = 'planned' and confirmed_at is null;
