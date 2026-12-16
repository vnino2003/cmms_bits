# integration-v1 sandbox, milestone 1: provider side

**Status (6 Dec 2026):**

- Implemented and tested in the provider project only.
- Contract: frozen `1.0-rc3`, digest `80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69`.
- **Sandbox only:** fictional data, local addresses, no production deployment, no real client connection, no e-mail.
- The hospital adapter is built by the hospital session in its own project and is **not** verified here.

## 1. Milestone scope and result

| # | Milestone step | Provider implementation | Proof |
|---|---|---|---|
| 1 | Pair one fictional hospital with one fictional provider | Single-use invitation (hash stored), hospital proposal, admin activation with a verification note, credential issued **once** at pickup, release pinned to `1.0-rc3` | Test 1 + pairing test; live run |
| 2 | Hospital sends one service request | `POST /api/integrations/v1/messages` `service_request.submitted`, validated against the frozen schemas | Tests 2–3; live run |
| 3 | Provider creates exactly one case | Same `service_requests`/`request_lines` workflow (channel `hospital_integration`). Visible to the coordinator and to the client's own portal users, not to another client. | Tests 2–3 |
| 4 | Hospital receives the provider acknowledgment | `service_request.received` written in the same transaction; `GET events` and `POST events/ack` | Test 4; live run |
| 5 | Retry does not duplicate the case | Inbox dedupe by `message_id` (stored result, `duplicate: true`) and by `idempotency_key`; `correlation_id` → existing case; DB unique key per case; concurrent duplicates | Test 5; live run |
| 6 | Wrong credentials or client scope are rejected | `401 unauthorized` (missing, wrong or revoked credential); `403 identity_mismatch` (envelope not the authenticated connection); `403 forbidden_scope` (site not agreed, suspended connection); `422 validation_failed` / `400 unsupported_version` | Tests 6, 6b; live run |

**Live run** (real server process on port 8790, separate sandbox database, simulated hospital over HTTP):

- `npm run integration -- fake-hospital` printed **14 of 14 PASS**.
- Case `SR-2026-00001` was created once; the retry and a new message for the same case both returned it, and no second event was emitted.

**Not in milestone 1** (a later milestone):

- Commands other than `service_request.submitted` are refused with `validation_failed`, never half-applied.
- No events beyond `service_request.received` (no `job.progress` yet).
- No `POST files`, artifacts, credential rotation, rate limiting or event retention purge.

## 2. Code changes (provider project)

| File | Change |
|---|---|
| `backend/migrations/003_integration.sql` | New, additive. Gateway system user (cannot sign in), plus these tables: `integration_invitations`, `integration_proposals`, `integration_connections`, `integration_connection_sites`, `integration_refs`, `integration_inbox` (immutable), `integration_events` (immutable). |
| `backend/src/integration/contract.ts` | New. Reads schemas from `contracts/integration-v1/` and refuses to serve (`503 unavailable`) unless the folder digest equals the frozen digest. Includes a TypeScript port of `tools/verify.mjs`'s validator, a ULID generator and opaque refs. |
| `backend/src/integration/api.ts` | New. `/api/integrations/v1`: pairing (proposal and pickup), capabilities, health, messages, events, events/ack. Bearer only; no cookies or CSRF; contract error body; 1 MB limit; outgoing bodies validated before sending. |
| `backend/src/integration/apply.ts` | New. `service_request.submitted` → one request in the normal workflow:<br>• site via `site_ref` (C7);<br>• service mapping (C1);<br>• units linked **only** through a verified `unit_ref` mapping, otherwise kept as a snapshot for the coordinator;<br>• internal note with contact and hospital reference;<br>• notification and audit;<br>• `service_request.received` event. |
| `backend/src/integration/admin.ts` | New. `/api/v1/integrations` (permission `integrations.manage`): list, invite, activate, reject, suspend/resume/revoke, verified unit link. |
| `backend/src/app.ts` | Mounts both route sets. The integration API is mounted only when `integrationEnabled` (never in production). |
| `backend/src/config.ts` | `integrationSystemId` (`BSP_INTEGRATION_SYSTEM_ID`, default `provider-sandbox-01`); `integrationEnabled` (off in production, or with `BSP_INTEGRATION=off`). |
| `shared/src/permissions.ts` | New permission `integrations.manage`, granted to `provider_admin` |
| `shared/src/domain.ts` | Request channel `hospital_integration`; the existing UI shows it as "Hospital integration" |
| `backend/src/scripts/integration-sandbox.ts` | New CLI (local addresses only): `status`, `invite`, `activate`, `set-status`, `fake-hospital`. Scripts: `npm run integration -- …` |
| `backend/test/integration-milestone1.test.ts` | New, 9 tests through the real HTTP app |

