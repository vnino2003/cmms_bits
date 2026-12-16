> Superseded in part by [docs/18](18-FOUR-ROLES-AND-FIELD-WORK.md): four roles, review and signing as authorizations, no competency or catalog review.

# 16 — Simplified roles, client workspace, client equipment and technician results (8 Dec 2026)

The provider is the only operator. Hospitals have no login, no portal and no account in this app; a
hospital system can connect only through *Hospital connections* (integration-v1, unchanged). The provider
records only the hospital units it services or registers for a service, never the whole inventory.

## 1. Roles

| Role | Primary? | Responsible for |
|---|---|---|
| System admin (`provider_admin`) | yes | Staff accounts, settings, e-mail/outbox, hospital connections, audit log. **No** client, commercial, technical or signing authority. |
| Service coordinator (`coordinator`) | yes | Inquiries, requests and scope, **quotations and service agreements**, client contacts and designations, client equipment, scheduling and assignment, custody/receipts, closure, complaints intake, training desk. |
| Operations manager (`ops_manager`) | yes | Oversight, **independent internal approval of quotation pricing**, closure-evidence review, billing reports. |
| Technician / service engineer (`technician`) | yes | Own assigned jobs: procedure, start, results, attachments, hold, variation. |
| Technical manager / reviewer (`reviewer`) | yes | Technical review (approve / return), procedures, competency, catalog review. |
| Quality manager (`quality`) | yes | Complaints and nonconforming work, accreditation scope, instrument invalidation, document withdrawal, **grants signatory scopes**, audit. |
| Custody / lab officer (`custody`) | optional | Lab board, intake/return, company inventory, reference instruments. Small companies give this to the coordinator (who already holds `custody.manage`). |
| Billing (`billing`) | optional | Billing status of issued work. |

**Signatory authority is a scope, not a role.** The quality manager grants a scope per document kind
(calibration certificate, test report, service report, service summary) with a written basis, to an
active person who holds a technical role (reviewer, technician, quality). The person keeps one login; the
scope adds the *Issue queue* and *Issued documents* to their menu and lets them issue. Nobody issues a
document for work they performed themselves (server rule), and a reviewer still cannot approve their own
result without the recorded self-review exception.

### What was combined
- **Commercial officer → Service coordinator.** Quotation preparation and service agreements move to the
  coordinator. The **independent pricing approval stays** with the operations manager: the preparer of a
  quotation cannot approve its pricing (unchanged rule).
- **Authorized signatory login → signatory scope** on a technical person.
- `clients.manage` was **removed from the system admin** (account administration is separate from client and
  commercial authority).

### Upgrade path (no silent change)
- Migration `009_work_drafts_and_roles.sql` changes **no** `user_roles` row. It records the mapping and
  the list of people holding legacy roles in the audit log (`roles.model_simplified`).
- Legacy roles `commercial` and `signatory` keep **exactly** their previous permissions for the people who
  hold them. They can be removed but **not granted again** (422). *Provider staff* shows a notice per
  legacy holder with the suggested mapping:
  - commercial → Service coordinator;
  - signatory → their technical role plus signatory scopes.
- A fresh install offers only the active roles.

### Pages per role (menu; `src/nav.ts`)

| Role | Menu | Can also open (from links) |
|---|---|---|
| System admin | Provider staff, Settings, E-mail & outbox, Hospital connections, Audit log | — |
| Service coordinator | Inquiries & quotes, Service requests, Quotations, Schedule, Jobs & assignment, Custody & receipts, Closure, Concerns & complaints, Training, Clients & contacts, Client equipment, Lab board | Issued documents |
| Operations manager | Schedule, Jobs, Quotation approval, Closure, Custody & receipts, Concerns & complaints, Training, Clients & contacts, Client equipment, Billing reports, Audit log | Requests, Issued documents |
| Technician | Today, My jobs, Procedures, Reference instruments | The units of their own jobs (unit history) |
| Reviewer | Review queue, Procedures, Competency, Catalog review, Client equipment | Jobs, Reference instruments, Issued documents |
| Quality manager | Concerns & complaints, Accreditation scope, Issued documents, Reference instruments, Signatory scopes, Audit log | Jobs, Client equipment |
| Custody (optional) | Lab board, Company inventory, Custody & receipts, Reference instruments, Client equipment | Jobs |
| Billing (optional) | Billing status, Issued documents | Jobs, Client equipment |
| + any signatory scope | Issue queue, Issued documents | Jobs, Client equipment |

### Actions and backend enforcement
A menu is not a security boundary. Every read below is checked on the server.
- A refused **list** answers 403.
- A refused **record** answers 404, so its existence is not disclosed.

