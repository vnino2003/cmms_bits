-- docs/19: the procedure (worklist) is decided by the office on the service request, not by the technician.
-- A procedure may name the equipment category it is written for ('' = any unit of its service type).
alter table procedures add column equipment_category text not null default '';
alter table request_lines add column procedure_id uuid references procedures(id);