**Unchanged:**

- The existing UI, animations, logo and mascot.
- The portal, public inquiry and encoded-request workflows.
- The frozen contract folder.
- The old hospital CMMS.

**Results:**

- All tests pass: shared 10, backend 48 (39 existing + 9 new).
- `npm run typecheck` is clean for shared, backend and frontend.

## 3. Fictional assumptions for unresolved policies (P1–P14)

These are sandbox values only. Each must be replaced by the responsible organization's decision before any real connection.

| Policy | Sandbox assumption |
|---|---|
| P1 partnership approval | A provider administrator records a free-text approval basis on the invitation and a verification note at activation. No hospital-side approval record is checked. |
| P2 trusted assertions | Hospital actor assertions are stored as "stated by the hospital" text only. They grant nothing locally. |
| P4 receipt method | Not used in milestone 1 |
| P5 poll interval | `poll_interval_seconds: 120` (proposal) |
| P6 reachability | Local `http://127.0.0.1` only. The CLI refuses other hosts. No public exposure. |
| P7 credential rotation | Hospital-initiated `POST credentials/rotate` (since the admin page): new credential once, previous valid 24 h. A repeated rotate with the previous credential during the overlap replaces a lost new credential and keeps the overlap end. The provider administrator can retire the previous credential early, or revoke. |
| P8 / P11 retention | Events kept; `event_retention_days: 30` is advertised, but no purge job yet, so `cursor_expired` never occurs |
| P10 unit snapshot fields | Stored as received (contract fields only) |
| P12 `portal_decisions_allowed` | `false` |
| P13 `contract_covered` | Not used in milestone 1 |
| P14 shared document kinds | Not used in milestone 1 |
| Service location | The contract line has no location, so lines start `on_site` and a coordinator may change it during scoping |
| Invitation lifetime | 72 h by default (1–168) |

## 4. Joint runtime test (provider + hospital sessions)

Run on one machine, with fictional data only. The provider sandbox uses **port 8790** and its own database file, so it never touches the normal demo (8788/5174), the hospital CMMS or its containers.

**Provider terminal** (in `cmms_service_provider\backend`):

1. Create a fresh sandbox database. Its fictional passwords go to `data\integration-sandbox.db.gz.credentials.txt`; open that file yourself and do not paste it anywhere.
   ```powershell
   $env:BSP_LOCAL_DB="data/integration-sandbox.db.gz"; $env:BSP_UPLOAD_DIR="data/integration-sandbox-uploads"; npm run demo -- --reset
   ```
2. Start the provider sandbox API and keep it running.
   ```powershell
   $env:BSP_PROFILE="development"; $env:BSP_PORT="8790"; $env:BSP_LOCAL_DB="data/integration-sandbox.db.gz"; $env:BSP_UPLOAD_DIR="data/integration-sandbox-uploads"; $env:BSP_INTEGRATION_SYSTEM_ID="provider-sandbox-01"; npx tsx src/main.ts
   ```
3. Optional provider self-check, in a second terminal. Expect 14 PASS.
   ```powershell
   $env:BSP_API="http://127.0.0.1:8790"; $env:BSP_ADMIN_EMAIL="admin@provider.test"; $env:BSP_ADMIN_PASSWORD=Read-Host "Sandbox admin password"; npm run integration -- fake-hospital
   ```
4. Provider admin invites Hospital A for its Main Campus. The invitation is shown once; hand it to the hospital operator.
   ```powershell
   npm run integration -- invite --org HOSP-A --site "Main Campus=site-main"
   ```

