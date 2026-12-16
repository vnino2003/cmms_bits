# Hospital Connections: provider admin page for integration-v1

> **Update 8 Dec 2026:** the client sign-in, access applications, nominations and retired-notice pages described below were removed. Old client addresses are ordinary not-found pages. Current state: [docs/15-CLIENT-PORTAL-REMOVAL.md](15-CLIENT-PORTAL-REMOVAL.md).

**Status (6 Dec 2026):**

- Implemented and tested in the provider project only (backlog item B1 of `docs/04`).
- Contract: the frozen `1.0-rc3` (`80ddf896…c6a69`), unchanged.
- Sandbox only: fictional hospitals, local addresses, no e-mail, no real organization.

The page replaces CLI-only administration. It uses the same business operations as the CLI: both call `/api/v1/integrations`, and the sandbox CLI (`npm run integration -- …`) still works unchanged. There is no second workflow and no simulated result.

## 1. Where it is and who can use it

**Navigation:**

1. Sign in as a provider administrator (role `provider_admin`, permission `integrations.manage`).
2. In the left menu, go to **Administration → Hospital connections**. For an IT-only administrator account this group is labelled **Access administration**.
3. The URL is `/admin/integrations`.
4. A connection's page is **Manage** → `/admin/integrations/connections/<id>`.

**Authorization:**

- Every operation checks `integrations.manage` **on the server**.
- Other staff (coordinator, operations, …) and hospital portal users:
  - see no menu entry;
  - are sent home from the URL;
  - get `403` from every API call.

**Cal:** "How do I connect a hospital CMMS?" points to this page. It is a fixed walkthrough with no AI.

## 2. What the page does

### List page: `Hospital Connections`

- **Header:**
  - contract release and digest check ("Contract 1.0-rc3 verified" / "Contract not loaded");
  - whether the integration API is on for this server;
  - the provider system id.
- **Attention cards:** proposals waiting for verification, and connections needing attention (unreviewed failed items, suspended, credential not collected, inactive client).
- **Connections tab.** For each connection:
  - verified client hospital (registered client and code), the stated hospital system id and the connection ref;
  - allowed sites (inactive sites flagged);
  - pinned contract release ("Not served" if it differs);
  - status and reason;
  - last communication (last authenticated call), with counts of messages and events;
  - actionable errors: open failed items with the last code and message, credential not collected, events not yet acknowledged, rotation overlap.
- **Pairing proposals tab.** For each pending proposal, side by side:
  - *what the hospital stated* (unverified): organization, system id, installation, administrator, release;
  - *the invitation*: registered client, allowed sites with `site_ref`, approval basis, who invited and when.

  Warnings block activation: release not served, a live connection for the same hospital system, inactive client, or inactive site.
  - **Activate…** needs a verification note and the confirmation "verified independently" (contract §9).
  - **Reject** needs a reason.

  Decided proposals are kept below, with "credential collected / not yet".
- **Invitations tab:**
  - state (open / used / expired / cancelled), sites, expiry, creator, and the proposal it produced;
  - **Cancel** for open invitations.
- **Invite a hospital:**
  - choose a registered, active client;
  - tick its active sites and edit each `site_ref`;
  - give the approval basis and the expiry (24 h / 72 h / 7 days).

  The invitation is displayed **once** in its own dialog, with **Copy**. Closing the dialog removes it from the page. Only its hash is stored.

### Connection page

- **Test compatibility** runs server-side checks and sends no message to the hospital:
  - frozen contract loaded;
  - API enabled;
  - release pinned and served;
  - status;
  - credential collected;
  - client active;
  - agreed sites active;
  - recent contact;
  - failed items reviewed;
  - events acknowledged.

  Each check returns Pass / Check / Fail with the reason. The check is audited.
- **Suspend / Resume / Revoke.** Each needs a reason. Revoke also needs a confirmation, is final, and keeps history.
- **Identity and authorization:** registered client, the hospital's stated details, approval basis, verification note, who activated it and when, allowed sites.
- **Credential.**
  - Shows: collected date, current **hint** only (`bspi…xxxx`), last rotation, and the end of the previous credential's validity during the rotation overlap.
  - **Retire previous credential now** ends the overlap early.
  - Credentials are never shown or returned (see §4 blocker 1).
