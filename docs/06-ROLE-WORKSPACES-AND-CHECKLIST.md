# Role workspaces, receipt sets and completion checklist

Date: 6 December 2026 (Asia/Manila). Provider project only. Contract `integration-v1` **1.0-rc3** (digest `80ddf896…c6a69`, 90 fixtures) re-verified unchanged. No hospital-project, corporate-website or production change.

Evidence labels: **Verified** = in code with a passing test or browser check · **Confirmed requirement** = from the brief, the shared handoff or a recorded user direction · **Proposed** = a default chosen here, open to the provider's change · **Open** = an organizational decision; nothing is invented for it.

## 1. Gap summary (before this stage, from the code)

| Area | What existed (verified) | Gap found |
|---|---|---|
| Receipts | One receipt per issued document; the unit return was **merged** into it (`includes_equipment`); a newer document closed **every** pending receipt; closure read only the latest receipt; paper upload + record acknowledged immediately | Agreed separate receipt-set design (CR-003 / rc3 C5, R1–R10, PC1–PC15; user direction Q5) not built. Paper path had no review step. |
| Connected cases | Capabilities announced `portal_decisions_allowed: false` | Portal and provider-recorded decisions were **not** blocked for `hospital_integration` requests (silent conflict possible). |
| Overview | One grid of counts for everyone | No per-role next-action queues, owners or rows; admin/ops/quality/custody/billing had little or nothing actionable. |
| Lists | Requests, quotations and jobs: plain tables, a status select | No search, sort, paging, URL filters or "who acts next"; overview links with `?status=` were ignored. |
| Everything else | Roles, permissions, isolation, quotation revisions/expiry, variations, competency assignment, review without self-review, signatory scopes, amendments, custody slips, reference-certificate checks, invalidation, complaints, billing status, public inquiry/application, hospital connections admin | Kept as is (no rebuild). |

## 2. Role → responsibility → page → action → next owner

Each overview queue is a live, scoped query (`GET /api/v1/workspace`, `backend/src/modules/workspace.ts`), shown only to holders of the permission, and names the next step and its owner.

| Role | Responsibility | Page(s) | Primary actions (server-enforced) | Next owner |
|---|---|---|---|---|
| Provider administrator / IT (`provider_admin`) | Accounts, client access, connections, settings, audit | Overview (Applications, Nominations, Hospital connections queues), Provider staff, Clients, Access applications, Hospital connections, Settings, Audit log | Create/deactivate staff, assign roles (never own), verify/approve applications, invite/activate/suspend/revoke connections, review failed items | Requester or connection admin at the hospital. **Not** a reviewer or signatory: no `jobs.review`/`documents.issue` (test: admin workspace has no review/issuance queues) |
| Operations manager (`ops_manager`) | Workload, delays, exceptions, internal approval, closure | Overview (Unassigned, Overdue, Holds, Awaiting closure, Signed forms to review, Internal approval), Jobs queues, Visits, Audit | Assign/reassign, reschedule, hold/resume, approve pricing, close or close with exception, accept/return signed receipt evidence (not own upload) | Technician / commercial / coordinator |
| Service coordinator (`coordinator`) | Intake, clarification, clients, scheduling, custody coordination, receipts | Overview (Web inquiries, Triage, Unassigned, Closure, Evidence review, Receipt sets), Web inquiries, Requests, Clients, Visits, Jobs, Receipts | Convert inquiry, scope/clarify, register equipment, plan visits, assign, record custody, attach signed forms, close sets without receipt after reminders, close jobs | Commercial (quote), technician, client receiver |
| Quotation / commercial (`commercial`) | Quotations, revisions, contract coverage, variations | Overview (Lines to quote, Awaiting client), Quotations, Requests | Draft/issue immutable revisions, record PO/signed evidence (named approver in force), revise on request | Internal approver, then client approver |
| Technician (`technician`) | Assigned work and evidence | Today (My assigned jobs, Returned to me), My jobs, Reference instruments, Procedures | Start/hold/resume, record actual findings, readings, parts, exact reference certificate (checked on the service date), submit; raise variation | Technical reviewer |
| Technical reviewer (`reviewer`) | Review, corrections, procedures, competency, catalog | Overview (Awaiting review — "your own work" flagged, Failed/limited results, Catalog), Jobs, Procedures, Catalog | Approve or return with reason; self-review blocked unless the recorded exception setting is on | Signatory (or technician on return) |
| Authorized signatory (`signatory`) | Issuance within scope | Overview (Reviewed work awaiting issuance, badge in/outside your scope), Job → draft preview → Issue / Amend | Issue only with an active signatory scope for that document kind; amendment needs a reason and supersedes | Coordinator / client receiver |
| Quality manager (`quality`) | Complaints, withdrawal, templates, accreditation records, invalidation | Overview (Open complaints, Work using an invalidated certificate), Concerns, Issued documents, Accreditation scope, Instruments | Containment/investigation/resolution, follow-up line, withdraw a document (pending receipt sets become `withdrawn`; affected job returned), invalidate a certificate | Technical manager / commercial (follow-up authorization) |
| Asset / custody officer (`custody`) | Instruments and client units in custody | Overview (Units in custody, Receipt sets awaiting client, Instruments due), Instruments, Custody & receipts | Receive/dispatch/return (slips), upload instrument certificates, attach signed forms | Client receiver; coordinator for evidence review |
| Billing officer (`billing`) | Invoice/payment **status** only | Overview (Accepted work not invoiced / disputed, with technical-closure count shown separately), Billing status | Record invoice no./date and payment status from the BIR-registered system | — |
| Hospital requester | Requests, clarifications | Overview (Requests waiting for your answer, Service in progress), Requests, New request | Submit, answer clarification, withdraw | Provider coordinator |
| Hospital approver | Commercial decision | Overview (Quotations awaiting your decision), Quotations | Accept (confirms the exact total) / decline / ask revision — **not** for connected cases | Provider operations |
| Hospital receiver | Receipt only | Overview (Returned units to confirm, Documents awaiting receipt), Receipts | Confirm one set, or raise a concern on that set; late confirmation of an excepted set | Provider coordinator |
| Hospital administrator | Organization and nominations | Our organization | Nominate colleagues (inactive until the provider verifies) | Provider administrator |
| Hospital viewer | Read only | Overview (Following), lists | — | — |

