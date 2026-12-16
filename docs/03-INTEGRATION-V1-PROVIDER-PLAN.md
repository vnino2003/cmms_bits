# Provider ↔ Hospital CMMS integration: provider-side delta analysis and plan

Prepared on 6 December 2026 for the provider project (`cmms_service_provider`) only. It follows Section 16 (prompt) and Section 12 (work list) of `docs/HOSPITAL_PROVIDER_SHARED_INTEGRATION_HANDOFF.md` (verbatim copy, sha256 `d3036870…52d8f`).

**No integration code has been written.** This document is analysis and plan only. The old hospital project was read, not changed.

Counterpart: `cmms/docs/HOSPITAL_INTEGRATION_V1_PLAN.md` (read 6 Dec 2026, sha256 `d450e5f3…0eba3a`). Its §3 `integration-v1` proposal is the contract this plan **adopts as-is**. Where the provider side needs something that §3 does not define, it is listed in §3.3 below as a *reconciliation item*: a question for both sessions to agree on, not a change made by one side.

Labels:

- **[Fact]** checked in this repository's source.
- **[Proposal]** a design that still needs agreement.
- **[Assumption]** believed but not verified.
- **[Open]** needs an organisational decision.

---

## 1. Current state (evidence)

### 1.1 What exists and can be reused

| Area | Status | Evidence |
|---|---|---|
| Public inquiry → provider inbox → convert to request | **Existing** | `modules/intake.ts`; `002_public_intake.sql` `inquiries`, `inquiry_lines` |
| Verified client portal (requests, quotation decision, receipt, concerns) | **Existing** | `modules/requests.ts`, `quotations.ts`, `receipts.ts`; `client_authorities` |
| On-behalf encoding with actual requester ≠ encoder, channel evidence | **Existing** | `requests.ts` POST `/`, `ENCODED_CHANNELS` |
| Request origin recorded | **Partial** | `service_requests.channel` ∈ `portal, web_inquiry, phone, email, walk_in, contract_schedule`, plus `inquiry_id`. There is no `hospital_integration` value and no external reference. |
| Request idempotency | **Partial** | `service_requests.idempotency_key`, scoped per user. There is no sender/message dedupe. |
| Request lines, unknown-equipment snapshot, coordinator link/register | **Existing** | `request_lines.unknown_equipment` jsonb, `/:id/lines/:lid/link` |
| One job per authorized unit/service line | **Existing** | `service_jobs.request_line_id unique`; `createJobsForLines` |
| Quotation revision chain with lines, expiry, terms; decision bound to the exact revision | **Existing** | `quotations`, `quotation_revisions (quotation_id, rev_no)`, `quote_lines`, statuses incl. `superseded`/`expired` |
| Money as integer minor units | **Existing; matches contract** | `*_cents bigint` (PHP centavos); `vat_rate_bp` |
| Internal-only quotation fields kept out of the client view | **Existing** | `internal_notes`, internal approval columns; client payload trimming |
| Contract coverage as an alternative authorization | **Existing** | `contracts`, `/:id/authorize-by-contract` |
| Variation (extra work after FAIL) requires a new quotation | **Existing** | `quotations.is_variation`, `variation_job_id` |
| Visits, on-site/workshop custody events | **Existing** | `visits`, `custody_events` (`received_from_client`, `dispatched_to_client`, `returned_to_client`) |
| Client-visible vs internal job events | **Existing** | `job_events.client_visible` |
| Issued documents: number, revision, template revision, supersedes, sha256, issuer, status issued/superseded/withdrawn | **Existing; matches `artifact.released` metadata** | `documents`, `core/documents.ts` |
| Receipt bound to exact document ids, electronic or paper with signer/date and file | **Existing** | `receipts.document_ids`, `method in_app/paper`, `statement_hash` |
| Concerns/complaints against job/document | **Existing** | `complaints`, `/receipts/:id/concern` |
| Single-use hashed invitation with expiry (user invitations) | **Existing pattern** | `invitations` table |
| Housekeeping scheduler (one per process) | **Existing pattern** | `main.ts` `housekeeping` every 15 min |
| Audit log | **Existing, human-only** | `audit_logs.actor_user_id` (nullable), `data` jsonb |

### 1.2 What is missing

| Area | Status | Notes |
|---|---|---|
| Partner connections, pairing invitations, connection states | **Missing** | — |
| Service credentials (non-human identity), bearer auth separate from cookie sessions | **Missing** | All auth today is the `bsp_session` cookie plus the CSRF header |
| `/api/integrations/v1/` namespace | **Missing (free)** | Browser API is `/api/v1/*`; keep the two separate |
| Integration inbox (dedupe by connection + message_id), event feed with cursor, ack | **Missing** | — |
| External reference mapping (connection + external id ↔ local id, correlation) | **Missing** | — |
| Remote (asserted) human actor on decisions | **Missing** | `quotation_revisions.decided_by_user_id`, `receipts.acknowledged_by_user_id`, `complaints.raised_by` and `custody_events.recorded_by` all assume a local user; `complaints.raised_by` and `service_requests.encoded_by_user_id` are `not null` |
| Encrypted secret storage | **Missing** | Not needed for v1: the provider only *stores hashes* of the hospital's inbound credential and makes no outbound calls (§2.3) |
| Shared contract package and fixtures | **Missing (on both sides)** | No `contracts/` folder in either project |

### 1.3 Structural finding (important for "no duplicate engine")

**[Fact]** Business logic lives inside the Hono route handlers, which take a `CurrentUser`. Request creation exists **twice**: `requests.ts` POST `/` and the inquiry conversion in `intake.ts` (its own `insert into service_requests`). Quotation decision, receipt acknowledgment and concern are likewise route-local.

If the integration adapter added a third copy, it would be exactly the "duplicate engine" the brief forbids. The first coding step is therefore a behaviour-preserving extraction of these operations (§4, phase P1).

---

## 2. Provider-side design principles

1. **One workflow, several doors.** Every entry channel calls the same operations: public inquiry, client portal, coordinator on behalf, and hospital integration. Origin, source reference and actual actors are recorded; the states are the same.
2. **Integration is optional and per client.** With no active connection, nothing changes: the portal and public inquiry stay as they are (brief §13 test 24).
3. **The provider hosts and the hospital polls.** This matches the hospital plan: hospital commands go to `POST messages`, and the hospital reads `GET events`. As a result the provider makes **no outbound HTTP calls in v1**, so v1 needs no SSRF surface, no stored outbound secret and no webhook.
4. **Provider authority stays local.** Receiving validation, client/line mapping, quotation issuance, jobs, technical review, document issuance and provider closure are provider decisions. Hospital messages are commands that the provider validates, never instructions that bypass checks.
5. **Hospital authority is never exercised by the provider.** The integration never sends anything that says "release", "safe to use" or "close the hospital work order". `service_case.closed` is informational.
6. **Honest state.** A command returns its business result (`business_applied` or a `rejected` code). An event exists in the feed only after its business change commits.

---

## 3. Contract: adopt `integration-v1` §3 of the hospital plan

### 3.1 Adopted unchanged

- **Envelope:** `contract_version "1.0"`, `message_id` (ULID), `idempotency_key` (commands), `sender_system_id`, `recipient_system_id`, `connection_id`, `correlation_id`, `entity_revision`, `occurred_at` (RFC 3339 UTC), `data`.
- **Formats:** dates `YYYY-MM-DD` (Asia/Manila business date); money `{ amount_minor, currency: "PHP" }`. Provider `*_cents` maps 1:1.
- **Messages:**
  - `service_request.submitted` / `.received` / `.clarification_requested` / `.declined` / `.withdrawal_requested`
  - `quotation.issued` / `quotation.decision`
  - `visit.scheduled`, `custody.received`, `custody.returned`
  - `job.progress`, `artifact.released`, `receipt.submitted`, `concern.raised`, `service_case.closed`
