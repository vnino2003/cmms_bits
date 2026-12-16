# Biomedical Service Provider Platform

A separate system for an external biomedical service provider and its client hospitals. Hospitals request repair, preventive maintenance (PM), inspection and calibration. The provider then:

- scopes the request and quotes it, or authorizes it under a contract
- schedules and performs the work
- technically reviews each result
- issues controlled PDF reports and certificates
- records the client's receipt of documents and equipment

It is **not** the hospital CMMS in `../cmms`. That folder was used only as a read-only reference. This system has its own database, upload folder, ports (public website 5174, staff app 5175, API 8788), cookie (`bsp_session`), CSRF header (`X-BSP-Request`) and Docker project (`bsp-provider`).

The system works without AI, and nothing in it depends on AI.

- Background and analysis: [docs/00-DISCOVERY-ANALYSIS.md](docs/00-DISCOVERY-ANALYSIS.md)
- Decisions and the public sources behind them: [docs/01-DECISIONS-AND-RESEARCH-BASIS.md](docs/01-DECISIONS-AND-RESEARCH-BASIS.md)
- Handoff brief: [PROJECT_BRIEF.md](PROJECT_BRIEF.md)
- Public website and staff application as two apps: [docs/10-PUBLIC-AND-STAFF-APPS.md](docs/10-PUBLIC-AND-STAFF-APPS.md)

## Stack

Vue 3, TypeScript, Vite, Tailwind 4, Pinia and Vue Router for the two web apps. Node, Hono and Zod for the API. PostgreSQL in production; PGlite (embedded PostgreSQL) for local and demo use. pdfkit for documents. Vitest and Playwright for tests. Docker and Caddy for deployment.

```
shared/    vocabulary, permissions and pure business rules (money/VAT, certificate validity, job state machine)
backend/   API, migrations, PDF templates, scripts, tests
apps/public-web/  PUBLIC website: landing, services, quotation request, contact, training registration (no sign-in)
apps/staff-web/   STAFF application: sign-in and the internal workspace (role-based pages)
packages/ui/      shared by both apps: API client, formatting, design tokens/CSS, UI kit, brand assets, Vite config
contracts/        integration-v1 frozen contract
e2e/       Playwright browser journeys
deploy/    docker-compose + Caddyfile
```

## Requirements

Node 20.19+ or 22.12+ (developed on Node 24) and npm.

## Quick start (fictional demo data)

```powershell
npm install
```

```powershell
npm run demo
```

```powershell
npm run dev:demo
```

Open the public website at http://public.localhost:5174 and the staff application at http://staff.localhost:5175 (both talk to the one API on 127.0.0.1:8788). `*.localhost` resolves to this computer in current browsers; `http://localhost:5175/...` redirects to `staff.localhost`. Separate host names keep the staff cookie off the public site, which different ports alone would not.

One app at a time: `npm run dev:api`, `npm run dev:public`, `npm run dev:staff`. `npm run dev` starts all three (one backend).

If the API never prints "api listening" (the `tsx watch` file watcher can hang in a OneDrive-synced folder), use `npm run demo:run` instead. It runs the same API without auto-reload.

`npm run demo` creates `backend/data/provider-demo.db.gz` with fictional data:

- Hospital A (two sites, 10 infusion pumps plus an annex unit) and Hospital B
- One reference instrument with a valid certificate (IDA-01) and one with an expired certificate (ESA-01)
- A fictional demo procedure with **no real limits**
- A contract
- Every provider role and every client authority

It prints one random password for all demo accounts and also saves it to `backend/data/demo-credentials.txt` (git-ignored). Use `npm run demo -- --reset` to recreate the demo database.

| Account | Role |
| --- | --- |
| admin@provider.test | IT administrator (accounts and settings only) |
| coord@provider.test | Service coordinator |
| sales@provider.test | Commercial (quotations) |
| tech1@provider.test / tech2@provider.test | Technicians (tech2: PM competency only) |
| reviewer@provider.test | Technical reviewer |
| signatory@provider.test | Authorized signatory |
| quality@provider.test | Quality (complaints, accreditation scope, signatory scopes) |
| custody@provider.test | Equipment custody and reference instruments |
| billing@provider.test | Billing status |
| requester@ / approver@ / receiver@ / admin@hospital-a.test | Hospital A authorities |
| annex@hospital-a.test | Hospital A, Annex site only |
| requester@ / approver@ / receiver@hospital-b.test | Hospital B |

## Real (non-demo) local use

```powershell
npm run bootstrap-admin -- --email it@yourcompany.ph --name "Full Name"
```

```powershell
npm run dev
```

`bootstrap-admin` creates the first IT administrator with a one-time temporary password. It refuses to run if an administrator already exists. Every other account is created inside the application. Local data lives in `backend/data/provider.db.gz` and `backend/data/uploads/`.

