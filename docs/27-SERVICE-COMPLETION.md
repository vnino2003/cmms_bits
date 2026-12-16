# 27 — Service completion, schedule and failed deliveries (reconciliation)

> **Superseded in part by docs/28:** the signed work acknowledgment is now the paper **Service Sheet** (prepared
> before the visit, uploadable before issuance). The generic completion form described below remains for jobs
> already on it, or where the company or a client agreement requires it.

Follows docs/20–26. This pass **reconciles**: it reuses the completion forms, evidence, receipt sets, custody,
movements and visits that already exist, and adds no second status, no calendar copy and no second closure process.
All showcase data is fictional.

## 1. Reconciliation checklist (docs 20–26 against this brief)

| Area | Before this pass | Now |
|---|---|---|
| Signed completion form, evidence, second-person review | Complete (docs/09 §5) | Kept; who uploads is now role-aware (§3) |
| "Client receipts" page and "Closure" queue | Two menus, first-person client statements in staff UI | One **Service completion** workspace; receipt sets kept as a record page (§2) |
| Job tab | "Documents & receipts"; closing in Overview | **Documents & completion** with derived stage, blockers and closure (§2) |
| Completion stage | Implicit in closure gaps | Derived on the server (`completionState`), never stored |
| Technician finds the task | Only via notification | Today screen, Service completion menu, job overview card |
| Pickups/deliveries in schedule | Missing (docs/25 §9) | **Schedule** lists visits, pickups and deliveries (§4) |
| Conflict warnings | None | Same person twice at one time / at two client sites the same day (§4) |
| Not delivered | Wrote `received_from_client` (implied arrival) | `returning` → confirmed `returned_to_workshop` (§5) |
| Equipment history | One line per movement; completion forms could repeat per job | One line per movement and per form |
| Six-role layout walkthrough | docs/25 screenshots | Re-done on desktop and phone (`docs/screenshots/completion/`) |

## 2. Service completion workspace (`/completion`) and the job tab

- Menu **Service completion** replaces *Client receipts* and *Closure* for the coordinator, service manager,
  operations manager and custody roles, and is added for technicians (their own jobs only).
- Views: *Needs me* (default), *All open*, and each stage. Each row shows the stage, who moves next, the first
  blockers and — only when it is the viewer's move — one action button that opens the job's **Documents & completion** tab.
- `/receipts` stays reachable as **Receipt sets** (linked from the workspace and the job tab). Its staff text explains
  what a set means; the client's own wording remains only on the printed and signed forms, unchanged.
- The job tab **Documents & completion** shows, in order: the derived completion stage with blockers and owner;
  issued documents; client acknowledgments (receipt sets); the completion form with upload/review; **Closure** (Close
  job, close with an authorized exception); supporting files. *End the job early* (cancel/exception before review)
  stays on Overview. The Overview shows a short completion card with the viewer's action.

### Derived stages (`backend/src/modules/completion.ts`)

| Stage | When | Next |
|---|---|---|
| Not ready yet | Review, issued document or (workshop) unit return still open | Reviewer / signatory / coordinator |
| Form to prepare | No current form (or the form lists earlier revisions) | Service coordinator |
| Awaiting signed copy | Open current form, nothing uploaded | Assigned technician · backup coordinator |
| Returned for correction | Last scan returned by the reviewer | Whoever uploaded it · backup coordinator |
| For review | Scan uploaded, not reviewed | Service manager who did **not** upload it |
| Follow-up needed | Form accepted but a receipt set still open (e.g. concern) | Service coordinator |
| Ready to close | Everything met | Service manager |
| Closed | Closed in the last 30 days | — |

Receipt of document revisions, receipt of the returned unit, the signed completion form, technical acceptance
(review) and closure stay separate records; the stage only reads them.

## 3. Who uploads, who reviews

- The **assigned technician** is the primary uploader; the channel is recorded as *handed to the technician*.
- The **coordinator** (or another office user) uploads only as backup and must say how the copy arrived
  (e-mail, brought to the office, courier, other) — stored as `completion_evidence.received_via` and audited.
- While a scan waits for review, nobody can add a second one (409 naming the uploader). A retry of the same
  submission returns the same evidence (200, `existing: true`). A scan identical to a returned one is refused.
- A form that no longer matches the current documents cannot receive a signed copy (409 `stale_form`); the coordinator
  generates a replacement (generation authority unchanged: jobs.close, custody.manage or jobs.assign).
- Review needs jobs.close and is never the uploader. When the Service manager uploads, another person with closure
  authority reviews (tested with a second manager; the showcase has only one — see §8).

## 4. Schedule (`/visits`, menu **Schedule**)

- `GET /schedule?view=upcoming|past|all` reads `visits` and `unit_movements` and returns one list with `kind`
  (`visit`, `pickup`, `delivery`). Nothing is copied. Visits keep their own actions (reschedule, mark done, service
  summary); movements open their own page.
- Warnings (never blocking): the same person at the same time, or on two client sites the same day.
  `GET /schedule/day` gives them live in the job's *Schedule visit* dialog, the intake *Arrange pickup/return* dialog, the movement scheduling dialog and the Schedule page's visit reschedule dialog; movement
  scheduling and visit rescheduling also return them.
- Logistics completion (delivered/received) stays separate from technical completion (§2).

## 5. Not delivered

1. The collector (or custody staff) records **Not delivered**: attempt counted, task status `returning`. No custody
   event: the unit is still with the collector, i.e. the provider's custody in transit. It is not on the Lab Board.
2. Receiving staff record **Back at the workshop** (`returned_to_workshop` custody kind, counterparty "Provider
   (delivery not completed)", no slip, not a client hand-over). The independent-receiving policy applies. The task
   returns to *to arrange*, and the next delivery can be created from it.
3. Custody staff who already have the unit can record both in one dialog.
No hospital hand-over is invented; integration-v1 does not carry custody events and its contract is unchanged.

## 6. Hospital-connected cases

Unchanged. On a connected case the receipt is confirmed in the hospital system. The company setting
`integrated_closure_requires_signed_form` (default true) decides whether a provider-signed form is *also* required;
a provider form never silently replaces the hospital's decision. See §8 for the open policy question.

## 7. Showcase (`npm run showcase:completion-demo -w backend`)

Fictional units `CMP-DEMO-01…09` (calibrations): 01 document receipt set signed and accepted on its own while the
completion form waits for the technician; 02 technician upload for review; 03 coordinator backup upload received by
e-mail; 04 returned for correction; 05 on-site completion accepted and closed; 06 ready to close; 07 workshop
completion (pickup → delivered → signed → closed); 08 delivery not delivered, unit on the way back; 09 not delivered,
back at the workshop, return re-arranged for tomorrow 14:00 with a schedule conflict warning. Backup taken first:
`backend/data/backup-2026-12-10-before-completion-demo/`.

## 8. Not done here / needs a decision

- The showcase has one Service manager, so a manager's own upload there has nobody to review it.
- Connected-case policy: whether a provider-signed form is required on hospital-connected cases (current default:
  required) is a business decision.
- Technicians still cannot generate completion forms (office authority kept as it was).
