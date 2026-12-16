# integration-v1: coordination record

Maintainer: provider project session (`cmms_service_provider`). Last updated on 6 December 2026, Asia/Manila (rc3 frozen; provider sandbox milestone 1 done).

This file sits **outside** `contracts/integration-v1/` on purpose: editing it does not change the contract digest. It records the contract's version, freeze evidence, change requests, open questions and next actions. It is not part of the contract, and it grants no approval.

**Rule.** A change enters the contract only after both sessions have agreed it **in writing in their own plan files**, then a new folder revision is published and verified in both projects. Silence, a chat summary, or a proposal without a written answer is **not** agreement.

---

## 1. Current contract

| Item | Value |
|---|---|
| Folder | `contracts/integration-v1/` |
| Release | **`1.0-rc3`** (envelope `contract_version: "1.0"`; `contract_release: "1.0-rc3"` per connection) |
| Contract digest (`tools/verify.mjs`) | **`80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`**, 90 fixtures |
| State | **FROZEN**, 6 Dec 2026, approved by the user. Both sides accepted the candidate (hospital §3.13 and its rc3 review; provider plan §3.10). |
| Implementation | Provider: sandbox milestone 1 (plan §3.11). Hospital: its own session. No production, no real connection. |
| Archive (superseded, never to be implemented) | `contracts/archive/integration-v1-1.0-rc1/` (`7ee7da46…9a97650af`, 58 fixtures) |
| Drafts kept for the record | `contracts/drafts/integration-v1-1.0-rc2/` (`480ca802…`, superseded); `contracts/drafts/integration-v1-1.0-rc3/` (byte-identical to the frozen folder) |

**Freeze evidence (provider, 6 Dec 2026):**

- rc1 was copied to `contracts/archive/integration-v1-1.0-rc1/`. `diff -rq` showed no difference, and its `verify.mjs` printed 58 fixtures OK.
- `contracts/drafts/integration-v1-1.0-rc3/` was copied unchanged to `contracts/integration-v1/`. `diff -rq` showed no difference.
- `node contracts/integration-v1/tools/verify.mjs` → `CHECKSUM 80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`, "90 fixtures and checksum OK".
- The hospital project promotes its own copy in its own session. This session does not touch `cmms/`.

**Known label inconsistency, deliberately not fixed.** `CONTRACT.md` still says "CANDIDATE 1.0-rc3. NOT FROZEN". The content may not change during promotion, and editing it would change the digest. The frozen state is recorded here and in both plans.

## 2. Consolidated (agreed and already in the frozen text)

| Source | Content | Agreed by |
|---|---|---|
| Hospital plan §3.3 items 1–12 | The hospital's decisions on the provider's 12 reconciliation items, with its modifications: `in_reply_to`/no scope change, `reason_code`, `quoted_total` echo, `contract_covered`, receipt = provider deliverables only, `POST files` 10 MB, unit snapshot + `unit_ref`/`category`, cursor retention 30 days + `cursor_expired`, pickup secret, actor `capacity`, extended `capabilities`, reserved portal-decision events | Hospital (plan §3.3); provider (plan §3.4) |
| Hospital plan §3.6 | Error codes `quotation_not_decidable`, `quotation_mismatch`, `cursor_expired`, `file_ref_expired` | Both, same documents |
| Provider plan §3.4 C1–C7 | Service enum mapping; authorization basis on `authorized`; `contract_covered` scope; `business_pending`; exact receipt set per line; visit changes by revision; `site_ref` from pairing | Provider (proposed); hospital (plan §3.9, all confirmed) |

**Consolidation result:** no contract text changes are needed. Every agreed item is already in the frozen folder, and nothing agreed since the freeze changes the contract.

### 2.1 Hospital responses after the freeze (`HOSPITAL_INTEGRATION_V1_PLAN.md` §3.10, read 6 Dec 2026)

