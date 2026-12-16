-- docs/27: service completion workspace, failed deliveries, scheduling. Additive only: no row, history,
-- signed evidence or hash is changed. Completion stages are DERIVED from existing records (no new status column).

-- 1. A failed delivery attempt is not an arrival at the workshop. 'returning' = the delivery did not happen and the
--    unit is still with the collector on the way back; arrival is confirmed separately by receiving staff.
alter table unit_movements drop constraint if exists unit_movements_status_check;
alter table unit_movements add constraint unit_movements_status_check check (status in ('to_schedule', 'scheduled', 'collected', 'received', 'dispatched', 'returning', 'delivered', 'cancelled'));
drop index if exists unit_movements_one_open;
create unique index if not exists unit_movements_one_open on unit_movements (equipment_id) where status in ('to_schedule', 'scheduled', 'collected', 'dispatched', 'returning');

-- 2. How the signed completion copy reached the uploader (the technician on site, or the office as backup).
alter table completion_evidence add column if not exists received_via text not null default '';
alter table completion_evidence drop constraint if exists completion_evidence_received_via_check;
alter table completion_evidence add constraint completion_evidence_received_via_check check (received_via in ('', 'handed_to_technician', 'email', 'office', 'courier', 'other'));