## Checks

```powershell
npm run typecheck
```

```powershell
npm test
```

```powershell
npm run build
```

`npm run build` = `build:public` + `build:staff` + `build:api`; each app also builds on its own.

```powershell
npm run check:bundles
```

```powershell
npm run smoke
```

```powershell
npm run test:e2e
```

- `npm test`: shared rules plus the backend API suites: full journeys, isolation, authority and separation of duties, reference certificates, immutability, catalog, complaints.
- `npm run check:bundles`: the built public bundle contains no staff code (no sign-in, session or protected API call, no shell or assistant) and neither bundle contains a server-only variable or secret value.
- `npm run smoke`: starts the **built** server on a temporary database and checks health, the CSRF and Origin guards, authentication and security headers.
- `node scripts/preview-built.mjs` (launch config `provider-built-preview`): serves both built apps (public 5186, staff 5187) and the API (8791) against a throw-away copy of the e2e database.
- `npm run test:e2e`: runs both built apps (public.localhost:5184, staff.localhost:5185) and the API (8790) in Chromium against a throw-away demo database (`test-results/`). Run `npm run build` first. If Chromium is missing, run `npx playwright install chromium`.

### Against a real PostgreSQL server (scenario 41)

By default the tests use embedded PGlite. To run the same suites on PostgreSQL, start a **throw-away** server bound to localhost only, on a port that does not clash with the hospital CMMS (which uses 5432):

```powershell
docker run -d --name bsp-pg-verify -e POSTGRES_USER=bsp_verify -e POSTGRES_PASSWORD=<random> -e POSTGRES_DB=bsp_verify -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data postgres:17
```

```powershell
$env:BSP_TEST_DATABASE_URL = "postgres://bsp_verify:<random>@127.0.0.1:55432/bsp_verify"; npm test -w backend
```

Each test world creates its own fresh database on that server. For the browser journeys, create an **empty** database (for example `bsp_e2e`) and run `npm run test:e2e` with `BSP_E2E_DATABASE_URL` pointing at it. The fictional fixtures are loaded by `backend/test/seed-postgres-e2e.ts`, which refuses a database that already has users. Remove the container afterwards with `docker rm -f bsp-pg-verify`.

Verified on 7 Dec 2026 with PostgreSQL 17.12: 39/39 backend tests, 3/3 e2e journeys, and a `pg_dump -Fc` → `pg_restore` round trip. After the restore, row counts, document hashes and all 14 immutability triggers matched. The built server started on the restored database with no pending migrations, served issued PDFs whose bytes matched their SHA-256, kept Hospital B isolated, and issued the next request number. Uploaded files live on disk (`BSP_UPLOAD_DIR`), so back them up together with the database.

## Production (Docker)

```powershell
Copy-Item .env.example deploy/.env
```

Edit `deploy/.env` (the two host names `BSP_PUBLIC_DOMAIN` and `BSP_STAFF_DOMAIN`, database password, secret key), then:

```powershell
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

```powershell
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec api node backend/dist/scripts/bootstrap-admin.js --email it@yourcompany.ph --name "Full Name"
```

The server refuses to start in production without these:

- `DATABASE_URL` (PostgreSQL)
- `https://` origins for the public website and the staff application, on different host names (the retired single `BSP_PUBLIC_ORIGIN` is refused)
- a cookie name other than the CMMS's `cmms_session`

Migrations run automatically at startup, under a PostgreSQL advisory lock. Back up the `bsp_pgdata` and `bsp_uploads` volumes together. Run only **one** API process: it also runs reminders and quotation expiry every 15 minutes.

### Client demo (Vercel + VPS + Supabase)

A private, fictional demo of the staff application: staff app on Vercel, API on a VPS, database on Supabase. Steps, environment variables, backups and limits: [docs/CLIENT-DEMO-DEPLOYMENT.md](docs/CLIENT-DEMO-DEPLOYMENT.md). Files: `deploy/demo/`, `scripts/vercel-build-staff.mjs`, `npm run demo:load -w backend`.

## User interface (reused from the hospital CMMS)

The look is the existing Biomed CMMS design, copied (read-only source, nothing changed there). Since docs/10 the theme, UI kit and brand assets live in `packages/ui/`; the shell, Cal and workspace pages in `apps/staff-web/`:

- **Theme**: `src/style.css`, the CMMS Tailwind 4 tokens (canvas, surface, ink, accent…), Inter Variable, and the CMMS animations (page-enter, stagger, pop, rise, dialog/toast/drop transitions, reduced-motion handling). The older provider class names (`.btn`, `.input`, `.tbl`, `.h1`…) map onto the CMMS styles at the end of that file.
- **Components**: `src/components/ui/*`: UiButton, UiDialog, UiField, PageHeader, StateBlock, StatusBadge, ToastHost, NavIcon, Pager.
- **Logo**: the same app mark (`public/brand/biomed-symbol.svg`, favicon), with the product word "Biomed SERVICE".
- **Shell**: `AppShell.vue`: light sidebar, top bar with one "Go to…" palette, mobile drawer (docs/12). Menus are built per role (`src/nav.ts`, docs/13-ROLE-WORKSPACES.md); a person with several roles sees the union.

