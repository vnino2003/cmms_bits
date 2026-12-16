# 18. Four roles, catalog, and field work (9 Dec 2026)

> **Roles superseded by docs/20 (six roles).** Technical reviewer and Authorized signatory are roles again; the rest of this note (catalog, field work) still applies.

This round consolidates staff access into **four roles**, removes competency management and the catalog
review queue, and redesigns the technician's work page for a phone at a hospital. Earlier role notes
(docs/13, docs/16) describe the previous model; where they disagree, this document wins.

## 1. Research basis (what was actually looked at)

Only public documentation was read, through web search. **Mobbin was not accessed** (no account in this
environment), and no product was signed into or installed.

| Source (public docs) | What was taken |
|---|---|
| Microsoft Dynamics 365 Field Service: work order and booking status; mobile app | The technician's own status (traveling, in progress, completed) is separate from the office's closure of the work order. |
| ServiceNow Field Service Management: completing work on mobile | One task page: details and location first, then the checklist inside the task, then a summary. |
| Salesforce Field Service: service reports and mobile flows | Checklists run inside the work order; the report comes from the work order, not retyped. |
| MaintainX: meter readings in procedures | Readings are entered inside the procedure on the work order. |

Principles used: one page per job; prepare before starting; checklist and readings inside the job; the
technician's "submitted" is not the office's "closed". Offline work is advertised by some of these
products; **this application does not work offline and does not claim to**.

## 2. The four roles

| Role | Does | Does not |
|---|---|---|
| **System admin** | Staff accounts, role moves, review/signing authorizations, settings, company e-mail, hospital connections, audit log. | Client, commercial or technical work. |
| **Service coordinator** | Clients and contacts, client equipment, the equipment catalog, inquiries, requests, quotations, service agreements, client decisions (recorded with evidence), scheduling and assignment, custody and the lab board, reference instruments, company inventory, billing records, training desk, follow-up, filing signed completion forms and receipts. | Close jobs, review results, issue documents, approve its own exceptional pricing. |
| **Service manager** | Supervision and assignment oversight, pricing approval for exceptions, procedures and checklists, templates, accreditation scope, complaints and quality, invalidating instrument certificates, withdrawing documents, reviewing signed evidence, **final closure**. May do a job personally. | Review or sign **unless authorized** (section 3). |
| **Technician** | Prepares, performs and records the work assigned to them; attaches photos and the analyzer's original output. | Anything else. |

### Where the former roles went

Nothing is converted automatically. An account that still holds a retired role keeps **exactly** its
former access (menus included) and appears under **Staff and access → Role to decide**. The System admin
opens it, sees what the person would gain and lose, writes a basis, and moves it. The move is audited
(`user.role_moved`).

| Former role | Suggested new role | Notes |
|---|---|---|
| Operations manager | Service manager | Supervision, pricing approval, closure. |
| Commercial officer | Service coordinator | Quotations and agreements were already the coordinator's. |
| Technical reviewer | Service manager | Review is carried over **only if the admin ticks it**, as a review authorization. |
| Authorized signatory | Service manager | Signatory scopes are kept as they are. |
| Quality manager | Service manager | Complaints, accreditation scope, procedures, templates. |
| Custody officer | Service coordinator | Custody, lab board, instruments, inventory. |
| Billing officer | Service coordinator | Billing records. |

Retired roles cannot be granted again. All history, audit entries and earlier designations stay.

## 3. Review and signing are authorizations, not titles

- **Technical review** and **signing** (per document kind) are recorded by the System admin for an active
  **Service manager**, each with a basis (e.g. office order). Nobody records one for themself. Each can be
  revoked with a reason; the change applies on the person's next request. Both are listed on the person's
  row and in their history.
- A Service manager **without** an authorization does not review and does not sign. The title alone grants
  neither.
- **Separation**, unchanged in substance:
  - the person who did the work never reviews it, unless the company turns on the self-review exception
    (Settings) and the reviewer records a reason;
  - the person who did the work **never issues** its document, even with a signatory scope;
  - the person who uploaded signed evidence never accepts it; a Service manager reviews it.
- **Staffing limitation (permissions cannot solve this).** If a Service manager also does jobs, the company
  needs at least **two** authorized managers: one to review and one to sign that manager's work. A company
  with a single manager cannot review or issue that manager's own work through this application. The
  self-review exception only covers review, and only with a recorded reason; issuance has no exception.

## 4. Quotations: direct issue by policy

The coordinator prepares and issues a quotation **directly** when it is within the pricing policy. The
Service manager's pricing approval is needed only when (Settings):

- every quotation needs approval (`quotation_internal_approval_required`), or
- the discount is above a percent of the subtotal (`quotation_approval_discount_pct`, default 10), or
- the total reaches an amount (`quotation_approval_total_cents`, default 0 = off).

The draft shows why approval is needed, and Issue is refused until it is given. The coordinator can also
ask for approval anyway. **Issuing is not acceptance**: work is authorized only when the client's decision
is recorded with evidence (PO, signed quotation, written approval), or under a service agreement in force.

## 5. Competency management removed

The competency pages, the account section and the assignment check are gone. Qualification is the
company's own decision, kept outside this application. Existing competency rows stay in the database and
in record history; nothing was deleted. Assignment accepts an active technician or Service manager who
covers the client.