| Data | Who may read | Endpoints checked |
|---|---|---|
| Clients | Office staff (`requests.manage`, `jobs.read_all`, `jobs.assign`, `quotations.manage`, `clients.manage`) | `GET /clients`, `/clients/:id` (+ counts trimmed to what the reader may see) |
| Requests | Coordinator, ops, legacy commercial | list, detail, `request.pdf` |
| Quotations | Coordinator, ops, legacy commercial | list, detail, `draft.pdf` |
| Jobs | `jobs.read_all` holders; a technician only their own jobs | list (incl. filters), detail, visits |
| Client equipment | Office staff; a technician only units of their own jobs | list, facets, detail |
| Documents | `jobs.read_all` holders; a technician only their own jobs | list, file download |
| Receipts / completion forms | Custody, closure roles; the assigned technician for their job's form | lists, PDFs, form detail |
| Files | Follows the owner record (job, document, request, quotation revision, receipt, completion form, complaint…) | `GET /files/:id` |
| Staff list | Full (e-mail, account state) only for `users.manage`; others get active provider staff without e-mail | `GET /admin/users` |

## 2. Hospital record, contact and staff account
- **Client (hospital) record**: an organization with sites and departments. It has no login, password,
  invitation or approval workflow.
- **Contact**: a named person of the hospital. A contact is a record, not an account. A contact may hold
  dated **designations** (authorized requester, approver for quotations, receiver), optionally limited to
  a site. Designations are shown as *in force*, *expired* or *revoked*, and are the basis for recording a
  client decision or a signed receipt.
- **Staff account**: provider personnel only. These are the only logins.

## 3. Client workspace (`/clients/:id`)
Clients moved from *Administration* to a new **Clients & equipment** group.

Each tab keeps its state in the URL (`?tab=`) and loads its data from the server, filtered by
`client_org_id`. The tabs:
- **Overview**: real counts and who may decide and sign.
- **Sites & departments**.
- **Contacts & authorizations**. Former login state is kept in a collapsed history.
- **Equipment**: the browser below with this client preselected, plus *Register a unit* with the client fixed.
- **Requests & jobs**.
- **Service history**.
- **Agreements & quotations**.
- **Documents**.

Empty tabs say what is missing and what to do next. A new client (Riverbend in the showcase) shows zeros, not invented numbers.

## 4. Client equipment (`/equipment`, `/equipment/:id`)
- **Server-side filters**: search (serial, asset tag, brand, model, client), client, site, department,
  category, manufacturer, model and record status. Sort by client, serial, asset tag, model, last service
  or most recent; pages of 25 (at most 100).
- **Result display**: a count, removable filter chips and *Clear all*. Everything is kept in the URL, so
  Back and shared links work. Desktop shows a table and a phone shows cards, with loading, error and
  empty states.
- **Last service** is the latest recorded service date. No due date is invented.
- **Registration**:
  - the site must belong to the client, and the department to that site;
  - the same model and serial under the same client is refused (link to the existing record);
  - the same model and serial under **another** client needs an explicit confirmation (transferred or
    different unit).
- **Unit detail** has four tabs:
  - **Service history**: every job on the unit with every result version, including returned and
    failed ones (never hidden by a later pass), and links to issued documents. Jobs the reader may not
    open are listed without a link.
  - **Documents**: revisions and withdrawn ones are shown.
  - **Custody & evidence**: intake and return, plus signed completion evidence for roles that handle it.
  - **Record details**: registration activity.
  - From the unit there is *New request for this unit*, with the client, site and unit prefilled.
- **Journeys**: Hospital → Equipment → Unit → History → Job → Report, and Job → *Unit and earlier service
  history* → an earlier job.
- **Distinct areas**: Client equipment (hospital-owned units), Lab board (hospital units physically with
  us), Company inventory (our assets) and Reference instruments (our test equipment). On the Lab board,
  *Work reviewed, still in custody* states whether the report or certificate is issued. A reviewed unit is
  not automatically cleared for return.

## 5. Technician results and attachments
- **Steps**: procedure → checklist → readings → instruments → findings → photos & files → review & submit.
- **Save**: stores the work in progress **on the server**, per job and technician (`PUT /jobs/:id/draft`,
  max 512 KB). The draft is restored when the job is reopened and cleared on submit. A failed save is shown
  as failed, and the entries stay on screen. Nothing is kept offline, and no offline mode is claimed.
- **No preselected Pass**: each new reading and the overall outcome start *not assessed*. The server
  refuses a submission with an unassessed reading, and *Submit* stays disabled until an outcome is chosen.
- **Attachments** are labelled per file:
  - Photo.
  - **Original instrument / analyzer output** (PDF, image, CSV or TXT; CSV/TXT only as this kind, valid
    UTF-8 text, always downloaded as a file).
  - Worksheet.
  - Supporting document.
- Files are stored unchanged with their SHA-256. **An attachment is never an import**: the readings are
  what the technician enters, and the reviewer checks them against the original output.
- **Labels on the job**:
  - "Technician-entered result, not yet reviewed / reviewed and approved / returned (kept as history)";
  - "The official result is the issued report or certificate".
- **Procedures** are created by technical personnel (reviewer/quality), not technicians.

## 6. Reports, signing and closure
- **Document kinds**: calibration certificate (CAL), electrical safety test report (TST) and service report
  (SRV, for PM, repair and inspection) remain distinct. Each is issued on its own template, by a person
  with the matching scope who did not perform the work.
