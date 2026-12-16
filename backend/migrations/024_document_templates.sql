-- docs/33: company-maintained content of generated documents (letterhead, extra statements, company form
-- reference, footer note), kept as append-only revisions. Additive.
-- A change is a NEW revision; earlier revisions are never edited or deleted, so the content behind every issued
-- document stays known (documents.template_revision names the content revision used). Issued PDFs are stored files
-- and are never re-rendered.
create table if not exists document_template_revisions (
  id uuid primary key default gen_random_uuid(),
  template_key text not null,
  revision integer not null check (revision >= 1),
  content jsonb not null,
  note text not null default '',
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  unique (template_key, revision)
);

create or replace function document_template_revisions_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'document template revisions are append-only: publish a new revision instead';
end $$;

drop trigger if exists document_template_revisions_no_change on document_template_revisions;
create trigger document_template_revisions_no_change before update or delete on document_template_revisions
  for each row execute function document_template_revisions_append_only();
