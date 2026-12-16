# 34 — Communication center (Messages) and the company Gmail connection

Provider staff handle all client e-mail in one place. Clients have no portal and no account. They reply from
their normal e-mail, and the reply comes back into the CMMS.

## 1. What changed

| Before | Now |
|---|---|
| Messages were reachable only from inside each record. | **Messages** in the sidebar (Coordinator, Service manager, and the former Commercial and Operations roles). It has Inbox, Unassigned, Drafts, Sent, Failed, All messages and Templates. You can search by client, request, job, quotation, inquiry, subject or text. |
| Three different composers: a request dialog, an inline form and a quotation form. | **One composer**, a side sheet that fills the screen on phones. The Messages center and every record button ("Message client", "New message", "Send by e-mail", "Reply") open the same sheet. It writes to the same `correspondence` table, so there is never a second conversation. |
| Replies were typed in by staff. | With a **Gmail connection that can read replies**, they are imported every minute and linked by e-mail identifiers. "Record a reply" remains for replies that arrive somewhere else. |
| Gmail was used for sending only (`gmail.send`). | The connection uses `gmail.send` and `gmail.readonly` (reading can be switched off). The connection always shows one honest state (§3). |
| A failed message could be retried only by an administrator. | The author or a coordinator uses **Send again**. It is the same message with the same Message-ID, and every attempt is kept (`email_attempts`). **Copy to a new draft** lets them fix an address. |

Code:
- Backend:
  - `backend/migrations/030_communications.sql`
  - `backend/src/core/gmail-state.ts`
  - `backend/src/core/gmail-sync.ts`
  - `backend/src/modules/communications.ts`
  - Changes in `core/mail.ts`, `modules/email.ts`, `app.ts` and `main.ts`
- UI:
  - `views/CommunicationsView.vue`
  - `components/comms/ComposerSheet.vue`
  - `components/comms/RecordPicker.vue`
  - Changes in `MessagesPanel.vue`, `CorrespondencePanel.vue`, `EmailSettingsView.vue` and `JobDetailView.vue` (Send by e-mail now opens the composer with that revision ticked)

## 2. Rules (enforced by the server)

- **A message belongs to a record.** The record is a service request (optionally one of its jobs or quotations), an inquiry or a training registration. The record decides the client.
- **Recipients.**
  - The composer suggests the contacts of that client.
  - An address that belongs to a contact of **another** client is refused.
  - An address in no contact list is allowed and is marked in the composer.
- **Attachments.**
  - Only current issued revisions of the same client and the same service request can be attached. Several reports can go in one e-mail.
  - Supporting files are sent only when ticked.
  - A superseded or withdrawn revision is refused.
- **Delivery.**
  - A document counts as delivered by e-mail only when the mail service **accepted** the message. "Queued" and "failed" never count.
  - The message view shows, for each document and revision, what this e-mail means for its delivery.
  - An amended document is a new revision and needs its own delivery. The earlier revision's e-mail does not cover it.
  - Earlier attempts and earlier deliveries stay in the history (see docs/30).
- **"Sent" is not "received" or "read".** The UI says so on the review step and in the message view.
- **A reply is only a message.**
  - It never approves a quotation, accepts results or closes a job. Those decisions are recorded on the record, as before.
  - There is a test for this: a reply that says "we approve … please close the jobs" leaves every status unchanged.
- **Drafts never send.** Closing a composer with unsaved changes asks: Keep editing, Discard changes, or Save draft.
- **Who.**
  - Messages follow the record rules: requests.manage, quotations.manage, jobs.close, jobs.assign or training.manage, within the person's client scope.
  - Only people with requests.manage see and link **Unassigned** mail.
  - Templates are edited by requests.manage or settings.manage.
  - Technicians, reviewers and signatories have no Messages page.

## 3. Connection states (Settings › Company e-mail and the Messages banner)

| State | Meaning |
|---|---|
| **Demo (test sink)** | Nothing leaves the computer. Sent mail is captured locally. Client replies can only be **simulated** (Messages → "Simulate client reply (demo)"). The simulator is refused on any server allowed to send real e-mail. |
| Not configured | No OAuth client ID or secret. |
| Configured · not authorized | The credentials are saved, but the company account has not been authorized. Mail waits in the outbox. |
| **Sending only** | Authorized with `gmail.send` only, or "Read client replies" is off. Replies must be recorded by hand. |
| **Fully synchronized** | Authorized with send and read permission. Replies are imported every minute (and by "Check for replies"). |
| Sending · reading failed | The last synchronisation failed. It is retried every minute. |
| **Disconnected** | Google refused the stored authorization (revoked, expired or password change). Queued mail waits and is retried after **Reconnect**. Nothing is lost. |
| Off | Company e-mail is switched off. |

## 4. Matching replies (no subject matching)

An incoming message is linked to a conversation only by:
1. its `In-Reply-To` or `References` naming a `Message-ID` that this system sent. Every outgoing message gets a stable Message-ID that is kept across retries.
2. a Message-ID of an earlier linked message in the conversation;
3. the **Gmail thread id** of a known conversation. Replies sent from here carry `In-Reply-To`, `References` and the thread id, so Gmail keeps them in one thread.

