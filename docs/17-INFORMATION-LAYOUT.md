# 17 — Information layout, tables and controlled document templates (9 Dec 2026)

Goal: every staff page answers, in this order, **what record this is, its status, the next action and
who is responsible, the relevant details, then history**. The visual identity (colours, type, icons,
navigation) is unchanged. Generated documents get a cleaner, consistent layout as **template revision 2**.
Already issued documents are not touched.

## 1. Patterns used and where they come from

| Pattern | Reference (public) | Used here for |
|---|---|---|
| Object page: header with type, ID, status, key facts and the record's own actions; then sections | SAP Fiori design guidelines, *object page* and *dynamic page header* | Service request, service job, quotation and inquiry detail pages |
| "Next step + responsible" strip under the header | Fiori header-level messages; Atlassian/ServiceNow record "state + assignee" | `NextStep` (lib/nextStep.ts derives it from the record status) |
| Summary (facts) column + work column + related records | Fiori object page with side content; Salesforce Lightning record page (details, activity, related lists) | `record-grid`: summary first in the reading order, related records after the work on phones |
| Column roles: identifier never wraps, names wrap, long text is clamped with the full text in `title`, numbers right-aligned | GitHub Primer and Elastic EUI data-table guidance; Carbon *overflow content* | `col-id`, `col-name`, `col-text`, `col-num`, `col-date`, `col-status`, `clamp-1/2` |
| Tables become labelled cards on phones instead of side-scrolling | Responsive data-table practice (Primer, GOV.UK) | `v-stack` directive (header text copied into each cell's label) |
| Contained horizontal scroll only for dense numeric tables | EUI / Carbon | Readings tables keep their columns and scroll in their own box (`tbl-fit`) |
| Report content: title, laboratory/provider, unique ID on every page, page x of y, customer, item, method, dates, results with units, statements, authorizer | ISO/IEC 17025:2017 §7.8 as summarised by NIST, UKAS and EA guidance (public summaries only; the standard text is not reproduced) | All controlled PDFs |
| Decision rule stated with the conformity statement | ISO/IEC 17025 §7.8.6 (via the same public summaries) | Headline result box on certificates and reports |
| Electrical safety test record structure (test, measured, limit, result) | IEC 62353 is the commonly cited standard for recurrent tests; no official form was found publicly, so only the column structure is used | Test reports |

These are **reference examples only**. None of them is a template approved by the client company, and no
accreditation claim, certification mark, logo or proprietary wording was copied. All seven baseline
templates still print "reference baseline layout, pending company approval (not an approved company form)".

## 2. Staff pages

Shared building blocks (`apps/staff-web/src/components/record/`, `styles/records.css`, `lib/stack.ts`,
`lib/nextStep.ts`): `RecordHeader`, `NextStep`, `RecordSection`, `FactList`, `ResultVersion`.

| Page | What changed |
|---|---|
| Service request | Header (number, status, client · site, print). Next step + responsible, with **Confirm scope** only when the server allows it. Summary facts; work area: request text, units and services (one table, inline link-unit and per-line cancel), quotation/agreement actions, coordinator actions, conversation, internal notes. Quotations and attachments as related records. |
| Service job | Header (job, service type, status, outcome, unit, client · site). Next step + responsible. Summary (client, site, unit, service, request, authorization, technician, visit, procedure, receipt/due). Work area in process order: current step → work form → technical review → issue → **correct before issue** → custody → completion form → close; then results (newest version first, earlier versions kept), conversation, history. Related: documents, receipts, custody, attachments. |
| Quotation | Header with the issued PDF (or draft preview). Next step + responsible, **Start new revision** there. Summary (client, request, current revision, total, validity, preparer, pricing approver, issue, client decision). Draft editor grouped into lines, totals, commercial terms, internal notes. Revisions newest first with numbered lines and right-aligned amounts. |
| Inquiry | Header (reference, stage, organisation). Next step with owner. "As submitted" facts and owner/follow-up form in the summary column; message, equipment lines, convert, conversation, internal notes in the work area; quotations, possible clients and attachments as related. |
| Lists (requests, jobs, quotations, inquiries, clients, client equipment, documents, inventory, visits, instruments, procedures, billing, audit, accreditation, outbox, training sessions/bookings, client and equipment detail tabs, hospital connections) | Column roles applied; identifiers in monospace and never broken; long names and equipment descriptions wrap or clamp to two lines with the full text on hover; numbers right-aligned; **phones show labelled cards**. The jobs list was reduced from 9 to 7 columns (outcome joins status, visit joins assignee) so the next step is visible without scrolling. |
| Conversation panel | Buttons wrap on narrow screens (was 3 px wider than a 375 px phone). |

Checked with the showcase data at 1440 px and 375 px: no page-level horizontal overflow and no element
wider than its box (screenshots in `docs/screenshots/information-layout/`).

Not restructured in this pass (they received the table fixes only): client detail header, equipment
detail, inventory item, training session, hospital connection detail, new request form, the work form and
dialogs. They already follow the PageHeader/card pattern; a follow-up can move them to `RecordHeader`.

### 2.1 List toolbar (every list page)

One component, `components/list/ListToolbar.vue` (styles in `styles/lists.css`), replaces the scattered pill filters:

- **One tab strip** with live counts (server counts on Jobs, Requests, Receipts and Inquiries; client-side elsewhere). About five primary views show; rarer views sit under **More**. On phones the strip scrolls sideways and keeps the active tab in view.
- **One toolbar row**: search, small dropdowns (or a **Filters** popover when there are many, e.g. Equipment and the Audit log), sort and the result count.
- **Active-filter chips** with **Clear all**.
- **URL state** via `lib/urlState.ts` (`syncQuery`): view, filters, sort and page survive reload, back/forward and shared links. Defaults are left out of the URL; other query keys are kept.
- **Phones**: search plus a **Filters** button that opens a bottom sheet.
- Queue keys, their meaning, server queries and permissions are unchanged. Long explanatory subtitles were shortened or removed.

## 3. Controlled documents — template revision 2

`backend/src/pdf/render.ts` (one renderer for every document):

- **Running header** on every page: provider name and contact; document title, number, revision and
  "Issued <date>" or **DRAFT — NOT ISSUED**. Continuation pages say "<title> <no.> (continued)".
- **Identity block** on page 1: customer, request/job, item, serial/asset tag, service, dates, result version.
- **Headline result box** (certificates and reports): outcome, decision rule and any safety concern;
  green for pass, red for fail.
- Sections with a shaded heading bar; a heading is never left alone at the bottom of a page.
- **Tables**: wrapped cells, rows kept whole, header repeated after a page break with "(continued)",
  numeric columns right-aligned, failing results in bold red.
- **Totals** block right-aligned under quotation lines.
- **Statements and signatures are one closing block**: they move to a new page together rather than
  leaving signatures alone. Signature lines with name, position and date; fields the client fills in by
  hand stay blank.
- Footer: template label and "No. · Rev · Page x of y" on every page.

| Template | Was | Now |
|---|---|---|
| Quotation, calibration certificate, test report, service report, service summary, receiving/return slip, completion acknowledgment (`TEMPLATES` in core/documents.ts) | rev 1 | **rev 2** |
| Completion form (`COMPLETION_TEMPLATE`) | CMP-TPL rev 1 | **CMP-TPL rev 2** (adds position and date fields) |
| Receipt forms (printed on demand) | RET/ACK-TPL rev 2 | **rev 3** (adds position/department) |

The quotation now has an **"Accepted for the customer (authorized approver)"** signature field, because
a signed quotation is one of the accepted forms of client authorization.

**Old documents are unchanged.** Issued PDFs are stored files with their SHA-256 and are never
re-rendered; `documents.template_key/template_revision` records which revision produced each one. In the
showcase, all 35 issued documents (33 on rev 1, 2 on rev 2) were downloaded and their bytes matched the
stored SHA-256 (0 mismatches).

## 4. Correcting content before and after issue

| Stage | How content is corrected | Who |
|---|---|---|
| Quotation draft | Edit lines, discount, validity, scope, exclusions, turnaround, terms in the draft editor; preview the draft PDF | Service coordinator |
| Quotation after issue | Start a new revision (old revision kept) | Service coordinator |
| Result before review | Reviewer returns it; technician submits a corrected **version** (earlier version kept) | Reviewer |
| **Result reviewed, document not yet issued (new)** | *Correct before issue* on the job: the approved version is marked returned (kept, with the reason in the review trail), the job goes back to the technician, standing outcome falls back to the last still-approved version | Reviewer or authorized signatory (`POST /jobs/:id/reopen-for-correction`, audited as `job.reopened_before_issue`) |
| Customer, site or equipment facts | Edit the client or equipment record before issue; the document picks them up at issue | Coordinator (`equipment.manage`, client management) |
| After issue | **Amendment only**: a new document revision with the amendment reason supersedes the old one; the original stays | Authorized signatory |

The server refuses *correct before issue* once a report/certificate is issued (409: "correct it with an
amendment instead"). Test: `backend/test/references-and-records.test.ts` › *correction before issue*.

**Word export: not added.** Every correction above happens on the underlying record, with permissions
and audit; an editable Word copy of an issued PDF would create an uncontrolled second version of a
controlled document. If the company later wants to draft its own approved forms in Word, that is a
template-design task (new template revision), not an export.

## 5. History and audit log

**Per-record history.** `GET /api/v1/history/:kind/:id` (kinds: job, request, quotation, document, equipment, client, receipt, complaint, user, connection, inventory, inquiry) returns one newest-first timeline for the record and its own parts (e.g. a job's documents, receipts, completion forms and messages; a request's lines and quotations). Each entry has who (name and roles), when (Manila time), action, from → to, reason, the related record with a link, and the data recorded with it (passwords, secrets and token hashes hidden). Job status transitions from `job_events` are merged with their matching audit row so each step reads once.

- Access uses the same check as the record's own page, on the server: a record outside the user's client scope, connection or assignment answers 404. Equipment registry history is office-only, the same rule as the unit page's activity card.
- Placement: a **History** section at the end of the main column on Job, Request, Quotation and Inquiry pages; a **History** card on Equipment and Inventory item pages; a **Record history** tab on Client pages; a **History** tab on hospital connections; a **History** button (opens a dialog) on Documents, Receipts, Complaints and Users rows.
- Read-only: no edit or delete anywhere. `audit_logs` stays append-only by trigger.

**Audit log page** (`/audit`, `audit.read`): filters for person, action (or a whole action group), record type, record number or ID, date range (Manila days) and free text; server-side paging (50 per page); everything kept in the URL. Each row links to its record and expands to the recorded data, with before/after side by side where the event stored both. **Export CSV** (up to 5,000 rows of the current filter) needs `audit.read`, is UTF-8 with every cell quoted and formulas neutralised, and is itself recorded as `audit.exported` with the filters and row count.

No recorded event was renamed or changed meaning. integration-v1 is untouched.

Tests: `backend/test/history-and-audit.test.ts` (job timeline, scope 404s, request history, audit filters and paging, client-scope restriction, CSV export audited and refused without `audit.read`).

## 6. What was tested

- `npm run typecheck`, `npm test` (shared 14, backend 116 including the new test), `npm run build`,
  `npm run check:bundles`, `node contracts/integration-v1/tools/verify.mjs` (90 fixtures, checksum
  unchanged), `npm run test:e2e`.
- Showcase (staff.localhost:5190 / API 8793) with one added fictional long-text case: SR-2026-00023 (long
  description, two units), QTN-2026-00022 (long lines, discount, terms) and JOB-2026-00019 with 19 long
  readings, issued as **CAL-2026-00002** (4 pages, template rev 2). PDFs in
  `docs/screenshots/information-layout/pdf/`.
