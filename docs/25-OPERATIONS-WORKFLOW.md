# 25 — Operations workflow: preparation, reassignment, intake, pickups and returns

Extends docs/20 (six roles), docs/23 (assessment first) and docs/24 (service-aware work). No role, permission
model, wire message or integration-v1 file changed.

## 1. Next action first

- The overview (`/workspace`) lists queues whose next step belongs to the viewer. The new queues are:
  - `to_prepare`: not started, and missing a technician, a checklist or an on-site visit date;
  - `reassignment`: the job needs reassigning, or a reassignment request is open;
  - `arrivals`: units to bring to the workshop;
  - `in_transit`;
  - `movement_discrepancies`;
  - `ready_to_return`;
  - `my_movements`: the collector's pickups and deliveries.
- The jobs list has the queues "To prepare" and "Reassignment"; "Unassigned" is under More.
- On the job page, the office sees a **Preparation** panel. Each row (checklist, technician, visit, arrangements, planned
  instruments) has its own action.
- "Current step" was renamed **Holds and additional work**.

## 2. Two workspaces on one job

- The assigned technician sees **My work**: the work form, a handover notice, and "Something stopping the work?".
- Office roles see the **Office view**: next step, preparation, tabs (Overview · Results · Documents & receipts ·
  Messages · History).
- A Service manager who is also the assignee switches between the two (`?view=office`).

## 3. Reassignment and handover

- The technician asks to be replaced with a reason. The office assigns, hands over with the remaining work, or declines.
- Assignment uses `expected_assignee_user_id`, so two people assigning at once cannot silently overwrite each other.
- The new technician sees the previous technician's draft read-only and can copy it into their own draft. The previous
  draft stays theirs.

## 4. Messages

- "Message client" opens the request-level conversation, from the job or from the request.
- Hospital-integration requests do not get this composer: their messages travel over the integration.

## 5. On site versus workshop

- **On site**: the unit stays with the client. There is no intake, no return, no pickup; the job page says so.
  "Pull out to the workshop…" records the client's authorization first (who, channel, date).
- **Workshop**: the job cannot start until the unit is received at the workshop (a readiness gap).

## 6. Equipment intake & return (per unit, not per job)

`/intake` shows each unit in one of five states:

| State | Meaning |
| --- | --- |
| Expected | Workshop work is agreed and the unit is still with the client. |
| On the road | Collected, or handed to the driver, and not yet received at the other end. |
| With us | Received at the workshop. |
| Ready to return | Every job holding the unit is reviewed or ended. |
| Returned | Back with the client (last 30 days). |

- One hand-over writes one custody event on each job holding the unit, with **one** slip.
- The equipment page shows one line per physical movement.
- A later workshop job for a unit already with us is **linked** to that intake (no second arrival).
- A return covering unfinished jobs needs each one confirmed, plus a reason (`confirm_unfinished_job_ids`). Work in
  progress or in review blocks the return.
- Client receipts (documents and returned units) are a separate page. A receipt is not payment and not clinical
  acceptance.

## 7. Pickups and return deliveries (`unit_movements`, `/movements/:id`)

A pickup or a return delivery is a **logistics task**, not a service job. It records:

- the collector, the agreed date and time, the place, the contact and instructions;
- the linked client, unit, request and jobs;
- the pull-out authorization basis (accepted quotation, contract, assessment consent or arrangement change);
- an append-only status history (`unit_movement_events`).

Stages:

- Pickup: to arrange → scheduled → collected (in transit) → received at the workshop.
- Delivery: to arrange → scheduled → left the workshop → delivered.

Also supported:

- cancel (only before the unit moves);
- reschedule (a reason is required once agreed);
- not collected (attempt counted, back to "to arrange");
- not delivered: the attempt is counted and the task becomes **returning** — the unit is still with the collector
  (in transit, the provider's responsibility), NOT at the workshop. Receiving staff then confirm "back at the workshop"
  (custody kind `returned_to_workshop`, no slip, not a client hand-over) and the task goes back to "to arrange". Custody
  staff who already have the unit can record both in one step (docs/27 §5).

Rules:

- **One open movement per unit** (unique index). One trip serves every linked job, so a unit is never received twice.
  Direct intake or return is refused while a movement is open.
- **Collection is not arrival.** The collector records serial seen, condition, accessories, releasing person, actual
  time and optional signed hand-over or photo. That writes **no** custody event, so a unit on the road is never on the
  Lab Board.
- **Receiving is not a technical check.** Receiving staff (`custody.manage`, the Service coordinator) compare the unit
  with the collection record and record time, place, condition, accessories and any discrepancy. Times must be real:
  never in the future, never before the collection.
- **Discrepancies** keep both records as they were. Kinds: serial mismatch, missing accessories, damage, missing
  hand-over info, other. Each has a follow-up owner and a recorded resolution.
- **Same person collects and receives**: they are two events, recorded under the signed-in person (no impersonation).
  - Policy `pickup_independent_receiving_required` (Settings; default **off**). Off: allowed with a recorded reason.
    On: refused, and another receiving staff member confirms.
  - **The provider should decide this policy.**
- **Authorization order**: the accepted quotation or agreement authorizes the work, and the pull-out basis is recorded
  on the task.
  - A diagnosis-first job needs no repair quotation before there are findings (docs/23).
  - A repair accepted after a workshop diagnosis is linked to the unit already with us, so no second pickup.
- **Return**: arranging a delivery with unfinished jobs needs each one confirmed, plus a reason.
  - Dispatch (left the workshop) and delivery (client received) are separate events.
  - The client's receiver is asked to confirm receipt of the unit.
  - A unit whose repair was declined after the assessment is returned the same way.

Where it shows:

- the intake page (state, movement chip, actions);
- the collector's **My work** ("My pickups and deliveries", labelled Pickup / Delivery; no readings or checklist);
- the job's Equipment location section;
- the request's "Pickups and returns";
- the equipment page (physical custody, pickups and returns);
- the coordinator's overview queues.

## 8. Showcase

`npm run showcase:operations-demo -w backend`: additive and idempotent, through the API. The units are OPS-DEMO-01 to
OPS-DEMO-10, all fictional.

| Unit | Situation shown |
| --- | --- |
| 01 | Repair and PM on one pickup, scheduled for tomorrow (tech2). |
| 02 | Collected by tech1, on the road. |
| 03 | Collected by tech2 and received by the coordinator; pole clamp missing, follow-up by the Service manager. |
| 04 | Diagnosed at the workshop; the repair was accepted and linked to the same intake. |
| 05 | Repair declined; return delivery scheduled. |
| 06 | On-site job; the technician asked to be replaced. |
| 07–09 | Instruments (docs/26). |
| 10 | Not prepared yet. |

## 9. Limits

- The Schedule lists visits, pickups and return deliveries together (docs/27 §4); each still opens its own record.
- Delivery to the client is recorded by the collector; the client's own confirmation stays in its receipt set (Service completion → Receipt sets).
- "Not delivered" no longer writes a `received_from_client` event (superseded by docs/27 §5). Records written that way
  before this change are kept as they are.