Requesting, commercial approval and receipt stay separate authorities (verified: receiver workspace has no quotation queue; approver has no receipt queue).

## 3. Receipt sets: what was built (agreed design, now implemented)

**Confirmed requirement:** CR-003 / contract 1.0-rc3 C5; provider plan §3.7–§3.10 (R1–R10, PC1–PC15); user direction Q5 (same behaviour for portal and integrated clients); the request of 6 Dec 2026 to apply it.

- `backend/migrations/005_receipt_sets.sql` (additive): `set_kind` (`documents` / `unit_return` / `legacy_combined` for earlier rows, PC12), `custody_event_id`, `replaced_by_id`/`replaces_id`, statuses `superseded` and `withdrawn`, exception history (`exception_by/at`, kept on late receipt), `late`; table `receipt_evidence` (immutable except one review).
- Issuance (`core/documents.ts`): each document gets **its own** set; an amendment supersedes only the set holding the replaced revision (a decided set keeps its outcome). Unrelated sets untouched (R3, PC13).
- Return (`jobs.ts`): a `unit_return` set whose member is the return slip; the intake slip creates none (R2, R4).
- Closure (`receiptClosureGaps`): **every** set must be acknowledged, excepted, superseded or withdrawn; a concern blocks until handled; the job page lists each open set (R5, PC7).
- Routes (`modules/receipts.ts`, one operation): acknowledge / concern per set with kind-specific statements and hashes (PC2–PC4); stale or decided sets → `409 stale_revision` (S5); late receipt on a set closed without receipt keeps the exception and reopens nothing (R9, PC15); per-set paper form (PC5); per-set reminders (PC10).
- **Paper path** (confirmed requirement G): generate form → attach complete scan to the exact set → **a different authorized person** accepts or returns it → only acceptance acknowledges. No auto-acceptance, no OCR.
- **Connected cases:** `assertNotConnectedCase` blocks portal decisions, portal receipts and provider-recorded PO/paper alternatives for `hospital_integration` requests (`409 connected_case`); the UI shows them read-only.

**Not built here (later milestone, needs the user's go):** the integration-v1 adapter messages that carry sets (`artifact.released` with `receipt_set`, `receipt.submitted` with `set_ref`, `service_case.closed.receipt_sets`). They must call the same operation. Until then a connected case cannot record receipt through the API, so its jobs can only close via a recorded exception — reported, not worked around.

## 4. Checklist

| Item | Status | Evidence |
|---|---|---|
| Separate receipt sets, portal path (R1–R6, R9, R10, PC1–PC15) | **Done** | `test/receipt-sets.test.ts` (5 tests, T1–T10 + late + withdrawal + evidence + connected), `journey.test.ts`, e2e journey 3 |
| Paper evidence review step | **Done** | receipt-sets test 4 |
| Connected-case read-only policy | **Done** | receipt-sets test 5; quotation guard in `quotations.ts` |
| Role workspaces (all 10 provider roles + client authorities) | **Done** | `test/workspace.test.ts`; browser check (ops, receiver, mobile) |
| Two-hospital isolation in workspace/activity | **Done** | workspace test (Hospital B sees no A ids, empty activity) |
| Lists: search, filters from URL, sort, paging, next owner (requests, quotations, jobs, receipts) | **Done** | typecheck, build, e2e |
| Admin Hospital Connections (list, invite, proposals, activate, detail, check, suspend/revoke, failures, mappings) | **Done earlier**, unchanged, re-run | e2e `hospital-connections.spec.ts` passes |
| Set markers in integration messages (R7, R11–R13 emitter) | **Later** (milestone 2+) | — |
| Training / commissioning / consultancy deliverable workflows | **Later**, needs the provider's forms | `other` is not presented as training |
| Visit-level grouping view of partial batch completion | **Partial**: per-unit jobs and visit summary exist; no batch dashboard | — |
| Email/SMS, MFA, malware scanning, e-signature | **Not in scope** (unchanged limits) | README |
| Provider-initiated credential rotation | **Blocked by contract** (B9 proposal) | docs/05 §4 |

## 5. Open organizational inputs (not invented)

Approved forms/templates and numbering; real procedures, limits and uncertainty; actual signatories and scopes; accreditation scope evidence (the public website claims ISO/IEC 17025:2017 accreditation but names no body, number or scope — **no claim is printed** without an active scope record); who may accept paper evidence (proposed: anyone with `jobs.close` except the uploader); receipt exception waiting period (setting, default 10 days); P1–P14 in `contracts/COORDINATION.md`.
