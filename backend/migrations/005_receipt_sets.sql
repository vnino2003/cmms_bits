-- Separate receipt sets (agreed design: integration-v1 1.0-rc3 CR-003 / C5, provider plan §3.7–§3.10,
-- R1–R10 and portal PC1–PC15). One engine for portal and integration clients. Additive only.
--
-- A job may now have several receipt sets at once:
--   documents    one per issued report/certificate (an amendment replaces only the set it supersedes)
--   unit_return  one per return to the client (membership: the return slip), workshop jobs only
--   legacy_combined  rows created before this migration that merged the unit return into the
--                document receipt (PC12). Kept exactly as they were; never split or rewritten.
-- Intake slips create no set and are never acknowledgeable (R4).

alter table receipts
  add column set_kind text not null default 'documents' check (set_kind in ('documents', 'unit_return', 'legacy_combined')),
  add column custody_event_id uuid references custody_events(id),
  add column replaced_by_id uuid references receipts(id),
  add column replaces_id uuid references receipts(id),
  add column status_reason text,
  -- Provider exception (closure without receipt). Kept when a late receipt arrives (R9 / L1 / L2).
  add column exception_by uuid references users(id),
  add column exception_at timestamptz,
  add column late boolean not null default false;

update receipts set set_kind = 'legacy_combined' where includes_equipment;
update receipts set exception_at = decided_at, exception_by = recorded_by where status = 'closed_without_receipt';

-- Statuses: superseded (replaced by an amendment's set) and withdrawn (a member document was withdrawn).
alter table receipts add constraint receipts_status_check
  check (status in ('pending', 'acknowledged', 'concern_raised', 'closed_without_receipt', 'superseded', 'withdrawn'));

create index receipts_job_idx on receipts (job_id, status);

-- Physical path: a signed scan is EVIDENCE that waits for an authorized review. Upload never
-- acknowledges anything by itself; the review accepts it (the set becomes acknowledged) or returns it
-- for correction. Every submission is kept.
create table receipt_evidence (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references receipts(id),
  client_org_id uuid not null,
  file_id uuid not null references files(id),
  authority_id uuid not null references client_authorities(id),
  signer_name text not null,
  signed_date date not null,
  note text not null default '',
  submitted_by uuid not null references users(id),
  submitted_at timestamptz not null default now(),
  status text not null default 'submitted' check (status in ('submitted', 'accepted', 'returned')),
  reviewed_by uuid references users(id),
  reviewed_at timestamptz,
  review_note text
);
create unique index receipt_evidence_one_open on receipt_evidence (receipt_id) where status = 'submitted';

-- Evidence rows: only the review fields may change, once.
create function bsp_receipt_evidence_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'BSP:immutable' using detail = 'Receipt evidence cannot be deleted'; end if;
  if old.status <> 'submitted' or new.file_id <> old.file_id or new.authority_id <> old.authority_id or new.signer_name <> old.signer_name
     or new.signed_date <> old.signed_date or new.submitted_by <> old.submitted_by or new.receipt_id <> old.receipt_id then
    raise exception 'BSP:immutable' using detail = 'Reviewed evidence cannot change; submit a new scan';
  end if;
  return new;
end $$;
create trigger receipt_evidence_guard before update or delete on receipt_evidence for each row execute function bsp_receipt_evidence_guard();