- **Delivery & activity:**
  - messages received (type, correlation, result, link to the created service request);
  - events sent (sequence, type, Acknowledged / Waiting for pickup).
- **Failed items:**
  - Calls refused for a known connection (e.g. `403 forbidden_scope`, `422 validation_failed`, `401` with a revoked credential).
  - Stored for each: operation, message id, type, correlation, HTTP status, error code and message. **No body and no credential is stored.**
  - Safe handling: a refused call changed nothing. The hospital keeps its message and corrects or resends it. The administrator records what was done with **Mark reviewed…**.
  - There is no provider-side "retry": the provider makes no outbound calls and never replays a hospital's message.
- **Unit mapping:**
  - Hospital units seen in this connection's requests that have no verified mapping are listed, with their snapshot and the request.
  - **Map…** lists only *registered, active* equipment of this client at the *agreed sites*.
    - A serial match is shown as "Serial matches — verify", never selected automatically.
    - It needs a verification basis and the confirmation that the unit itself was verified.
  - Future requests for that unit arrive linked.
  - **Remove…** (with a reason) stops future linking; lines already received keep their equipment.

## 3. Code changes

| File | Change |
|---|---|
| `backend/migrations/004_integration_admin.sql` | New, additive. Adds these columns:<br>• connections: `last_seen_at`, `previous_credential_hash`, `previous_valid_until`, `credential_rotated_at`;<br>• invitations: `cancelled_at/by`, `cancel_reason`.<br>New table `integration_failures`, holding identifiers and the error only. |
| `backend/src/integration/api.ts` | • `authenticate` also accepts the previous credential until `previous_valid_until`, and records last contact (at most once a minute).<br>• Refused calls of a known connection are written to `integration_failures` after the rolled-back transaction.<br>• **`POST credentials/rotate`** (contract §7): new credential shown once, the previous one valid 24 h; audited.<br>• Cancelled invitations cannot be redeemed. |
| `backend/src/integration/admin.ts` | Existing list/invite/activate/reject/status/unit-link, extended. New routes:<br>• `GET /clients`;<br>• `POST /invitations/:id/cancel`;<br>• `GET /connections/:id`;<br>• `POST /connections/:id/check`;<br>• `POST /connections/:id/retire-previous-credential`;<br>• `POST /connections/:id/failures/:fid/review`;<br>• `POST /connections/:id/unit-links/remove`.<br>Activation refuses a release this server does not serve. Resume refuses a mismatched release. Unit links accept only active equipment at agreed sites, and refuse duplicates. Every route requires `integrations.manage`; the unit link no longer also accepts `equipment.manage`. |
| `frontend/src/views/HospitalConnectionsView.vue` and `HospitalConnectionDetailView.vue` | New pages built with the existing CMMS components: `PageHeader`, `StateBlock`, `StatusBadge`/`Badge`, `UiButton`, `UiDialog`, `UiField`, chips, `.card`/`.tbl`/`.kv`, plus the existing animations (`stagger`, `enter-fade`) and toasts. |
| `frontend/src/router.ts`, `nav.ts` | • Two routes with `meta.perm`; the guard sends accounts without the permission home.<br>• A menu entry in Administration (provider) and in Access administration (IT-only admins), with the existing `integrations` icon. |
| `frontend/src/components/Badge.vue` | Tones for `suspended`, `pending_verification`, `revoked`, `used` |
| ~~`frontend/src/lib/cal-guide.ts`~~ | Removed with the Cal assistant (docs/12-STAFF-REDESIGN.md) |
| `backend/src/app.ts` | The built app now also serves `/brand/*` and `/favicon.svg`. The logo symbol was missing when the server served the built UI (an existing bug, found in this check). |
| `frontend/vite.config.ts`, `scripts/sandbox-ui.mjs`, `package.json` (`sandbox:ui`), `.claude/launch.json` | Optional second UI on **5176** against the sandbox API on **8790**, beside the normal demo |
| `backend/test/integration-helpers.ts` (moved out of the milestone-1 test), `backend/test/integration-admin.test.ts` | 12 new backend tests |
| `e2e/hospital-connections.spec.ts` | New browser test with two fictional hospitals |

**Unchanged:**

