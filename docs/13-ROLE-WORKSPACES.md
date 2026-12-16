> The role list here is superseded by [docs/18](18-FOUR-ROLES-AND-FIELD-WORK.md) (four roles).

# 13 — Role workspaces, technician work order and the showcase demo

Status: implemented (UI and routes). The server still checks the session, the permission and the client
scope on every request. Nothing here widens what an account can do through the API.

## 1. Menus are built from roles

`apps/staff-web/src/nav.ts` (`WORKSPACES`) gives each provider role its own menu and its own set of page
areas ("sections"). Several roles hold `jobs.read_all`, so a menu built from permissions made
coordinator, operations, reviewer, signatory and billing look alike. A person with several roles sees
the **union** of their menus, with duplicates removed.

The router guard (`router.ts`, `canOpen`) sends a direct URL to a page outside the person's sections
back to the overview. Overview, notifications and profile are always open. Dashboard queues, stage
counts and "Go to…" entries are filtered the same way.

### Roles matrix

> **Superseded on 8 Dec 2026 by [docs/16](16-ROLES-CLIENTS-EQUIPMENT.md):** the commercial officer is merged into the service coordinator, signing is a scope on a technical role (no signatory login), the admin no longer manages clients, and reads are enforced on the server. The table below is the earlier model, kept as history; legacy holders keep it until mapped.


| Role | Menu | Pages it may open (sections) |
|---|---|---|
| IT / provider admin | Provider staff, Settings, E-mail & outbox, Hospital connections, Audit log | users, settings, email, integrations, audit |
| Operations manager | Schedule, Jobs, Quotation approval, Closure, Custody & receipts, Training, Billing reports, Audit log | jobs, visits, quotations, requests, receipts, training, billing, audit |
| Service coordinator | Inquiries & quotes, Service requests, Schedule, Jobs & assignment, Custody & receipts, Closure, Concerns & complaints, Training, Lab board, Client equipment, Clients & contacts | inquiries, requests, quotations, jobs, visits, receipts, documents, complaints, training, lab, equipment, clients |
| Commercial officer | Quotations, Waiting for a quote, Client information | quotations, requests, clients, jobs |
| Technician | Today, My jobs, Procedures, Reference instruments | jobs, procedures, instruments |
| Technical reviewer | Review queue, Procedures, Competency, Catalog review | jobs, procedures, users, catalog, instruments |
| Authorized signatory | Issue queue, Issued documents | jobs, documents |
| Quality manager | Concerns & complaints, Accreditation scope, Reference instruments (invalidation), Signatory scopes, Audit log | complaints, accreditation, instruments, users, audit, jobs, documents |
| Custody / lab officer | Lab board, Company inventory, Custody & receipts (intake and return slips), Reference instruments | lab, inventory, receipts, instruments, jobs, equipment |
| Billing officer | Billing status, Issued documents | billing, documents, jobs |

`jobs` is open to roles whose queue links open a job (review, issue, billing, custody). Their menus
show only their own queue, not the full job list.

### Adjustments from the requested target (and why)

- **Coordinator: + Concerns & complaints.** The coordinator records client concerns by phone. The server already allows it (`requests.manage`).
- **Coordinator: + Lab board.** The coordinator owns the "received → assign/schedule" step for units in the lab.
- **Operations: + Custody & receipts.** Reviewing receipt evidence and closing without a receipt need `jobs.close`, which operations holds.
- **Quality: + Signatory scopes (/users).** The quality manager grants signatory scopes. There is no Templates page in the app (no UI or route exists), so Templates is not in the menu.
- **Technician: − Client equipment, − Issued documents.** The work-order card and the job screen show the unit and the documents of the technician's own job.
- **Admin: − Clients.** IT administration has no service pages.

### Backend read endpoints that could be tightened (listed, NOT changed)

The guard is UI-only. These reads still answer through the API for roles whose menu hides them:

- `GET /requests`, `/quotations`, `/documents`, `/equipment`, `/clients` answer for any provider account in scope (e.g. a technician).
- `GET /admin/users` answers for `jobs.assign`, `competency.manage` and `quality.manage` as well as `users.manage`, and includes e-mail addresses.
- `GET /jobs?queue=all` answers for `jobs.read_all` holders whose menu only shows a single queue (billing, signatory).

## 2. Technician work order (mobile-first)

- **Today / My jobs** (technician-only accounts): large work-order cards (`components/WorkOrderCard.vue`). Each card shows service and location, make/model, serial and asset tag, client · site · department, the scope or complaint, the schedule (today highlighted) and the status, with one large action button.
- **Job screen** (`components/WorkForm.vue`), as a step flow: Work order → Checklist (big Pass / Fail / N/A buttons) → Readings or Safety tests (one card per reading, labelled fields, Pass/Fail/N/A) → Findings & work → Parts → Post-service verification (repair/PM only, D1) → Instruments (only those valid on the service date can be ticked) → Photos & files (uploads to the job) → Review & submit (outcome, decision rule, environment, recommendation, safety concern, a list of what is still open).
- **Sticky action bar** (Back / Next / Submit). It sits at the end of the form, so it never hides the last content. Focused fields scroll clear of it (`scroll-margin-bottom`). Checked at 375 px.
- **Rules are unchanged.** The payload is the same as before, and the server still enforces the electrical-safety limits per test, the scope item per reading (D3), the decision rule, the verification (D1), certificate validity on the service date and competency.
- **Data added for the card.** The job list and detail now also return `department_name`, `scope_text` (the request line's problem, else the request description) and `preferred_schedule`. These are additive read fields on the staff API; integration-v1 is unchanged.
- **e2e (`e2e/journey.spec.ts`).** The technician steps now open each step from the "Work steps" list. They use `getByRole('radiogroup')` for the checklist, `getByLabel('Parameter 1')` etc. for readings, and `[data-instrument="IDA-01"]` for instruments. "Record work result", the Findings selector, "Submit for technical review" and "Result version 1" are kept.

## 3. Showcase demo (separate, fictional)

```
npm run demo:showcase            # creates backend/data/provider-showcase.db.gz (refuses if it exists)
npm run demo:showcase -- --reset # recreates the SHOWCASE database only
npm run showcase:ui              # API 127.0.0.1:8793, staff app http://staff.localhost:5190
```

- Writes only `backend/data/provider-showcase.db.gz`, `backend/data/showcase-uploads/` and `backend/data/showcase-credentials.txt` (all git-ignored).
- It never opens `provider-demo.db.gz`.
- The password is random and is written only to the credentials file.
- E-mail goes to the test sink.
- Every stage is created through the real API in-process, so every record passed the normal rules.
- Contents:
  - Three fictional hospitals with sites, departments, contacts and authorities: Example General Hospital, Sample Valley Medical Center and Demo Bay Hospital.
  - A web inquiry.
  - Requests at every stage: new, scoped, quotation awaiting internal approval, quotation with the client, authorized and unassigned, scheduled today, in progress, received in the lab, waiting for parts, waiting for client approval of a variation, awaiting review, reviewed and waiting for the signatory, an electrical safety test with an issued TST test report, a repair with D1 verification and an issued service report ready for return, and a closed repair with receipts and a client-signed completion form accepted.
  - Nine inventory items across all statuses.
- Accounts: one per role (`*@provider.test`) plus `revsign@provider.test` (reviewer + signatory).

Screenshots: `docs/screenshots/role-workspaces/` (per role desktop, mobile and mobile menu; technician steps at 375 px; lab board and inventory).
