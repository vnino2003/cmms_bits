# integration-v1: Hospital CMMS ↔ Service Provider contract

**Status: CANDIDATE `1.0-rc3`. NOT FROZEN. For hospital review.** Drafted on 6 December 2026 by the provider (contract maintainer) in `contracts/drafts/integration-v1-1.0-rc3/`. The frozen `1.0-rc1` (`7ee7da46…9a97650af`) in `contracts/integration-v1/` stays the only valid contract until this candidate is frozen. The rc2 candidate (`480ca802…692cd`) is kept unchanged for the record and is superseded by this candidate.

**Sources:**

- rc1 (C1–C7, confirmed by the hospital);
- CR-003 (provider plan §3.7);
- the hospital's acceptance of CR-003 with changes **A–E** (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.12);
- the provider's answer to A–E (provider plan §3.9);
- the hospital's review of rc2 (§3.13: S1–S8 accepted; L1, L2 and F1 requested);
- the provider's answer to L1, L2 and F1 (provider plan §3.10).

**[S1]…[S8]** are accepted by the hospital (§3.13). **[L1] [L2]** mark the rc3 text the hospital must confirm.

**What rc3 changes against the rc2 candidate** (text and fixtures only; no new field, event, error code or status):

- §5.4 rule 6: a set that got a late receipt **before** case closure is listed with its receipt status and a fixed-prefix exception reason **[L2]**.
- §5.4 rule 7: a late receipt **after** case closure is accepted, the closure snapshot is never rewritten, the case is not reopened and no event follows **[L1]**.
- §5.4 rule 9 (new): closure reconciliation rules consistent with both timelines.
- New scenario fixtures for both timelines (F1 is `late-receipt-before-closure/03`), plus retry and race business fixtures.
- `verify.mjs` now also checks business fixtures that expect a defined **success**.
- The release label in the api fixtures is `1.0-rc3`.

**What rc2/rc3 change against rc1** (a meaning change, so it is a 1.0 rc, not 1.1):

- Receipt sets (§5.4).
- `receipt_set` on `artifact.released`.
- A required `set_ref` per `receipt.submitted` item.
- C5 is rewritten.
- `receipt_sets[]` on `service_case.closed`.
- `contract_release` pinning in capabilities and pairing **[S8]**.
- Journey fixtures 19–23 are rewritten.
- New valid, invalid and business-rule fixtures.

The other text is unchanged from rc1.

**Freeze rule.** rc3 is frozen when:

1. the hospital confirms L1 and L2 as written here (or both sides agree changes, which produce rc4);
2. this folder is copied byte-identical into both projects;
3. `node <folder>/tools/verify.mjs` prints the **same contract sha256** in both;
4. both sessions record that digest.

At freeze, both projects keep rc1 only as a superseded archive. No implementation may claim rc1 (§3, [S8]).

After the freeze, any change is a new folder revision (`1.1` additive, `2.0` breaking). Neither side edits it alone.

Everything here is a **proposal** until frozen. Nothing is implemented in either product. All names and data in the fixtures are fictional.

## 1. Scope and principles

- Two separately hosted organizations, one connection each way of trust: **the hospital is the only client, the provider hosts the API.**
  - The hospital sends commands (`POST messages`) and polls events (`GET events`). The provider makes no outbound calls in v1.
  - No hub, no shared database, no shared accounts.
- A connected hospital request enters the **same** provider workflow as a portal or public-inquiry request. The provider records the origin `hospital_integration`; it is never a parallel engine.
- **Messages carry facts, proposals and attributed assertions, never the other side's decisions.**
- **On the hospital side, no message can:**
  - close, verify or cancel a work order;
  - change equipment operational/lifecycle status;
  - pass release checks;
  - mark PM/calibration done;
  - close an incident;
  - record department acceptance;
  - approve money.
- **On the provider side, no message can:**
  - issue, review or amend a provider document;
  - authorize work beyond the exact accepted quotation revision or contract in force;
  - add chargeable work after a failed result without a new (variation) quotation decision;
  - close the provider case.
