# 35 — Visit planning, readiness and job navigation

Status: implemented (backend, staff app, tests, demo script). This builds on docs/25 (preparation), docs/28 (on-site Service
Sheet), docs/31 (shared sheet) and docs/33 (technician work by visit). Nothing here changes the frozen integration contract.

## 1. Records and their relationship

| Record | What it is | Moves on its own? |
|---|---|---|
| Service Request (SR) | The client's request; parent of its jobs | Completes when every job is resolved |
| Job | One unit + one service task (its own checklist, results, review, documents, closure) | **Yes, always** |
| Visit | A date/time/site at which on-site jobs are done together | Groups jobs; never starts, completes or closes them |
| Service Sheet | One printable paper for the jobs of one SR, one site and one **confirmed** visit | Signed once; counts for each listed job |

Grouping is only for planning and paperwork. Each job still starts, submits, is reviewed, is issued and closes by itself.

## 2. Visit confirmation (new)

A visit is **tentative** when created. Confirmation is an explicit, recorded action by someone holding `jobs.assign`
(`POST /visits/:id/confirm`) with a basis:

| Basis | Meaning | Contact name |
|---|---|---|
| `provider_schedule` | On the provider's own schedule. **Not** a client confirmation; shown as such everywhere | not needed |
| `client_phone` / `client_email` / `client_in_person` / `client_letter` | The client agreed, by that channel | required |

Other visit actions (all `jobs.assign`, all audited, all in `visit_events`):

- `POST /visits/:id/unconfirm {reason}`: back to tentative.
- `POST /visits/:id/reschedule`: changing the date or time **clears the confirmation** (the earlier agreement was for the
  earlier date) and any early-start allowance.
- `POST /visits/:id/early-start {reason ≥ 10 chars}`: only on a confirmed visit. Lets the assigned technicians start
  before the planned date.
- `POST /visits/:id/cancel {reason}`: jobs not started go back to *ready to schedule*. Refused once work has started.
- `POST /visits/:id/split {job_ids, reason, to_visit_id | planned_date[, planned_time, confirm_basis, client_contact_name]}`:
  moves scheduled jobs to another visit (new or existing) of the same client and site. Each moved job gets a history entry.
  A visit left empty is cancelled.
- `GET /visits/:id/events`: the visit's history. Technicians may read it only for their own visits.

Migration `031_visit_planning.sql` adds the confirmation, early-start and cancellation fields and `visit_events`. **Existing
planned visits were marked confirmed on the provider schedule** (basis `provider_schedule`, note "migration 031"), so
work already planned is not blocked. This is not a client confirmation and is labelled that way.

## 3. Rules enforced by the server (and shown in the app)

**Service Sheet** (`POST /completion/service-sheets`, on-site jobs). Each job needs:

1. an assigned technician;
2. a visit that is not cancelled, and **confirmed**;
3. the same visit, SR and site for every listed job (unchanged from docs/31).

Jobs with no visit, or several jobs that only share "no visit", never qualify. Printing before the visit day is allowed
and starts nothing. The office prepares the sheet; the assigned technician can open the PDF.

**Start** (`POST /jobs/:id/start`, on-site jobs):

- readiness now includes the visit: no visit, a cancelled visit or a **tentative** visit blocks the start (the message
  says the office completes the preparation);
- before the visit's planned date (Philippine time) the start is refused (`409 before_visit_window`) unless the office
  allowed an early start, which is then noted on the job;
- nothing starts automatically when the date comes.

Workshop jobs keep their own rule: they start only once the unit has actually been received at the office (docs/32). They
have no client visit and need no Service Sheet.

**Sheet freshness after changes.** For each prepared sheet the server compares what was printed with the plan now:
visit date/time, which jobs are in the visit, the technicians, cancelled jobs or visit, and confirmation. An unsigned sheet
that no longer matches is marked **outdated**, with the reasons. Preparing a new one replaces it (the old one stays in the
history, void). A **signed** sheet is never rewritten. A job added later is listed as *not covered* and needs its own
sheet; the earlier signature is never carried over.

## 4. SR workspace (staff app, request page, "Jobs and visits")

For office staff who can read all jobs (coordinators, Service managers). `GET /planning/requests/:id` returns every job
with unit, serial, department, service, technician, checklist (and whether it fits), visit and its state, readiness gaps,
start note, Service Sheet and its freshness, status, next action and **who** acts next. Counts are given **per stage**
(to plan · visit to confirm · sheet to prepare · ready for the visit · in work · in review · release/send/close · closed),
not as one bar. Jobs are grouped by visit (or listed flat), with search and stage filters. On phones each job is a card.

Bulk planning, from a selection:

1. **Assign technician** · **Attach checklist** · **Schedule one visit** (new or existing; optionally confirmed at once,
   with its basis) · **Move to another visit** (with a reason) · **Prepare Service Sheet**.
