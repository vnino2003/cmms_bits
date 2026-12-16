# Internal-first direction: portal retirement, inbox, e-mail, completion form, training

> **Update 8 Dec 2026:** the client sign-in, access applications, nominations and retired-notice pages described below were removed. Old client addresses are ordinary not-found pages. Current state: [docs/15-CLIENT-PORTAL-REMOVAL.md](15-CLIENT-PORTAL-REMOVAL.md).

Date: 7 December 2026. Provider project only. The hospital CMMS project, the corporate website, production configuration and the frozen integration contract were not changed. All data is fictional sandbox data. No real e-mail was sent, no mailbox was connected, nothing was reseeded and no password was reset.

Update (docs/10-PUBLIC-AND-STAFF-APPS.md): the single web app described here is now two apps on two host names, the public website and the staff application, with one backend. Paths under `frontend/src/` below now live in `apps/public-web`, `apps/staff-web` or `packages/ui`.

This document supersedes the parts of `PROJECT_BRIEF.md` (local note, decision 2: "every client organization gets portal accounts"), `docs/07` (client sign-in and `/login` chooser) and `docs/08` (light client-portal sidebar) that describe a hospital client portal.

## 1. Assessment and decision

The system serves the provider's **internal staff**. Hospitals and other clients do not get accounts. They reach the provider through public forms (quotation request, contact message, training registration), by e-mail or phone, or through a connected hospital CMMS (Hospital Connections, unchanged). Staff record everything the client decides, with evidence.

| Before | Now |
|---|---|
| Client portal sign-in, `/login` chooser, `/apply` access applications | One sign-in: `/staff/login`. `/login` goes to staff sign-in. `/client/*`, `/portal/*` and `/apply` show a "portal retired" notice. |
| Client approver clicks "Accept" | Staff record the client's decision on the client's behalf: designated contact, channel, date, PO / signed quotation / written approval, uploaded evidence. |
| Client confirms receipt in the portal | Client signs a completion form (or a receipt form); staff upload the scan; a different person reviews it. |
| In-portal messages | A conversation panel per record: drafts, explicit Send, company outbox. Internal notes never e-mailed. |
| Training through an external Google Form (company site) | Native public training page, registration, and an internal training desk. |

## 2. Portal retirement (non-destructive)

Migration `backend/migrations/006_internal_first.sql`, section 1, and code checks:

- **Affected accounts:** every `users` row with `kind = 'client'`. Each is marked `portal_retired_at`, its open sessions are revoked, and unused invitation links are marked used. **Nothing is deleted**; password hashes are left as they were but can no longer be used.
- **Enforced in code on every request**, not only at login: `buildUser` returns no session user for a client account; login returns `403 client_portal_retired` with no session; `/public/applications` and portal nominations return `410`; approving an old application returns `410` (closing it is still allowed); an admin "reset password" for a non-staff account returns `410`; reactivating a contact returns `{ ok: true, login: false }` and sets no password.
- **Contacts, not accounts.** The same rows stay as named contacts so every earlier request, decision, receipt and piece of evidence still names the right person. New contacts are created by `POST /clients/:id/contacts` with no password, no invitation and no session. A contact may have no e-mail (phone or walk-in).
- **No linking by guesswork.** Converting an inquiry needs an explicitly chosen client (or "new client from these details") and an explicitly chosen requester contact. A matching e-mail address or domain never links anyone (tested).
- **Frontend:** a signed-in non-staff session (if one ever existed) is sent to `/portal-retired`; it never reaches the workspace. Return URLs after sign-in are validated (same-origin app paths only; public pages, `/api`, `//`, backslashes and control characters fall back to `/app`).

## 3. Internal inbox and client conversation

- **Inbox** (`/inquiries`, "Inquiries & quotes"): every public quotation request and contact message. Each case has a **stage** derived on the server (`new`, `under_review`, `clarification`, `quotation_preparation`, `awaiting_client_decision`, `authorized`, `declined`, `closed`; labels in `shared/src/domain.ts`), an **owner** and a **next action** with a due date (overdue shown in red with the word "overdue"). Filters: open cases / stage, kind, mine.
- **Conversation panel** (`CorrespondencePanel.vue`) on inquiries, requests, quotations, jobs and training registrations:
  - "Save draft" never sends. "Send…" asks for confirmation ("It cannot be unsent") and only then queues the message in the company outbox.
  - Attachments: only **issued** documents of the **same client** (no drafts, withdrawn, superseded or internal files; checked on the server).
  - "Sent" means the mail service accepted it, not that it was delivered or read. Failures show the last error.
  - Replies are **recorded** by staff ("Record a reply received"). There is no mailbox synchronisation.
  - Internal notes are labelled "never e-mailed" everywhere (inquiry notes, request notes, training notes).