- **Excluded data.** No patient data. Also excluded:
  - credentials or user lists;
  - unrestricted inventory;
  - internal pricing, margins and internal notes;
  - draft results;
  - audit logs;
  - files not selected for that case.
- Transport success ≠ business acceptance (§6).

## 2. Conventions

| Item | Rule |
|---|---|
| Encoding | UTF-8 JSON, `Content-Type: application/json`. Max JSON body is 1 MB. Unknown properties are **rejected** (`validation_failed`), not ignored. |
| Timestamps | RFC 3339 in UTC with `Z` (`2026-12-07T01:00:00Z`). The receiver stores its own `received_at`. |
| Dates | `YYYY-MM-DD`, Asia/Manila business date |
| Money | `{ "amount_minor": <integer centavos ≥ 0>, "currency": "PHP" }`; never floats. VAT rate is in basis points (`1200` = 12 %). |
| Ids | `ref` = opaque string `[A-Za-z0-9._:-]{1,64}`, stable per connection. Never a local database UUID, an email or a credential. `label` = a human record number, never authentication. |
| `message_id` | ULID (26 chars Crockford base32), unique per sender |
| `external_user_ref` | opaque per connection; never an email or a login |

## 3. Envelope (`schemas/envelope.schema.json`)

| Field | Rule |
|---|---|
| `contract_version` | `"1.0"`. Minor versions are compatible. An unknown **major** → `unsupported_version`. **[S8]** Release candidates of the same version are **not** interchangeable. Each connection is pinned to one exact `contract_release` (§9), and a message is interpreted only under that release. |
| `message_id` | ULID. Dedupe key together with the authenticated connection. |
| `idempotency_key` | **Required on commands**. The same key with a different body → `idempotency_conflict`. |
| `event_type` | One of the 21 v1 types (§5). Reserved types are refused in v1. |
| `sender_system_id`, `recipient_system_id`, `connection_id` | Must equal the authenticated connection's values, else `identity_mismatch`. Payload fields never grant identity or scope. |
| `correlation_id` | One per shared case, set by the hospital in `service_request.submitted` and repeated on every message of that case |
| `entity_revision` | Integer ≥ 1, increasing per entity (request, quotation, line, visit, artifact). An older revision than one already applied → `stale_revision` (commands) or ignored (events). |
| `occurred_at` | When the business change happened at the sender |
| `data` | The message payload, validated by `schemas/messages/<event_type>.schema.json` |

## 4. Shared value objects (`schemas/common.schema.json`)

- **actor**: `{ name, designation, external_user_ref, capacity, authority_basis }`.
  - `capacity` is one of `requester`, `approver_within_limit`, `approver_above_limit`, `biomed_receiver`, `department_head`, `issuer`, `reviewer`, `coordinator`.
  - It is an **assertion by the sending organization**, recorded as "stated by <partner>". It never becomes a local login or a local decision.
  - Which assertions each side trusts is an open policy decision (provider plan O2, hospital plan §7.2).
- **unit** (identity snapshot): `{ unit_ref, asset_no, name, manufacturer, model, serial, category, department_name }`.
  - No location detail, cost, history or notes.
  - The provider maps `asset_no` → `asset_tag`.
  - The provider maps units by verified `unit_ref` mapping only. Serial/model matches are suggestions for a person and are never auto-linked across clients.
- **line**: `{ line_ref, unit, service, fault_or_scope }`.
  - **[C1]** `service` is one of `corrective`, `pm`, `calibration`, `inspection`. `corrective` = provider `repair`. Provider `other` cannot be requested in v1.
- **file_entry**: `{ file_ref, file_name, mime, size_bytes, sha256, kind }`.
  - Max 10 MB.
  - `mime` is one of `application/pdf`, `image/jpeg`, `image/png`, `image/webp`, checked by magic bytes.
  - `kind` is one of `photo`, `document`, `signed_form`, `purchase_order`, `quotation_copy`.
  - Max 20 files per message.