- **Endpoints on the provider** under `/api/integrations/v1/`:
  - `POST pairing/proposals`, `GET pairing/proposals/:id`
  - `GET capabilities`, `GET health`
  - `POST messages`
  - `GET events?after=&limit=`, `POST events/ack`
  - `GET artifacts/:id/content`
  - `POST credentials/rotate`
- **Errors:** `{ "error": { "code", "message", "retryable" } }`. Codes: `unauthorized`, `forbidden_scope`, `identity_mismatch`, `unsupported_version`, `validation_failed`, `idempotency_conflict`, `stale_revision`, `not_found`, `rate_limited`, `unavailable`.
- **Delivery states:** `queued → transport_accepted → business_pending → business_applied | rejected`, plus `retrying` and `attention_required`. These are mainly hospital outbox states; on the provider they are the inbox `result`.

### 3.2 How provider records map to the contract

| Contract | Provider record |
|---|---|
| shared case (`correlation_id`) | `service_requests` row + `external_refs` (entity `service_request`) |
| request line | `request_lines` (one external line id each) |
| unit identity snapshot | `request_lines.unknown_equipment` until linked to `client_equipment`; mapping kept in `external_refs` (entity `equipment`) |
| `quotation.issued` (`quotation_id`, `revision`) | `quotations.number` + `quotation_revisions.rev_no`, `quote_lines`, `valid_until`, terms/scope/exclusions/turnaround, subtotal/VAT/discount/total. **Never** `internal_notes`, internal approval data or costing. |
| `quotation.decision` | the same operation as the portal decision, on the exact revision; `decision_method = 'integration'` |
| `visit.scheduled` | `visits` (date, site) and the jobs it groups |
| `custody.received` / `custody.returned` | `custody_events` `received_from_client` / `returned_to_client` |
| `job.progress` | a shared line status from `service_jobs.status` (table below), plus `job_events` where `client_visible` |
| `artifact.released` | `documents` (number, revision, kind, template_revision, job, issued_by name/role, issued_at, sha256, `supersedes`) |
| `receipt.submitted` | `receipts` acknowledge or concern for the exact `document_ids`; `method = 'integration'` |
| `concern.raised` | `complaints` linked to the job/document |
| `service_case.closed` | request `completed` once all jobs are closed (informational only) |

**[Proposal]** Shared line status in `job.progress`, so internal states do not leak:

| Provider `service_jobs.status` | shared `line_status` |
|---|---|
| ready_to_schedule | `authorized` |
| scheduled | `scheduled` |
| in_progress, returned_for_correction, awaiting_review | `in_progress` (no review or correction detail) |
| on_hold | `on_hold` (the client-facing hold reason only) |
| reviewed | `awaiting_document` |
| closed | `completed` |
| closed_with_exception | `closed_with_exception` (with the client-visible reason) |
| cancelled | `cancelled` |

The outcome (pass/fail/…) is sent **only** with the released artifact, never from a draft result.

### 3.3 Reconciliation items (to agree with the hospital session before freezing)

These are gaps in the hospital §3 proposal that the provider workflow needs. They are listed here so neither side invents them alone.

1. **Missing H→P command `service_request.clarification_response`.** The provider has `needs_clarification` and the portal `/:id/respond`; the hospital list has `clarification_requested` but no way to answer it.
2. **Missing P→H event `service_request.withdrawal_acknowledged`** (and `.withdrawal_refused` when custody or work is underway). It is named in the hospital text but missing from the table.
3. **`quotation.decision` outcomes:** `accept | decline | revision_requested`. The provider supports all three, while the hospital text implies only approve/decline. Also add an optional `po_reference`, and `basis` (`approval_limit`, `purchase_order`, `signed_quotation`) with an evidence file manifest.
4. **Missing P→H event `artifact.withdrawn`.** The provider can withdraw an issued document (`documents.withdrawn`), and the hospital must not keep relying on it. Supersession alone already travels as `supersedes`.
5. **Missing P→H event `quotation.expired` / `quotation.superseded`,** so the hospital stops showing an old revision as decidable.
6. **`receipt.submitted` outcome:** `acknowledged | concern` (the provider receipt statuses). Paper evidence travels as a file manifest with sha256, signer name and signed date.
7. **File transfer H→P.** The contract has no upload path, but the hospital sends attachments with requests and signed receipt forms. Proposal: `POST files` (multipart, max 10 MB, PDF/JPEG/PNG/WebP, sha256 checked), returning a `file_ref` that is used in the next command's manifest. Same limits as the public intake.
8. **Unit identity snapshot fields** (hospital §7 item 10): asset no., name, manufacturer, model, serial, department name. The provider maps asset no. to `asset_tag`. Agreed.
9. **Cursor format.** An opaque string, internally a per-connection monotonic sequence, plus `limit ≤ 200`. `POST events/ack` with the last processed cursor. Events stay replayable until acked plus a retention window.
10. **Credentials.** v1 needs only the **hospital→provider** direction, because the provider never calls the hospital. That is one opaque bearer token per connection. The provider stores only its hash; the hospital stores it encrypted (its `SecretBox`). Rotation runs `credentials/rotate` with an overlap window, proposed at 24 h. If a callback mode is added later, it gets its own credential.
11. **Remote actor assertion** in decisions/receipts/concerns: `{ name, designation, external_user_ref, authority_basis }`, recorded as an assertion. The connection's agreed client designation decides whether the provider accepts it (open policy, item O2).
12. **`capabilities`** response lists the supported `contract_version`, message types, file limits and the poll interval hint.

Once both sides agree, a neutral folder `contracts/integration-v1/` is created with the same content in both projects: `CONTRACT.md`, JSON Schemas, fixtures, and a `CHECKSUM` (sha256 of the folder). Contract tests validate the fixtures in both projects. Any change makes a new folder revision.

### 3.4 Hospital answer (6 Dec 2026) and provider position

The hospital session answered all 12 items in `cmms/docs/HOSPITAL_INTEGRATION_V1_PLAN.md` §3.3–3.8. None were rejected; several were modified or extended.

**Provider position: all of the hospital's modifications are accepted:**

- `in_reply_to` with no scope change in the clarification response
- `reason_code` + expected return date on `withdrawal_refused`
- the `quoted_total` echo with `quotation_mismatch`
- `quotation_not_decidable`
- `contract_covered` as a basis
- receipt as acknowledgment of provider deliverables only
- the 24 h `file_ref` expiry and 30-day retention after ack (replacing my 180-day proposal)
- `cursor_expired`
- the one-time pickup secret for credential pickup
- `capacity` in actor assertions
- the extended `capabilities`
- `portal_decisions_allowed = false` as the v1 default
- reserved `quotation.decision_recorded` / `receipt.recorded`

**Clarifications the provider adds.** They are written into the contract draft and marked for hospital confirmation before the freeze. None changes a hospital decision.

| # | Clarification | Why (provider workflow) |
|---|---|---|
| C1 | **Service enum.** Contract value `corrective` = provider `repair`; `pm`, `calibration`, `inspection` are identical. Provider `other` is not sendable in v1. | Provider `SERVICE_TYPES` uses `repair` and has `other` |
| C2 | **Authorization basis visible to the hospital.** `job.progress` with `line_status: authorized` carries `authorization: { basis: quotation, quotation_id, revision }` or `{ basis: contract, contract_ref }`. | The provider can authorize lines from a contract in force without a quotation (`authorize-by-contract`). Without this, the hospital would see "authorized" with no basis, so its financial control could not check it. |
| C3 | **Meaning of `contract_covered` in `quotation.decision`.** The provider records it as the client's stated basis for accepting *that* quotation revision. It does **not** make the provider treat other lines as contract-authorized. | Keeps the two authorization paths distinct |
| C4 | **Command results can be `business_pending`.** `POST messages` returns `business_applied`, `business_pending` (accepted, awaiting a provider person) or an error. The final result arrives as an event that names `in_reply_to`. Pending cases in v1: `withdrawal_requested` after any line is authorized (the coordinator decides → acknowledged/refused). | Today a portal withdrawal is refused once work is authorized; for connected cases the provider decides instead of refusing outright |
| C5 | **`receipt.submitted` exact set.** One receipt per `line_ref`. The artifacts listed for a line must equal that line's pending receipt document set (`artifact_id` + revision). `units_returned: true` only where custody was held. A mismatch returns `validation_failed` with field details. | Provider `receipts` bind one job to an exact `document_ids` set |
| C6 | **Changed visit dates.** Sent as `visit.scheduled` with a higher `entity_revision`, plus `previous_date` and `status: scheduled | moved | cancelled`. No new message name. | Provider visits can be moved; the hospital list has only `visit.scheduled` |
| C7 | **Site reference.** `site_ref` is agreed at pairing (the connection scope lists the allowed `site_ref`s). Requests must name one of them, otherwise `forbidden_scope`. | Provider sites are per client org; free-text sites cannot be validated |

