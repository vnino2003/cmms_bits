-- Internal-first direction (docs/09-INTERNAL-FIRST-DIRECTION.md, 7 Dec 2026). Additive and non-destructive:
-- nothing is deleted, no business evidence is rewritten, and historical attribution is kept.

/* ------------------------------------------------------------------ 1. client portal retirement */

-- Hospital people stay as named CONTACTS (rows of kind 'client'), so every earlier decision, receipt,
-- request and evidence row still names the right person. They can no longer sign in (enforced in code
-- on every request); their open browser sessions and unused invitation links are revoked here.
alter table users
  add column phone text not null default '',
  add column contact_notes text not null default '',
  add column portal_retired_at timestamptz;

update users set portal_retired_at = now() where kind = 'client' and portal_retired_at is null;
update sessions set revoked_at = now() where revoked_at is null and user_id in (select id from users where kind = 'client');
update invitations set used_at = now() where used_at is null and user_id in (select id from users where kind = 'client');

-- A contact does not need an e-mail address (phone or walk-in contacts). Staff accounts still do.
alter table users alter column email drop not null;
alter table users add constraint users_staff_email check (kind = 'client' or email is not null);

/* ------------------------------------------------------------------ 2. client decisions recorded on behalf */

-- The provider records the client's actual decision (it never pretends the client clicked):
-- the channel it came through, the date the client decided, and the named contact.
alter table quotation_revisions
  add column decision_channel text,
  add column decision_date date,
  add column decided_contact_name text;
alter table quotation_revisions drop constraint if exists quotation_revisions_decision_method_check;
alter table quotation_revisions add constraint quotation_revisions_decision_method_check
  check (decision_method in ('in_app', 'purchase_order', 'signed_quotation', 'written_approval', 'recorded_decline', 'recorded_revision_request'));

/* ------------------------------------------------------------------ 3. inquiries: kind, owner, next action */

alter table inquiries
  add column kind text not null default 'quotation' check (kind in ('quotation', 'general')),
  add column owner_user_id uuid references users(id),
  add column next_action text not null default '',
  add column next_action_due date;

/* ------------------------------------------------------------------ 4. company e-mail: secrets, outbox, correspondence */

-- Secrets are stored encrypted (AES-256-GCM, key outside the database). Only a short hint is ever returned.
create table secrets (
  key text primary key,
  ciphertext text not null,
  hint text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id)
);

-- Durable outgoing queue. "sent" means the mail service ACCEPTED the message; inbox delivery and reading
-- are never known or claimed.
create table email_outbox (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('acknowledgment', 'internal_alert', 'training', 'correspondence', 'test')),
  to_addresses text[] not null,
  cc_addresses text[] not null default '{}',
  reply_to text,
  subject text not null,
  body_text text not null,
  attachments jsonb not null default '[]',
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  transport text,
  attempts integer not null default 0,
  max_attempts integer not null default 6,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  provider_message_id text,
  record_kind text,
  record_id uuid,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
create index email_outbox_due on email_outbox (status, next_attempt_at);
create index email_outbox_record on email_outbox (record_kind, record_id);

-- Test transport: what would have been sent, kept locally. Never leaves the machine.
create table email_sink (
  id uuid primary key default gen_random_uuid(),
  outbox_id uuid not null references email_outbox(id),
  envelope jsonb not null,
  raw text not null,
  captured_at timestamptz not null default now()
);

-- Correspondence with a client or enquirer, stored against the business record. Internal notes stay
-- in inquiry_notes / request_messages (never e-mailed). Incoming replies are RECORDED by staff
-- (no mailbox synchronisation).
create table correspondence (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('outgoing', 'incoming')),
  status text not null check (status in ('draft', 'queued', 'sent', 'failed', 'cancelled', 'recorded')),
  inquiry_id uuid references inquiries(id),
  request_id uuid references service_requests(id),
  job_id uuid references service_jobs(id),
  training_booking_id uuid,
  client_org_id uuid references client_orgs(id),
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  from_address text not null default '',
  subject text not null,
  body text not null,
  document_ids uuid[] not null default '{}',
  outbox_id uuid references email_outbox(id),
  received_at timestamptz,
  author_user_id uuid not null references users(id),
  sent_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (inquiry_id is not null or request_id is not null or job_id is not null or training_booking_id is not null)
);
create index correspondence_inquiry on correspondence (inquiry_id, created_at);
create index correspondence_request on correspondence (request_id, created_at);

-- Sent or recorded correspondence is history: only a draft may change, and nothing is deleted.
create function bsp_correspondence_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Correspondence is kept, not deleted'; end if;
  if old.status <> 'draft' and (new.subject, new.body, new.to_addresses, new.cc_addresses, new.document_ids, new.direction)
     is distinct from (old.subject, old.body, old.to_addresses, old.cc_addresses, old.document_ids, old.direction) then
    raise exception 'BSP:immutable' using detail = 'Sent or recorded correspondence cannot be edited';
  end if;
  return new;
end $$;
create trigger correspondence_guard before update or delete on correspondence for each row execute function bsp_correspondence_guard();

/* ------------------------------------------------------------------ 5. signed client completion evidence */

