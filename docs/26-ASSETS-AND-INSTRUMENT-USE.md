# 26 — Company assets, locations, custodians and reference-instrument use

Extends docs/14 (inventory and lab) and docs/24 (instrument suitability). No new role and no integration-v1 change.

## 1. One asset identity

- **Company inventory** is where every provider-owned asset is registered, reference and test instruments included.
  Client units held for service are never registered there.
- Data model: two tables stay, linked one-to-one.
  - `inventory_items` holds the asset side: tag, location, custodian, holder, retirement.
  - `reference_instruments` holds the technical side: capabilities, certificates, operational status, use.
  - The link is `inventory_items.instrument_id`, which is unique.
  - Existing identifiers, certificates, results, files and audit history are untouched.
- Registering a "Reference / test instrument" in the inventory creates both records in one transaction. Optionally it
  also records capabilities and the current certificate (its file is uploaded on the instrument page).
- An instrument added on the Reference instruments page gets its asset record too.
- Duplicates:
  - The same make and serial in either register asks for confirmation and links to the existing record.
  - A tag already used by another asset is refused.
- **One operational status.**
  - The instrument's status (in service, out for calibration, withdrawn, retired) is authoritative.
  - The inventory shows it and refuses its own status change for a linked item.
  - The instrument's identity is edited only on the instrument record.
- Migration 018: an instrument whose tag was already used by another asset is listed as "not yet an asset". Someone
  then decides explicitly on the instrument page.

## 2. Managed company locations

- Company locations are the provider's own places (office, lab, workshop, storage, vehicle, other). Client sites are
  separate and are never mixed into this list.
- Locations can be added inline when choosing one. A name that already exists returns the existing location.
- Migration 018 created locations from the former free text.
  - Names were matched only when identical apart from case and spaces. Each kept its exact wording and a migration
    note.
  - Near-duplicates ("Store room" / "Storage") are **not** guessed. Someone merges them deliberately, with a reason, and
    every moved asset records the move.
  - A location still holding assets cannot be switched off.
- Every location change is an `inventory_status_events` row of kind `location`, with who, when and why.

## 3. Custodian, holder, user

| Who | Meaning |
| --- | --- |
| Custodian | The staff member accountable for the asset. An existing provider account, not a role. None means **Unassigned**. A deactivated custodian stays in the history and is flagged so someone assigns another. |
| Holder | Who physically has it right now. Recorded with check-out and check-in, optionally for a job. |
| User | Only the technician who records it on a submitted result. |

A holder or a reservation is never shown as use.

## 4. Planned versus actual instruments

- **Plan** (`service_jobs.planned_instrument_ids`).
  - The Service coordinator or Service manager plans the instrument in the job's Preparation panel.
  - The panel shows what the records say for the visit date: status, certificate valid that day, other reservations.
  - A withdrawn or retired instrument cannot be planned.
- **Reservation** (`instrument_reservations`): holds the instrument for the job on the visit date.
  - Refused when the instrument is not usable that day.
  - Refused when another visit already holds it that day, unless a reason is given. Jobs on the same visit share it.
  - Releasing or re-dating a reservation is recorded.
  - A reservation shows as stale when the visit moves.
  - The no-plan path stays open: without a plan, the technician chooses the instrument as before.
- **Actual use**: the technician confirms what was used.
  - Planned instruments that are usable on the date start ticked; the technician unticks what was not used.
  - An instrument other than the planned one needs a reason.
  - The result stores `was_planned` and `replacement_reason` for each instrument, plus a snapshot of the plan
    (`work_results.planned_instrument_ids`).
  - The result, the usage history and the report reference the actual instrument and the certificate valid on the
    service date.
  - The Technical reviewer's suitability check is unchanged.

## 5. Instrument page (`/instruments/:id`)

Instruments have a proper page with back links. It is reached from the inventory, the instruments list and a job's
plan, and it works on phones. It shows:

- identity;
- the operational status;
- the location, custodian and current holder;
- what the instrument measures;
- certificates (history kept; upload, coverage, invalidation);
- open jobs that plan or reserve it;
- **Used on**: service date, job, client equipment, performer, certificate and due date, result version and status,
  the review decision, and "used instead of the planned instrument" with its reason;
- the location, custodian and hand-out history.

Usage is limited to the viewer's client scope. A job is a link only when the viewer may open it.

## 6. Roles

| Role | What they do here |
| --- | --- |
| Service coordinator | Registers and maintains assets, instruments, certificates and locations; plans and reserves. |
| Service manager | Prepares jobs (plan and reserve); follows discrepancies. |
| Technician | Confirms actual use on the result. |
| Technical reviewer | Checks suitability. |
| Authorized signatory | Issues the document. |
| System admin | Manages staff accounts, including custodians. |

## 7. Showcase (`showcase:operations-demo`)

- Locations: Main Office, Calibration Lab, Workshop, Service van 1. The migrated free-text locations are kept.
- TL-OPS-01, a tool kit: custodian Service manager, now with tech1.
- LN-OPS-01, a loaner pump.
- IDA-INV-03, registered through the inventory with its certificate.
- OPS-DEMO-07: IDA-INV-03 planned, reserved and used as planned.
- OPS-DEMO-08: IDA-INV-03 planned but held for the other visit, so IDA-DEMO-02 was used, with the reason.
- OPS-DEMO-09: the withdrawn ESA-DEMO-OLD was refused at planning; ESA-DEMO-02 is planned instead.

## 8. Limits and policy choices

- Reservations are per day, not per hour. Two visits on the same day need a recorded reason.
- Availability is what the records show. It is not a promise that the instrument is physically on the shelf; the
  holder shows where it is.
- Location near-duplicates are merged by people, never automatically.