- the frozen contract folder (digest re-verified);
- the public inquiry and hospital portal workflows;
- the logo, the Cal mascot and the visual design;
- the hospital project and the corporate website.

## 4. Blockers and limits (reported, not worked around)

1. **Provider-initiated credential rotation is not in integration-v1 `1.0-rc3`.**
   - The contract has only the hospital-initiated `POST credentials/rotate`, and that is now implemented.
   - A provider-issued credential would need a delivery path the contract does not define, and the credential must never be shown to the provider.
   - The page therefore offers:
     - the rotation status;
     - "Retire previous credential now";
     - **revoke and pair again** as the provider-side way to replace a credential.
   - A provider-requested rotation, e.g. a "rotation required" flag in `health`, is a contract proposal for a future 1.x (backlog B9). It is not a change made here.
2. **Rotation retry rule (sandbox assumption P7).**
   - If a hospital loses a rotation response and calls rotate again with the previous credential during the overlap, the lost credential is replaced and the original overlap end is kept.
   - The contract allows this behaviour but does not describe it. The hospital session should know it.
3. **"Verified client hospital" means a registered, active client organization in this workspace**, and P1 still applies: the approval basis and the verification note are free text written by the administrator. No hospital-side approval record is checked.
4. **No outbound calls.**
   - "Test compatibility" checks this server's state only.
   - The hospital tests reachability with `health`/`capabilities`.

## 5. Checks run

- `npm run typecheck`: clean (shared, backend, frontend).
- `npm test`: shared 10, backend **60** (48 existing + 12 new), all pass.
- The 12 new backend tests cover:
  - permission enforcement for coordinator, operations, hospital admin, hospital requester and anonymous users;
  - unauthorized activation or rejection;
  - invitation expiry, reuse and cancel;
  - release mismatch at proposal, activation and resume;
  - scope mismatch recorded as a failed item (no payload) and reviewed;
  - **two-hospital isolation** across events, activity, failures, equipment, failure review and mapping;
  - activity and acknowledgment;
  - unit mapping (agreed site only, active only, no duplicates, removal);
  - rotation (shown once, 24 h overlap, lost-response retry, early retirement);
  - compatibility check;
  - suspend, resume and revoke (final; history kept; re-pairing possible);
  - no invitation or credential in any admin response or audit entry.
- `npx playwright test`: **4 passed**: the existing 3 journeys plus the new `hospital-connections.spec.ts`. The new spec, through the built UI:
  - admin invites Hospital A and Hospital B; each invitation is shown once and gone after closing;
  - reuse gets `401`; rc2 gets `400 unsupported_version`;
  - the proposal review shows stated vs. invited details; activation needs the verification confirmation;
  - credentials are collected once;
  - in-scope requests succeed and out-of-scope gets `403`;
  - B sees only its own events;
  - the list shows status, sites, last communication and the `forbidden_scope` failure; no credential is in the page;
  - on the detail page: compatibility check; A's case only; failure reviewed; unit mapped;
  - revoke: A gets `401`, B keeps working;
  - the coordinator has no menu entry, is redirected, and gets `403`;
  - the hospital portal and the public inquiry page still work.
- The screenshots were checked by eye; they are in `test-results/hospital-connections/`.
- Live sandbox API (port 8790, migration 004 applied): `npm run integration -- fake-hospital` printed **14/14 PASS**.

## 6. Using it in the sandbox

1. Start the provider sandbox API and UI together (the normal demo can keep running):
   ```powershell
   npm run sandbox:ui
   ```
   This uses `backend/data/integration-sandbox.db.gz`. Create it first with `docs/04` §4 step 1.
2. Open `http://localhost:5176`. Sign in as `admin@provider.test`; its fictional password is in `backend/data/integration-sandbox.db.gz.credentials.txt`.
3. Go to **Hospital connections** → **Invite a hospital**, and choose *Hospital A (fictional)*. Tick *Main Campus*, set `site_ref` to `site-main`, give an approval basis, and choose **Create invitation**.
4. Hand the one-time invitation to the hospital adapter. Its proposal appears under **Pairing proposals**.
5. Verify the hospital, then **Activate…**. The hospital collects its credential.
6. Watch **Connections** and the connection page: activity, failed items, unit mapping, and **Test compatibility**.
