# 33 — Generated documents: layout, opening, and company-maintained templates

Status: implemented on 2026-12-12. Layout revision **3** for every generated document. Additive migration `024_document_templates.sql`.

## 1. What was reviewed

Real PDFs from the showcase, rendered to images page by page, covered every kind of generated document:

- quotation;
- calibration certificate;
- electrical safety test report;
- service reports (diagnosis/assessment, repair, PM);
- service sheet (shared, five jobs);
- completion and receipt form;
- document receipt acknowledgment;
- equipment intake/return slip;
- job worksheet;
- request printout.

Each was then rendered again from sample data with **short** and **long** content, for all 12 templates. The command is `tsx src/scripts/render-samples.ts <outDir>`.

### Problems found (before)

| Problem | Where | Image |
|---|---|---|
| A long title wrapped into the "Rev" line and overprinted it | Completion and receipt form | `screenshots/documents/10-…` |
| Empty free-text sections printed a bare "—" and looked unfinished | Quotation (scope, exclusions, turnaround) | `11-…` |
| No company identity: no logo, no colour, no address line | All | — |
| Write-in tables and the findings area were filled with "—", leaving nowhere to write | Worksheet | — |
| Numbers in right-aligned columns ran into the next column ("24.9 ±5 %") | Certificates, test reports | — |
| Staff-named signature lines had no hint, and long names could overrun the detail line | Intake/return slip | — |
| Printout time shown in UTC | Worksheet and request printouts | — |
| A custody slip could not be opened by the job's technician or the collector, although it was linked from their pages ("not found") | Intake/return slip | — |
| The signed scan of a sheet or form had no link; the job summary offered the sheet only while it was open | Completion | — |

## 2. Layout (revision 3), in `backend/src/pdf/render.ts`

- **Letterhead**
  - A thin accent band across the top.
  - The company logo, then the company name, tagline, address and contact line.
  - The default is the company's own logo (`packages/ui/public/brand/client/bits-biomedical-logo.png`) with its dark brand green. Both can be changed in Document templates (§4).
- **Title**
  - Printed at the largest size that fits one line, from 13 pt down to 9 pt.
  - If it still does not fit, it wraps to two lines and the number and state move down. It never overprints them.
- **Sections:** a shaded heading with an accent mark. Each heading stays with the start of its content.
- **Empty free text** prints "None stated." in grey italics.
- **Write-in areas:** text made only of line breaks becomes ruled lines.
- **Blank table cells:** a single-space cell prints blank, and blank rows get writing height.
- **Tables**
  - Rows are never split across pages.
  - Long tables continue on the next page, with "(continued)" and the header repeated.
  - Numeric columns keep an 8 pt gutter.
  - Long words and serial numbers wrap.
- **Statements and signatures** are kept together. If they do not fit on the current page, they start on a new one.
- **Signature lines**
  - A printed staff name gets "Signature and date".
  - A hand-filled field keeps its own label (for example "Printed name:").
  - A long name wraps above its detail line.
- **Footer:** template and content revision on the left, "No. · Rev · Page x of y" on the right.
- **Drafts** have a DRAFT watermark and are never stored.
- **Issued documents** stay as stored files with their SHA-256 and are never rendered again. This layout applies only to documents generated from now on.

## 3. Opening documents (View / Print)

- `PdfLink.vue` is one component for every "View / Print" action. It is a real link (`target="_blank"`, `rel="noopener"`) that opens the PDF in the browser's own viewer, where staff view, print and download it. The server checks access each time the file is opened.
- **Added on:**
  - the job's "Official documents" list;
  - the documents register;
  - the completion summary: the sheet in every state, and the signed copy;
  - the completion history: each form, and each signed scan.
- **Access fix:** an intake/return slip has no job of its own. It now opens for:
  - anyone who may read one of the jobs it was issued for (through the "slip issued" job event);
  - the collector of a pickup or delivery for those jobs.

  Everyone else still gets "not found".
- **Printing** uses the browser's own print. No printer integration is needed:
  - the documents are A4 PDFs with fixed margins;
  - labels already have their own sizes (docs/31).

## 4. Company-maintained content (Settings → Document templates)

- **Who:** administrators, with the `settings.manage` permission. Other roles get 403.
- **What can be changed without code:**
  - **Letterhead:** accent colour, tagline, logo (PNG or JPEG, at most 400 KB, checked as a real image). The company name, address and contact line stay in Settings.
  - **Per template (12 keys):**
    - up to 8 extra company statements, printed after the fixed ones;
    - the company form reference (for example "BITS-QF-07 rev A"), which replaces the "pending company approval" footer wording;
    - an optional footer note.
- **What stays fixed in code, on purpose:**
  - the layout and every field drawn from the record;
  - the system statements that depend on recorded data: decision rule, accreditation scope, "not a clinical release", amendments.

  The editor lists these statements as read-only. Typed accreditation or ISO/IEC 17025 claims are refused, because such statements come only from the recorded scope.
- **History**
  - Every publish is a new revision and needs a reason. The table is append-only: a database trigger refuses UPDATE and DELETE.
  - Earlier revisions stay readable in the editor.
  - Each publish is audited (`document_template.published`); the logo bytes are left out of the audit entry.
- **Issued versions**
  - An issued document records the layout and content revision it used in `documents.template_revision` (for example `3.2`; `3` means code defaults only).
  - Its PDF is a stored file that a later revision never changes (tested byte for byte).
- **Preview**
  - Renders sample data, short or long, with the proposed content and the DRAFT watermark.
  - Opens in a new tab and stores nothing.
- **API**
  - `GET /api/v1/document-templates`
  - `GET /api/v1/document-templates/:key/revisions/:rev`
  - `POST /api/v1/document-templates/:key` with `{ content, note }`
  - `POST /api/v1/document-templates/:key/preview` with `{ content?, brand?, long? }`

### Why this approach

- A full visual or HTML template editor was not built. It would let anyone change what a certificate says and how results are shown, which breaks consistency and the meaning of issued documents.
- The text that companies actually maintain is editable, with revisions and history: letterhead, extra statements, approved form references.
- Structural changes stay a reviewed code change that bumps the layout revision.

## 5. Tests

- `backend/test/document-templates.test.ts` (5 tests):
  - permissions and validation, including the accreditation refusal and logo checks;
  - the database refuses edits and deletes of revisions;
  - preview stores nothing;
  - an issued slip records `3.1`, and its stored PDF is unchanged after a later revision;
  - who can open a custody slip;
  - short and long layout.
- Sample renders: all 12 templates, short (1 page) and long (3 pages), checked visually.

## 6. Remaining gaps

- **No photos or images inside reports yet.** Only the logo is drawn. Embedding attached photos (for example "condition as received") would be a separate change: size, order and client visibility need rules.
- **No electronic signatures.** Signature lines are for wet signatures, uploaded as scans and reviewed by a second person, as before.
- **Approval of templates.** One administrator can publish a revision. If company policy needs a second approver for form changes, add a "proposed → approved" step.
- **Old documents keep their old look.** Documents issued before 2026-12-12 keep layout revision 2. That is intended: they are the exact issued versions.
- **No unattended printing.** Browser print needs the printer chosen once per device. Unattended or batch printing would need printer integration, and nothing found so far needs it.