| Item | Hospital response | Effect |
|---|---|---|
| Freeze at `1.0-rc1`, digest `7ee7da46…650af` | Accept; the hospital adapter will pin this digest | Recorded by both sides |
| CR-001 (unit-only receipt) | Accept as a **1.1 candidate only, not in 1.0**, with a written shape | See §3; final text not agreed |
| `.gitattributes` `contracts/** -text` | Accept, only when its repo is committed and the user authorizes it | Hygiene; no contract change |
| Provider cannot add lines to a `hospital_integration` request | Accept | Provider-only rule; no contract change |
| Provider may cancel a pending line → `job.progress` `cancelled` | Accept; the hospital notifies the referral owner and does not cancel its work order | Already expressible in 1.0 |
| Local permissions `integrations.manage` / `integrations.partners` | Accept | No contract change |
| Provider plan O5 still said 180-day retention | Noted as an inconsistency in the provider doc only | **Corrected** in provider plan §7 O5: 30 days after acknowledgment, as in frozen contract §6 |

### 2.2 Hospital §3.11 (read 6 Dec 2026) and provider assessment (provider plan §3.7)

| Hospital §3.11 | Provider | Contract evidence |
|---|---|---|
| Q2: provider condition 1 (unit acknowledged together with pending documents) → **Change**: the unit acknowledgment must stand alone while documents are pending | **Accept** | — |
| Q2: condition 2 (unit-only acknowledgment never satisfies a document receipt or closes the job) → **Accept** | Agreed | — |
| Q3: publish the return slip as `artifact.released` `kind: receiving_slip` with `line_ref`; reject adding `document` to `custody.returned` | **Accept** both | `artifact_kind` already has `receiving_slip` |
| The hospital acknowledges the slip with `units_returned = true`; reports and certificates keep their own pending acknowledgment; no unrelated set is closed silently | **Accept the intent** | — |
| "Required reading of C5, **no text change**" | **Reject**: this is a meaning change | E1: C5 says *"exactly that line's pending receipt set (every document id and revision)"*, which is one set per line. E2: frozen valid fixture 19 acknowledges the unit **with** the service report (`units_returned: true` + `a-sr-0002`); under the proposal that message becomes a business error. E3: `receiving_slip` is issued at intake and at return, and 1.0 cannot tell them apart. E4: 1.0 has no way to identify set boundaries. E5: "never close an unrelated pending set" is not in 1.0. |
| Recommend deferring CR-001 (empty `artifacts`) | **Agree**; CR-001 is superseded by CR-003 | — |
| Q1 / CR-002: keep the `1.0-rc1` label frozen | Noted. If CR-003 is agreed, `1.0-rc2` replaces it anyway. | — |

**Concurrent receipt sets are NOT permitted today**, in either the contract or the provider code:

- **Contract:** E1 and E2 above.
- **Provider code:** issuing a document closes **all** pending receipts of the job; a return merges into the document receipt; the job-closure gate reads only the latest receipt.

### 2.3 Hospital §3.12 (read 6 Dec 2026): Q4 answered; provider answer (provider plan §3.9)

**Hospital:**

- Accepts CR-003 as `1.0-rc2`, with changes A–E.
- Withdraws "no text change" (it agrees with E1–E3).
- Unit-return and document acknowledgments are separate.
- Intake slip: no set.
- CR-001 withdrawn.
- No position on Q5.

**Provider:** accepts all of A–E.

| | Hospital change | Provider | Provider clarification for hospital confirmation |
|---|---|---|---|
| A | Set membership fixed when announced; `artifact_count` | Accept | **S1:** "complete and consistent" = `artifact_count` distinct artifacts, identical `receipt_set` on each, files fetched and hash-verified, none withdrawn or superseded; conflicts → *attention required*. |
| B | `receipt_set.line_ref` required | Accept | **S1:** `artifact.released.line_ref` is required with a set and equal to it; the receipt item's `line_ref` must equal the set's |
| C | `replaces_set_ref`; receipt on a superseded set → `409 stale_revision` | Accept | **S2:** same line and kind; the replacing set supersedes every artifact of the replaced one |
| D | `service_case.closed.receipt_sets[]`, `reason` for `closed_without_receipt` | Accept, stricter | **S3:** the list is **required** and complete; adds status `withdrawn` (with a reason). **S4:** a receipt on a `closed_without_receipt` set is applied as a late receipt, so an exception never loses a real receipt. |
| E | Normative "receipt only" sentence in C5 | Accept verbatim | A `concern` is not a rejection decision about the work |
| — | — | — | **S5:** a receipt on an already decided set → `409 stale_revision`. **S6:** sets apply to on-site document-only lines too. **S7:** all-or-nothing; one `set_ref` per message. **S8:** `contract_release` in capabilities and pairing; the connection is pinned to it; a mismatch stops traffic. |