## 6. Equipment catalog

- **No approval queue.** A model is added where equipment is registered (register form, request line
  link). Pending models and manufacturers from before were approved by the migration, and the migration
  audit entry lists them.
- **Picker.** Type the brand or model; pick from the list; or "Add a new model" (manufacturer, model,
  category, with suggestions). The server reuses an entry written differently ("IP-100" = "ip 100") and,
  when a name only looks similar, asks the person to choose the existing entry or confirm a new one.
- **Maintenance** (Clients & equipment → Equipment catalog, coordinator): correct a name or category, or
  merge duplicates, each with a reason. A merged entry is kept (status `merged`) and its units move to the
  kept entry; a serial clash at the same client stops the merge. A "Possible duplicates" tab lists likely
  pairs.

## 7. The technician's work page

One page per job, made for a phone. A section index stays at the top of the screen.

1. **Prepare** (before starting): work order, procedure (the technician can set it here), service date,
   and the **reference instruments** to bring. Certificates are checked for the service date; one that is
   not valid then cannot be chosen. This is saved on the server, so it can be done the day before.
2. **Do the work** (after Start): checklist, measurements, findings and work done, parts, post-service
   verification (repair/PM), photos and other files. The **analyzer's original output** is attached right
   under the measurements; it is stored unchanged and is **never read into the results**.
3. **Finish**: overall outcome (never preselected), environment, decision rule, recommendation, safety
   concern, and a list of what is still missing with links to the section.

What stays distinguishable: **technician-entered results** (this page), **original output** (attached
files), **reviewed results** (the result version after technical review) and **issued documents** (the
PDF with its own number). Readings and the outcome start "not assessed".

**Saving.** Changes are saved to the server automatically a few seconds after typing stops, when the
page is hidden, and with **Save now**. The bar at the bottom says what is true: saving, saved (time), not
saved yet, or **not saved** with the reason; after a failure it retries and keeps saying so. Leaving the
page with unsaved changes asks first. There is no offline storage on the device.

**Returned for correction.** The reviewer's reason and name appear first; the previous entries are filled
in; submitting creates a new version and the earlier one is kept.

## 8. Other pages changed in this round

| Page | Change |
|---|---|
| Staff and access | Views: Active, Role to decide, Deactivated, All. Role filter. Columns: person, role (with retired role note), authorizations, client scope. One "Manage" dialog: move from a retired role (gains/losses), roles with one-line purposes, client scope, review and signing authorizations, account. |
| Menus | Built for the four roles; review and issue queues appear only with the authorization; retired holders keep their former menus until moved. |
| Job | Assignment lists technicians and Service managers (no competency text). The assignee's work page replaces the separate procedure/start controls. |
| Quotation | Shows whether pricing approval is needed and why; "Issue" or "Ask for pricing approval" accordingly. |
| Settings | Competency setting removed; quotation approval thresholds added; self-review exception explained. |
| Next step / dashboard | Owners named with the four roles (e.g. closure: Service manager). |

## 9. Showcase walkthrough (fictional data)

`npm run showcase:four-roles -w backend` moved the existing showcase database in place (a copy was kept
in `backend/data/backup-2026-12-09-showcase/`). Accounts were moved through the same admin API; the
account list and roles are in the git-ignored `backend/data/showcase-credentials.txt` (the password is
only there).

Follow request **"WALKTHROUGH (fictional): calibration of one infusion pump…"** across the roles:

1. **coord@** opens the request, confirms the scope, prepares a quotation. Put a 20% discount to see the
   approval rule, then **Ask for pricing approval**.
2. **ops@** (Service manager) approves the pricing.
3. **coord@** issues it, sends it from the conversation panel (test sink only), records the client's PO
   with evidence. The job is created. Assign **tech1@** and agree the visit date.
4. **tech1@** (try a phone-sized window) opens the job: Prepare (procedure, instruments), Start, record the
   checklist and a measurement, attach an analyzer file, choose the outcome, submit.
5. **reviewer@** (Service manager, authorized for review) approves or returns it.
6. **signatory@** (Service manager, authorized signatory) issues the certificate.
7. **coord@** generates the completion form and files the client-signed scan.
8. **ops@** accepts the signed form and closes the job.

`admin@` shows the Staff and access page with authorizations. A fresh showcase
(`npm run demo:showcase -- --reset`) now starts with the four roles.

## 10. Documents and templates

All controlled templates (calibration certificate, electrical safety test report, service report,
service summary, intake slip, return slip, completion form) still print **"reference baseline layout,
pending company approval"**. They need the company's approval of wording, layout, logo use and the
authorizer block before real use. Drafts are corrected before issue (return for correction); after issue
the only correction is an amendment.

## 11. Integration

`integration-v1` and its frozen contract are unchanged (checksum verified). The hospital project was not
touched. Connected cases keep their policy: the hospital's CMMS makes the quotation decision; this
application shows it read-only. Hospital connections remain a System admin task.

## 12. Not done in this round

- Mobbin and hands-on product trials (not accessible here).
- A visual pass over every remaining page beyond those listed in section 8.
- Equipment detail does not yet show catalog merge history inline (it is in the audit log).
- The workspace still computes an empty catalog count for compatibility; harmless.