Hospital-only pages have no counterpart here: property, disposal, purchases and rounds.

## Public intake (no account needed)

The company's existing website stays the marketing site. This app adds only three public pages, which the website may link to once its owner approves (nothing here edits or connects to it):

- `/inquiry`: service inquiry / quotation request with several equipment lines and up to 3 attachments. It lands in the provider's **Web inquiries** inbox as submitted. A coordinator verifies it with the hospital and **converts** it into a service request for a verified client: the lines are carried over (linked to registered units or kept as unlisted units), so nothing is retyped. The request keeps channel `web_inquiry` and the inquiry reference.
- `/submitted`: shows only the random reference (e.g. `INQ-7KQ2M-9XD4T`). No public endpoint returns stored data.

Protections: CSRF header, validation and size limits, a honeypot field, minimum fill time measured on the server clock, an idempotency key (a double click makes one record), database-backed rate limits (10 per hour per address, 5 per e-mail), and PDF/JPEG/PNG/WebP-only attachments that stay internal (`public_upload_unverified`) and are readable only by staff who handle the inbox. Inquiries are never linked to a client by name or e-mail domain; the reviewer sees name matches only as hints. **No e-mail is sent**: there is no outbound channel, and adding one needs the provider's authorization.

Set the company website address in **Settings → corporate_site_url** to show a "Company website" link on the public pages.

Hospital people are **contacts without a login**, recorded by staff with their designations (requester, approver, receiver). One use is a PO approver whose designation is cited when the provider records a PO or signed quotation. A hospital CMMS connects through integration-v1 (Hospital connections), never through a person's login.

## Printouts

- **Service request (PDF)**, from the request page, for both the hospital (in scope) and the provider. It is an uncontrolled record copy of the stored request.
- **Job order / worksheet (PDF)**, provider only. It shows the authorized work, equipment, the selected procedure's checklist and blank result rows for paper fallback on site. Results still have to be entered in the system, which checks the reference certificates.
- Controlled documents (quotations, certificates and reports, slips, visit summaries) keep going through issuance with numbers, revisions and hashes.

## What the system enforces

