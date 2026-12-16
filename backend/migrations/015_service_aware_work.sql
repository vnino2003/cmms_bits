-- docs/24: service-aware work orders and reference-instrument suitability. Additive only: nothing existing is
-- rewritten. NULL means "not recorded" (instruments and certificates registered before this migration), which the
-- suitability check reports as "needs confirmation", never as suitable and never as unusable.

-- What an instrument measures: [{quantity, unit, range_min, range_max}] (shared/src/services.ts QUANTITIES).
alter table reference_instruments add column capabilities jsonb;
alter table reference_instruments add column capabilities_note text not null default '';
alter table reference_instruments add column capabilities_updated_by uuid references users(id);
alter table reference_instruments add column capabilities_updated_at timestamptz;

-- The quantities a certificate actually covers, read from the certificate (its scope text stays as written).
alter table instrument_certificates add column covered_quantities text[];

-- Measurement points a checklist template requires: [{key, label, quantity, unit, nominal, limit_text, required}].
-- Values are entered on the job (one place), not as checklist answers.
alter table procedures add column measurement_points jsonb not null default '[]';

-- A Technical reviewer's recorded exception: this instrument may be used for this quantity on this job although
-- the recorded capability/range/coverage says otherwise. Never for an invalid certificate or a withdrawn unit.
create table instrument_suitability_exceptions (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references service_jobs(id),
  instrument_id uuid not null references reference_instruments(id),
  quantity text not null,
  reason text not null,
  authorized_by uuid not null references users(id),
  authorized_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users(id),
  revoke_reason text
);
create unique index instrument_exceptions_live on instrument_suitability_exceptions (job_id, instrument_id, quantity) where revoked_at is null;

-- The reviewer's confirmation of instruments whose suitability the recorded data could not show.
alter table technical_reviews add column instrument_confirmation text;

-- Limitations of a repair, PM, inspection or measurement result (what could not be checked or corrected).
alter table work_results add column limitations text not null default '';
