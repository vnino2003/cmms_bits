-- Diagnosis / assessment first (docs/23). Additive only.

-- A free assessment is authorized by the client's recorded consent (no zero-value quotation).
alter table request_lines drop constraint if exists request_lines_authorization_basis_check;
alter table request_lines add constraint request_lines_authorization_basis_check check (authorization_basis in ('quotation', 'contract', 'assessment_consent'));

-- Assessment terms agreed at intake: the arrangement and the authorized diagnostic scope.
alter table request_lines add column assessment_terms jsonb;
-- A repair line proposed from a reviewed assessment keeps its link to that assessment job.
alter table request_lines add column origin_job_id uuid references service_jobs(id);
create index request_lines_origin_job on request_lines (origin_job_id) where origin_job_id is not null;

-- The client's permission to assess, as given (who, how, when, evidence, scope). One per line.
create table assessment_consents (
  id uuid primary key default gen_random_uuid(),
  request_line_id uuid not null unique references request_lines(id),
  job_id uuid references service_jobs(id),
  client_org_id uuid not null references client_orgs(id),
  arrangement text not null check (arrangement in ('free', 'diagnostic_fee', 'service_agreement')),
  contract_id uuid references contracts(id),
  given_by_name text not null,
  authority_id uuid references client_authorities(id),
  channel text not null,
  consent_date date not null,
  evidence_file_id uuid references files(id),
  scope_conditions text not null,
  disassembly_allowed boolean not null default false,
  note text not null default '',
  recorded_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

-- The assessment's structured result: conclusion, recommended work, parts needed, limitations.
alter table work_results add column assessment jsonb;