- **Work orders are internal.** Hospitals see their requests, permitted job progress, agreed visits and released documents. They do not see assignees, internal notes, draft or unreviewed results, or internal planning notes.
- **Client isolation** applies to lists, direct IDs, search, files, issued documents, notifications and dashboards. A record outside your scope returns 404. Client users can also be limited to one site.
- **Client equipment and reference instruments are separate.** Hospitals own client equipment. The provider owns reference instruments and their certificate history.
- **One request covers many units; each unit gets its own job.** Each job has its own status, result, review, document, custody and receipt.
- **The exact reference certificate is checked on the service date.** The effective due date is the earlier of the stated validity and the provider's due date. The certificate is snapshotted into the result. A renewal never validates earlier work. Invalidating a certificate withdraws the instrument and lists the affected jobs for evaluation.
- **Separate receipt sets.** Each issued document has its own receipt set, and each return of a workshop unit has its own "returned unit" set (the return slip). They are confirmed, questioned, paper-evidenced or excepted one at a time; a new document never closes an unrelated set; an amendment replaces only its own set; a late confirmation after an exception keeps the exception in history. A signed paper form is evidence until a **different** authorized person accepts it. Job closure needs every set resolved. For cases from a connected hospital CMMS, provider-recorded decisions and receipts are read-only (they come through the CMMS).
- **Simplified roles, client workspace and client equipment (8 Dec 2026).** Primary roles: system admin, service coordinator (now also quotations and agreements), operations manager (independent pricing approval), technician, technical reviewer, quality manager; custody and billing optional. Signing is a scope granted to a technical person, not a login; the performer never issues their own document. Reads are enforced on the server (lists, records, files). Each client has a tabbed workspace; client equipment has server-side filters, pagination and a full unit history. Technician results start unassessed, progress is saved on the server, and original analyzer output is attached as evidence (never imported). See [docs/16-ROLES-CLIENTS-EQUIPMENT.md](docs/16-ROLES-CLIENTS-EQUIPMENT.md).
- **Four roles, catalog and field work (9 Dec 2026).** Staff access is now System admin, Service coordinator, Service manager and Technician. Former roles are moved deliberately by the admin (with a gains/losses preview); holders keep their old access until then. Technical review and signing are explicit authorizations of a Service manager, recorded by the admin with a basis; the performer never issues their own document. Competency management and the catalog review queue were removed (history kept); the catalog is maintained with rename/merge and duplicate checks. Quotations are issued directly within the pricing policy. The technician has one phone-first work page (prepare, do the work, finish) with automatic server saving. See [docs/18-FOUR-ROLES-AND-FIELD-WORK.md](docs/18-FOUR-ROLES-AND-FIELD-WORK.md).
- **Information layout and document templates rev 2 (9 Dec 2026).** Detail pages for requests, jobs, quotations and inquiries now read as: record header → next step and who is responsible → summary → work area → related records. Tables use column roles (IDs never break, long names wrap or clamp with the full text on hover, numbers right-aligned) and become labelled cards on phones. Controlled PDFs moved to template revision 2 (running header, identity block, headline result, repeated table headers, kept-together statements and signatures); issued PDFs are never re-rendered. A reviewed result can be returned for correction before issue; after issue the only correction is an amendment. Every list page uses one toolbar (tabs with counts, More, search, filters, sort, chips, URL state; a sheet on phones). Per-record history appears on every main detail page, and the Audit log has filters, paging, entry details and an audited CSV export. See [docs/17-INFORMATION-LAYOUT.md](docs/17-INFORMATION-LAYOUT.md).
- **Internal-first direction (7 Dec 2026).** One staff sign-in at `/staff/login`; client people are contacts without a login (the earlier client sign-in and its pages were removed on 8 Dec 2026, docs/15). New: internal inbox with stage/owner/next action, client conversation with drafts and explicit Send, company e-mail settings with a durable outbox (test sink in development, Gmail API via OAuth only where authorized), client decisions recorded with evidence, the client-signed completion form reviewed by a second person, and native training (public registration, training desk). See [docs/09-INTERNAL-FIRST-DIRECTION.md](docs/09-INTERNAL-FIRST-DIRECTION.md).
- **Public landing page and staff sign-in.** `/` is the public landing page and `/staff/login` the staff sign-in (`/login` goes there). The signed-in overview is `/app`. The workspace uses the client palette and logo. See [docs/07-PUBLIC-LANDING-AND-LOGIN.md](docs/07-PUBLIC-LANDING-AND-LOGIN.md) and [docs/BRAND-ASSETS.md](docs/BRAND-ASSETS.md).
- **Design system (7 Dec 2026).** One token set for the public site and the workspace (BITS green actions, deep-green brand surfaces, 8/12/16 px radii, Inter with optical sizing). There is a desktop breadcrumb bar and a Ctrl/⌘ K "Jump to" palette limited to the pages the person can already open. References, decisions, fixes and verification: [docs/08-DESIGN-SYSTEM-AND-REFERENCES.md](docs/08-DESIGN-SYSTEM-AND-REFERENCES.md).
- **Role workspaces.** The Overview shows the next-action queues of the responsibilities each person holds (live, scoped rows with the next step and its owner). See [docs/06-ROLE-WORKSPACES-AND-CHECKLIST.md](docs/06-ROLE-WORKSPACES-AND-CHECKLIST.md).
- **Steps are separate and are never derived from each other:** quotation approval by a designated client approver (or PO/signed-quotation evidence recorded by the provider), technical review, document issuance, client receipt, billing status, and the hospital's own clinical return-to-service.
  - The performer cannot review their own work unless the recorded exception setting is on and a reason is given.
  - Issuance needs a signatory scope granted by Quality.
  - Nobody can change their own roles.
- **Controlled PDFs.** Each has a template key and revision, a number, "Page x of y" and a SHA-256 hash. Drafts carry a DRAFT watermark. Amendments supersede the original and reference it. Issued files are immutable.
- **Calibration certificates** include:
  - "results relate only to the item calibrated"
  - "not reproduced except in full"
  - "uncertainty not stated" when none was evaluated
  - no calibration interval unless the client agreed one
  - "No accreditation is claimed" unless an active accreditation scope record covers the service
- **Append-only history:** audit log, job events, messages, reviews, results, reference uses, custody, issued quotation lines and stored files are protected by database triggers.
- **Billing is status tracking only.** Invoices and official receipts come from the provider's BIR-registered invoicing system (RA 11976 / EOPT); this system stores only their numbers and dates.

## Known limits (not implemented)

- No MFA, malware scanning of uploads, e-mail/SMS delivery (notifications are in-app only), or e-signature: the signatory's issuance is recorded, not cryptographically signed.
- No AI features (intentionally deferred).
- The demo procedure and the limits it states are fictional. Real procedures, tolerances, uncertainty budgets and any accreditation scope must come from the provider's own approved documents.
- Automated tests run on PGlite by default and have also been run against PostgreSQL 17 (see Checks). Before go-live, still walk through one full journey on the real staging server and test a restore of both the database and the upload folder.
- Login rate limiting is per process (in memory).
