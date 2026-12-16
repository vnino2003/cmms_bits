# 15: Client sign-in removed; ready for a hospital CMMS connection (8 Dec 2026)

The earlier hospital client portal was retired on 7 Dec 2026 (docs/09). It covered client sign-in,
access applications, nominations, and in-app client decisions and receipts. On 8 Dec 2026 its remaining
code, routes and wording were removed.

The system works fully on its own. Hospital people are **named contacts without a login**, recorded by
staff with their designations (requester, approver, receiver). A hospital system connects through
**integration-v1** (Administration → Hospital connections), never through a person's login.

## Removed

| Where | What |
|---|---|
| `apps/staff-web/src/views/ApplicationsView.vue`, `ApplicationDetailView.vue` | Deleted (old access applications). Routes `/applications*` and the `applications` workspace section removed. |
| `apps/staff-web/src/router.ts` | The retired-notice routes `/client/*`, `/apply`, `/portal/*` and `/portal-retired` removed; they are now the normal not-found page. A non-staff session (never issued) goes to the sign-in page. |
| `apps/staff-web/src/views/NotFoundView.vue` | `portal-retired` variant removed. |
| `apps/staff-web/src/views/StaffLoginView.vue`, `stores/session.ts` | The retired-account message and the `portal: 'staff'` login field removed. |
| `apps/staff-web/src/lib/portal.ts` | Renamed `lib/signin.ts`. The old client paths were dropped from the return-URL list. Return URLs are still same-origin app paths only, never external. |
| `apps/staff-web` labels | "former client portal" → "earlier online record"; "former portal message" → "earlier client message (historical)"; "Former portal login retired" → "Earlier sign-in disabled; history kept". |
| `apps/public-web/src/views/RetiredPortalView.vue` and its routes | Deleted. `/client/*`, `/apply`, `/portal/*` and `/portal-retired` show the normal public not-found page (no redirect). |
| `shared/src/surfaces.ts` | `applications` removed from the list of former staff pages. |
| `backend/src/auth/routes.ts` | The `portal` login field and the `wrong_portal` / `client_portal_retired` answers removed. A client contact is refused **exactly like a wrong password** (`401 invalid_credentials`, no session), audited as `auth.login_refused_contact`. |
| `backend/src/modules/intake.ts` | `POST /public/applications` and the staff `/applications` routes removed. |
| `backend/src/modules/clients.ts` | `POST /portal/nominations` removed. The contact fields `had_portal_login` / `portal_retired_at` are now returned as `had_login` / `login_disabled_at`. |
| `backend/src/modules/quotations.ts` | The client-only `POST /quotations/revisions/:rid/decision` removed. Staff record the client's decision with evidence. |
| `backend/src/modules/receipts.ts` | The client-only `POST /receipts/:id/acknowledge` removed. Concerns are recorded by staff only. The job history note no longer says "in the portal". |
| `backend/src/modules/requests.ts` | The client-session branch (channel `portal`) removed. Requests are recorded by staff or arrive through integration-v1. |
| `backend/src/modules/admin.ts` | The `portal_access` option removed: a client person is always created as a contact without a password. Resetting a contact's password answers `409 contact_has_no_login`. |
| `backend/src/modules/workspace.ts` | The "Retired access applications" and "Client nominations" queues removed. |
| `backend/src/core/documents.ts` | Quotation terms no longer say "in the portal". This affects new PDFs only; issued PDFs are fixed. |
| Tests | `login-portals.test.ts` was replaced by `staff-login.test.ts`: the same protections, plus 404 for every removed route. Other tests now expect 404 for the removed routes. The e2e tests check that old client addresses show the normal not-found page on both hosts. |

## Kept on purpose

**Data.** No migration was added, and nothing was deleted or migrated. This includes:
- `account_applications` rows;
- client contact rows, including older ones with a password hash;
- the `users.portal_retired_at` column;
- request rows with channel `portal` (the value stays allowed and is shown as historical);
- audit history with the old action names;
- uploads.

**integration-v1, unchanged:**
- the frozen contract, its checksum (verified), event names and semantics;
- the capability `portal_decisions_allowed: false`. This is a contract field: decisions on connected cases are made in the hospital CMMS;
- Hospital connections: pairing, activation, monitoring, mapping, revoke;
- inbound request mapping and the outbound `service_request.received` event;
- separate receipt sets for unit return and for documents, and receipt ≠ technical acceptance;
- per-connection isolation;
- the sandbox (`npm run sandbox:ui`).

**Security, unchanged together with its tests:**
- the staff cookie is host-only on the staff host;
- Host/surface checks;
- the CSRF header;
- return-URL validation (no external redirect from URL or query input).

## Older documents

The older docs (00–11, `PROJECT_BRIEF.md`, the contract drafts and the archive) are kept as dated decision
records. Where they describe a client portal, this document is the current state.