- **artifact_ref**: `{ artifact_id, revision }`, naming one exact issued document revision.
- **authorization [C2]**: `{ basis: "quotation", quotation_id, revision }` or `{ basis: "contract", contract_ref, contract_number }`.
- **receipt_set**: `{ set_ref, set_kind, line_ref, artifact_count, replaces_set_ref? }`.
  - `set_kind` is `documents` or `unit_return`.
  - `artifact_count` is 1–20, and exactly 1 for `unit_return`.
  - Rules are in §5.4.
- **contract_release [S8]**: the exact release string, e.g. `1.0-rc2` (pattern `1.<minor>` with an optional `-rc<n>`).

## 5. Messages

### 5.1 Hospital → Provider commands (`POST messages`)

| Type | Data (required **bold**) | Provider rules |
|---|---|---|
| `service_request.submitted` | **hospital_reference, site_ref, contact, requester, description, lines[1..200]**, preferred_schedule, files | **[C7]** `site_ref` must be one of the connection's agreed sites, else `forbidden_scope`. A known `correlation_id` returns the existing case (no second request). It enters the same request workflow (origin `hospital_integration`). Unmapped units stay as submitted snapshots for coordinator linking. |
| `service_request.clarification_response` | **in_reply_to** (the clarification's `message_id`), **text**, files | No scope change in v1: changing units or services = withdraw + new request |
| `service_request.withdrawal_requested` | **reason, requested_by** | Before any line is authorized: applied, then `withdrawal_acknowledged`. **[C4]** After authorization: result `business_pending`; a provider coordinator decides → `withdrawal_acknowledged` or `withdrawal_refused` (`reason_code`; expected return date when custody is held). |
| `quotation.decision` | **quotation_id, revision, quoted_total, outcome** (`accept`/`decline`/`revision_requested`), **basis** (`approval_limit`/`purchase_order`/`signed_quotation`/`contract_covered`), **actor**, reason (required for decline/revision), po_reference, evidence (≥1 required for `purchase_order`/`signed_quotation`) | Only on the exact, currently issued, unexpired revision, else `quotation_not_decidable`. `quoted_total` must equal that revision's total, else `quotation_mismatch`. **[C3]** `contract_covered` records the client's stated basis for accepting *this* revision only. Accept authorizes exactly the quoted lines. Duplicate or conflicting decisions → one result (the first applied decision wins). |
| `receipt.submitted` | **receipts[]** (**`set_ref`**, `line_ref`, `artifacts[]`, `units_returned`), **outcome** (`acknowledged`/`concern`), **method** (`electronic`/`signed_form`), **received_date, actor**, concern_text (required for concern), evidence + signer_name + signed_date (required for signed_form) | **[C5, rc2]** See the C5 text below the table and §5.4. Silence is never a receipt. |
| `concern.raised` | **text, actor** + at least one of `line_ref` / `artifact` | Recorded as a client concern against the exact job/document revision. It never rewrites the original record. |

**C5 (rc2):**

- **Receipt only (E).** A receipt acknowledges receipt of the exact listed artifacts or returned unit only. It is not:
  - technical acceptance of the work;
  - verification or closure of the client's work order;
  - release of equipment to service.

  A `concern` outcome records a problem with what was received. It is not a rejection decision about the work.
- **One set per item.** A line may have several receipt sets. Each `receipts[]` item names one `set_ref`.
  - Its `line_ref` must equal the set's `line_ref`.
  - Its `artifacts` must equal exactly that set's announced artifacts (every `artifact_id` and `revision`, `artifact_count` of them).
  - `units_returned` must be `true` exactly when `set_kind = unit_return`.
  - The same `set_ref` may appear only once per message **[S7]**.
- **All or nothing [S7].** A message is applied whole or not at all.
  - An unknown `set_ref`, or a mismatch in line, artifacts or `units_returned` → `422 validation_failed` with field details.
  - A set that is not open for receipt → the result in §5.4 rule 7.
- **Sets are independent.** Acknowledging or raising a concern on one set never changes another set. Issuing a document never closes or changes another pending set, except the set it explicitly replaces (`replaces_set_ref`).

### 5.2 Provider → Hospital events (`GET events`)

| Type | Data (required **bold**) | Hospital meaning |
|---|---|---|
| `service_request.received` | **provider_reference, lines[]** (`line_ref`, `provider_line_ref`, `equipment_match` `linked`/`pending_review`) | Provider case exists; line mapping |
| `service_request.clarification_requested` | **question, asked_by** | Answer with `clarification_response` |
| `service_request.declined` | **reason** | The provider will not do it. The hospital work order is **not** cancelled. |
| `service_request.withdrawal_acknowledged` | **in_reply_to, cancelled_line_refs** | Withdrawal final at the provider |
| `service_request.withdrawal_refused` | **in_reply_to, reason_code** (`custody_held`/`work_underway`/`other`), **text**, expected_return_date (required if `custody_held`) | Referral stays open |
| `quotation.issued` | **quotation_id, quotation_number, revision, valid_until, is_variation, lines[]** (with `unit_price`, `line_total`), **subtotal, discount, vat_rate_bp, vat, total, issued_by**, terms, scope_notes, exclusions, turnaround, variation_of_line_ref, document | A new immutable offer revision for the hospital's own decision process. No internal pricing fields exist in the schema. |
| `quotation.superseded` | **quotation_id, revision, superseded_by_revision** | That revision is no longer decidable |
| `quotation.expired` | **quotation_id, revision, valid_until** | Same; the hospital also enforces `valid_until` locally |
| `visit.scheduled` | **visit_ref, visit_number, status** (`scheduled`/`moved`/`cancelled`), **date, site_ref, line_refs**, previous_date, note | **[C6]** Changes are the same type with a higher `entity_revision` |
| `custody.received` | **items[]** (`line_ref`, accessories, condition), **date, received_by, handed_over_by_name**, document (receiving slip) | Provider holds the unit |
| `custody.returned` | **items[], date, returned_by**, received_by_name | The hospital records the return locally. The provider then releases the return slip as `artifact.released` (`kind: receiving_slip`) with a `unit_return` receipt set, which the hospital acknowledges with `receipt.submitted`. `custody.returned` carries no document. |
| `job.progress` | **line_ref, line_status**, job_number, summary, hold_reason (required for `on_hold`), authorization (required for `authorized`) **[C2]** | Permitted status only (§5.3). No draft results, internal notes or assignee data. |
| `artifact.released` | **artifact_id, document_number, kind, revision, template_revision, issuer, issued_at, file** (`application/pdf`, size, sha256), line_ref, quotation_id, outcome, reviewer, supersedes, amendment_reason, **receipt_set** (only when the artifact needs client acknowledgment; then `line_ref` is required) | External evidence for the hospital's own review. A superseding revision names `supersedes`. The file is fetched by `artifact_id` (§7). An artifact without `receipt_set` (intake slip, quotation copy) is never acknowledged. |
| `artifact.withdrawn` | **artifact_id, revision, reason** | Keep the file, mark it withdrawn. Nothing reopens automatically. |
| `service_case.closed` | **provider_reference, closed_at, lines[]** (`final_status`), **receipt_sets[]** (`set_ref`, `status`, reason), note | Informational. It **never** closes hospital work. `receipt_sets` lists **every** set ever announced on the case (it may be empty) with its provider status (§5.4 rule 6). |

**Reserved, not valid in v1:** `quotation.decision_recorded`, `receipt.recorded`. These are only for a future `portal_decisions_allowed = true`. The v1 default for connected cases is `false`: decisions happen in the hospital CMMS, and the provider portal shows the linked case without those actions.

### 5.3 Shared line status (`job.progress.line_status`)

| Value | Meaning (provider internal state in brackets) |
|---|---|
| `authorized` | authorized by an accepted quotation revision or a contract in force [ready_to_schedule] |
| `scheduled` | on an agreed visit [scheduled] |
| `in_progress` | being worked on, including provider-internal review/correction [in_progress, awaiting_review, returned_for_correction] |
| `on_hold` | waiting, with client-facing `hold_reason` [on_hold] |
| `awaiting_document` | work reviewed; document not yet issued [reviewed] |
| `completed` | provider obligations done [closed] |
| `closed_with_exception` | provider closed with a recorded exception [closed_with_exception] |
| `cancelled` | line cancelled with reason [cancelled; pending line cancelled] |

A result outcome (`pass`, `fail`, `pass_with_limitation`, `measurements_only`, `not_performed`) is sent **only** with `artifact.released`, never from a draft. A `fail` never authorizes extra work; that needs a variation `quotation.issued` + `quotation.decision`. One line's status never implies another line's.

### 5.4 Receipt sets (new in rc2)

A receipt set is a group of artifacts that the provider asks the client to acknowledge together. **[S6]** Receipt sets apply to **every** line: on-site and workshop, connected and portal.

1. **Kinds.**
   - `documents`: issued certificates, reports, summaries or completion acknowledgments.
   - `unit_return`: exactly one return slip (`receiving_slip`), announced only after `custody.returned` for that line. It exists only where the provider held custody.
   - On-site lines have `documents` sets only.
   - The intake slip and quotation copies are in no set.
2. **Fixed when announced (A).**
   - A `set_ref` is unique per connection and never reused, extended or shrunk.
   - Every `artifact.released` that belongs to a set repeats the identical `receipt_set` object.
   - **[S1]** The artifact's own `line_ref` equals `receipt_set.line_ref`. A `unit_return` set's artifact is a `receiving_slip`. A `documents` set never contains a `receiving_slip` or `quotation`.
3. **Complete and consistent [S1].** The receiver treats a set as complete only when all of these hold:
   - it holds `artifact_count` distinct artifacts announced with that `set_ref`;
   - every one has identical `receipt_set` values;
   - every file has been fetched and its size and sha256 verified;
   - no member is withdrawn or superseded.

   Before that, no acknowledgment is offered. Conflicting announcements of one `set_ref` are a sender defect: the receiver marks the set *attention required* and never guesses.
4. **One line (B).** A set belongs to exactly one line (`line_ref` required).
5. **Replacement (C).**
   - An amendment's set names the set it replaces in `replaces_set_ref`.
   - **[S2]** The replaced set has the same `line_ref` and `set_kind`.
   - The replacing set contains a superseding revision (`supersedes`) for every artifact of the replaced set.
   - A set can be replaced once; a chain of replacements is allowed.
   - The replaced set becomes `superseded` when the first artifact of the replacing set is released.
   - A receipt already recorded on the replaced set stays in history. The new set is pending. Nothing reopens automatically.
6. **Every closure is visible (D).** Provider set statuses are `pending`, `acknowledged`, `concern`, `superseded`, `withdrawn` **[S3]** and `closed_without_receipt`.
   - **[S3]** If a member artifact is withdrawn (`artifact.withdrawn`) and the set is not superseded, the set becomes `withdrawn`.
   - A provider may close a pending set as `closed_without_receipt` only with a recorded reason. Silence or another document never closes a set.
   - **[S3]** `service_case.closed.receipt_sets` is **required**. It lists every set ever announced on the case with its status at closure. A `reason` is required for `closed_without_receipt` and `withdrawn`.
   - **[L2] Late receipt before closure.** A set that was `closed_without_receipt` and then received a late receipt before the case closed is listed with its **receipt status** (`acknowledged` or `concern`), never as `closed_without_receipt`.
     - Its `reason` is required by this rule and is exactly `Late receipt after exception: ` followed by the original exception reason.
     - `reason` is for display only. No receiver bases a decision on its text.
   - **The closure list is a snapshot** of the statuses at `closed_at`. It is never re-sent or rewritten (rule 7).
   - The provider's own case closure requires every set to be resolved (not `pending`). This is a provider gate only: the hospital work order is never gated or closed by it.
7. **Receipt on a set that is not pending [S4, S5].**
   - **Superseded or withdrawn set** → `409 stale_revision`. The hospital shows *attention: document amended or withdrawn*, and does not retry.
   - **Set already `acknowledged` or `concern`** (another message) → `409 stale_revision`. A later problem is sent as `concern.raised`.
   - **[S4] Set `closed_without_receipt`** → **accepted as a late receipt** (`business_applied`), whether or not the case is closed. A provider exception therefore never blocks or loses a real receipt.
     - **Before case closure (timeline 1).** The set's status becomes the receipt's outcome (`acknowledged` or `concern`). The exception (reason, who recorded it, when) stays in the set's history, unchanged. The later closure lists the set as in rule 6 [L2].
     - **After case closure (timeline 2) [L1].**
       - The set's live provider status becomes the receipt's outcome, and the exception stays in history.
       - The case stays closed, and line final statuses do not change.
       - The `service_case.closed` already sent is **not** rewritten or re-sent. **No event follows.** The `business_applied` result is the only confirmation.
     - **Both timelines.** The receipt is recorded as received on the stated `received_date`, with the late flag kept by the provider. It reopens nothing. It is not technical acceptance, work order verification or closure, or release to service (C5).
   - **A closed case never changes these results.** After closure, a receipt on a superseded, withdrawn or already decided set is still `409 stale_revision`, and an unknown set is still `422 validation_failed`. `receipt.submitted` is never refused only because the case is closed.
   - **The same `message_id` again** → the stored result with `duplicate: true` (§6), before or after closure. The state changes once. The hospital always retries with the same `message_id`; a **different** message for a set already decided → `409 stale_revision`.
8. **Receipt is not acceptance (E).** See C5. No receipt or set status means technical acceptance, work order verification or closure, department acceptance, or release to service. Each side keeps those decisions in its own system.
9. **Closure reconciliation (receiver of `service_case.closed`) [L1, L2].** Compare each listed set with the receiver's own record. A receipt is "applied" when the receiver holds a `business_applied` result for it.

   | Closure lists | Receiver's own record | Result |
   |---|---|---|
   | `acknowledged` / `concern` (reason empty, or the L2 prefix) | Its receipt with the same outcome is applied | Consistent. Show the exception reason, if any, beside the receipt (timeline 1). |
   | `closed_without_receipt` | No receipt sent | Consistent. Show the exception. A late receipt may still be sent (timeline 2). |
   | `closed_without_receipt` | Its receipt is applied, queued or retrying | Consistent: the receipt was or will be applied **after** the snapshot (timeline 2, or the race below). Show both. Not *attention required*. |
   | `acknowledged` / `concern` | No applied receipt, or a different outcome | *Attention required* |
   | `superseded` / `withdrawn` | It knows the replacement or withdrawal | Consistent |
   | `superseded` / `withdrawn` | It does not know it | *Attention required* (event gap) |
   | — | A set is missing from the list, or the list names an unknown set | *Attention required* |

   **Race between a receipt and case closure.** The provider applies the receipt and the closure one after the other, never interleaved. There are two valid outcomes:
   - Receipt first → timeline 1: listed with the receipt status and the L2 reason.
   - Closure first → timeline 2: listed `closed_without_receipt`, then the receipt is applied.

   Both reconcile without *attention required* under the table above.

## 6. Delivery, idempotency and results

- **Commands.** `POST messages` with one envelope.
  - The provider writes its inbox row and applies the business operation **in one transaction**, then answers:
    - `200` `{ message_id, result: "business_applied" | "business_pending", duplicate, references }` (`schemas/api/message-result`);
    - or an error (§8).
  - **[C4]** `business_pending` means accepted but awaiting a provider person. The outcome arrives as an event carrying `in_reply_to`.
  - A repeated `message_id` returns the **stored** result with `duplicate: true`.
  - The same `idempotency_key` with a different body → `409 idempotency_conflict`.
- **Delivery guarantees.** At-least-once delivery with idempotent handlers. There is no exactly-once promise.
- **Hospital outbox states** (hospital side): `queued → transport_accepted → business_pending → business_applied | rejected`, `retrying` (backoff 1, 5, 15, 60 min, max 8 attempts), `attention_required`.
- **Events.** `GET events?after=<cursor>&limit=<1..200>` → `{ events[], next_cursor, has_more }`.
  - The cursor is opaque (provider-internal sequence per connection).
  - An event exists only after its business change has committed.
  - Events are ordered per connection; the receiver still checks `entity_revision`.
  - `POST events/ack { cursor }` after the hospital has durably processed up to it.
  - Events stay replayable for **30 days after ack**. A cursor older than that → `410 cursor_expired`, which must surface as *attention required*, never a silent skip.
- **Poll interval.** Hint in `capabilities.poll_interval_seconds` (proposal: 120). `429 rate_limited` carries `Retry-After`.

## 7. HTTP endpoints (provider hosts; base `/api/integrations/v1/`)

Every call except the pairing proposal uses `Authorization: Bearer <connection credential>`. There are no cookies, no browser sessions, and no secrets in URLs. These endpoints are separate from the provider's browser API.

| Method & path | Body / response schema | Notes |
|---|---|---|
| `POST pairing/proposals` | `api/pairing-proposal-request` → `201 api/pairing-proposal-response` | Authenticated only by the single-use invitation (hash stored, bound to client org, scopes, expiry). It creates a proposal in `pending_verification` and **never** activates by itself. Expired/reused/wrong invitations → `401 unauthorized`; concurrent redeem → exactly one succeeds. |
| `GET pairing/proposals/:id` | → `api/pairing-proposal-response` | Requires header `X-Pickup-Secret`, whose sha256 must equal `pickup_secret_sha256`. The proposal id alone yields nothing. When `active`, the response includes `connection_id`, `site_refs` and the credential **exactly once**. |
| `GET capabilities` | → `api/capabilities` | Versions, **`contract_release` [S8]**, message types per direction, file limits, poll hint, retention, server time, `portal_decisions_allowed`, `site_refs` |
| `GET health` | → `api/health` | Also returns the connection state |
| `POST messages` | envelope → `api/message-result` | §6 |
| `POST files` | `multipart/form-data` (`file`, `sha256`) → `201 api/file-result` | Same limits as §4. The sha256 must match the bytes. The `file_ref` expires after 24 h unless used in a command (`file_ref_expired`). Only files the hospital selected for that case. |
| `GET events?after=&limit=` | → `api/events-page` | §6 |
| `POST events/ack` | `api/events-ack` → `204` | |
| `GET artifacts/:artifact_id/content` | → `application/pdf` bytes | Only artifacts of this connection's cases that are issued or superseded. Withdrawn → `404 not_found`. Headers: `Content-Length`, `X-Content-SHA256`. The hospital must verify size and hash. |
| `POST credentials/rotate` | → `api/credential-rotation` | The new credential is shown once; the previous one stays valid until `previous_valid_until` (24 h overlap) |

## 8. Errors (`schemas/api/error`)

The body is `{ "error": { "code", "message", "retryable", "fields"? } }`. `message` never contains secrets or payload copies.

| Code | HTTP | Retryable |
|---|---|---|
| `unauthorized` | 401 | no |
| `forbidden_scope` | 403 | no |
| `identity_mismatch` | 403 | no |
| `unsupported_version` | 400 | no |
| `validation_failed` | 422 (`fields` lists the problems) | no |
| `idempotency_conflict` | 409 | no |
| `stale_revision` | 409 | no |
| `quotation_not_decidable` | 409 | no |
| `quotation_mismatch` | 409 | no |
| `not_found` | 404 | no |
| `file_ref_expired` | 410 | no |
| `cursor_expired` | 410 | no |
| `rate_limited` | 429 | yes |
| `unavailable` | 503 | yes |

## 9. Pairing and connection lifecycle

1. The provider selects a **verified** client organization and sites, records the partnership approval basis and scopes, and creates an invitation. The invitation is shown once and shared through an approved channel.
2. The hospital admin enters the provider API origin and the invitation. The hospital server generates a pickup secret and sends `POST pairing/proposals`.
3. The provider verifies the hospital organization, system and contact **independently**. A code, URL, name or email domain alone is not proof.
4. Both administrators review identity, scopes and basis. The provider activates. The hospital collects the credential with the pickup secret.
5. Connectivity is tested with `GET health` / `GET capabilities` only, creating no service work.

**Release pinning [S8].**

- The pairing proposal carries the hospital's `contract_release`. The provider refuses a release it does not serve with `400 unsupported_version`, and the connection is pinned to that release at activation.
- `GET capabilities` returns the pinned `contract_release`. Before sending or polling, the hospital adapter compares it with its own pinned release. On any difference it stops all traffic for that connection and shows *attention required*; it never falls back.
- A release change on a live connection needs both administrators, with no in-flight messages. That is out of scope for 1.0 candidates, because no connection exists yet.
- rc1 and rc2 are incompatible on receipts (rc1 bundled sets; rc2 requires `set_ref`, and both reject unknown properties). After rc2 is frozen, no implementation may claim rc1.

Connection states are `pending_verification`, `pending_partner_approval`, `active`, `suspended`, `revoked`.

- Suspension or revocation stops commands, events and artifact fetches **without deleting history**.
- Credentials are stored hashed at the provider and encrypted at the hospital, never logged, and shown masked.

## 10. Security requirements (both adapters)

- HTTPS only. Plain `http` is allowed only for `localhost` in non-production.
- The hospital client applies exact origin + fixed paths, no redirects, a 10 s timeout and a response size cap.
- Private-network destinations need an explicit admin flag.
- No URL inside any message is ever fetched; only `artifact_id` / `file_ref` through the endpoints above.
- Logs and audit store message ids, hashes and codes, never credentials or full payloads.
- The system (connection) actor and the asserted human actor are recorded separately.
- Two hospitals on one provider see only their own connection's cases, events and files.
- One hospital with two providers shares only the case sent to that provider.

## 11. Folder contents and checks

```
CONTRACT.md                 this text
schemas/envelope.schema.json, schemas/common.schema.json
schemas/messages/<event_type>.schema.json   21 payload schemas
schemas/api/*.schema.json   HTTP bodies (pairing, capabilities, health, results, events, errors, rotation)
fixtures/valid/journey/*    one complete fictional connected case, in order
fixtures/valid/messages/*   other message types and branches
fixtures/valid/api/*        HTTP body examples
fixtures/invalid/messages/* inputs that MUST be rejected (e.g. float money, missing basis, internal field leak)
fixtures/business/*         schema-valid messages the receiver MUST refuse after replaying `after` (expected HTTP + error code)
tools/verify.mjs            dependency-free fixture validation + CHECKSUM check
CHECKSUM                    per-file sha256 + contract digest (normalized to LF)
```

- Run `node <folder>/tools/verify.mjs`. It must print `fixtures and checksum OK` in both projects with the same digest.
- `fixtures/valid/scenarios/*` are alternative branches of the journey after step 20, where rs-0003 (hl-2 report) was closed without receipt by the provider (no event):
  - **`late-receipt-before-closure/`** (timeline 1): 01 late receipt for rs-0003; 02 certificate receipt; 03 closure listing rs-0003 `acknowledged` with the L2 reason (**F1**).
  - **`late-receipt-after-closure/`** (timeline 2): 01 certificate receipt; 02 closure listing rs-0003 `closed_without_receipt`; 03 late receipt for rs-0003 after closure.
- Business fixtures may state provider-internal state in `given`. They expect either an error or a defined success (`result`, `duplicate`, `set_status_after`, `events_after`).
- The journey (rc2/rc3) covers:
  - hl-1, an **on-site** calibration line: a document set `rs-0001`, then its amendment `rs-0002` replacing it;
  - hl-2, a **workshop** line: report set `rs-0003`, custody return, return-slip set `rs-0004`.

  Each set is acknowledged separately (20 unit return, 21 report, 22 certificate). Closure 23 lists all four sets.
- `fixtures/business/*` cover:
  - slip + report in one item;
  - `units_returned` on a documents set;
  - the intake slip acknowledged;
  - a receipt on a superseded set (`stale_revision`);
  - a line mismatch;
  - **rc3:** a late receipt before closure and after closure (`business_applied`); a retry of each (`duplicate: true`); a second, different message for the same set after each (`stale_revision`); a superseded set after closure (`stale_revision`).
- Each adapter's own contract tests must also validate these fixtures with a full JSON Schema validator and drive its handlers with them.