**Answers to the maintainer checks:**

- **Set complete and consistent:** S1.
- **Every closed-without-receipt outcome visible:** at closure via the required `receipt_sets` (S3). Before closure, S4 makes a pending hospital set always safe to acknowledge. The remaining window (the hospital learns of the exception at closure) is accepted. An earlier signal would need a new event type: possible rc3 question, not proposed.
- **On-site document-only jobs:** yes, per-set behaviour applies (S6). They never get a `unit_return` set.
- **rc1 vs rc2:** the envelope `"1.0"` cannot tell them apart. S8 pins `contract_release` per connection, and the two releases also reject each other's receipt messages visibly. After the rc2 freeze, no implementation may claim rc1.

**Result:** A–E are agreed by both sides (hospital §3.12, provider §3.9), so the rc2 candidate is drafted. S1–S8 are provider text inside the candidate and are **not agreed** until the hospital confirms them (Q6).

### 2.4 Hospital §3.13 (review of rc2, read 6 Dec 2026) and provider answer (provider plan §3.10)

**Hospital:**

- rc2 copied and verified: `480ca802…692cd`, no mismatch.
- **S1–S8 accepted.**
- Requested L1, L2 and F1.
- Exception visible only at closure is acceptable for v1, with no new event.
- Added tests HR15–HR24.

| # | Request | Provider | rc3 wording (§5.4) |
|---|---|---|---|
| L1 | Result of a late receipt after `service_case.closed` | **Accept** | `business_applied`; the live set status becomes the receipt outcome; the exception stays in history; the case stays closed; the closure snapshot is **not** rewritten or re-sent; **no event**. A closed case never refuses a receipt by itself; other results are unchanged. |
| L2 | Closure status of a set late-receipted before closure | **Accept, fixed prefix** | Listed as `acknowledged`/`concern` with `reason` = `Late receipt after exception: <original reason>`. The reason is display-only. |
| F1 | Valid closure fixture for L2 | **Accept** | `scenarios/late-receipt-before-closure/03` |

**Timelines:**

1. **Before closure:** the final set status is the receipt outcome. The exception is kept in provider history and in the closure reason.
2. **After closure:** the receipt is applied. No snapshot rewrite, no reopening, no event, and no technical acceptance.

**Reconciliation (rule 9):**

- `closed_without_receipt` next to the hospital's own applied, queued or retrying receipt is **consistent**: timeline 2, or the closure-first race. This refines the hospital's S3 handling.
- A receipt and a closure arriving concurrently are serialized into timeline 1 or 2.
- Retry with the same `message_id` → `duplicate: true`. A different message on a decided set → `stale_revision`.

**Fixtures:** two scenario branches, plus seven business fixtures (success, retry, race, superseded after closure).

**No new field, event, error code or status.** L1, L2 and F1 are agreed in substance by both sides. The rc3 wording (L1 text, the L2 fixed prefix, rule 9) awaits hospital confirmation (Q7).

## 3. Change requests (not in the contract)

