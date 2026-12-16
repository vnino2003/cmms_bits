# 28 — Service Sheet, document release and job closure

Status: implemented (provider system only). It builds on docs/27 (service completion workspace) and docs/09 §5
(signed client evidence). Nothing here changes the hospital-integration contract (integration-v1) or the six roles.

## 1. Why

The technician finishing the service is not the provider closing the job. This document separates five records that
used to blur together:

| Record | Who | What it proves | What it does not prove |
|---|---|---|---|
| Technician's submission | Assigned technician | The work was performed (or not) and recorded | Technical approval; closure |
| Signed service sheet | Client representative signs; technician uploads (coordinator as backup); Service manager reviews | The visit happened and the work **as written on the sheet** was acknowledged | Technical review, the report, safety certification, receipt of any document |
| Technical review | Technical reviewer | The recorded result is technically acceptable | Client acknowledgment |
| Issued report or certificate | Authorized signatory | The official document exists (numbered, immutable, amendable) | That the client has it |
| Delivery / receipt | Coordinator sends it (Messages); the client may acknowledge receipt | Sent: it left through the outbox. Received: a recorded receipt | Sent is never treated as received |

**Closed** is reserved for the Service manager's final closure once every obligation is met.

## 2. The paper Service Sheet

* Record: `completion_forms` with `kind = 'service_sheet'`, number `SS-YYYY-NNNNN`, optional `visit_id`
  (migration 020). The content is frozen and hashed; the PDF is stored. Evidence uses the same
  `completion_evidence` records, review and audit as the earlier completion form.
* **Prepared before the visit** — `POST /completion/service-sheets {job_ids, reason?}` — by the coordinator / office
  (custody.manage, jobs.assign or jobs.close) **or the assigned technician for their own jobs**. Jobs of one request and
  one site, still open. It lists request, client, site, visit, each unit (model, serial, tag), requested service,
  scope/reported problem and checklist, with blank space for the work actually done, observations, done yes / partly /
  no, time in/out, and the technician and client signatures (name, capacity, date). Printing on site is not needed.
* **Template**: until the company approves a form, the PDF says *"Template SS-TPL rev 1 · proposed service sheet,
  awaiting company approval (not an approved company form)"*. Setting `service_sheet_template_approved = true` with
  `service_sheet_template_ref` prints the company's form reference instead.
* **Upload (any time, also before review and issuance)**: the technician is the primary uploader (channel
  "handed to the technician"); anyone else is the backup and must say how the copy arrived (e-mail, office,
  courier…). Signer must be a recorded receiver/admin contact of the client for that site on the signed date; the
  capacity and date are recorded; the date cannot be before the sheet was prepared nor in the future. The original
  file is kept with its hash; one scan waits for review at a time (no duplicates; a retry returns the same record; the
  identical returned scan is refused).
* **Evidence review (Service manager, never the uploader)** — four checks: complete page, same number, the jobs and
  equipment are the listed ones, signature/printed name/date present. Accept or return with a note. Accepting a sheet
  **never acknowledges any receipt set** and writes a job event saying it acknowledges the visit and work only.
* Evidence review and technical review are independent: either may come first.
* A second sheet for a job that already has an accepted one (e.g. a return visit) needs a stated reason.

## 2a. Default standalone on-site flow (2026-12-11)

Technician finishes the work → the client representative signs the Service Sheet → the technician **uploads the
signed copy, then submits** the results → Technical reviewer approves → Authorized signatory releases the
report/certificate → Service coordinator **sends** it → Service manager's **completion check** → closed. There is no
second generic Completion Form and no document-receipt signature for the same on-site service.

* **Submission gate (backend, `POST /jobs/:id/submit`):** on a standalone (not hospital-connected) on-site job on the
  service-sheet path, submit is refused until a signed scan is uploaded to one of the job's service sheets — waiting
  for review or accepted; upload is the prerequisite, not prior acceptance. A returned scan, a removed or empty file,
  a generic job attachment or a sheet that was only printed does not count. Saving the draft is never gated. The
  required technical entries and service validations are checked as before. The job detail exposes
  `submit_blockers` and the work page disables Submit with the reason.
