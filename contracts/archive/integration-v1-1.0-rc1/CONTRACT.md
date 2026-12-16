# integration-v1: Hospital CMMS ↔ Service Provider contract

**Status: DRAFT `1.0-rc1`. NOT FROZEN.** Drafted on 6 December 2026 in the provider project from:

- the reconciled hospital position, `cmms/docs/HOSPITAL_INTEGRATION_V1_PLAN.md` §3 (all 12 items accepted/modified);
- the provider plan, `cmms_service_provider/docs/03-INTEGRATION-V1-PROVIDER-PLAN.md` §3.4 (provider accepts every hospital modification and adds clarifications C1–C7).

Items marked **[C1]…[C7]** are provider clarifications that the hospital session must confirm.

**Freeze rule.** The contract is frozen when:

1. the hospital confirms C1–C7 (or both sides agree changes, which produce a new rc);
2. this folder is copied byte-identical into both projects;
3. `node contracts/integration-v1/tools/verify.mjs` prints the **same contract sha256** in both;
4. both sessions record that digest.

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
| `contract_version` | `"1.0"`. Minor versions are compatible. An unknown **major** → `unsupported_version`. |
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

## 5. Messages

### 5.1 Hospital → Provider commands (`POST messages`)

| Type | Data (required **bold**) | Provider rules |
|---|---|---|
| `service_request.submitted` | **hospital_reference, site_ref, contact, requester, description, lines[1..200]**, preferred_schedule, files | **[C7]** `site_ref` must be one of the connection's agreed sites, else `forbidden_scope`. A known `correlation_id` returns the existing case (no second request). It enters the same request workflow (origin `hospital_integration`). Unmapped units stay as submitted snapshots for coordinator linking. |
| `service_request.clarification_response` | **in_reply_to** (the clarification's `message_id`), **text**, files | No scope change in v1: changing units or services = withdraw + new request |
| `service_request.withdrawal_requested` | **reason, requested_by** | Before any line is authorized: applied, then `withdrawal_acknowledged`. **[C4]** After authorization: result `business_pending`; a provider coordinator decides → `withdrawal_acknowledged` or `withdrawal_refused` (`reason_code`; expected return date when custody is held). |
| `quotation.decision` | **quotation_id, revision, quoted_total, outcome** (`accept`/`decline`/`revision_requested`), **basis** (`approval_limit`/`purchase_order`/`signed_quotation`/`contract_covered`), **actor**, reason (required for decline/revision), po_reference, evidence (≥1 required for `purchase_order`/`signed_quotation`) | Only on the exact, currently issued, unexpired revision, else `quotation_not_decidable`. `quoted_total` must equal that revision's total, else `quotation_mismatch`. **[C3]** `contract_covered` records the client's stated basis for accepting *this* revision only. Accept authorizes exactly the quoted lines. Duplicate or conflicting decisions → one result (the first applied decision wins). |
| `receipt.submitted` | **receipts[]** (`line_ref`, `artifacts[]`, `units_returned`), **outcome** (`acknowledged`/`concern`), **method** (`electronic`/`signed_form`), **received_date, actor**, concern_text (required for concern), evidence + signer_name + signed_date (required for signed_form) | The receipt is for provider deliverables only, not the hospital's internal acceptance. **[C5]** Per `line_ref`, the artifacts must equal exactly that line's pending receipt set (every document id and revision), and `units_returned` may be true only where the provider held custody; otherwise `validation_failed` with field details. Silence is never a receipt. |
| `concern.raised` | **text, actor** + at least one of `line_ref` / `artifact` | Recorded as a client concern against the exact job/document revision. It never rewrites the original record. |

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
| `custody.returned` | **items[], date, returned_by**, received_by_name | The hospital acknowledges locally and via `receipt.submitted` |
| `job.progress` | **line_ref, line_status**, job_number, summary, hold_reason (required for `on_hold`), authorization (required for `authorized`) **[C2]** | Permitted status only (§5.3). No draft results, internal notes or assignee data. |
| `artifact.released` | **artifact_id, document_number, kind, revision, template_revision, issuer, issued_at, file** (`application/pdf`, size, sha256), line_ref, quotation_id, outcome, reviewer, supersedes, amendment_reason | External evidence for the hospital's own review. A superseding revision names `supersedes`. The file is fetched by `artifact_id` (§7). |
| `artifact.withdrawn` | **artifact_id, revision, reason** | Keep the file, mark it withdrawn. Nothing reopens automatically. |
| `service_case.closed` | **provider_reference, closed_at, lines[]** (`final_status`), note | Informational. It **never** closes hospital work. |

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
| `GET capabilities` | → `api/capabilities` | Versions, message types per direction, file limits, poll hint, retention, server time, `portal_decisions_allowed`, `site_refs` |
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
tools/verify.mjs            dependency-free fixture validation + CHECKSUM check
CHECKSUM                    per-file sha256 + contract digest (normalized to LF)
```

- Run `node contracts/integration-v1/tools/verify.mjs`. It must print `fixtures and checksum OK` in both projects with the same digest.
- Each adapter's own contract tests must also validate these fixtures with a full JSON Schema validator and drive its handlers with them.