-- A completion form is generated from stored records for one or more jobs of one request and site. Its
-- content (units, document numbers/revisions/hashes, return slips) is frozen in `content` and hashed.
create table completion_forms (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_org_id uuid not null references client_orgs(id),
  site_id uuid not null,
  request_id uuid not null references service_requests(id),
  template_revision text not null,
  content jsonb not null,
  content_hash text not null,
  file_id uuid references files(id),
  status text not null default 'open' check (status in ('open', 'accepted', 'void')),
  void_reason text,
  generated_by uuid not null references users(id),
  generated_at timestamptz not null default now(),
  accepted_at timestamptz,
  foreign key (site_id, client_org_id) references sites(id, client_org_id)
);
create table completion_form_jobs (
  form_id uuid not null references completion_forms(id),
  job_id uuid not null references service_jobs(id),
  primary key (form_id, job_id)
);
create index completion_form_jobs_job on completion_form_jobs (job_id);

create table completion_evidence (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references completion_forms(id),
  client_org_id uuid not null,
  file_id uuid not null references files(id),
  file_sha256 text not null,
  signer_contact_id uuid references users(id),
  signer_authority_id uuid references client_authorities(id),
  signer_name text not null,
  signer_capacity text not null,
  signed_date date not null,
  original_custody text not null default '',
  note text not null default '',
  uploaded_by uuid not null references users(id),
  uploaded_at timestamptz not null default now(),
  status text not null default 'submitted' check (status in ('submitted', 'accepted', 'returned')),
  reviewed_by uuid references users(id),
  reviewed_at timestamptz,
  review_note text
);
create unique index completion_evidence_one_open on completion_evidence (form_id) where status = 'submitted';

create function bsp_completion_form_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Completion forms are voided, not deleted'; end if;
  if (new.number, new.content, new.content_hash, new.request_id, new.generated_by, new.generated_at)
     is distinct from (old.number, old.content, old.content_hash, old.request_id, old.generated_by, old.generated_at) then
    raise exception 'BSP:immutable' using detail = 'A generated completion form cannot change; generate a new one';
  end if;
  if old.status <> 'open' and new.status <> old.status then
    raise exception 'BSP:immutable' using detail = 'An accepted or void completion form cannot change status';
  end if;
  return new;
end $$;
create trigger completion_forms_guard before update or delete on completion_forms for each row execute function bsp_completion_form_guard();
create trigger completion_form_jobs_ro before update or delete on completion_form_jobs for each row execute function bsp_reject_change();

create function bsp_completion_evidence_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Signed evidence cannot be deleted'; end if;
  if old.status <> 'submitted' or (new.file_id, new.file_sha256, new.signer_name, new.signer_capacity, new.signed_date, new.uploaded_by, new.form_id)
     is distinct from (old.file_id, old.file_sha256, old.signer_name, old.signer_capacity, old.signed_date, old.uploaded_by, old.form_id) then
    raise exception 'BSP:immutable' using detail = 'Reviewed evidence cannot change; upload a new scan';
  end if;
  return new;
end $$;
create trigger completion_evidence_guard before update or delete on completion_evidence for each row execute function bsp_completion_evidence_guard();

-- Closure with an authorized exception may carry supporting evidence (never shown as client-signed).
alter table service_jobs add column exception_evidence_file_id uuid references files(id);

/* ------------------------------------------------------------------ 6. training registration */

create table training_programs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  title text not null,
  description text not null default '',
  audience text not null default '',
  prerequisites text not null default '',
  is_active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table training_sessions (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references training_programs(id),
  starts_on date not null,
  ends_on date not null,
  schedule_text text not null default '',
  venue text not null default '',
  delivery_mode text not null default 'in_person' check (delivery_mode in ('in_person', 'online', 'hybrid')),
  capacity integer not null check (capacity between 1 and 1000),
  registration_deadline date not null,
  fee_text text not null default '',
  instructions text not null default '',
  status text not null default 'draft' check (status in ('draft', 'open', 'closed', 'cancelled', 'completed')),
  status_reason text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index training_sessions_program on training_sessions (program_id, starts_on);

-- A booking is one submission: an individual professional, or an organization sending several people.
-- Submission is NOT a confirmed seat, a confirmed payment, attendance or completion.
create table training_bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  session_id uuid not null references training_sessions(id),
  booking_type text not null check (booking_type in ('individual', 'organization')),
  organization_name text not null default '',
  client_org_id uuid references client_orgs(id),
  contact_name text not null,
  contact_email text not null,
  contact_phone text not null default '',
  notes text not null default '',
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'waitlisted', 'cancelled')),
  status_reason text,
  payment_status text not null default 'not_recorded' check (payment_status in ('not_recorded', 'awaiting', 'paid', 'waived', 'not_applicable')),
  payment_note text not null default '',
  idempotency_key text unique,
  submit_ip text,
  channel text not null default 'web' check (channel in ('web', 'phone', 'email', 'walk_in')),
  encoded_by uuid references users(id),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index training_bookings_session on training_bookings (session_id, status);
alter table correspondence add foreign key (training_booking_id) references training_bookings(id);

create table training_participants (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references training_bookings(id),
  session_id uuid not null references training_sessions(id),
  full_name text not null,
  email text not null,
  profession text not null default '',
  cancelled boolean not null default false,
  attendance text not null default 'not_recorded' check (attendance in ('not_recorded', 'attended', 'partial', 'absent')),
  completion text not null default 'not_recorded' check (completion in ('not_recorded', 'completed', 'not_completed')),
  completion_note text not null default '',
  recorded_by uuid references users(id),
  recorded_at timestamptz
);
-- Duplicate protection: one live seat per person (e-mail) per session.
create unique index training_participants_unique on training_participants (session_id, lower(email)) where not cancelled;

create table training_notes (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references training_bookings(id),
  author_user_id uuid not null references users(id),
  body text not null,
  created_at timestamptz not null default now()
);
create trigger training_notes_ro before update or delete on training_notes for each row execute function bsp_reject_change();