Safety:
- If the sender is a contact of a **different** client, the message is not linked. It goes to **Unassigned** with the reason.
- If nothing matches, the message goes to **Unassigned**. A record number in the subject is shown only as a suggestion.
- Linking an Unassigned message to another client's record needs a written reason, and the link is audited. Unrelated mail can be **set aside** (kept, not deleted).

Notifications:
- The person who sent the message being answered is notified.
- If nobody can be identified, the client's coordinators are notified.
- Unassigned mail notifies the coordinators.

Duplicates:
- The Gmail message id and the incoming Message-ID are unique.
- Copies of the system's own sent mail are recognised and skipped.
- A second synchronisation imports nothing twice.
- After a reconnect, the last 7 days are read again; duplicates are skipped.

Messages sent **directly from the Gmail account** inside a known conversation are recorded as "Sent from Gmail directly". They are never counted as document delivery. Unrelated mailbox traffic (for example newsletters) is not imported. Only mail that is linked, from a known client contact, or that mentions a record number is imported.

Attachments received from clients are kept apart (`email_inbound_attachments`). They are always downloaded, never shown in the browser, and are limited to 10 MB each; larger ones stay in Gmail and the message says so.

## 5. Google setup (cannot be completed locally)

1. In the company's Google Cloud project:
   - enable the **Gmail API**;
   - create an OAuth client of type *Web application*;
   - add the redirect URI shown in Settings › Company e-mail. It must be on the staff origin, for example `https://staff.<company-domain>/api/v1/email/oauth/callback`.
2. On the OAuth consent screen, use an **Internal** app (Google Workspace) so no Google verification is needed. With an External app, `gmail.readonly` is a *restricted* scope, which needs Google verification and a security assessment.
3. Server environment:
   - `BSP_PROFILE=production`, or `BSP_EMAIL_ALLOW_REAL=1` on an explicitly authorized server;
   - `BSP_SECRET_KEY` (encrypts the client secret and the refresh token);
   - `BSP_STAFF_WEB_ORIGIN`;
   - optionally `BSP_EMAIL_OAUTH_REDIRECT_URI`.
4. In Settings › Company e-mail:
   - choose Gmail API;
   - enter the sender address, client ID and secret;
   - keep "Read client replies" on;
   - save with your password;
   - click **Connect Google account…** and sign in to the **company** mailbox (the one used as sender).
5. Run a single API process: the outbox and the synchronisation run inside it. For several processes, move both to one scheduled worker.
6. Optional later improvement: Gmail push notifications (`users.watch` with Pub/Sub) instead of the 1-minute poll. This needs a public HTTPS endpoint and a Pub/Sub topic.

## 6. Demo and tests

- **Demo:** sign in as a coordinator → **Messages**. The banner says *Demo mode*.
  - Send a message from any request.
  - After about 30 s it shows Sent.
  - Use **Simulate client reply (demo)**: the reply is matched by In-Reply-To and appears in the Inbox.
  - In Unassigned, **Simulate a new client e-mail (demo)** shows the triage flow.
- **Backend:** `backend/test/communications.test.ts` covers:
  - composer context;
  - grouped reports with queued, failed, retry and the attempt history;
  - wrong-client recipient and wrong-request document;
  - reply linking that changes no status, notification, reply threading;
  - Unassigned with suggestion, client check, override reason and set aside;
  - amended revision;
  - search;
  - a **fake Google** end to end: send with thread id, sync with own copy skipped, reply matched by thread, direct send, newsletter ignored, second sync imports nothing, revoked authorization → disconnected → reconnect → the waiting message is sent;
  - the demo simulator refused when real e-mail is allowed.
- **E2E:**
  - `e2e/messages.spec.ts` (demo, built UI);
  - `e2e/journey.spec.ts` (quotation e-mail through the shared composer).

## 7. Layout conventions applied

- A **side sheet** is used for composing, editing and multi-step record work. Its header and actions stay in view and only the content scrolls. It is full screen on phones.
- A centred dialog is kept for short confirmations and small forms. `UiDialog` now also keeps its header and actions fixed while its content scrolls.
- No dialog opens on top of another. Confirmation steps (review and send, unsaved changes) happen inside the same sheet.
- Action placement:
  - the status or reason sits on the left of the footer;
  - Close or Cancel, then the secondary action, then the primary action on the right;
  - a disabled primary action says why.
- Checklist editor (Service checklists):
  - **Publish** now saves what is on screen first ("Save and publish"); before, edits made after the last save were left out;
  - closing with unsaved changes asks first;
  - the footer says what is missing (code or title).

## 8. Known gaps

- Inbound attachments can be downloaded but cannot yet be filed as record files (for example a PO as quotation evidence) with one click. Staff upload them on the record as before.
- There is no read receipt or delivery confirmation; this is by design.
- HTML e-mail is shown as text.
- Gmail push (Pub/Sub) is not implemented; the poll runs every minute.
- Messages are linked to service requests in the center's picker. Inquiries and training registrations are linked from their own pages.