**Hospital terminal / UI** (hospital session's adapter, in its own project):

5. The hospital administrator registers the provider:
   - origin `http://127.0.0.1:8790`;
   - the invitation from step 4;
   - its own system id.

   The adapter sends `POST /api/integrations/v1/pairing/proposals` with `contract_release: "1.0-rc3"` and shows the returned `proposal_id` (`pp-…`).

**Provider terminal:**

6. Activate after "verifying" the hospital (sandbox note):
   ```powershell
   npm run integration -- activate --proposal pp-REPLACE --note "Sandbox: hospital IT confirmed by phone (fictional)"
   ```

**Hospital:**

7. Collect the credential (`GET pairing/proposals/:id` with `X-Pickup-Secret`). Check that `GET capabilities` returns `contract_release: "1.0-rc3"` and `site_refs` contains `site-main`.
8. Send one `service_request.submitted` from a local work order:
   - `site_ref: "site-main"`;
   - `recipient_system_id: "provider-sandbox-01"`;
   - `connection_id` from the pickup.

   Expected: `200 business_applied` with `references.provider_request` (e.g. `SR-2026-00001`).
9. Poll `GET events` → one `service_request.received` with `provider_reference` and per-line `equipment_match: pending_review`. Store it, then `POST events/ack`.
10. Retry: re-send the same outbox message (same `message_id`), e.g. after restarting the worker. Expected: `duplicate: true` with the same reference, and no new event.
11. Negative checks:
    - corrupt the stored credential → `401 unauthorized`, shown as *attention required*;
    - a work order for a site not agreed → `403 forbidden_scope`.

**Provider terminal, final check:**

12. Run:
    ```powershell
    npm run integration -- status
    ```
    Expected: one active connection, and an event count equal to the number of distinct cases sent. The provider's case list (provider UI against this sandbox, or the coordinator API) shows each case once, with channel "Hospital integration".
13. Optional: `npm run integration -- set-status --connection conn-REPLACE --status suspended --reason "joint test"`. The hospital's next call gets `403 forbidden_scope`, and its health shows `suspended`.

**Pass criteria:**

- Steps 7–11 behave exactly as stated.
- Exactly one provider case per hospital `correlation_id`.
- No error body outside the contract's error schema.
- Both sides record the run in their own plan.

Afterwards, stop the server (Ctrl+C). The sandbox files `data/integration-sandbox*` may be deleted at any time.

## 5. Blockers and dependencies

1. **The hospital adapter (H1–H3) is not built or verified by this session.** The joint test needs the hospital session's pairing, outbox and event poller.
2. **The hospital project must promote rc3** into its own `contracts/integration-v1/` and archive its rc1. That is the hospital session's work; this session does not touch `cmms/`.
3. **P1–P14 decisions by the organizations.** Until then, only the fictional assumptions above.
4. ~~No provider UI page for connections yet.~~ **Done:** Administration → Hospital connections (`docs/05-HOSPITAL-CONNECTIONS-ADMIN.md`). The CLI still works and uses the same API.

## 6. Backlog (not in milestone 1; contract improvements are proposals only)

**Provider build:**

| # | Item |
|---|---|
| B1 | ~~Admin screen "Connections" in the existing UI~~ **Done** (`docs/05-…`) |
| B2 | Later milestones: `job.progress`, quotations (`quotation.issued` / `quotation.decision`), visits, custody, artifacts and receipts (R1–R13, PC1–PC15) |
| B3 | `POST files`, `GET artifacts/:id/content`, `429 rate_limited`, event retention purge with `410 cursor_expired`. (`POST credentials/rotate` is done; see `docs/05-…`.) |
| B4 | P1 refactor: extract shared request operations, so portal, encoded and integration paths call one function |

**Contract improvement proposals** (none needed for milestone 1; for a future 1.x, agreed in writing):

| # | Item |
|---|---|
| B5 | Optional `service_location` on a line (on-site vs. workshop), so the provider need not default |
| B6 | Echo `contract_release` in the pairing proposal response. The hospital noted that its pinning works without it. |
| B7 | An earlier set-exception event (deferred in rc3, only on evidence) |
| B8 | The `CONTRACT.md` header still says "CANDIDATE … NOT FROZEN". Fix it only in a future revision. |
| B9 | A provider-requested rotation signal (e.g. "rotation required" in `health`). In 1.0-rc3 only the hospital rotates. |