## 4. Company e-mail and outbox

Page: `/settings/email` (permission `settings.manage`, checked on the server).

- **Transports:** `off`, `test_sink` (default outside production: the full message is stored locally and can be viewed, it never leaves the machine) and `gmail_api` (Google Workspace via OAuth 2.0).
- **Gmail design**, from Google's documentation read during this work:
  - Sending uses `users.messages.send` with only the `https://www.googleapis.com/auth/gmail.send` scope ([users.messages.send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)).
  - Authorization is the OAuth 2.0 web-server flow with `access_type=offline` to obtain a refresh token, plus a `state` value checked on return ([Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)).
  - Password-based "less secure app" access is no longer supported for Workspace accounts (from 1 May 2025), so SMTP with a stored mailbox password was not considered ([Send email from a printer, scanner, or app](https://knowledge.workspace.google.com/admin/gmail/send-email-from-a-printer-scanner-or-app); SMTP relay reference [support.google.com/a/answer/176600](https://support.google.com/a/answer/176600)).
- **Secrets:** the OAuth client secret and refresh token are encrypted (AES-256-GCM; key from `BSP_SECRET_KEY`, or a local key file outside the database in development). They are write-only: the page shows "set · ends …xy" and never the value; they are not in API responses, audit data or logs (tested by dumping the database and audit rows).
- **Re-authentication:** saving settings, connecting and disconnecting all require the administrator's current password.
- **Real sending is blocked** unless the server is explicitly authorized (`config.emailAllowReal`: production profile or `BSP_EMAIL_ALLOW_REAL=1`). Otherwise OAuth start returns `409 real_email_disabled` and a queued Gmail message fails visibly without any network call (tested: zero fetch calls).
- **Categories** can be switched off (acknowledgments, internal alerts, training, client correspondence); a switched-off category returns `409 email_off` for an explicit send.
- **Durable outbox:** every message is a row. Retries back off 1, 5, 30, 120 and 360 minutes up to the attempt limit. Failed messages appear in the outbox, the counters, and the workspace queue "E-mails that could not be sent" for administrators. Retry and cancel are audited. The test sink can simulate the next N failures to exercise this.
- **No inbox sync** (out of scope by instruction).

## 5. Quotations, revisions and client decisions

- Revisions stay immutable once issued; changes create a new revision.
- **Send by e-mail** from the quotation page through the conversation panel; the issued quotation PDF of each revision is offered as an attachment.
- **Record the client's decision** (`POST /quotations/revisions/:rid/record-client-authorization`): accepted / asked for a revision / declined, client contact, channel (`email`, `letter`, `in_person`, `phone`, `fax`, `courier`), decision date (not in the future, not before issue), PO number, evidence file uploaded to that revision, note. Acceptance needs a contact holding an **approver designation in force on the decision date** for the site, the evidence type and the uploaded evidence. A stale total (the quotation changed since the page was opened) is refused. A confirmation step states the amount before recording. Sending or opening a quotation is never acceptance.

## 6. Service delivery and closure

- On-site and workshop flows are unchanged (custody events, return slips, receipt sets per returned unit and per document).
- **Normal closure** needs the **client-signed completion form**, accepted by a second person (`CompletionPanel.vue`):
  1. Generate the form listing the exact jobs (several reviewed jobs of one request and site may share a form), their current issued documents and return slips. The PDF says the template is a system baseline to be replaced with the provider's approved form.
  2. The designated receiver signs the printed page; staff upload the **complete** scan to that exact form and record the signer (a contact with a receiver designation for the site on the signed date), capacity as written, date signed, and where the paper original is kept.
  3. A **different** person with `jobs.close` reviews it with three checks (complete page, form number matches, signature/name/date present), or returns it with a note. Upload alone is never approval. A removed or changed scan is refused (`409 evidence_removed`); a form that no longer matches the current documents (for example after an amendment) is refused (`409 stale_form`) and a new form must be generated.
  4. Acceptance acknowledges the receipt sets listed on the form (not on connected cases, where receipt comes through the hospital system).
- **Exception closure** (`close-with-exception`): reason of at least 20 characters, optional supporting file attached to the job, audited with `client_signed: false`. It is never shown as signed.
- The signature confirms receipt and completion of the listed items only. It is not a safety certification or a clinical release.
- **Concerns** about a receipt set are recorded by staff on the client's behalf (who raised it, by which channel).

## 7. Training (native)

- **Public** (`/training`, `/training/:id`): open sessions only, seats left, deadline, fees text as written by staff; no participant data is exposed. Registration is a three-step form (who, participants, review) with consent, a honeypot, a minimum fill time, an idempotency key and one live seat per e-mail per session. A full session puts the registration on the waitlist and says so. The confirmation page and e-mail state that registering is not a confirmed seat, payment, attendance or certificate.
- **Training desk** (`/training-desk`, permission `training.manage`): programs (code, title, description, audience, prerequisites; archive/reactivate) and sessions (dates, deadline, capacity, delivery mode, venue, fees text, instructions; draft or open).
- **Session page:** seat counters; confirm (capacity checked under a lock, `409 capacity` when full), waitlist or cancel with a reason, optional e-mail to the registrant; payment status (paid needs a receipt or reference); internal notes; phone / e-mail / walk-in registrations recorded by staff; attendance from the first day of the session; completion only with full attendance; reminders to confirmed registrants; cancel the session with a reason and optional notice; CSV export with spreadsheet-formula escaping.
- No certificate is generated. The program form warns against stating accreditation or recognition that has not been granted.

## 8. Hospital Connections and the frozen contract

Hospital Connections is unchanged, and so are the wire format, credentials handling and receipt rules of `integration-v1`. The contract verification result is recorded in §10.

**Conflict to report (not resolved unilaterally):** the setting `integrated_closure_requires_signed_form` (default **on**) makes a connected case also need the client-signed completion form before closure. This conflicts with COORDINATION item P4, under which closure of a connected case is driven by the hospital system's receipt. Nothing on the wire changed and an API receipt is never treated as a physical signature. The hospital and provider owners must decide whether the default should be off for connected cases; until then the stricter rule applies.

## 9. UI references and accessibility

Patterns reused from the references inspected for `docs/08` (NHS "complete multiple tasks" task list and "check answers" review step; MaintainX status chips with icon and label). For this phase two GOV.UK Design System pages were read (7 Dec 2026):

| Reference | What was taken |
|---|---|
| [GOV.UK Warning text](https://design-system.service.gov.uk/components/warning-text/) | Consequences stated in words before an irreversible step: the "Send…" confirmation ("It cannot be unsent"), recording a client acceptance ("This authorizes the work and creates the jobs"), and exception closure ("never shown as signed"). |
| [GOV.UK Notification banner](https://design-system.service.gov.uk/components/notification-banner/) | One short status message for the outcome of an action (`role="status"` / `role="alert"` for errors), not shown together with validation errors; meaning never by colour alone. |

Other rules kept: every status badge has a text label; the new icons (training, mail, outbox, signature, contact, note) are drawn in the same stroke family as the existing `NavIcon` set; motion stays limited to the existing `.page-enter` animation, which `prefers-reduced-motion` turns off; no new libraries were added.

## 10. Verification

Run on 7 Dec 2026:

- Shared tests 10/10, backend tests 84/84 (new: `email-and-inbox.test.ts`, `completion-and-training.test.ts`; rewritten for staff-on-behalf flows). Backend `tsc` and frontend `vue-tsc` clean; production build OK.
- Playwright against the built app, 7/7: Hospital Connections (unchanged flow; old client address shows the retired notice); staff-encoded request → quotation sent by e-mail to the test sink with the issued PDF attached → client acceptance recorded with PO evidence creates two jobs; technical work → review → issue → completion form generated, scan uploaded, uploader blocked from reviewing, second person accepts with three checks → job closed; public quotation request → owner and next action → convert with an explicit client; public training registration → confirmed on the training desk → visible in the outbox; public site (no portal copy, mobile menu, no overflow at 375 px on /, /training, /contact, /inquiry, reduced motion); retired addresses, client contacts cannot sign in, open-redirect attempts, deep link, a query parameter grants nothing; forced password change.
- `integration-v1` 1.0-rc3 `tools/verify.mjs`: 90 fixtures and checksum `80ddf896…c6a69` OK (unchanged).
- In-app browser on the built preview (port 8791): inbox, training session page and e-mail settings looked at as coordinator and administrator.
- Found and fixed during verification: `useAction` erased messages set from a response (training decision, reminders, e-mail settings save, and the existing instrument-certificate message).
- Not covered by an end-to-end browser run: the "403 client_portal_retired" message for a former portal account that still has a password (the demo contacts have none); it is covered by `backend/test/login-portals.test.ts`. No real Gmail connection was tried (not authorized).

## 11. Open organizational inputs

These need the company's own decision or material; the system does not invent them:

1. The real company sender address, sender name and reply-to, and authorization to send real e-mail (`BSP_EMAIL_ALLOW_REAL`, OAuth client in the company's Google Cloud project).
2. The approved completion-form template (the current PDF is a labelled system baseline).
3. The real training catalogue, fees, venues and any recognition statements (none are claimed).
4. Who holds requester, approver and receiver designations at each client, with the client's memo or letter as basis.
5. The P4 decision in §8.
