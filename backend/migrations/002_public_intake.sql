-- Public service inquiries and client-access applications (PROJECT_BRIEF §0 items 2-3, §7B).
-- Both are UNVERIFIED intake: they never grant access to client records. A provider coordinator
-- converts an inquiry into a service request for a verified client; a provider officer verifies
-- an application before any account or authority exists.

create table inquiries (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,             -- random, non-enumerable (e.g. INQ-7KQ2M9XD)
  status text not null default 'new' check (status in ('new', 'in_review', 'clarification', 'converted', 'closed')),
  status_reason text,
  organization_name text not null,
  site_name text not null default '',
  address text not null default '',
  contact_name text not null,
  contact_position text not null default '',
  contact_email text not null,
  contact_phone text not null default '',
  preferred_location text not null default 'either' check (preferred_location in ('on_site', 'provider_workshop', 'either')),
  preferred_schedule text not null default '',
  message text not null default '',
  idempotency_key text not null unique,
  submit_ip text,
  client_org_id uuid references client_orgs(id),   -- set only when converted for a verified client
  request_id uuid unique references service_requests(id),
  application_id uuid,
  handled_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index inquiries_status on inquiries (status, created_at desc);

create table inquiry_lines (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references inquiries(id),
  position integer not null,
  service_type text not null,
  equipment_description text not null,
  manufacturer text not null default '',
  model text not null default '',
  serial_no text not null default '',
  qty integer not null check (qty between 1 and 200),
  problem text not null default '',
  unique (inquiry_id, position)
);

create table inquiry_notes (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references inquiries(id),
  author_user_id uuid not null references users(id),
  body text not null,
  created_at timestamptz not null default now()
);

create table account_applications (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  status text not null default 'submitted' check (status in ('submitted', 'clarification', 'approved', 'rejected')),
  organization_name text not null,
  site_name text not null default '',
  address text not null default '',
  applicant_name text not null,
  applicant_position text not null,
  email text not null,
  phone text not null default '',
  designation_basis text not null,           -- memo / office order / letter as typed by the applicant (unverified)
  requested_kinds text[] not null,
  message text not null default '',
  inquiry_reference text not null default '',
  idempotency_key text not null unique,
  submit_ip text,
  client_org_id uuid references client_orgs(id),
  user_id uuid references users(id),
  decision_note text,
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index account_applications_status on account_applications (status, created_at desc);
alter table inquiries add foreign key (application_id) references account_applications(id);

-- A request converted from a web inquiry keeps that link (origin = channel 'web_inquiry').
alter table service_requests add column inquiry_id uuid unique references inquiries(id);

-- What the public submitted is evidence: it is never rewritten (status/links may move).
create function bsp_inquiry_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Inquiries are closed, not deleted'; end if;
  if (new.reference, new.organization_name, new.site_name, new.address, new.contact_name, new.contact_position, new.contact_email,
      new.contact_phone, new.preferred_location, new.preferred_schedule, new.message, new.created_at)
     is distinct from (old.reference, old.organization_name, old.site_name, old.address, old.contact_name, old.contact_position, old.contact_email,
      old.contact_phone, old.preferred_location, old.preferred_schedule, old.message, old.created_at) then
    raise exception 'BSP:immutable' using detail = 'The submitted inquiry cannot be edited';
  end if;
  if old.status = 'converted' and new.status <> 'converted' then
    raise exception 'BSP:immutable' using detail = 'A converted inquiry stays converted';
  end if;
  return new;
end $$;
create trigger inquiries_guard before update or delete on inquiries for each row execute function bsp_inquiry_guard();
create trigger inquiry_lines_ro before update or delete on inquiry_lines for each row execute function bsp_reject_change();
create trigger inquiry_notes_ro before update or delete on inquiry_notes for each row execute function bsp_reject_change();

create function bsp_application_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Applications are decided, not deleted'; end if;
  if (new.reference, new.organization_name, new.applicant_name, new.applicant_position, new.email, new.phone, new.designation_basis,
      new.requested_kinds, new.message, new.created_at)
     is distinct from (old.reference, old.organization_name, old.applicant_name, old.applicant_position, old.email, old.phone, old.designation_basis,
      old.requested_kinds, old.message, old.created_at) then
    raise exception 'BSP:immutable' using detail = 'The submitted application cannot be edited';
  end if;
  if old.status in ('approved', 'rejected') then
    raise exception 'BSP:immutable' using detail = 'A decided application cannot change';
  end if;
  return new;
end $$;
create trigger account_applications_guard before update or delete on account_applications for each row execute function bsp_application_guard();