**Contract draft written (6 Dec 2026).** `contracts/integration-v1/` contains:

- `CONTRACT.md` (status `1.0-rc1`, **not frozen**)
- 34 JSON Schemas
- 58 fictional fixtures: a 20-message journey, 11 other branches, 10 HTTP examples, and 17 inputs that must be rejected
- the dependency-free `tools/verify.mjs`
- `CHECKSUM`

`node contracts/integration-v1/tools/verify.mjs` passes, with digest `7ee7da466465b6a46b8e1bcb3f2266f54e60dfa0ad5954774dc6f8f9a97650af`.

The contract freezes when the hospital confirms C1–C7 and the identical folder in the hospital project prints the same digest.

**FROZEN (6 Dec 2026).**

- The hospital confirmed C1–C7 (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.9).
- `cmms/contracts/integration-v1/` is byte-identical to this project's copy (`diff -rq`), and `verify.mjs` passes in both.
- Frozen digest: `7ee7da466465b6a46b8e1bcb3f2266f54e60dfa0ad5954774dc6f8f9a97650af`.
- The folder is not edited from now on. Any change is a new revision.
- **When git is used:** add `contracts/** -text` to `.gitattributes`.
- Change requests, open questions and next actions are tracked in `contracts/COORDINATION.md`.

**Provider-only rules (no contract change).** For `hospital_integration` requests, provider staff cannot add lines (scope stays with the hospital's frozen snapshot). Provider staff may cancel a pending line with a reason, which emits `job.progress` `cancelled` for that `line_ref`. The provider `integrations.manage` permission is local; the hospital's `integrations.partners` is theirs.

### 3.5 Hospital response to the post-freeze notes (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.10, read 6 Dec 2026)

| Provider note | Hospital response |
|---|---|
| Frozen at `1.0-rc1`, digest `7ee7da46…650af` | Accept. The hospital adapter will pin this digest. |
| 1.1 candidate: receipt for a returned unit without an artifact | **Accept as a 1.1 candidate only, not in 1.0.** Hospital's written shape (additive): `artifacts` may be empty **only when** `units_returned = true`. |
| `contracts/** -text` in `.gitattributes` | Accept, added only when the hospital repo is committed and the user authorizes it |
| Provider cannot add lines to a `hospital_integration` request | Accept |
| Provider may cancel a pending line → `job.progress` `cancelled` | Accept. The hospital shows it as a shared event and notifies the referral owner; the hospital work order is not cancelled. |
| Local permissions (`integrations.manage` / `integrations.partners`) | Accept |
| Noted inconsistency: O5 said 180-day retention | Corrected in §7 below to the frozen contract value (30 days after ack) |

### 3.6 Provider response to CR-001 (1.1 candidate; **not agreed, not implemented**)

> **Superseded by §3.7.** The hospital changed condition 1 and chose the return-slip route (§3.11), so CR-001 is deferred and replaced by CR-003. This section is kept as history.

**Provider position:** the provider accepts the direction as a 1.1 candidate, on the conditions below. This is not agreement on final 1.1 text. The 1.0 contract stays in force, and neither side may send an empty `artifacts` list until a 1.1 folder revision is agreed, published and verified in both projects.

**[Fact] What the provider has today:**

- A `receipts` row is created only when a document is issued (`core/documents.ts`, one receipt per issued set, `document_ids` + `includes_equipment`).
- Recording `returned_to_client` (`modules/jobs.ts`) only sets `includes_equipment = true` on a pending receipt. If no document has been issued yet (e.g., unit returned unrepaired after a cancelled line or a withdrawal), **no receipt exists**, so a unit-only acknowledgment has nothing to attach to.
- Every `returned_to_client` already issues a receiving/return slip document (`issueReceivingSlip`).

**Provider conditions for the 1.1 text** (to be confirmed by the hospital before drafting):

1. An empty `artifacts` list is valid only when `units_returned = true` (hospital shape) **and** the provider has recorded `returned_to_client` for that `line_ref`, **and** no issued document for that line is awaiting receipt. If documents are pending, the C5 exact-set rule still applies, so returns and documents are acknowledged together. Otherwise → `validation_failed`.
2. A unit-only acknowledgment records receipt of the **unit only**. It never satisfies a document receipt and never closes the provider job by itself.
3. *Open question for the hospital (Q3):* the provider already issues a return slip at `returned_to_client`. Should 1.1 instead let the hospital acknowledge that slip as the artifact (it would need `custody.returned` to carry an optional `document`, as `custody.received` already does)? Or keep the empty-artifacts shape?

**Provider work implied, only if 1.1 is agreed:** create an equipment-only receipt (`document_ids = '{}'`, `includes_equipment = true`) when a unit is returned with no pending receipt, plus tests. Nothing has been built.

---

### 3.7 Assessment of the hospital's §3.11 proposal (return slip as `receiving_slip`), 6 Dec 2026

**Hospital proposal** (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.11):

1. Publish the return slip through `artifact.released` as `receiving_slip`.
2. The hospital acknowledges the slip with `units_returned = true`.
3. Service reports and certificates keep their own pending acknowledgment.
4. Issuing another document must not silently close an unrelated pending receipt.

The hospital calls this a "required reading of C5, no text change" and recommends deferring CR-001.

#### Verdict: CHANGE. Accept the intent; reject "no text change"

The intent is right and the provider accepts it:

- The unit return and the documents are separate facts, acknowledged separately.
- Acknowledging one never acknowledges the other.
- Nothing closes an unrelated pending receipt.

But measured against the **exact frozen 1.0 text, schema and fixtures**, it is not an interpretation. It changes the meaning of C5 and of a frozen valid fixture, and 1.0 has no way to identify the intended set. It therefore needs a coordinated contract revision (CR-003 below), not a note in COORDINATION.

**Contract evidence (frozen digest `7ee7da46…650af`):**

| # | Frozen 1.0 says | Why the proposal changes it |
|---|---|---|
| E1 | `CONTRACT.md` §5.1, `receipt.submitted`, [C5]: *"Per `line_ref`, the artifacts must equal exactly **that line's pending receipt set** (every document id and revision), and `units_returned` may be true only where the provider held custody"* | The singular "that line's pending receipt set" with "every document id" means **one** set per line containing **all** pending documents. The proposal needs **several concurrent sets per line** (an equipment set and a document set), with a receipt matching only one. Under the frozen wording, a receipt naming only the slip while a report is pending fails "every document id". |
| E2 | Frozen valid fixture `fixtures/valid/journey/19-receipt.submitted.json`: line `hl-2` acknowledges `artifacts: [a-sr-0002]` (the service report) **with `units_returned: true`**; fixture 18 `custody.returned` publishes no slip | 1.0 defines the bundled meaning: the unit return is acknowledged *together with* the document set. Under the proposal, `units_returned: true` belongs to the slip set, so this same frozen-valid message would become a business error. A message whose validity flips is a meaning change. |
| E3 | `CONTRACT.md` §5.2: `custody.received` carries `document` (receiving slip); `artifact_kind` has a single `receiving_slip` value; `artifact.released` has no custody direction | The provider issues a `receiving_slip` at **both** intake (`received_from_client`) and return (`returned_to_client`). In 1.0, `artifact.released kind: receiving_slip` cannot say whether it is the intake slip (needs no client receipt) or the return slip (the unit acknowledgment). The hospital could acknowledge an intake slip with `units_returned: true` and nothing in 1.0 rejects it on contract grounds. |
| E4 | `receipt.submitted` schema: `receipts[]` items `{line_ref, artifacts (minItems 1), units_returned}`; nothing marks which artifacts require receipt or how they group | The hospital cannot know set boundaries. If a line has a certificate and a report released separately, 1.0 gives no rule on whether they are one set or two. |
| E5 | `CONTRACT.md` §5.1 rule "Silence is never a receipt" and §5.3 "One line's status never implies another line's" | Compatible with the proposal, but the bullet "issuing another document must not silently close an unrelated pending receipt" is **not stated** in 1.0. It would become a new normative rule. |

#### 1. Accept / change / reject

**Change.**

- **Accepted:** separate equipment-return and document acknowledgments; slip published as `artifact.released`; never silently closing an unrelated set; not adding `document` to `custody.returned` (the hospital's rejection of that variant stands).
- **Rejected:** treating this as a C5 reading with no text change, because of E1–E5.
- **Proposed instead:** CR-003, a coordinated revision `1.0-rc2`.

#### 2. Are concurrent separate receipt sets already permitted?

**No, on every level:**

- **Contract.** E1 (singular set, every document id) and E2 (bundled fixture) assume one set per line. E4 means the sets cannot be identified.
- **Provider code [Fact]:**
  - `core/documents.ts` `issueJobDocument` closes **every** pending receipt of the job as `closed_without_receipt` ("Superseded by a newer issued document") before inserting the new one. So there is at most one pending set per job, and an unrelated set *is* silently closed today.
  - `modules/jobs.ts` custody `returned_to_client` merges the return into the pending document receipt (`includes_equipment = true`) and gives the return slip **no** receipt.
  - The job-closure gate (`jobs.ts`) reads only the **latest** receipt (`order by requested_at desc limit 1`). With concurrent sets, it could close a job while an older set is still pending.

#### 3. Required provider model and refactor changes

These are part of P1/P2, built only after CR-003 is agreed. **One engine:** they apply to the portal too.

| # | Change | Where |
|---|---|---|
| R1 | `receipts` gains `set_kind` (`documents` / `unit_return`), `custody_event_id` (for `unit_return`) and a per-connection external `set_ref` (via `external_refs`). Several pending sets per job are allowed. `includes_equipment` stays for history but is no longer merged. | `003` migration |
| R2 | `returned_to_client` creates a `unit_return` set `{document_ids: [return slip], custody_event_id}`. It does not touch document sets. | `jobs.ts` custody op |
| R3 | Issuing a document creates its own `documents` set. An **amendment** closes and replaces only the set that contains the superseded document (`closed_without_receipt`, reason "superseded by Rev n", linked to the replacement). Unrelated sets are untouched. | `core/documents.ts` |
| R4 | Intake slips (`received_from_client`) create **no** receipt set and are never acknowledgeable | `jobs.ts` |
| R5 | The job-closure gate requires **every** set of the job to be resolved (`acknowledged`, or `closed_without_receipt` with a recorded exception or supersession), not the latest one | `jobs.ts` close |
| R6 | Acknowledge, concern, paper and close-without-receipt act on one set by id, plus the integration path by `set_ref`. List and PDF form are per set. | `receipts.ts`, `ops/` |
| R7 | Event emission: `artifact.released` carries the receipt-set marker for receipt-requiring artifacts (CR-003) | P6 |
| R8 | **Portal behaviour change** (all clients, not only connected): workshop units get their own return acknowledgment separate from documents. The user's direction is to apply it to portal and integrated clients alike (Q5, §3.8), after CR-003 is agreed. | UI + e2e journey 2 (§3.8 PC1–PC14) |

#### 4. How a receipt identifies its intended set without ambiguity (CR-003 proposal)

Additive fields, plus C5 rewritten.

- **`artifact.released`** gains an optional `receipt_set: { set_ref, set_kind: "documents" | "unit_return" }`, present **only** when the artifact needs client acknowledgment. Rules:
  - The intake slip and quotation copies carry none.
  - The return slip carries `set_kind: unit_return`.
  - A certificate or report carries `set_kind: documents`.
- **`receipt.submitted`** `receipts[]` items gain a **required** `set_ref`. The item's `artifacts` must equal exactly the artifacts released with that `set_ref` (each `artifact_id` + `revision`). `units_returned` must be `true` iff `set_kind = unit_return`.
- The same `line_ref` may appear in several items **only** with different `set_ref`s.
- **C5 rewritten:** *"A line may have several pending receipt sets. Each `receipts[]` item names one `set_ref` and must list exactly that set's artifacts. Acknowledging or raising a concern on one set never changes another set. Issuing a document never closes a pending set except the one containing the document it supersedes, which is replaced."*
- **Fixtures:**
  - Journey 18–19 rewritten: return slip released → slip set acknowledged, and report set acknowledged separately.
  - New **invalid** fixtures: a set mixing the slip and the report; `units_returned: true` on a document set; a missing `set_ref`; an intake slip acknowledged.
  - New valid fixture: the slip set acknowledged while the report set is still pending.
- **Version:** `1.0-rc2`, a re-frozen 1.0 with a new digest. It is **not** `1.1`, because E1/E2 change meaning (not additive), and no adapter exists yet, so nothing deployed breaks. Both sides must re-verify and re-pin.
- **CR-001** (empty `artifacts`): **withdrawn / superseded by CR-003.** The return slip makes an empty list unnecessary, and the hospital already recommended deferring it.

#### 5. Tests proving that a slip acknowledgment acknowledges nothing else and closes nothing early

Provider backend tests, written with R1–R8 and run through both the portal and the integration paths:

| # | Test |
|---|---|
| T1 | Workshop job with a return-slip set and a report set pending; acknowledge the slip set → slip set `acknowledged`, **report set still `pending`**, and job closure refused with "Missing: Client receipt" |
| T2 | Acknowledge the report set first → unit return set still `pending`; job closure refused |
| T3 | Issue a new **unrelated** document (e.g., service report after the return) → the return slip set is unchanged (`pending`), not `closed_without_receipt` |
| T4 | Amend the certificate (Rev 1) → only the Rev 0 set is closed as superseded and replaced; the slip set and other sets are untouched |
| T5 | One receipt item mixing slip + report, or artifacts not equal to the named `set_ref` → `validation_failed`; nothing is acknowledged (all-or-nothing per message) |
| T6 | `units_returned: true` on a `documents` set, or `false` on a `unit_return` set → `validation_failed` |
| T7 | Attempt to acknowledge the intake slip → `validation_failed` (no receipt set exists) |
| T8 | Concern on the slip set → report set unaffected; concern recorded against the slip only |
| T9 | Job closes only after **all** sets are resolved; closure-without-receipt on one set needs its own recorded exception |
| T10 | Same set acknowledged twice (retry, or portal vs integration race) → one result; two different sets acknowledged concurrently → both succeed |
| T11 | Contract fixtures (rc2) validate; journey replay through the fake hospital gives the expected set states |

The existing tests and e2e journey 2 are updated for R8 only if the user approves Q5.

### 3.8 Q5: separate receipt sets for portal clients too (user direction, 6 Dec 2026)

**User's proposed direction:** apply the same separate receipt-set behaviour to portal and integrated clients, through **one business workflow**.

**Gate:** nothing below is built, and rc2 is not published, until the hospital agrees CR-003 (COORDINATION Q4). If the hospital rejects or changes CR-003, this section is revised to match the agreed contract first, so the portal and the API keep one meaning.

#### Receipt is not acceptance: what stays separate

| Record | Who | What it means | What it never means |
|---|---|---|---|
| **Unit-return receipt** (`unit_return` set, the return slip) | Client receiver (portal or hospital CMMS) | The client's organization physically got the unit back, with the accessories/condition as recorded on the slip | It does not accept the work or the result, does not acknowledge any report/certificate, does not return the unit to clinical use, and does not close the job |
| **Document receipt** (`documents` set) | Client receiver | The client's organization received these exact document revisions (number, revision, sha256) | It does not agree with the result (concerns stay open to the client), does not technically accept the work, and does not clinically release the unit |
| **Provider technical review** | Provider reviewer | The provider's own review of the result before issuance | It is never done by the client and never implied by any receipt |
| **Hospital internal acceptance / clinical release** | Hospital only (its CMMS `awaiting_acceptance`, `assertReleasable`) | The hospital's own decision | It is never sent, recorded or implied by the provider (contract §1, §3.8) |

Each kind of receipt keeps its own stored statement text and hash, so a record always shows what the person actually confirmed.

#### Required portal changes (PC1–PC14)

These are the client portal plus the provider's "Custody & receipts" screens, using existing CMMS components (no redesign).

| # | Change | Today [Fact] |
|---|---|---|
| PC1 | **Receipts page:** two card types. **"Returned unit"** shows the unit, return slip number/revision/sha256, return date, and accessories/condition as recorded. **"Documents"** is unchanged in content. The page title becomes "Receipts" (not "Document receipt"). | `ReceiptsView.vue` shows one card per receipt, with "· includes return of the unit" appended |
| PC2 | **Two statements** replace the combined one. *Unit return:* "I confirm my organization received the unit listed on this return slip. This is receipt only; it is not acceptance of the work or results and does not return the unit to clinical use." *Documents:* the current text without "equipment and/or". Earlier receipts keep their stored statement. | `RECEIPT_STATEMENT` covers "equipment and/or documents" (`shared/src/domain.ts`) |
| PC3 | Acknowledge binds to exactly one set (the slip for a unit set; every listed document for a document set). The existing confirm-each-item check stays. | Per receipt id, with `confirm_document_ids` |
| PC4 | **Concern per set**, with its own prompt: "Problem with the returned unit (e.g., missing accessory, damage)" vs "Problem with the documents". A concern on one set leaves the other pending. | One concern box per receipt covering "documents or the unit" |
| PC5 | **Paper form per set:** a return form (unit, slip no., accessories, condition, signature) and a document receipt form (current) | One `form.pdf` per receipt |
| PC6 | Close-without-receipt per set, each with its own reason (reminders first, as now) | Per receipt |
| PC7 | **Job detail:** receipts grouped by set kind. The closure checklist lists each unresolved set ("Unit return receipt", "Receipt of CAL-…") instead of one "Client receipt" line. | `JobDetailView.vue` lists receipts; closure gate reads the latest receipt only |
| PC8 | **Dashboard tiles:** client gets "Returned units to confirm" + "Documents awaiting receipt"; provider "Receipts pending" counts both kinds | One "Documents awaiting receipt" / "Receipts pending" count |
| PC9 | **Notifications:** "Unit for job … returned. Please confirm receipt of the unit" (no mention of documents); the document notification is unchanged | The return notification asks to confirm the merged receipt |
| PC10 | Reminders and exception timing per set (`receipt_reminder_days`, `receipt_exception_after_days`), with kind-specific wording | Already per receipt row |
| PC11 | Cal guided text for `client-receipt` and `custody` explains the two kinds and that neither is acceptance | Current text covers documents only |
| PC12 | **Legacy data:** receipts created before the change (including pending ones with `includes_equipment = true`) stay as they are and are shown as "Documents and unit (earlier format)". History is never split or rewritten. | — |
| PC13 | On-site jobs have no custody, so no unit-return set. They still get one **document set per issued document**: a new document no longer closes an earlier pending one (§3.9 check 3). | Issuing a document closes earlier pending receipts |
| PC14 | **Tests:** T1–T11 (§3.7) through the portal path. e2e journey 2 updated, plus a new e2e: workshop job → return slip acknowledged while the certificate is still pending → job not closable → certificate acknowledged → job closes. | e2e journey 2 checks one combined receipt |

**Order (after CR-003 agreement and the user's go):**

1. P1 shared operations.
2. R1–R7 in the shared receipt operation.
3. PC1–PC14 on top of the same operation.

The integration adapter (P4–P6) calls the same operation later. There is never a portal-only or API-only receipt path.

### 3.9 Hospital §3.12 (Q4 answered): CR-003 accepted with changes A–E. Provider answer, 6 Dec 2026

**[Fact] Hospital position** (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.12):

- It accepts CR-003 as `1.0-rc2` (not 1.1) and withdraws its "no text change" claim on E1–E3.
- It asks for changes A–E and adds fixtures and its own tests HR1–HR14.
- It takes no position on Q5.

**Provider verdict:** all of A–E are **accepted**. Clarifications S1–S8 are added as rc2 candidate text, marked for hospital confirmation. With A–E agreed, the candidate is drafted in a **separate** folder, `contracts/drafts/integration-v1-1.0-rc2/`:

- candidate digest `480ca802768a461ed1d895bf055a09837bc53a8ee384b16080ca7747e58692cd`;
- 77 fixtures, `verify.mjs` OK;
- **not frozen**.

rc1 (`7ee7da46…9a97650af`) is untouched and still the only valid contract.

| # | Hospital change | Verdict | Provider evidence / addition |
|---|---|---|---|
| A | Membership fixed when announced; `artifact_count` | **Accept** | Matches the provider model: one `receipts` row per set, with `document_ids` fixed at creation (`core/documents.ts`, `issueJobDocument`). **S1** spells out what "complete and consistent" means (below). Schema: `receipt_set.artifact_count` 1–20, const 1 for `unit_return`. |
| B | `receipt_set.line_ref` required | **Accept** | Provider jobs are per line, so a set is always one job's. **S1** adds: `artifact.released.line_ref` is required when `receipt_set` is present and must be equal. The receipt item's `line_ref` must equal the set's (business fixture `set-line-mismatch`). |
| C | `replaces_set_ref`; receipt on a superseded set → `409 stale_revision` | **Accept** | Matches R3, where an amendment replaces only its own set. **S2:** same line and kind; the replacing set supersedes every artifact of the replaced set; superseded when the first replacing artifact is released. Business fixture `receipt-on-superseded-set`. |
| D | `service_case.closed.receipt_sets[]` with status and reason | **Accept, made stricter (S3)** | **Required** (may be empty) and lists **every** set ever announced, so a missing list can never be read as "nothing to report". `withdrawn` is added, because a withdrawn document (`artifact.withdrawn`) is not superseded and must not stay pending. `reason` is required for `withdrawn` and `closed_without_receipt`. |
| E | Normative "receipt only" sentence in C5 | **Accept verbatim** | Same rule as plan §3.8 ("Receipt is not acceptance") and `RECEIPT_STATEMENT`. Added: a `concern` is not a rejection decision about the work. |

**The four checks the user asked for:**

1. **How the hospital knows a set is complete and consistent** (S1, contract §5.4 rule 3). The set is complete only when all of these hold:
   - it holds `artifact_count` distinct artifacts with that `set_ref`;
   - all announcements repeat identical `receipt_set` values;
   - every file is fetched and its size and sha256 verified;
   - no member is withdrawn or superseded.

   Conflicting announcements are a provider defect → *attention required*. The hospital never guesses (matches its HR9).

   The schema checks shape (count, kind, line present, slip only in `unit_return`). Equality across announcements is a receiver rule, tested by the adapters.
2. **How every closed-without-receipt outcome becomes visible** (S3, S4). Visibility comes in two ways:
   - **At closure:** `service_case.closed.receipt_sets` is required and complete, with a reason.
   - **Before closure:** no new message type was added, as the hospital asked. Instead, **S4** makes a provider exception never lose a real receipt: a `receipt.submitted` on a `closed_without_receipt` set is applied as a late receipt, keeping the exception in history and reopening nothing.

   So a set still pending in the hospital is always safe to acknowledge. The only window is that the hospital learns the provider's exception at case closure, not when it happened. If the hospital wants it sooner, that needs a new event type (a rc3 question, not proposed now).
3. **Whether on-site document-only jobs also need per-set behaviour: yes** (S6).
   - On-site lines have no custody, so they never get a `unit_return` set.
   - But they do issue several documents and amendments, and today's model closes the earlier pending receipt when a new document is issued (E5). That is the same defect.
   - The rc2 journey uses hl-1 (on-site calibration) for the documents set plus amendment, and hl-2 (workshop) for the report and return-slip sets.
   - Portal PC13 changes accordingly: on-site jobs keep **document sets** per issued document; only the unit-return part does not apply.
4. **How connections tell rc1 from rc2** (S8).
   - Both use envelope `contract_version: "1.0"`, so the version alone cannot tell them apart.
   - rc2 adds a required `contract_release` to `GET capabilities` and to the pairing proposal. The provider refuses an unserved release (`unsupported_version`), and the connection is pinned to that release at activation.
   - The hospital adapter compares releases before any traffic. On a difference it stops and shows *attention required*, with no fallback.
   - rc1 and rc2 messages also fail visibly against each other: a missing `set_ref`, or `receipt_set` as an unknown property, both give `validation_failed`.
   - After the rc2 freeze, no implementation may claim rc1. No adapter or connection exists, so there is nothing to migrate.

**Other clarifications in the candidate:**

- **S5:** a receipt on an already decided set, from another message → `409 stale_revision`. A later problem goes through `concern.raised`.
- **S7:** all-or-nothing per message; a `set_ref` appears once per message.
- **verify.mjs:** now also checks `fixtures/business/*`. These are schema-valid messages that must be refused after replaying the listed journey (shape, references and error code). The contract editor's `--write` is unchanged.

**Additional provider model changes** (on top of R1–R8; built only after the rc2 freeze and the user's go):

| # | Change |
|---|---|
| R9 | A late receipt on a `closed_without_receipt` set is accepted (portal and integration), and the exception stays in history (S4) |
| R10 | Set status `withdrawn` when a member document is withdrawn and the set is not superseded (S3) |
| R11 | `external_refs` for `set_ref` (never reused); the `artifact_count` emitted equals the stored `document_ids` length |
| R12 | `service_case.closed` emitter lists every set with status and reason (P6) |
| R13 | Connection stores the pinned `contract_release`; pairing refuses others; capabilities returns it (P3, P4) |

**Fixtures in the candidate.** These cover the hospital's list plus the provider's:

| Type | Fixtures |
|---|---|
| Valid | Amendment with `replaces_set_ref` (16); unit-return set (19, 20); separate report and certificate receipts (21, 22); closure with all sets (23); closure with `closed_without_receipt` and `withdrawn` plus reasons; intake slip with no set; unit-return concern by signed form |
| Invalid | Missing `set_ref`; rc1 bundled receipt; set without `line_ref` / `artifact_count`; set artifact without `line_ref`; `unit_return` on a report; `unit_return` with 2 artifacts; `closed_without_receipt` without a reason; closure without `receipt_sets` |
| Business | Slip and report in one item; `units_returned` on a documents set; intake slip acknowledged; superseded set (`stale_revision`); line mismatch |

**Next:** the hospital reviews the candidate, confirms or changes S1–S8, copies the folder byte-identical, and runs `verify.mjs` (expected digest `480ca802…692cd`).

- If it agrees, both record the digest. rc2 is frozen and moves to `contracts/integration-v1/`, with rc1 kept as a superseded archive.
- If not, the provider issues rc3 in a new draft folder.

No freeze, adapter or provider model change happens before that, and not before the user's go.

### 3.10 Hospital §3.13 (review of rc2): L1, L2 and F1. Provider answer, 6 Dec 2026

**[Fact] Hospital:**

- Copied rc2 byte-identical and verified it: digest `480ca802…692cd`, no mismatch.
- Accepted **S1–S8**.
- Asked for **L1, L2 and F1** (text and fixtures only).
- Accepted that a provider exception is visible only at closure, for v1, with no new event.
- Added tests HR15–HR24.

| # | Request | Verdict | Exact rc3 wording (contract §5.4) |
|---|---|---|---|
| L1 | Defined result for a late receipt **after** `service_case.closed` | **Accept** | Rule 7: *"After case closure (timeline 2) [L1]. The set's live provider status becomes the receipt's outcome, and the exception stays in history. The case stays closed, and line final statuses do not change. The `service_case.closed` already sent is **not** rewritten or re-sent. **No event follows.** The `business_applied` result is the only confirmation."* Added: *"`receipt.submitted` is never refused only because the case is closed"*, and after closure the superseded / withdrawn / decided / unknown results are unchanged, so the hospital outbox can always classify the result. |
| L2 | Closure status of a set that got a late receipt **before** closure | **Accept, wording fixed** | Rule 6: *"[A late-receipted set] is listed with its **receipt status** (`acknowledged` or `concern`), never as `closed_without_receipt`. Its `reason` is required by this rule and is exactly `Late receipt after exception: ` followed by the original exception reason. `reason` is for display only. No receiver bases a decision on its text."* The change from the hospital's example is a fixed prefix, so both sides render it the same way, and a display-only rule so reconciliation never parses free text. The schema already allows `reason` on any status, so nothing new is needed. |
| F1 | Valid closure with an `acknowledged` set plus an exception reason | **Accept** | `fixtures/valid/scenarios/late-receipt-before-closure/03-service_case.closed.json` |

**The two timelines** (rule 7; same in the portal, plan §3.8, Q5 direction):

1. **Late receipt BEFORE case closure.**
   - **Final set status:** the receipt outcome (`acknowledged` or `concern`).
   - **The earlier exception is preserved** in two ways:
     - in provider set history: reason, who recorded it, when; it is never overwritten;
     - on the closure snapshot: `reason = "Late receipt after exception: <original reason>"`.
   - The receipt is recorded as late; nothing reopens.
2. **Late receipt AFTER case closure.**
   - Accepted (`business_applied`).
   - The set's live status becomes the receipt outcome, and the exception stays in history.
   - The **closure snapshot is never rewritten or re-sent.** The case and line final statuses stay closed.
   - **No event**; the command result is the confirmation.
   - It is not technical acceptance, work order closure or release (C5, rule 8).

**Reconciliation made consistent with both timelines** (new rule 9):

- **Consistent, no attention:**
  - closure `closed_without_receipt` while the hospital's own receipt for that set is applied, queued or retrying (timeline 2, or the closure-first race);
  - closure `acknowledged`/`concern` with the L2 reason, matching an applied receipt (timeline 1).
- ***Attention required:***
  - closure `acknowledged`/`concern` with no applied hospital receipt or a different outcome;
  - a missing or unknown set;
  - `superseded`/`withdrawn` the hospital never learned of.
- **Race between a receipt and closure:** the provider serializes them, so the result is exactly timeline 1 or timeline 2, and both reconcile cleanly.

This refines the hospital's S3 handling ("a status that contradicts the hospital's own applied receipt → attention"): `closed_without_receipt` next to an applied receipt is **not** a contradiction.

**Retry and race behaviour (all fixtures in the rc3 candidate):**

| Case | Expected |
|---|---|
| Late receipt before / after closure | `200 business_applied`, `duplicate: false`; set → `acknowledged`; after closure `events_after: []` |
| Same `message_id` again (lost response) | `200 business_applied`, `duplicate: true`; one state change |
| A different message for the same set after the late receipt was applied (second user, new id) | `409 stale_revision` (S5) |
| After closure, receipt on a superseded set | `409 stale_revision` (a closed case changes no rule) |
| Receipt and closure concurrently | Serialized: timeline 1 or 2; both valid under rule 9 |

**No new field, event, error code or status.** The only blocker test was "can the hospital classify the result and reconcile the snapshot?" Text and fixtures solve both. The verifier change (business fixtures may expect a defined success, with `given` for provider-internal state such as an exception closure, which no event shows) is tooling, not wire format.

**rc3 candidate:** `contracts/drafts/integration-v1-1.0-rc3/`.

- Digest `80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`, 90 fixtures, `verify.mjs` OK.
- rc1 (`7ee7da46…`, still the only valid contract) and the rc2 candidate (`480ca802…`) are kept unchanged and still identical to the hospital copies.
- **Not frozen.**

**Provider model and portal additions** (built only after freeze and the user's go):

- **R9 (refined):** a late receipt is accepted before **and after** case closure. The exception record is immutable. A `late` flag is kept on the receipt. After closure the job and case stay closed, and the closure snapshot and emitted event are never regenerated.
- **R12 (refined):** the closure emitter writes the L2 reason for late-receipted sets.
- **PC15 (portal, same workflow per Q5):** a client can still acknowledge (or raise a concern on) a set closed without receipt, before or after job closure. The job detail shows "Closed without receipt: <reason>", then "Late receipt on <date>". The job is not reopened.

### 3.11 rc3 frozen; sandbox milestone 1 (6 Dec 2026)

- **Frozen:** `1.0-rc3`, digest `80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`.
  - The user approved it, and both sides accepted it.
  - rc1 is archived at `contracts/archive/integration-v1-1.0-rc1/`.
  - The exact rc3 copy was promoted to `contracts/integration-v1/` and re-verified (90 fixtures).
  - No review is pending.
- **Sandbox milestone 1 is implemented on the provider side.** It covers:
  - pairing, with a credential issued once;
  - `service_request.submitted` into the same request workflow;
  - `service_request.received`, through events with ack;
  - dedupe of retries;
  - rejection of wrong credentials, identity or scope.
- **Proof:**
  - 9 backend tests;
  - a live run on port 8790 with a simulated hospital (14/14 PASS);
  - all existing tests still pass.
- **Details, fictional policy assumptions, joint-test steps, blockers and backlog:** `docs/04-INTEGRATION-SANDBOX-MILESTONE1.md`.
- **Phase mapping:** P2 (migration `003`), P3 (pairing/connections, API only), P4 (part: messages/events) and P5 (mapping) are partly done for this milestone. P1, P6 beyond `service_request.received`, and P7 are not done yet.

### 3.12 Admin page "Hospital Connections" (6 Dec 2026)

- **Done (backlog B1):** Administration → Hospital connections (`/admin/integrations`), permission `integrations.manage` checked on the server. It uses the same `/api/v1/integrations` operations as the CLI.
- **Added:**
  - migration `004` (last contact, rotation columns, invitation cancel, `integration_failures` without payloads);
  - the contract's hospital-initiated `POST credentials/rotate`;
  - invitation list and cancel;
  - connection detail, compatibility check, failed-item review, unit-mapping list and removal.
- **Not possible within 1.0-rc3:** a provider-initiated rotation. The alternative is revoke and pair again; the 1.x proposal is B9.
- **Proof:** 12 backend tests, a new e2e (two fictional hospitals) and all existing tests. Details: `docs/05-HOSPITAL-CONNECTIONS-ADMIN.md`.

## 4. Provider-side implementation plan (after the contract is frozen and implementation is authorized)

### P0: Contract freeze (shared)

- Agree on §3.3 with the hospital session, write `contracts/integration-v1/` and copy the identical folder into both projects.
- Add a fixtures test in `shared/` (Zod schemas generated from or checked against the JSON Schemas).

### P1: Extract operations (no behaviour change)

- New `backend/src/ops/`:
  - `createServiceRequest`, `respondToClarification`, `withdrawRequest`
  - `decideQuotation`, `recordClientAuthorization`
  - `acknowledgeReceipt`, `raiseConcern`
  - `emitCaseEvent` (stub until P4)
- They take an `Actor`:
  - `{ kind: 'user', user }`, or
  - `{ kind: 'integration', connection, assertion }`.
- Existing routes and the inquiry conversion call these operations, so the inquiry no longer has its own insert.
- **Gate:** the existing 39 backend tests and 3 e2e tests pass unchanged, plus a test that inquiry conversion and portal creation go through one function.

### P2: Additive migration `003_integration.sql`

- `partner_connections`:
  - `id`, `client_org_id` (verified client), `site_ids` (scope)
  - `partner_system_id`, `partner_label`, `state` (`pending_verification | pending_partner_approval | active | suspended | revoked`)
  - `scopes` jsonb, `approval_basis`, `verified_by/at`, `verification_note`, `activated_by/at`
  - `portal_decisions_allowed` (default false)
  - `last_seen_at`, `last_error`
- `partner_connection_events` (append-only, immutability trigger like the other records).
- `pairing_invitations`: `token_hash`, `client_org_id`, `scopes`, `expires_at`, `consumed_at`, `consumed_by_proposal`, `created_by`. Consumption is atomic: `update … where consumed_at is null and expires_at > now() returning`.
- `integration_credentials`: `connection_id`, `token_hash`, `hint`, `created_at`, `not_after`, `revoked_at`.
- `integration_inbox`:
  - `connection_id`, `message_id`, `idempotency_key`, `body_sha256`, `event_type`, `received_at`, `result`, `error_code`, `local_record`
  - unique `(connection_id, message_id)` and `(connection_id, idempotency_key)`
- `integration_events` (the feed): `seq bigint identity`, `connection_id`, `message_id` (ULID), `event_type`, `correlation_id`, `entity_revision`, `payload` jsonb (already filtered), `created_at`.
- `external_refs`: `connection_id`, `entity_type`, `external_id`, `local_id`, `relation`, `correlation_id`, `revision`; unique `(connection_id, entity_type, external_id)`.
- Column additions, nullable or defaulted, so existing rows are untouched:
  - `service_requests.origin` (`public_inquiry | client_portal | coordinator_on_behalf | hospital_integration`, backfilled from `channel`/`inquiry_id`) and `service_requests.connection_id`. `encoded_by_user_id` becomes nullable **only** with a check `origin = 'hospital_integration'`.
  - `quotation_revisions.decision_method` gains `'integration'`, plus `decided_remote_actor` jsonb and `decided_via_connection_id`.
  - `receipts.method` gains `'integration'`, plus `remote_actor` jsonb and `connection_id`.
  - `complaints.raised_by` becomes nullable with a check, plus `remote_actor` and `connection_id`.
  - `audit_logs.actor_connection_id`, so the system actor and the asserted human are distinguished (brief §13 test 23).
- New permission `integrations.manage` (provider admin). Activation additionally requires `clients.manage`, so the person who verified the client approves the relationship.

### P3: Connections and pairing (admin UI + API)

- **Provider side:** Administration → **Partner connections**. It reuses PageHeader, StateBlock, UiDialog, StatusBadge and the existing table styles; no new design.
  1. Choose a verified client org and sites, set the scopes, and record the approval basis.
  2. Generate the invitation. It is shown once, and the UI tells the admin to share it through an approved channel.
- **Pairing proposal:** `POST pairing/proposals`, sent by the hospital with the invitation and its system identity.
  - The provider validates the invitation, records the proposal as `pending_verification`, and **does not** activate.
  - The provider admin verifies the hospital identity independently, through a known contact and number. Then they activate, which issues the credential once to the hospital's polling call `GET pairing/proposals/:id`, and the provider stores its hash only.
- **Connection detail:** health/last seen, recent inbox results and rejects, rotate, suspend and revoke. Revoking stops commands, events and artifact fetches; history is kept.

### P4: Integration API (`/api/integrations/v1/`)

- A separate Hono sub-app: bearer auth only, no cookies, no CSRF exemption leak to `/api/v1`, 1 MB JSON cap, per-connection rate limit.
- On each call:
  - Check `recipient_system_id` / `sender_system_id` / `connection_id` against the authenticated connection; a mismatch returns `identity_mismatch`.
  - An unknown major `contract_version` returns `unsupported_version`.
- **`POST messages`:**
  - Insert into the inbox first, which gives dedupe: the same message returns the stored result, and the same idempotency key with a different body returns `idempotency_conflict`.
  - Then apply through **the P1 operations** in the same transaction. The result is `business_applied` with local references, or a `rejected` code.
- **`GET events` / `POST events/ack`:** cursor over `integration_events` for that connection only.
- **`GET artifacts/:id/content`:** only documents of that connection's client, sites and cases that are issued or superseded (a withdrawn one returns `not_found` with a reason event). It streams the file with `Digest`/sha256 and `Content-Length` headers. There are no URLs in events, only ids.
- **`POST files`** (if reconciled): the same validation as public uploads; files stay `integration_unverified` until they are linked to a command.

### P5: Mapping, no duplicates, coexistence

- **Inbound `service_request.submitted`:**
  - `correlation_id` is already mapped → return the existing request (no second case).
  - It is new → `createServiceRequest` with `origin = hospital_integration` and the connection's client and site. The `site` must be within the connection scope.
  - Lines:
    - A verified `external_refs` equipment map links the line directly.
    - Otherwise the snapshot is stored as `unknown_equipment`, the line is linked or registered by the coordinator (existing flow), and the decision is recorded as an `external_refs` mapping.
    - Serial+model matches are shown only as **suggestions**, never auto-linked, and never across clients (brief §13 test 12).
- **Cross-channel duplicates:**
  - On every new request, any channel, the coordinator sees "possibly related open requests" for the same client and equipment. The coordinator can link a request as related or decline it as a duplicate with a reason.
  - Distinct needs are never merged silently (test 11).
- **Portal for a connected client:**
  - The linked case is visible, with an origin badge "From your hospital CMMS" and the external reference.
  - Quotation decision and receipt buttons are replaced by "Decide in your hospital CMMS" unless `portal_decisions_allowed`.
  - If decisions are allowed, the same operation runs with the row lock and status check, so the first decision wins and the second gets `stale_revision`/409. That decision is emitted to the feed, so the hospital records the external decision (test 19).
- **Variation after FAIL:** only through the existing variation quotation → `quotation.issued` → `quotation.decision`. Integration cannot authorize scope (test 13).

### P6: Event emission (provider → hospital)

- `emitCaseEvent(q, requestId, type, payload)` is called inside the same transaction as the business change. It is a no-op when the request has no active connection.
- Emission points:
  - request received/clarification/declined/withdrawal decision
  - quotation issued/expired/superseded
  - visit scheduled/moved
  - custody received/returned
  - job line status change (§3.2 table)
  - document issued/amended/withdrawn
  - receipt/concern recorded via portal
  - case closed
- Payloads are built by whitelist functions, which reuse the client payload trimming (`CLIENT_HIDDEN_JOB_FIELDS`). They have tests asserting that no internal notes, costing, draft results, assignee details or other clients' data appear.

### P7: Provider UI additions (existing design only)

- **Request detail:** origin badge, external reference, connection name, and the last hospital message with its result.
- **Connection page:** failed/rejected inbox items with the error code; replay is not needed because the hospital resends.
- **Dashboard tile:** "Integration items needing attention", shown only when connections exist.
- **Cal:** one more guided topic, "Connected hospitals". Guided only.

### P8: Hardening

- Logs and audit store message ids, hashes and codes, never tokens or full payloads.
- Integration off or a partner unreachable leaves all existing flows unchanged.
- Suspension and revocation are checked on every call.
- The PostgreSQL migration is run on a real PG17 test DB, with a restore check (as already done for 001/002).

---

## 5. Provider-owned tests (mapped to brief §13)

A fake hospital client in the backend tests drives `/api/integrations/v1` with the shared fixtures. Separate test worlds stand in for two hospitals, and there is no real network.

| Brief §13 | Provider test |
|---|---|
| 1 | Fixture journey: submitted → received → quotation.issued → decision → job.progress → artifact.released (fetch + hash) → receipt.submitted → service_case.closed |
| 2 | Two connected hospitals: events, artifacts, direct ids and decisions are isolated per connection |
| 4, 5 | Invitation expiry, reuse, wrong client and concurrent redeem; an origin URL alone does not connect; the pending connection gets no records |
| 6, 7 | Wrong direction or scope, rotated/expired/suspended/revoked credentials; forged sender/client/line ids rejected |
| 8 | Duplicate message, same key with a different body, duplicate decision/receipt → one business result |
| 10 | Unsupported version, stale `entity_revision`, cursor retry and replay |
| 11, 12 | Portal + API same case not duplicated; two genuine requests not merged; same serial in two clients not auto-linked |
| 13, 14 | A changed quotation cannot reuse an old approval; extra work after FAIL needs a variation; 1 of 10 failing stays visible |
| 16, 17 | Released/superseded/withdrawn artifacts with exact hashes; revoked connection cannot fetch |
| 18–20 | Receipt on exact versions with an asserted actor; wrong/removed version refused; portal vs API race → one decision; silence ≠ receipt |
| 21 | Provider case closure emits informational only |
| 22, 23 | Deactivated contacts/technicians don't strand work; no tokens in logs; system actor vs human actor |
| 24, 25 | All existing tests pass with integration off; PG17 migration and restore |

The existing e2e suite (3 journeys) must keep passing at every phase.

---

## 6. Migration, rollback, compatibility

- `003_integration.sql` is additive. Backfilling `origin` is deterministic from `channel` and `inquiry_id`. No existing request, quotation, receipt or document changes meaning.
- **Rollback:** suspend all connections (feature off per connection); the data stays for audit. The P1 extraction ships first, alone, so it can be verified independently.
- `contract_version` is pinned in code; an unknown major is refused clearly.

## 7. Decisions needed ([Open])

| # | Decision |
|---|---|
| O1 | Who at the provider approves a partnership and its data scope (provider admin + quality/management?) |
| O2 | Which hospital human-authority assertions the provider trusts for quotation decisions and receipts (e.g., only the client's registered approvers/receivers, matched by `external_user_ref`?) |
| O3 | Whether connected clients may also decide in the portal (`portal_decisions_allowed`; default proposed: no) |
| O4 | Receipt method accepted from connected hospitals: electronic assertion, uploaded signed form, or both |
| O5 | Poll interval (hospital proposes 2 min; contract hint 120 s). Event retention is fixed by the frozen contract §6 at **30 days after acknowledgment** (the earlier 180-day proposal is withdrawn); organizational sign-off pending. |
| O6 | Credential rotation period (hospital proposes 90 days) and the overlap window |
| O7 | Hosting reachability of the provider API for each hospital (public HTTPS vs VPN) |
| O8 | Which document kinds are shared through the feed (all client-released kinds, or a subset) |
| O9 | Emergency/extra-work rule after a failed calibration |

## 8. Assumptions

- [Assumption] One provider installation = one `partner_system_id`. One hospital CMMS installation pairs with one provider `client_org` (multi-org hospitals would need several connections).
- [Assumption] The hospital will poll; if a hospital cannot reach the provider API, an outbound/callback mode is a later contract revision.
- [Assumption] A hospital's existing portal users keep their accounts. They are not linked automatically by email to any hospital CMMS identity.

## 9. Not changed by this plan

Public inquiry, account applications and the client portal for non-connected clients; existing UI/theme/animations/app mark/Cal; the request/quotation/job/review/document/receipt rules; the hospital project; the corporate website. No central hub, no shared database, no shared admin passwords, no OCR.
