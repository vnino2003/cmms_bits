# 34 · Closure obligations (no completion form)

Date: 2026-12-12. Replaces the completion-form parts of docs/27 and the default-receipt parts of docs/28/35.

## The flows

**Standalone on-site job (default)**
1. The office prepares and prints the Service Sheet before the visit.
2. The technician does the work, has the client representative sign the sheet, and uploads it. Upload is required before the technical submission.
3. A second person does the **Signed Service Sheet review**: the Service manager, never the uploader.
4. The Technical reviewer approves the result.
5. The Authorized signatory issues the report or certificate.
6. The Service coordinator sends it from Messages, or records a hand-over, courier, outside e-mail or other approved channel.
7. The Service manager checks the remaining obligations and closes the job.

**Workshop job**
- Pickup, receiving, dispatch and return are handled in **Equipment intake & return**.
- The client-signed return/hand-over form is the client's acknowledgment of the unit. It is either the scan attached to the delivery, or the reviewed signed slip under *Equipment intake & return › Signed return form*.
- No other receipt, signature or confirmation is asked anywhere.
- One delivery covering several jobs counts for each of those jobs.

**Hospital-connected case:** unchanged and frozen. The hospital's receipt set is still required. On site, the signed Service Sheet is required in addition to it. A workshop job also needs the signed return form.

## What closure checks (`closureGaps`)

| Obligation | On site | Workshop | Connected |
|---|---|---|---|
| Technical review approved, report issued | yes | yes | yes |
| Signed Service Sheet review (or an accepted earlier form, kept as history) | yes | only if a scan was uploaded | on site |
| Each issued report sent, or delivery recorded (a confirmed receipt also counts) | yes | yes | — |
| Unit returned and signed return form on file | — | yes | workshop |
| Hospital receipt set resolved | — | — | yes |
| Client receipt of documents | only if the company rule `document_receipt_required_for_closure` is on (off by default) | same | — |

- Removed from closure: the completion form, "Completion check", the "Documents received" step, the unit-return receipt and client reminders.
- An authorized exception closure is still available, with a reason. It is never shown as signed.

## Retired, kept as history

- `POST /completion/forms` now returns 409 `completion_form_retired`.
- The `work_acknowledgment_evidence` setting accepts only `service_sheet`.
- Earlier forms stay on their jobs exactly as recorded:
  - An **accepted** one still acknowledges that job's work. The job is not gated again.
  - An **open** one is ignored and marked "Earlier process · not needed".
- Receipt sets are still created (frozen integration engine). On the job they show as **Client receipts (optional)** only when something happened: a confirmation, an upload or a concern. For connected cases they show as **Hospital receipt**.
- A confirmed receipt shows on the document as *Receipt confirmed*. It is never shown as "sent".

## Screens

**Job › Documents & closure** (renamed from "Documents & completion"), top to bottom:
1. A single status line: stage, next owner, and your action.
2. Official documents, each with its delivery status. A shared hand-over slip says which other jobs it covers.
3. Signed Service Sheet: prepare, upload, review, exception, correction decision, history.
4. Unit return (workshop only): status, the signed form, and a link to the delivery and to Equipment intake & return.
5. Optional client receipts.
6. Closure: open obligations and the Close button.

**Progress:** Assigned › Technician submitted › Signed Service Sheet (alongside) › Technical review › Report released › Report sent / handed over › Unit returned (workshop) › Closed by the Service manager.

**Notifications:** a returned unit tells the client "nothing to confirm unless something is wrong". The client workspace tiles for receipts moved to *Following* and are marked optional.

## Verification

- Backend: `test/closure-obligations.test.ts` (new) plus the updated suites. 203/204 passed; the only failure is the known flaky CSRF test.
- Contract: integration-v1 says "90 fixtures and checksum OK".
- Showcase audit (read-only): none of the 75 jobs or the six role workspaces contains obsolete wording.
- Screenshots: `docs/screenshots/closure/`.
- Backup taken first: `backend/data/backup-2026-12-12-before-closure-cleanup`.