* **Signature exception:** when the client representative is unavailable or refuses, the assigned technician (or the
  office) asks with a reason (≥ 20 characters, kind, who was asked):
  `POST /completion/jobs/:jobId/signature-exception`. A Service manager who did not ask approves or declines with a note:
  `POST /completion/signature-exceptions/:id/decide` (table `signature_exceptions`, migration 021; job events + audit).
  Approval only lets the results be submitted. It is **never** signed evidence: normal closure still needs a signed sheet
  obtained later, otherwise the job is closed with an exception ("not client-signed").
* **Not gated:** workshop jobs (the client is not present during the work), hospital-connected cases, and jobs that keep
  the earlier completion form.
* **Workshop return:** no Service Sheet is required. The return is acknowledged by existing hand-over evidence — the
  client's signed hand-over attached to the delivery (or to the direct return), or a resolved unit-return receipt set.
  It never acknowledges the documents.
* **Sending:** for each issued report/certificate, an outgoing message with status `sent` (or a recorded receipt).
  `queued` shows "in the outbox but not sent yet"; `failed` shows "sending failed — resend". Sent is never treated as
  received; a voluntary client receipt stays a separate record. No receipt reminders are sent for document sets on this
  path (reminders remain for connected cases, the earlier process, a company receipt rule, and a returned unit with no
  signed hand-over on file).
* **Generic completion form:** `POST /completion/forms` is refused (`service_sheet_path`) for a job on the Service Sheet
  path. It stays available only for jobs already on that form, or company-wide by setting.

## 3. Corrections after the client signed

If a result version > 1 (after a return for correction) is submitted after the signed copy was uploaded, or on a later
day than the client signed, the job shows **"Corrected after signing · decision needed"**. The Service manager records
(`POST /completion/forms/:id/clarification {job_id, changes_acknowledged_work, note}`):

* **No** — the work done on site is unchanged (e.g. a data-entry fix). The earlier signature still covers the work as
  written; the record says it is not approval of the correction.
* **Yes** — the work differs: a **new signed sheet** is needed. The earlier sheet stays accepted and unchanged (never
  edited, re-dated or reinterpreted).

## 4. Normal closure (enforced in the backend)

`closureGaps(jobId)` is used by both the job detail and `POST /jobs/:id/close`:

1. Technical review approved (status reviewed).
2. Main report/certificate issued.
3. Workshop jobs: unit returned to the client (turnover recorded).
4. Signed work acknowledgment, by the job's **evidence path**:
   * `service_sheet` (default): an accepted sheet, and any correction decision recorded (or a newer accepted sheet).
     On site only; a workshop job needs the unit-return hand-over acknowledgment instead (§2a).
   * `completion_form` (compatibility): the earlier rules exactly — accepted completion form for the current documents
     **and** every receipt set resolved.
   * `none`: hospital-connected case where the company does not also require a provider-signed record.
5. Issued documents on the service-sheet path:
   * `document_delivery_required_for_closure` (default **true**): each issued report/certificate is in an outgoing
     message with status `sent` — `queued` shows "in the outbox but not sent yet" — or its receipt is recorded.
   * `document_receipt_required_for_closure` (default **false**): when true, a resolved receipt set is required.
   * A receipt set with a client concern always blocks normal closure.
   * Connected cases keep the hospital's receipt sets (a provider sheet is in addition, never instead).

The generic **Completion Form is no longer required** for every job: an accepted Service Sheet satisfies the
work-acknowledgment obligation. A separate form can still be required:

* company-wide: setting `work_acknowledgment_evidence = 'completion_form'` (validated: `service_sheet` |
  `completion_form`);
* per job: only a job that already has a (non-void) completion form keeps it; a new generic form is no longer prepared
  for a Service Sheet job.

**Exception closure** (`/close-with-exception`) is unchanged: reason, permission, optional evidence, audit, and it is
labelled "Closed with an exception (not client-signed)".

## 5. Lifecycle labels (derived, no new states)

`jobLifecycle(status, {issued, outcome})` in `shared` — shown as a badge on the job, in the jobs list, the completion
workspace and the technician's list:

