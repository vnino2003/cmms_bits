# 14 — Company inventory and lab board

Status: implemented.
- Migration: `backend/migrations/008_inventory.sql` (additive only).
- API: `backend/src/modules/inventory.ts`.
- UI: `/lab`, `/inventory`, `/inventory/:id`.
- Tests: `backend/test/inventory-and-lab.test.ts`.
- Not part of integration-v1 (the contract and its checksum are unchanged).

## Lab board (`GET /api/v1/lab`)

Lists client units now in provider custody. For each job, the latest custody event decides: a unit is
"in the lab" when that event is `received_from_client`. Units returned in the last 30 days are listed
as "Returned". The board stores nothing of its own.

| Stage | Derived from |
|---|---|
| Received | job `ready_to_schedule` / `scheduled` |
| Diagnosis / waiting approval | `on_hold` + `waiting_client_authorization` (variation quotation with the client) |
| Waiting for parts | `on_hold` + `waiting_parts` |
| On hold | `on_hold`, any other reason |
| In work | `in_progress`, `returned_for_correction` |
| In review | `awaiting_review` |
| Ready for return | `reviewed`, `closed`, `closed_with_exception`, `cancelled`, still in custody |
| Returned | last custody event is a return/dispatch (last 30 days) |

Each card shows:
- days in the lab, counted from the first receipt;
- client, site and unit;
- job number, service and status;
- who owns the next step (the assigned technician by name while in work).

Access: `custody.manage` or `jobs.assign` (custody officer, coordinator, operations), within the client
scope.

## Company inventory (`/api/v1/inventory`)

Register of equipment the company owns. Fields:
- asset tag (unique), name, category (tool, spare unit, loaner unit, lab fixture, IT, vehicle, other);
- make, model, serial;
- owner (always `company`, enforced by a check constraint);
- location and custodian;
- status (in service, in use on a job with the job, out for calibration, under repair, out of service, retired);
- notes.

**History and audit**

| Action | What is recorded |
|---|---|
| Status change (`POST /:id/status`) | A reason, plus one row in the append-only `inventory_status_events` (who, when, why, job, location, custodian). Rows cannot be updated or deleted (trigger). |
| Detail edit (`PATCH /:id`) | The old and new values, in the audit log |
| Registration (`POST /`) | The audit log, and the first history row |

**No deletes.** A trigger refuses deleting an item. **Retired is final**: a retired item cannot be
changed again.

**Who can do what**

| Access | Who |
|---|---|
| Edit | `instruments.manage` or `custody.manage` |
| Read | Those, plus `reports.read` and `quality.manage` |
| Pickers (`GET /inventory/options`: active staff and open jobs) | Editors only |

### Reference instruments: linked, not duplicated

Reference/test instruments keep their own register and certificate logic (`reference_instruments` and
`instrument_certificates`). The inventory list shows them as a read-only category, "Reference
instrument", read straight from that register with their status and calibration due date. Opening one
goes to the Reference instruments page.

We chose this over copying instruments into `inventory_items` (or adding a foreign key) because:
- certificates, validity on the service date and invalidation stay in one place;
- nothing has to be kept in sync;
- there is no second status that could disagree with the instrument's own status.