- **Controls (unchanged)**:
  1. submission;
  2. technical review (approve or return with reason);
  3. issuance (PDF fixed; corrections by amendment);
  4. return and receipt;
  5. signed completion evidence uploaded;
  6. evidence review by **another person**;
  7. closure.
- **Exception closure** is recorded with its reason and evidence, and is never shown as client-signed.
- **Baseline templates that still need company approval** (all revision 1, written by us):
  QTN-TPL (quotation), CAL-TPL (calibration certificate), TST-TPL (test report), SRV-TPL (service report),
  SUM-TPL (service summary), RCV-TPL (receiving slip), ACK-TPL (completion acknowledgment). The company
  must approve wording, legal text, logo and the accreditation statement before real use.

## 7. Hospital integration
The frozen contract `contracts/integration-v1` and its checksum are unchanged (verified: 90 fixtures and
checksum OK). The hospital project was not touched.

**Open policy decision, reported separately:** for a *connected* case, can the provider's client-signed
completion form close the job, or must closure wait for the hospital CMMS's own acceptance or receipt?
Today `portal_decisions_allowed: false` means decisions are made in the hospital CMMS. The signed-form rule
for connected cases is not yet decided and should be agreed with the hospital side before go-live.

## 8. Showcase (`npm run demo:showcase -- --reset`, then `npm run showcase:ui`)
The showcase is a separate, fictional database (`provider-showcase.db.gz`); `provider-demo.db.gz` is
never touched. The accounts and the random password are in `backend/data/showcase-credentials.txt`
(git-ignored).

**Accounts (mapped to the new roles in the showcase only):**
- coord@ and sales@ are coordinators. sales@ prepares quotations; Carla approves pricing.
- signatory@ is a technician with signatory scopes.
- revsign@ is a reviewer with signatory scopes.
- reviewer@ is a reviewer with no scope.

**Hospitals:**
- Example General Hospital: many units across Main Campus (ICU, Emergency, Ward 3, Operating Rooms) and
  the Annex, enough to filter and page.
- Sample Valley.
- Demo Bay.
- **Riverbend**: a new client with contacts and three units, no history.

**Walk-through:**
1. **IPA-0001 (Example General)** has two jobs on one unit:
   - a calibration with manual readings and the analyzer's **original CSV and PDF output**; v1 was
     **returned for correction**, v2 was approved, and the certificate was issued;
   - then a **PM** with an issued service report.
2. **IPB-2 (Sample Valley)**: an electrical safety test that **failed**, was reviewed, and has an issued
   test report. A **separately quoted and authorized follow-up repair** is assigned.
3. **PM9-C-0002 (Demo Bay)**: test report issued; the client-signed completion form is uploaded and
   **awaiting review by another person**.
4. **IPA-0004 / workshop**: repair intake, D1 verification, issued report, ready for return. The annex
   unit's repair was returned, with receipts acknowledged and the signed form accepted, and the job was
   **properly closed**.
5. Plus requests and jobs at every other stage (docs/13 §3).

## 9. Verification (8 Dec 2026)
- `npm run typecheck`: clean. `npm test`: shared 14/14, backend 115/115, including the 18 new tests in
  `backend/test/roles-clients-equipment.test.ts`. They cover:
  - role model and migration;
  - legacy role grant refused;
  - scope eligibility;
  - e-mail hiding;
  - technician direct API refusals and contextual access;
  - admin without client access;
  - real counts;
  - filters, sort and pagination;
  - unit history;
  - placement mismatch;
  - duplicate and other-client serial;
  - server draft;
  - CSV original output kept byte-for-byte and accepted only as instrument output;
  - unassessed reading refused;
  - performer cannot issue while a scoped reviewer can.
- `npm run test:e2e`: 8/8, updated for unassessed readings and the explicit outcome.
- `npm run build` and `check:bundles`: OK. Contract verify: OK, checksum unchanged.
- UI: the showcase was checked at 1440 px and 375 px (screenshots in `docs/screenshots/roles-clients-equipment/`).
  - No horizontal overflow on the pages checked.
  - The unit history shows the returned v1 and the approved v2.
  - The technician's save is reported "Progress saved on the server".

## 10. Remaining gaps and decisions
- **Legacy role holders in real databases** must be mapped by an administrator: commercial → coordinator;
  signatory → technical role plus scopes. Nothing changes automatically.
- **Small teams** may combine roles on one person (e.g. coordinator + custody). Combining preparation and
  pricing approval of the same quotation is still refused.
- **Connected-case signed-form policy** is open (§7).
- **Templates** need company approval (§6).
- **Original output is not parsed**: there is no analyzer import or comparison. That would need a decision
  per analyzer format.
- **Due dates / intervals**: not shown in client equipment, because none are recorded reliably. A
  client-agreed interval exists only on jobs.
- **Activity tab** on a unit shows registry events only; work events are in each job's history.