2. "Check the selection" calls `POST /planning/preview`, which returns, for each job, whether it can take the action and
   why not (permission, service/equipment fit of the checklist, site, technician availability warnings, readiness,
   visit state). Nothing is applied by the preview.
3. "Apply" acts only on the eligible jobs, one by one, through the normal endpoints (`/jobs/:id/assign`,
   `/jobs/:id/procedure`, `/visits…`, `/completion/service-sheets`), each of which checks again. The result lists what was
   done and anything refused. An unsuitable checklist is never applied: it is not offered for the jobs it does not fit,
   and the job endpoint refuses it.

Each visit header shows its date, state, confirmation basis and who confirmed it, its sheet(s) with freshness, and the
actions: Confirm · Prepare Service Sheet · Reschedule · Allow early start · Back to tentative · Cancel.

## 5. Job navigation

- Opening a job from the SR workspace, a Jobs queue or the technician's list stores that list (ids in order and the
  back link) for the browser tab (`lib/jobNav.ts`; ids and an internal path only).
- The job page starts with a context bar: **← back to the list** (with its filters), the **parent SR** (link for those
  who may open requests), the **visit** with its date and state, and **previous / next** (also Alt+← / Alt+→).
- Jobs list (office): filters for client, technician (or unassigned) and visit state (confirmed, tentative, no visit,
  workshop), and grouping by request, client · site, visit / date or technician. Search covers job, request, visit, unit,
  serial, asset tag, department, client and technician. The serial stays an identifier, not the way to navigate.
- Technician list: on-site work grouped by visit (day, client, site, time, visit and SR numbers); a tentative visit is
  labelled ("the office confirms the visit before you start"). Technicians do not get the SR workspace (403).

## 6. Role workspaces: "Needs my action" and "Waiting for …"

Every workspace queue now has `mode: action | waiting` (and `waiting_for`). Queues are still derived from the person's
real permissions. The response has `summary {action, waiting}`, which counts **each record once** across queues, so
someone with several roles is not told the same record twice. The dashboard's "My queue" has three views: Needs my
action · Waiting for others · All. A record listed by two queues is shown once.

New queues: **Visits to confirm** (action, `jobs.assign`, links to the SR workspace), **waiting for the technician**
(ready on a confirmed visit), **waiting for technical review** and **waiting for the signatory** (only for people who do not
hold that step themselves). Quotations and assessments awaiting the client are now *waiting* views. Reference lists
(units, clients, checklists) are not queues.

## 7. Demo scenarios

`npm run showcase:visit-planning -w backend` adds them to the showcase database through the real API, idempotently, never
touching `provider-demo.db.gz`. Try it on a copy first with `DEMO_TRY=<copy>.db.gz`. It adds:

1. one SR with four jobs (three calibrations and one PM, with different checklists) on one confirmed visit and one sheet;
2. one SR split across two dates, where a moved visit is tentative again with an outdated sheet, and one job is not
   prepared yet;
3. a confirmed future visit (provider schedule only) with an authorized early start.

Corrections and role-specific next actions come from the existing showcase data.

## 8. Tests

`backend/test/visit-planning.test.ts` covers:

- sheet generation with missing, tentative, confirmed, cancelled and different visits;
- PDF access (office and the assigned technician yes, another technician no);
- confirmation basis rules;
- reschedule → tentative + outdated sheet; new version kept with the old one; signed sheet not rewritten and not
  extended to an added job;
- start refused when there is no visit, the visit is tentative or it is before the date; authorized early start
  (office only, with a reason, recorded); no automatic start; no cancel once started;
- bulk preview (checklist fit, assign, schedule, "already in visit", sheet eligibility); split with history; workspace
  counts; permissions (technician, signatory);
- task views: modes, summary counted once (also with two roles), visits to confirm cleared by confirming.

The test world (`test/helpers.ts`, option `confirmedVisitBeforeStart`, default on) gives suites about other rules a
confirmed visit through the API before a start or a sheet, the same way it already provides the signed sheet.

## 9. Decisions that need company policy

- **Team assignment**: a job has one assignee today. Assigning a *team* (lead + helpers) to a visit needs a policy on who
  signs, who submits, and who may open the job.
- **Who may confirm a visit and allow an early start**: today it is anyone with `jobs.assign` (coordinator, Service
  manager). The company may want early starts limited to the Service manager.
- **Is the provider schedule enough?** The app allows confirming on the provider's own schedule (clearly labelled). The
  company may require a recorded client confirmation for some clients or services.
- **Does a time-only change keep the confirmation?** Today any date or time change makes the visit tentative.
- **Migration 031 backfill**: existing planned visits count as confirmed (provider schedule). The company may want them
  reviewed.
- **Start window**: the earliest start is 00:00 of the visit date (Philippine time), with no window by hour.
