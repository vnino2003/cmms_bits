-- docs/34: one communication center for client e-mail (no client portal or account needed).
--  * Conversations stay on the business record (request, job, quotation, inquiry, training registration).
--  * Client replies arrive from the connected company Gmail mailbox (or the demo simulator) and are matched by
--    e-mail identifiers (Message-ID / In-Reply-To / References) and the Gmail thread id, never by subject text.
--    A reply that cannot be matched safely waits in the Unassigned inbox.
--  * A reply never approves a quotation, accepts results or closes a job: it is a message, nothing else.

/* ------------------------------------------------------------------ correspondence: identifiers, triage, read state */

alter table correspondence drop constraint if exists correspondence_check;
alter table correspondence
  -- staff = composed here; recorded = typed in by staff; gmail = synchronised reply; gmail_direct = sent from the
  -- Gmail account itself (outside the CMMS) in a known conversation; demo = demo-mode simulated reply.
  add column source text not null default 'staff' check (source in ('staff', 'recorded', 'gmail', 'gmail_direct', 'demo')),
  add column triage text not null default 'linked' check (triage in ('linked', 'unassigned', 'dismissed')),
  add column rfc_message_id text,
  add column in_reply_to text,
  add column references_ids text[] not null default '{}',
  add column gmail_message_id text,
  add column gmail_thread_id text,
  add column reply_to_id uuid references correspondence(id),
  add column read_at timestamptz,
  add column read_by uuid references users(id),
  -- Why a message was (not) linked, in words for staff (e.g. "matched by In-Reply-To").
  add column match_note text not null default '',
  add column triaged_by uuid references users(id),
  add column triaged_at timestamptz,
  add column triage_reason text not null default '';
update correspondence set source = 'recorded' where direction = 'incoming';
-- A synchronised reply has no staff author (who received it is the mailbox, not a person).
alter table correspondence alter column author_user_id drop not null;
alter table correspondence add constraint correspondence_parent_check check (
  inquiry_id is not null or request_id is not null or job_id is not null or training_booking_id is not null
  or (direction = 'incoming' and triage in ('unassigned', 'dismissed'))
);
create unique index correspondence_gmail_message on correspondence (gmail_message_id) where gmail_message_id is not null;
create unique index correspondence_incoming_rfc on correspondence (rfc_message_id) where rfc_message_id is not null and direction = 'incoming';
create index correspondence_rfc on correspondence (rfc_message_id);
create index correspondence_thread on correspondence (gmail_thread_id);
create index correspondence_folder on correspondence (direction, status, triage, created_at desc);
create index correspondence_job on correspondence (job_id, created_at);

/* ------------------------------------------------------------------ outbox: stable identifiers and every attempt */

alter table email_outbox
  add column message_id_header text,
  add column in_reply_to text,
  add column references_header text,
  add column gmail_thread_id text;
create unique index email_outbox_message_id on email_outbox (message_id_header) where message_id_header is not null;

-- Each send attempt is kept (the outbox row only holds the latest state).
create table email_attempts (
  id uuid primary key default gen_random_uuid(),
  outbox_id uuid not null references email_outbox(id),
  attempt integer not null,
  at timestamptz not null,
  ok boolean not null,
  transport text,
  error text,
  provider_message_id text
);
create index email_attempts_outbox on email_attempts (outbox_id, attempt);

/* ------------------------------------------------------------------ attachments received with client replies */

-- Kept apart from record files: they are what the client sent, unverified, and are never e-mailed back automatically.
create table email_inbound_attachments (
  id uuid primary key default gen_random_uuid(),
  correspondence_id uuid not null references correspondence(id),
  name text not null,
  mime text not null,
  size_bytes integer not null,
  sha256 text not null,
  storage_name text not null unique,
  created_at timestamptz not null default now()
);
create index email_inbound_attachments_msg on email_inbound_attachments (correspondence_id);

/* ------------------------------------------------------------------ reusable e-mail templates */

create table email_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  topic text not null default 'general',
  subject text not null,
  body text not null,
  is_active boolean not null default true,
  created_by uuid references users(id),
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into email_templates (name, topic, subject, body) values
('Quotation for review', 'quotation', 'Quotation {{quotation_number}} for {{request_number}}',
'Dear {{contact_name}},

Please find attached our quotation {{quotation_number}} for service request {{request_number}}.

To proceed, kindly send your purchase order or the signed quotation by reply. Let us know if you have any questions about the scope or the price.

Thank you,
{{sender_name}}
{{company_name}}'),
('Scheduling the service visit', 'scheduling', 'Schedule for {{request_number}}',
'Dear {{contact_name}},

We would like to schedule the service for request {{request_number}}{{job_number_suffix}}.

Proposed date and time: [date and time]
Our technician will need: access to the unit, a power outlet, and someone from your team to hand over the unit.

Please reply to confirm or to suggest another time.

Thank you,
{{sender_name}}
{{company_name}}'),
('Report delivery', 'results', 'Service reports for {{request_number}}',
'Dear {{contact_name}},

Please find attached the issued documents for service request {{request_number}}:
{{documents}}

Please keep them with the equipment records. If anything needs correcting, reply to this e-mail and we will issue an amended revision.

Thank you,
{{sender_name}}
{{company_name}}'),
('Follow-up', 'follow_up', 'Following up on {{request_number}}',
'Dear {{contact_name}},

We are following up on service request {{request_number}}. [Write what you are waiting for or what has changed.]

Thank you,
{{sender_name}}
{{company_name}}');