| Job status | Label | Next owner | Technician's part |
|---|---|---|---|
| ready_to_schedule / scheduled | Work not started | Technician | open |
| in_progress | Work in progress | Technician | open |
| on_hold | On hold | Service coordinator | open |
| awaiting_review | Work submitted · awaiting technical review (or "Submitted: work not performed …") | Technical reviewer | **done** |
| returned_for_correction | Returned for correction | Technician | open |
| reviewed, not issued | Awaiting report release | Authorized signatory | done |
| reviewed, issued | Awaiting remaining completion requirements | Service coordinator · Service manager | done |
| closed | Closed | — | done |
| closed_with_exception | Closed with an exception (not client-signed) | — | done |

Outcome suffixes keep "not performed", "unit failed" and "passed with limitation" visible after review and closure: work
not performed is never shown as completed work. Assessment-only jobs, declined repairs and workshop returns keep their
own records (docs/23, docs/25).

The completion stage (`completion_state`) adds `path`, `lifecycle`, `follow` (`clarification` | `documents`) and
`clarification`. On the sheet path, evidence stages come first (they can be acted on before technical review):
service sheet to prepare → awaiting signed sheet → signed sheet for review / returned → decision on a correction →
(waiting for review / release / return) → office follow-up (send the document) → ready to close → closed.

### Progress (derived on the server, one source for every screen)

The job detail returns `progress` (also as `completion_state.progress`), read by the progress stepper and the Documents &
completion checklist. Main line: **Assigned → Technician submitted → Technical review → Report released → Report sent
(→ Unit returned, workshop) → Completion check → Closed.** The **signed service sheet** (or "Completion form (earlier
process)") runs alongside (`parallel`): it can be uploaded and reviewed before the report exists, so it never forces a
false order. Holds and returns show as blocked with the reason; there are no percentages. Everyone with access to the
job sees the same progress; actions stay role-specific.

## 6. Queues

* Technician: active work only (returned, today, coming up, no date, on hold). Submitted work moves to
  **"Submitted · your part done"** with the lifecycle label and the next owner. Dashboard: "Service sheets to get
  signed" (prepare and print, sign, upload, corrected copies).
* Coordinator: service sheets to prepare, completion follow-up (send issued documents, backup uploads, receipts).
* Service manager: signed sheets to review, corrections to decide, ready to close.
* Receipt sets stay internal records; there is no client receipts workflow and no first-person text on staff screens.

## 7. Requests

Each job closes on its own. `refreshRequestStatus` completes a request only when no line is pending and every job is
closed, closed with an exception, or cancelled. A sheet covers only the jobs listed on it (one request, one site); a
signature never covers other jobs, future work or documents not listed.

## 8. History and compatibility

* Earlier completion forms, their evidence, receipt acknowledgments and closures stay exactly as recorded.
* Open jobs that already have a (non-void) completion form keep the completion-form path and rules (including their
  receipt sets). **Transition:** a Service manager may void a still-open, unsigned completion form with a reason; when no
  other form remains, the job moves to the Service Sheet path. Accepted forms are never voided or reinterpreted.
* Jobs of the earlier process that never had a form follow the current company setting: after the switch to the Service
  Sheet process, an on-site job not yet submitted needs the signed sheet before its submit; one already reviewed needs a
  signed sheet (it can be obtained after the visit) or an exception closure.
* The internal job worksheet (`/jobs/:id/worksheet.pdf`) is unchanged and separate from the Service Sheet.

## 9. Decisions still for the company

1. Approve the Service Sheet layout (then set `service_sheet_template_approved` and the form reference).
2. Whether issued documents must be *received* (not only sent) before closure — default: sent is enough.
3. Hospital-connected cases: whether a provider-signed sheet is also required (`integrated_closure_requires_signed_form`,
   default true). It never replaces the hospital's own decision or receipt.
4. Clients whose agreement requires a separate completion form: generate it for those jobs, or switch the company
   setting.
5. The showcase has a single Service manager: a manager's own upload must be reviewed by another person with closure
   authority.