| ID | Raised by | Request | Status | What is needed |
|---|---|---|---|---|
| CR-001 | Hospital (§3.10) | Empty `artifacts` allowed only when `units_returned = true` (1.1 candidate) | **Deferred / superseded by CR-003.** The hospital recommends deferring (§3.11); the provider agrees. The return slip makes an empty list unnecessary. | Nothing, unless a real case of a returned unit with no slip appears |
| CR-002 | Maintainer | Correct the `CONTRACT.md` status header | **Not pursued.** The hospital prefers keeping the rc1 label (§3.11). Moot if CR-003 produces `1.0-rc2`. | — |
| CR-003 | Provider (maintainer), from hospital §3.11 | **Separate receipt sets per line**, as a coordinated revision **`1.0-rc2`** (not 1.1: it changes C5's meaning and frozen fixture 19; no adapter exists yet). See the details below. | **Agreed with changes A–E** (hospital §3.12, provider §3.9). S1–S8 accepted by the hospital (§3.13). L1, L2 and F1 accepted by the provider (§3.10). **Current candidate: `1.0-rc3`** at `contracts/drafts/integration-v1-1.0-rc3/` (`80ddf896…c6a69`); the rc2 candidate is kept, superseded. **Not frozen, not implemented.** rc1 (`7ee7da46…`) stays the only valid contract. | Hospital review of rc3 (Q7, §5) |

**CR-003 detail** (provider plan §3.7 §4):

- **`artifact.released`** gains an optional `receipt_set: { set_ref, set_kind: documents | unit_return }`, present only for artifacts that need client acknowledgment. The intake slip carries none.
- **`receipt.submitted`** `receipts[]` items gain a required `set_ref`. The item's artifacts must equal exactly the artifacts of that set. `units_returned` must be true iff `set_kind = unit_return`.
- The same `line_ref` may appear in several items only with different `set_ref`s.
- **C5 rewritten:**
  - several pending sets per line are allowed;
  - acknowledging or raising a concern on one set never changes another;
  - issuing a document closes only the set containing the document it supersedes, and replaces it.
- **Fixtures:**
  - journey 18–19 rewritten;
  - new invalid fixtures: mixed slip + report, `units_returned` on a document set, missing `set_ref`, intake slip acknowledged;
  - new valid fixture: slip acknowledged while the report is still pending.

**Provider model changes CR-003 needs** (provider plan §3.7 §3, R1–R8; built only after agreement):

- **R1–R3:** `receipts` gets a set kind; returns create their own `unit_return` set; amendments replace only the superseded set.
- **R4:** intake slips create no set.
- **R5:** job closure requires **all** sets to be resolved.
- **R6:** per-set routes.
- **R7:** event marker.
- **R8:** the same behaviour in the client portal (one engine). This is the user's direction (Q5); the portal changes PC1–PC14 are in provider plan §3.8.

**Receipt is not acceptance (applies to both channels).** A unit-return receipt confirms only that the client got the unit back. A document receipt confirms only that the client got those exact revisions. Neither is technical acceptance of the work or results, provider technical review, job closure, or clinical release. Clinical release stays the hospital's own decision and is never sent or implied by the provider. Each receipt kind keeps its own stored statement and hash.

**Proof:** tests T1–T11 (provider plan §3.7 §5). Among them:

- acknowledging the slip leaves the report pending and job closure blocked;
- an unrelated document leaves the slip set untouched;
- an amendment replaces only its own set;
- mixed or wrong sets are rejected;
- the intake slip cannot be acknowledged;
- duplicate or concurrent acknowledgments produce one result each.

Repository hygiene (not a contract change): add `contracts/** -text` to `.gitattributes` when a project uses git. The hospital accepted this for when its repo is committed and the user authorizes it. The provider folder is not a git repository (checked 6 Dec 2026). The digest is already LF-normalized.

## 4. Pending questions

### 4.1 Contract and process (sessions)

| # | Question | Owner | Proposed answer (not decided) |
|---|---|---|---|
| Q1 | Keep the `1.0-rc1` label? | — | **Answered** by the hospital (§3.11): keep it. Superseded by rc2 if CR-003 is agreed. |
| Q2 | Provider conditions on CR-001 | — | **Answered** (§3.11): condition 1 changed (the unit stands alone), condition 2 accepted. Carried into CR-003. |
| Q3 | Return slip as the artifact instead of empty `artifacts` | — | **Answered** (§3.11): yes, via `artifact.released` `receiving_slip`; `custody.returned` gets no `document`. Carried into CR-003. |
| Q4 | Does the hospital accept CR-003 (separate receipt sets with `set_ref`, C5 rewritten, fixtures changed, published as `1.0-rc2`), or show contract evidence that 1.0 already permits it without changing E1–E5? | — | **Answered** (hospital §3.12): accepted as `1.0-rc2`, with changes A–E. The provider accepts A–E (§2.3). |
| Q6 | Does the hospital confirm provider clarifications S1–S8 in the rc2 candidate, and does its byte-identical copy verify with digest `480ca802…692cd`? | — | **Answered** (hospital §3.13): S1–S8 accepted; digest verified; L1, L2 and F1 requested |
| Q7 | Does the hospital confirm the rc3 wording of L1 and L2 and the reconciliation rule 9 (including: `closed_without_receipt` next to its own applied receipt is consistent, not attention), and does its byte-identical copy verify with `80ddf896…c6a69`? | — | **Answered: both sides accepted rc3; the user approved the freeze (6 Dec 2026).** |
| Q5 | Should the separate unit-return acknowledgment also apply to non-connected portal clients (one engine; changes the current portal workflow and e2e journey 2)? | User | **Direction given by the user (6 Dec 2026):** yes. The same separate receipt-set behaviour applies to portal and integrated clients through one business workflow; receipt stays separate from technical acceptance. Portal changes are documented in provider plan §3.8 (PC1–PC14). CR-003 is now agreed (Q4); the direction also covers late receipts (PC15, plan §3.10). **Decided; do not ask again.** Not implemented until the contract is frozen and the user gives the go. |

### 4.2 Organizational policy (people with authority, not the sessions)

These do not change the contract text. They must be answered before **adapters** are enabled for a real pair.

| # | Decision | Hospital ref | Provider ref | Owner |
|---|---|---|---|---|
| P1 | Who approves a partnership and data-sharing scope | §7.1 | O1 | Hospital Administrator / Chief of Hospital / DPO; provider management |
| P2 | Which remote human-authority assertions each side trusts | §7.2 | O2 | Both organizations |
| P3 | Hospital commercial signers for quotations | §7.3 | — | Hospital |
| P4 | Receipt method accepted (electronic / signed form / both) | §7.4 | O4 | Both |
| P5 | Poll interval (proposal 120 s) and acceptable lag | §7.5 | O5 | Both |
| P6 | Hosting reachability of the provider API (public HTTPS vs VPN) | §7.6 | O7 | Both IT |
| P7 | Credential rotation period (proposal 90 days) | §7.7 | O6 | Both IT |
| P8 | Retention of imported artifacts and integration logs | §7.8 | — | Hospital (records policy) |
| P9 | Emergency/extra-work rule after a failed calibration | §7.9 | O9 | Both |
| P10 | DPO confirmation of the unit snapshot fields | §7.10 | — | Hospital DPO |
| P11 | Event retention after ack (30 days, frozen contract §6) and `file_ref` expiry (24 h): both sessions accepted, and provider O5 is corrected to 30 days; organizational sign-off pending | §7.11 | §3.4, O5 | Both |
| P12 | `portal_decisions_allowed = false` for connected cases: both sessions accepted; Chief of Hospital confirmation pending | §7.12 | O3 | Hospital Chief + provider |
| P13 | Whether `contract_covered` is a valid basis for this hospital | §7.13 | — | Hospital |
| P14 | Which document kinds are shared through the feed | — | O8 | Provider + hospital |

## 5. Next actions

| # | Action | Who | Depends on |
|---|---|---|---|
| — | ~~Hospital writes CR-001; answers Q1–Q3~~ | Hospital session | **Done** (§3.10, §3.11). Not to be requested again. |
| — | ~~Provider assesses CR-001 and the §3.11 proposal; corrects O5~~ | Provider session | **Done** (plan §3.6, §3.7, §7 O5) |
| — | ~~Answer Q4 (CR-003) in the hospital plan~~ | Hospital session | **Done** (§3.12): accepted with A–E. Not to be requested again. |
| — | ~~Answer A–E; draft the rc2 candidate in a separate folder~~ | Provider session | **Done** (plan §3.9; `contracts/drafts/integration-v1-1.0-rc2/`, `480ca802…692cd`) |
| — | ~~Hospital reviews rc2 (Q6)~~ | Hospital session | **Done** (§3.13). Not to be requested again. |
| — | ~~Provider answers L1, L2, F1; drafts rc3~~ | Provider session | **Done** (plan §3.10; `contracts/drafts/integration-v1-1.0-rc3/`) |
| — | ~~Hospital reviews rc3 (Q7)~~ | Hospital session | **Done**: both sides accepted rc3. Not to be requested again. |
| — | ~~Answer Q5 (portal behaviour)~~ | User | **Done:** direction recorded (plan §3.8). Binding only with CR-003. |
| — | ~~Freeze rc3~~ | User + maintainer | **Done (6 Dec 2026)**: user approved; provider archived rc1 and promoted the exact rc3 copy (`80ddf896…c6a69` re-verified). The hospital promotes its own copy in its session. |
| 3a | Receipt-set build. **Provider, 6 Dec 2026: done for the shared operation and the portal** (R1–R6, R9, R10, PC1–PC15; T1–T10 in `backend/test/receipt-sets.test.ts`; see `docs/06-ROLE-WORKSPACES-AND-CHECKLIST.md` §3). Still to do with the adapter milestone: R7, R11–R13 (set markers in emitted messages, `receipt.submitted` by `set_ref`, closure `receipt_sets`), calling the same operation. No contract change. | Provider session | user go for the next adapter milestone |
| 4 | Collect P1–P14 from the responsible people | User / organizations | — |
| 5 | Provider P1 refactor (extract shared operations, no behaviour change). Contract-independent. | Provider session | user go |
| 6 | **Sandbox milestone 1** (pair, one request, one case, acknowledgment, retry, rejection). **Provider: done**: `docs/04-INTEGRATION-SANDBOX-MILESTONE1.md`, 9 tests + live run 14/14 PASS. **Hospital: its H1–H3 adapter**, in its own project; not verified by the provider. | Each session in its own project | user authorization (given 6 Dec 2026) |
| 6a | **Provider admin page "Hospital Connections"** (backlog B1): invite, review/activate/reject proposals, compatibility check, suspend/resume/revoke, failed items, verified unit mapping, delivery activity. Also implements the contract's hospital-initiated `POST credentials/rotate` (§7; previous credential valid 24 h). **Provider: done**: `docs/05-HOSPITAL-CONNECTIONS-ADMIN.md`, 12 backend tests + 1 e2e. No contract change. **For the hospital adapter:** rotation is now available; if a rotation response is lost, rotating again with the previous credential during the overlap replaces the lost credential and keeps the original overlap end (provider sandbox assumption P7). | Provider session | done (6 Dec 2026) |
| 7 | Promote rc3 in the hospital project (archive its rc1; copy the exact rc3; verify `80ddf896…c6a69`) | Hospital session | — |
| 8 | **Joint runtime test**, milestone 1: steps in `docs/04-INTEGRATION-SANDBOX-MILESTONE1.md` §4 (provider sandbox on `http://127.0.0.1:8790`, `provider_system_id` `provider-sandbox-01`, `site_ref` `site-main`). Both sessions record the result in their plans. | User runs both; each session checks its side | 6 (hospital) + 7 |
| 9 | Next milestones (`job.progress`, quotations, visits, custody, artifacts, receipts; files, rotation, retention) | Each session | 8 passed + user go |

### 5.1 Backlog (optional; not blocking milestone 1)

Provider build: ~~B1 admin "Connections" screen~~ (done, row 6a), B2 later message types, B3 files/rate limit/retention purge (rotation done), B4 P1 refactor.

Contract proposals for a future 1.x, to be agreed in writing by both sides:

- B5 optional `service_location` on a line;
- B6 `contract_release` echoed in the pairing response;
- B7 an earlier set-exception event (only on evidence);
- B8 the `CONTRACT.md` header label;
- B9 a provider-requested rotation signal (e.g. "rotation required" in `health`). In 1.0-rc3 only the hospital can rotate; the provider can only revoke and re-pair.

Details: `docs/04-INTEGRATION-SANDBOX-MILESTONE1.md` §6.

**Sandbox assumptions for P1–P14** (fictional, provider side): `docs/04-…` §3. They replace no organizational decision.

## 6. Change log

| Date | Event | Digest |
|---|---|---|
| 6 Dec 2026 | Hospital §3 proposal; provider 12 reconciliation items; hospital answers (§3.3) | — |
| 6 Dec 2026 | Provider drafts `contracts/integration-v1` `1.0-rc1` with C1–C7 | `7ee7da46…9a97650af` |
| 6 Dec 2026 | Hospital confirms C1–C7, copies the folder, verifies; provider re-verifies both copies → **frozen** | `7ee7da46…9a97650af` |
| 6 Dec 2026 | Coordination record created; CR-001/CR-002 logged as proposals; no contract change | unchanged |
| 6 Dec 2026 | Hospital §3.10 recorded (freeze accepted; CR-001 written as a 1.1 candidate). Provider CR-001 response with conditions (plan §3.6). Provider O5 corrected to 30 days. No contract change. | unchanged |
| 6 Dec 2026 | Hospital §3.11 recorded (return slip as `receiving_slip`; separate acknowledgment; "C5 reading"). Provider assessment (plan §3.7): intent accepted, "no text change" rejected on evidence E1–E5. CR-001 superseded; CR-003 (`1.0-rc2`) proposed. No contract change. | unchanged |
| 6 Dec 2026 | Q5 direction from the user: one receipt-set workflow for portal and integrated clients; receipt is not acceptance. Portal changes PC1–PC14 documented (plan §3.8). This waits for CR-003/Q4. No rc2, no code, no contract change. | unchanged |
| 6 Dec 2026 | Hospital §3.12 recorded: Q4 answered, CR-003 accepted as `1.0-rc2` with A–E. Provider accepts A–E and adds S1–S8 (plan §3.9). rc2 **candidate** drafted in `contracts/drafts/integration-v1-1.0-rc2/` for hospital review. rc1 folder untouched; nothing frozen; no implementation. | rc1 unchanged `7ee7da46…`; candidate `480ca802…692cd` |
| 6 Dec 2026 | Hospital §3.13 recorded: rc2 verified (`480ca802…`), S1–S8 accepted, L1/L2/F1 requested. Provider accepts L1, F1 and L2 (fixed display-only prefix), defines both late-receipt timelines, and adds reconciliation rule 9 and retry/race fixtures (plan §3.10). rc3 **candidate** drafted in `contracts/drafts/integration-v1-1.0-rc3/`; no new field, event or code. rc1 and rc2 untouched; nothing frozen; no implementation. | rc1 `7ee7da46…`; rc2 `480ca802…`; rc3 candidate `80ddf896…c6a69` |
| 6 Dec 2026 | **rc3 FROZEN** (user approval; both sides accepted). Provider: rc1 → `contracts/archive/integration-v1-1.0-rc1/`; exact rc3 copy → `contracts/integration-v1/`; digest re-verified. Provider sandbox milestone 1 implemented and tested (`docs/04-…`); joint runtime test pending the hospital adapter. | **`80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`** |
| 6 Dec 2026 | Provider admin page "Hospital Connections" (B1) and hospital-initiated `POST credentials/rotate` implemented in the provider project (`docs/05-…`). Backlog B9 (provider-requested rotation) recorded as a 1.x proposal only. No contract change; digest re-verified. | unchanged `80ddf896…c6a69` |
