# 29 · Redesign direction: "Calibrated workbench"

Date: 10 December 2026. Scope: the staff application (`apps/staff-web`), the shared UI package (`packages/ui`), the staff
sign-in and the public website (`apps/public-web`). The backend, the rules in `shared`, the hospital-integration contract
(`contracts/integration-v1`) and the data are not changed by this redesign.

This document records what was inspected, what was researched (and what could not be reached), the decisions taken, and the
system that implements them. §8 lists open decisions and workflow observations; none of them changed what an action means.

> **Revision 2 (same day, after the owner's review) — read §9 first.** The owner kept the original colour palette and the
> original light sidebar, asked for the staff sign-in to be put back exactly as it was, and asked for a different *layout*:
> modern and premium, using their own LINAW AI prototype as the visual reference. §9 records what changed. Where §3–§7
> describe the dark rail, the context bar, the technician bottom tabs, the rebuilt sign-in or the public-site tweaks, they
> are superseded: those were reverted.

---

## 1. What was inspected (evidence, not older docs)

The running showcase (`provider-showcase`, staff app on `http://staff.localhost:5190`) was opened for every one of the six
roles (System admin, Service coordinator, Service manager, Technician, Technical reviewer, Authorized signatory) on desktop
(1440 px) and phone (390 px). The "before" captures are in `docs/screenshots/redesign/before/` (60 images; none had a
page-level horizontal overflow and none showed an error alert). The code read: `AppShell.vue`, `nav.ts`, `router.ts`,
`DashboardView.vue`, `JobDetailView.vue`, `WorkForm.vue`, `TechJobList.vue`, `CompletionPanel.vue`, the record and list
components, `packages/ui` primitives and the three CSS layers (`style.css`, `staff.css`, `records.css`, `lists.css`).

What each person has to get done, from the workspaces in `nav.ts`, the `/workspace` queues and the job actions:

| Role | The job of the day | What the screen must make obvious |
|---|---|---|
| Service coordinator | Move requests from inquiry to quotation to scheduled work; arrange pickups and returns; prepare service sheets; send documents; follow up billing. Many small hand-offs. | Which hand-offs are waiting on *me*, at which stage of the service lifecycle, and the next one to do. |
| Service manager | Prepare jobs (checklist, technician, visit), decide reassignments and holds, approve quotation pricing, review signed sheets and close. | Blocked or late work first; preparation gaps; what is ready to close. |
| Technician | Do the assigned work at the unit: prepare, record checks and readings, findings, photos, result; get the sheet signed; fix returned work. | The next job and the next step, one at a time, with dependable saving, on a phone. |
| Technical reviewer | Check submitted work against the checklist version and reference certificates; approve or return; keep checklist templates. | The oldest submission to review; checklist requests. |
| Authorized signatory | Release reviewed reports within their scope. | What is ready to release, in scope, and what was released recently. |
| System admin | Staff and access, settings, company e-mail, hospital connections, audit. | Access tasks and system health, not service work. |

### What was not working (before)

1. **Overview as a long stack.** The coordinator's overview was 17 queue cards stacked vertically (4,000 px tall at
   1440 px), each with its own heading, description and five rows. The same counts were repeated in a side list ("Where work
   is waiting"). The most urgent item and the routine items had the same weight.
2. **Record identity was lost on scroll.** The breadcrumb said `Daily work › Jobs › Record`; once the record header scrolled
   away nothing on screen said which job was open.
3. **Status noise.** A job header carried three badges (job status, life stage, outcome) plus a large orange "Next step"
   panel that used the *warning* colour for an ordinary hand-off to someone else.
4. **Dense lists were tall, not dense.** The jobs table wrapped the client name and service type onto 3–4 lines per row, so
   25 rows took 2,300 px and the unit name, the most useful column, was cut off.
5. **Technician phone screens repeated themselves.** The work page showed the job identity twice (record header and a job
   card), two "in progress" badges, a 9-line paragraph explaining the service sheet, and the office's breadcrumb chrome.
   "Today" listed 20 jobs as large cards with a "NO DATE" tile on most of them.
6. **No connection between public site, sign-in and app.** The sign-in used Montserrat, square uppercase buttons and
   0-radius fields; the app used Inter, rounded controls — two products.

## 2. Research (what was actually accessed)

Pages were fetched and read on 10 Dec 2026. Mobbin was reachable only as a public preview; browsing beyond the preview
requires an account, so **no Mobbin screens informed this work** beyond its general catalogue structure.

| Reference | Reached | Principle adopted (adapted, not copied) |
|---|---|---|
| GitHub Primer — Navigation pattern, PageHeader, Saving pattern | yes | Underline tabs when the tab changes the URL; segmented control for view switches; on narrow screens a back arrow to the parent; filters become a bottom sheet when there are many. Page header anatomy: context link, title, trailing status, actions, navigation slot. Explicit save, one save per form, inline confirmation near the change. |
| Atlassian Design System — Elevation, Page header, Drawer | yes | Four surfaces (sunken, default, raised, overlay); borders as scroll cues on sticky bars; shadows only for overlays. One page header per page; sentence-case titles that wrap rather than truncate. Drawers sparingly, focus to the first item, return focus to the trigger. |
| IBM Carbon — Data table usage, Motion | yes | Row heights 32/40/48 with header matching body; skeletons, not spinners; ≤3 inline row actions. Productive vs expressive motion; durations 70/110/150/240/400 ms; standard productive easing `cubic-bezier(0.2,0,0.38,0.9)`, entrance `(0,0,0.38,0.9)`, exit `(0.2,0,1,0.9)`. |
| Microsoft Fluent 2 — Motion | yes | Top-level navigation is a quick fade, never a large slide; duration grows with the size of what moves; information conveyed by motion is also announced (live regions). |
| GOV.UK Design System — Complete multiple tasks, Error summary | yes | Task names are verbs; status as a tag, "completed" as plain text; a task that cannot start yet is grey and not a link. On a validation failure: an error summary that links to each field, plus inline messages with the same wording. |
| Linear — "How we redesigned the Linear UI" | yes | Reduce noise in the sidebar and headers; a view header holds filters and display options; meta properties live in a side panel. |
| MaintainX — home page and work-order management page | yes (marketing copy) | Logging work on a phone must be very easy: required fields, photos and signatures sit inside the work order. |
| NN/g — Mobile input checklist (2015) | yes | Labels above fields, optional fields marked, right keyboard (`inputmode="decimal"`), no placeholder-as-label. |
| SAP Fiori object page | **no** (HTTP 403) | — (the existing record layout in docs/17 already follows an object-page structure from earlier research) |
| Shopify Polaris resource index | **no** (redirect to a different site) | — |
| Material 3 motion tokens, Apple HIG motion | **no** (pages render only with JavaScript; no content) | — |
| ServiceTitan mobile, Jobber mobile, MaintainX `/work-orders`, Salesforce Field Service mobile help | **no** (404 / redirect / error shell) | — Field-service phone patterns therefore come from Primer, GOV.UK, NN/g and the product's own workflow, not from a competitor's screens. |

## 3. Direction

**"Calibrated workbench."** The company's work is precise measurement and traceable records. The interface should feel
like a well-kept instrument: exact alignment, hairline rules, tabular figures, record numbers that read like readouts, and
one green signal that means *this is yours / this is the way forward*. Calm by default, unmistakable where action is needed.

Concretely:

1. **A dark brand rail, a light workbench.** The desktop navigation becomes a deep green-black rail (the brand's dark
   surface), so the place where you *navigate* and the place where you *work* never blur. Content sits on a near-white
   canvas with white panels. The rail is the only large dark area in the app.
2. **The green "signal".** The logo's green mark is a signal in black type. The app uses green the same way: the active
   destination (a short green bar), the primary action, focus rings and "your step". Never for decoration, never for large
   fills. Status colours stay separate and are always paired with text.
3. **Record identity is always visible.** The top bar shows the trail down to the record (`Jobs › JOB-2026-00019`) with its
   status; record pages register their identity with the shell.
4. **One status voice per record.** The header shows the record's state once; the life-stage line reads as text under the
   number; outcome appears where results are.
5. **"Your step" vs "someone else's".** The next-step panel is neutral with a coloured rail: green when it is the viewer's
   step (with the button), grey when it is someone else's (with their role), red only when blocked or overdue.
6. **Work inbox, not a dashboard.** Overviews are built from the live `/workspace` queues, grouped by lifecycle stage, in a
   master–detail layout: the queue list on the left, the selected queue's records on the right (an accordion on phones).
   The selection is kept in the URL. Coordinators and managers get a lifecycle flow strip with real counts; technicians get
   their day; reviewers and signatories get their queue first; admins get access and system tasks. No invented metrics,
   no charts.
7. **Field mode for technicians.** On a phone the technician gets a bottom tab bar (Today, My jobs, Sheets, Instruments)
   on top-level pages, and a focused job screen with a back arrow, one compact job line, the step list and a sticky action
   bar that carries the save state. Explanations move behind "About…" disclosures. No offline claims.
8. **Dense means more per row, not taller rows.** Tables use 2-line cells (primary value over a secondary line), 40 px
   minimum rows, numbers and record ids in tabular figures, and the most useful column (the unit) gets the room.
9. **One brand across public site, sign-in and app.** Same green, neutrals, radius scale, focus ring and button shapes.
   The public site keeps a marketing layout; the app does not.

## 4. Foundations

### Colour

| Token | Value | Use |
|---|---|---|
| `accent` | `#008000` (BITS green, measured) | primary actions, active destination, focus, "your step" |
| `accent-ink` | `#0a5a12` | green text and links on light surfaces (8.5:1 on white) |
| `accent-soft` | `#eaf4ea` | selected rows/tabs, "your step" panel tint |
| `signal` | `#3cc24a` | the active bar and focus ring on the dark rail only |
| `rail` / `rail-2` / `rail-line` | `#0d1a12` / `#15251b` / `rgb(255 255 255 / .08)` | desktop navigation rail |
| `canvas` / `surface` / `sunken` | `#f5f6f4` / `#ffffff` / `#eef1ee` | page / panels / wells, table headers |
| `line` / `line-strong` | `#e1e6e2` / `#c9d1cb` | hairlines / control borders |
| `ink` / `ink-2` / `ink-3` | `#0f1712` / `#38433d` / `#5b6660` | text (ink-3: 5.5:1 on canvas, 5.3:1 on sunken) |
| `ok` `warn` `bad` `info` `violet` | unchanged hues | status only, always with a label (text on its soft fill 4.7–5.8:1) |

Rail text: `rail-ink` 15.3:1, `rail-ink-2` 8.7:1, `signal` 7.7:1 on `rail`. Ratios computed with the WCAG 2 formula.

### Type

Inter Variable (bundled) for everything in the app. Scale: 12 meta · 13 dense table · 14 body · 15 section title · 20/22
page title · 24 record number. **Record numbers** (`.font-mono`, `.rec-id`) use Inter with a slashed zero and the
square-dot / open-digit alternates (`zero`, `cv11`, `ss01`) instead of the system monospace. Tabular figures were tried
and dropped: in Inter they widen the hyphens, so `JOB-2026-00019` read as `JOB - 2026 - 00019`. Montserrat
(bundled) stays for the public site's headings and the sign-in brand panel.

### Shape, elevation, density

Radius 6 (controls) · 8 (panels) · 12 (dialogs, sheets). Panels are separated by 1 px lines; shadows only on overlays and
on sticky bars once content scrolls under them. Controls 36 px on desktop, 44 px on touch; table rows ≥ 40 px.

### Icons

One family: `NavIcon` (24 px grid, 1.7 stroke, round caps), extended with the shell and field icons (back, check, alert,
camera, save, more, filter, clock, pin, phone). Text glyphs used as icons (✓ ! i ▶) were replaced where touched.

### Motion (`packages/ui/src/motion.css`)

| Token | Value | Use |
|---|---|---|
| `--dur-1` | 90 ms | hover, press, toggles |
| `--dur-2` | 150 ms | fades, small reveals, tab indicator |
| `--dur-3` | 220 ms | disclosure, popovers, toasts |
| `--dur-4` | 300 ms | drawers, bottom sheets, dialogs |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0.38, 0.9)` | things that stay on screen |
| `--ease-enter` | `cubic-bezier(0, 0, 0.38, 0.9)` | things that appear |
| `--ease-exit` | `cubic-bezier(0.2, 0, 1, 0.9)` | things that leave |

Page changes: a 150 ms fade with a 4 px rise (no slide). Disclosures animate their height (`interpolate-size`) where the
browser supports it and simply open elsewhere. Sheets rise from the bottom on phones; drawers slide from the side. Under
`prefers-reduced-motion: reduce` every transition becomes an instant change; nothing is hidden until an animation runs.

## 5. Components

See §7 for files. Summary of the system:

- **Shell**: rail (desktop), context bar with the record trail and Go-to (desktop), top app bar + drawer (phone/tablet),
  field tab bar (technician phone), focused task bar (technician job pages on phone).
- **Page header** (`PageHeader`): context line, title, description, actions; an optional `nav` slot for view tabs.
- **Record header** (`RecordHeader`): type · number · one status, the identity line (unit, client, site), facts row, actions;
  registers the record with the shell.
- **Next step** (`NextStep`): neutral panel with a rail; "Your step" / "With: role".
- **Sections** (`RecordSection`): quiet headed panels; the section where the current step is done is marked with the rail.
- **Queue board** (`QueueBoard`): master–detail queues, grouped by stage, URL-kept selection, accordion on phones.
- **Flow strip** (`FlowStrip`): lifecycle stages with live counts, each a link to the filtered list.
- **Tables**: `.tbl` density and 2-line cells (`.cell-2`), stacked cards on phones (`.tbl-stack`, docs/17).
- **Status**: `StatusBadge` (dot + label, unchanged API), `.state-line` for the secondary state in text.
- **Feedback**: toasts for background events only; inline confirmations near the change; `StateBlock` skeletons.
- **Overlays**: `UiDialog` (unchanged in structure, uses the motion tokens); the phone navigation drawer uses the shared
  `sheet` transition. A general `UiSheet` component was not needed by any page in this pass (see §8).

## 6. Pages

Before/after captures: `docs/screenshots/redesign/before/` and `docs/screenshots/redesign/after/` (same file names; desktop
1440 px and phone 390 px, every showcase role, plus the public site and sign-in).

| Page | What changed |
|---|---|
| **Shell (all roles)** | Dark rail with the logo on a white plate; groups as quiet labels; the active destination has a signal-green bar. A context bar names the destination and the open record (number + state) and stays when the record header scrolls away; Go to (Ctrl K) is the one search control. On phones: an app bar with back (returns to the list you came from, filters and scroll kept) on record pages and a menu elsewhere; the title fades in once the page title scrolls off. |
| **Overview: coordinator, service manager** | A flow strip of live stage counts (request → quotation → delivery → review/release → after service), each a link to the filtered list. Below it a queue board: one list of queues grouped by stage, urgent first; selecting one shows its next action, owner and first eight items beside it (accordion on phones). Clear queues are folded. Recent activity at the end. |
| **Overview: technical reviewer, authorized signatory** | Same queue board without the flow strip, titled "Technical review" / "Report release"; their own queues (review, issuance) sort first. |
| **Overview: system administrator** | "Administration": account tasks (temporary passwords, accounts without a role, retired roles), active staff by role, the last ten audit entries in words, and the e-mail / hospital-connection status line. |
| **Technician: Today** | A "Next up" panel with the one job to do now and its primary action; signed sheets to get signed or printed; pickups and deliveries; then the rest grouped (returned for correction, today, upcoming, on hold) with undated jobs folded. Field tabs at the bottom (Today, My jobs, Sheets, Instruments). |
| **Technician: job work page** | Compact record line (number + status) instead of the full office header; the job card names the unit once; steps list with neutral marks; a sticky work bar with the save state ("Saves automatically to the server (not offline)"), Save now, and the next step's button, pinned to the bottom of step screens. The service-sheet explanations are folded into "What the signed sheet means". |
| **Job record (office)** | Record header with one status badge; the lifecycle stage is a text line under the title; next-step panel in neutral with "Your step" / "With someone else"; flatter sections; segmented view switch. |
| **Lists (jobs and the shared list toolbar)** | Jobs table re-columned: job + request, unit and client (two lines), service (short + on site/workshop), status, technician + visit, next. Phone cards unchanged in structure; the view-tab strip fades at the edge when it scrolls. Returning from a record restores the scroll position once rows have loaded. |
| **Other record pages** (client, equipment, movement, instrument, inventory, training session) | Not restyled individually; they inherit the shell, tokens and disclosures, and the context bar now names them from their header. |
| **Staff sign-in, staff 404** | Rebuilt in the workspace's own idiom: rail-coloured side panel (what the workspace does, the patient-data warning), Inter, the app's fields and buttons. Same labels, button and wording. |
| **Public website** | Kept its editorial layout (docs/10). Hero and "just a question" surfaces are now flat charcoal with the measurement grid (glows removed); the bright accent is the app's signal green; section titles a touch heavier; kickers less letter-spaced. On phones the assistant button steps aside while a visitor types in a form field. No copy, services or claims were added. |

## 7. Implementation

Foundations
- `packages/ui/src/motion.css` (new): motion tokens, enter/leave transitions, reduced-motion rules; imported by `packages/ui/src/style.css`.
- `packages/ui/src/components/ui/NavIcon.vue`: field and shell icons added to the one icon family.
- `apps/staff-web/src/styles/staff.css`: colour, radius and shadow tokens; type helpers; panels, wells, fields, buttons,
  segmented control, chips, tables, facts, callouts, `.about` and default disclosures, empty state, touch sizes, print.
- `apps/staff-web/src/styles/shell.css` (new): rail, context bar, crumbs, phone app bar, field tabs.
- `apps/staff-web/src/styles/records.css`, `lists.css`: record header (full and compact), next-step panel, sections, tabs,
  stacked tables, tab-strip edge.

Shell and state
- `components/AppShell.vue` (rewritten), `stores/pageContext.ts` (new: the open record for the bar), `router.ts` (scroll:
  new pages start at the top, same-page changes stay, back restores once the page is tall enough).

Overviews
- `views/DashboardView.vue` (rewritten), `components/overview/FlowStrip.vue`, `QueueBoard.vue`, `AdminDesk.vue` (new).
- `components/TechJobList.vue`, `components/WorkOrderCard.vue` (rewritten), `lib/labels.ts` (new: short service names).

Records and work
- `components/record/RecordHeader.vue`, `NextStep.vue` (rewritten); `views/JobDetailView.vue`, `views/JobsView.vue`,
  `components/WorkForm.vue`, `components/CompletionPanel.vue` (layout and wording placement only; no rule changes).

Sign-in and public
- `views/StaffLoginView.vue`, `views/NotFoundView.vue` (staff); `packages/ui/src/site/site.css`,
  `apps/public-web/src/components/site/AssistantChat.vue` (public).

Kept on purpose: every `data-*` hook, heading and button name the end-to-end tests use; the paper Service Sheet flow
(docs/27, docs/28) and its explanations (folded, not removed); `contracts/integration-v1` untouched.

## 8. Open decisions and workflow observations

Open decisions
1. **The end of the brief was cut off** ("Establish your…"). I read it as "establish your design foundations first" and did
   that (§4). If it asked for something else, it is not done.
2. **Mobbin was not reachable** without an account (preview only). The research used the public design systems and product
   pages listed in §2. If a Mobbin account is available, a second pass on the technician screens against real field apps is
   worth doing.
3. **Other record pages** (client, equipment, movement, instrument, inventory, training session, hospital connection) still use
   their own headers. Moving them to `RecordHeader` + `NextStep` would finish the record pattern; it is mechanical.
4. **Lists other than jobs** use the shared toolbar and table styles but were not re-columned one by one.
5. **Notification counts** run into the hundreds for the showcase accounts (100+ for the coordinator). The phone bell caps the
   count at "99+", but an unread pile that size usually means notifications duplicate the queues; deciding which events notify is a
   product decision, not a styling one.
6. **No sheet/drawer component** was added to the shared library; the phone navigation uses the shared transition. Add
   `UiSheet` when a page first needs a side panel.

Workflow observations (not changed; nothing in the workflow was altered)
- Many technician jobs are assigned without an agreed visit date ("Date not agreed yet"). The new Today screen folds
  them so they no longer crowd dated work, but the office may want a queue for "assigned, no date" to chase scheduling.
- A job's "Next" can name two owners at once (e.g. coordinator sends documents and the service manager closes). The
  next-step panel shows it as written; if one of them really comes first, the rule text should say so.
- The technician who uploads a signed service-sheet scan cannot review it (another person with closure authority must).
  This is correct and is shown in words on the job page; it is noted here because it surprised me as a new user.

## 9. Revision 2: layout after review

### What the owner said, and what was done

| Feedback | Action |
|---|---|
| The colour palette is fine. | Restored the original staff colour values exactly (canvas `#f6f7f6`, line `#e3e7e5`, ink `#101713` / `#3c4641` / `#5f6a64`, accent soft `#eaf5eb`; BITS green `#008000` unchanged). |
| The previous sidebar was better. | Restored the original `AppShell.vue` (light 232 px sidebar, top bar with breadcrumb and Go to, phone top bar and drawer). The dark rail, context bar and technician bottom tabs were removed. Two additions kept in the restored shell: the breadcrumb names the open record (e.g. `JOB-2026-00019` instead of "Record"), and the content area is wider and roomier (up to 1320 px, more top padding). |
| Why was the staff sign-in changed? It was fine. | `StaffLoginView.vue` and the staff 404 page are back to their original code, and the public-site styles they use (`site.css`: hero glow, bright green, title weight, kicker spacing) are back as they were. The public assistant button's "step aside while typing" fix on phones is the only public-site change left. |
| Change the layout itself; make it look premium like LINAW AI. | Page composition reworked (below). |

### The reference (LINAW AI), read as code only

`C:\Users\vince\OneDrive\Documents\LINAW AI\linaw-ai-app` was read, not run (starting it would write to its own
database) and not edited. Its AI features were not copied. What makes it feel premium, and what was adapted:

- A calm canvas with white **panels**: 12 px radius, a hairline border and the faintest shadow; a panel has a header row
  (title, one-line description, actions) separated from its content by a hairline.
- **Lists as rows inside a panel** with hairline dividers and a soft hover, each row carrying a coloured edge, a small icon
  tile, the title with a count, the next step after an arrow, and a quiet meta line.
- **Page header**: a small context line (date or trail), a confident 28 px title (a greeting on the home page), one line of
  description, actions on the right.
- **Home as a two-column composition**: "Needs you" on the left (wider), a secondary panel on the right.
- **Count cards as filters** (label over a large number, the selected one outlined) instead of underlined tabs.
- Labelled **key–value facts** instead of run-on identity lines.

### What changed in the staff app (same colours, new composition)

- **Foundations** (`styles/staff.css`, `records.css`, `lists.css`, `PageHeader.vue`): panels, cards, sections and
  tables at 12 px radius with a soft shadow; `.panel-head/.panel-title/.panel-desc/.panel-body`, `.rows`, `.row-link`;
  page and record titles 28 px; record sections with a header row; table header on white, roomier cells; inputs, selects
  and buttons at 8 px radius.
- **Overview** (`DashboardView.vue`): eyebrow "date · desk name", a greeting title, the summary line. Office roles: a
  "Where work is waiting" panel (the lifecycle stages as four columns of label/owner/count rows, each a link) and below it
  "Needs you" (new `NeedsYou.vue`, replacing the master–detail queue board) beside "Recent activity". Reviewer and
  signatory see their records listed directly under their queue. Administrator: "Staff and access" beside "Latest audit
  entries".
- **Technician day**: on wide screens the day (Next up, grouped jobs) on the left and the paperwork (new `TechSide.vue`:
  sheets to get signed, pickups and deliveries) on the right; on phones the paperwork stays right after "Next up".
- **Lists**: the view tabs are count cards (same buttons, same `aria-pressed`; CSS only).
- **Job record**: the unit as a single line under the title, then labelled facts (client and site, where, from request,
  technician, visit) in one row.

## 10. Revision 3: lists and the Overview dashboard

**Lists (every list page).** The view selector is one slim underline strip: text with a small muted count, no boxes or
pills, on the same baseline as "More", scrolling sideways on phones. Under it, one toolbar row: search (wide enough for
its placeholder), filters, sort, and the result count at the right, all controls 36 px. Eyebrows that repeated the
breadcrumb are gone, and so are filler subtitles. Client equipment: the views are now service views the server answers
from records (All · Open job · In our lab · No service yet; `GET /equipment?view=`, with per-view counts in
`view_counts`; "In our lab" uses the same rule as `unitCustody()`). Record status moved into Filters, the badge shows only
for Inactive, and "Register a unit" is a button that opens a dialog. Jobs: the unit gets two lines and "Next" is a short
action, naming the owner only when it is not the assigned technician. Requests: the description is one muted line.

**Overview.** Built only from live, scoped data:
- *KPI tiles* (4–6, role-aware, each opens its list): coordinator — needs my action, overdue or blocked, new requests,
  open jobs, ready to return, receipts pending; managers — needs my action, overdue or blocked, open jobs, awaiting
  review, ready to release, receipts pending; reviewer and signatory get their own; technician — open jobs, returned to
  you, sheets to get signed, pickups and deliveries.
- *Pipeline*: every open record at its step (new requests → to quote → pricing approval → with the client → to schedule
  → scheduled → in work → technical review → release and close → receipts pending), one proportional bar plus the steps;
  detours (on hold, returned, complaints) listed under it. `GET /dashboard` now also returns `ready_to_schedule`,
  `scheduled` and `in_progress`.
- *My queue*: records whose next step is this person's, across their queues, most urgent then oldest first; top 8, "show
  all", and every queue as a chip with its full count.
- *This week* (schedule, next 7 days) and *Recent activity* in the side column.
- The page no longer dims to 60 % while it refreshes in the background (`StateBlock`), which made it look washed out.
- No greeting: the title is the desk name, with the date above it.

## 11. Revision 3: record pages

- **Header card**: type, number and status, the unit or client as a title line, then a labelled facts grid (client and
  site, where, request, technician, visit; for a request: site, requested by, received, units, jobs). Primary actions at
  the top right. Used by job, request, quotation, client and unit pages; instrument, movement, inventory item and
  training session headers get the same card.
- **Next step**: one slim bar (action, whose step it is, who is responsible, the one button). No coloured slab.
- **Progress stepper** (`lib/jobProgress.ts`): job — assigned → work submitted → technical review → report issued →
  service sheet or completion form signed → documents received → unit returned (workshop only) → closed; request —
  received → scope confirmed → quotation → authorized → jobs in delivery → completed. It is derived from the records the
  page already loads and decides nothing.
- **Documents & completion** opens with a checklist of the same requirements, each with its state and its record (PDF,
  signed copy, receipt sets, closure). The legal distinctions stay as short labels: "Not technical review", "Delivery
  only, not acceptance", "Its own receipt set", "Not clinical release". The long paragraphs were cut to one line each.
- Not done: a page-wide sticky summary rail on record pages (the summary and related-records columns share one column,
  so a sticky summary would overlap related records).

## 12. Revision 4: next step in the header, status chips, top bar

- **Next step at the top.** The next-step bar now sits inside the record header card, right under the number, its
  status chips and the lifecycle line, before the unit and the facts: the next action is the first thing read. Job,
  request, quotation and inquiry pages (`RecordHeader` slots `#state` and `#next`).
- **Status chips** (`packages/ui/src/components/ui/StatusBadge.vue`, so every page): small square chips (5 px radius,
  11.5 px label) with a tone icon, after LINAW AI's status pills. Check = done, alert = needs action, ban = stopped,
  dot = in progress or in review, dashed circle = not started or archived. The text label always says the status; the
  icon shape repeats it without colour. `.tag`, `.step-tag` and section counts use the same shape.
- **Top bar.** Desktop: breadcrumb left; Go to, notifications (with the unread count) and the account menu right.
  Phone: menu, brand, Go to, notifications, account. The account menu (avatar) holds the name and role, Profile &
  password, Notifications and Sign out. The sidebar keeps its earlier look; its account block moved to the top bar. The
  e2e sign-out helpers now open the account menu first ("Account menu" button), and use it as the signed-in check.

## 13. Revision 5: notification menu, collapsible side menu, Notifications, Settings and Profile pages

- **Bell opens a menu first** (`components/NotificationsMenu.vue`): the six latest notices (record type icon, title,
  type · time ago, unread dot), Mark all read, and "See all notifications" to `/notifications`. One shared list
  (`lib/notifications.ts`) feeds the bell count, the menu and the page.
- **Side menu collapses** to a 64 px icon rail with the burger in the desktop top bar (`data-nav-toggle`, remembered
  per device in `localStorage`). Labels stay readable to screen readers and as tooltips. Phone: the burger opens the
  drawer as before. The sidebar and drawer scroll without a visible scrollbar.
- **Notifications page**: summary strip (unread, today, kept), All / Unread / by record type tabs, list grouped by
  Today / Yesterday / This week / Earlier, 25 at a time with Show more.
- **Settings page**: same keys and values; grouped into Company on documents, Quotations and pricing, Review and
  release, Receipts and equipment returns, Service completion and closure. Switches for on/off rules, units on
  numbers (bp, days, hours, %, centavos with the peso value), a select for the client sign-off, a section index, and a
  save bar that sticks only when there are unsaved changes (with Discard).
- **Profile & password**: profile card (initials, name, e-mail, roles) and a two-column password card with live checks.
  Field labels, autocomplete attributes and "Save password" are unchanged (e2e relies on them).

## 14. Revision 6: compact record header, slim stepper, sticky tabs

Goal: a record's tabs are visible without scrolling at 1366×768 and 1440×900 and stay reachable on phones.
Measured on JOB-2026-00046 as Service manager (tab strip top, px): 1366 594 → 401, 1440 577 → 401, 768 721 → 502,
375 987 → 669. With very long unit and client names every tabbed page still has its tabs above the fold at all four
sizes (job 1366: tabs end at 480 of 768).

- **One header card** (`RecordHeader`): eyebrow, number at 21/24 px with the status chips, a lead line (the unit on a
  job), the facts in one row on desktop (the client/site fact may take two lines; two columns on phones), then the
  progress and the next step. The duplicate lifecycle line is now screen-reader text; it still carries
  `data-lifecycle` / `data-key`. Header buttons are 32 px; "Message client" is secondary.
- **Slim stepper inside the header** (`ProgressSteps` in a `#progress` slot): 18 px dots with one-line labels under
  them and "n of m done" at the right; medium cards keep only the current label (others as tooltips and for screen
  readers); narrow cards show "Step 3 of 7 · Technical review" with its note, a segment bar and "All steps" to expand.
  Job and request pages; the separate progress card is gone there.
- **Next step as one line** (`NextStep` inside a header): "Next <action> — <owner>", the Your step / With someone
  else tag, and the step's button when it is the viewer's (job: "Open review" for the reviewer, "Go to documents"
  after review).
- **Sticky tabs**: the job's tab strip and the client, unit and hospital-connection tab strips stick under the
  56 px top bar. Once the header scrolls away the top bar shows the record's state and "Step n/m · <step>" (desktop)
  or the record number with state and step (phone). The top bar has a fixed height, so nothing shifts; the swap
  fades, and not at all with reduced motion.
- Before/after: `docs/screenshots/compact-header/` (`before-*`, `after-*`, `after-job-*-scrolled`, `after-job-*-long-names`).

## 15. Revision 7: checklists, job checklist, technician flow, company assets, toasts

- **Service checklists page**: each checklist opens on its own in a right-side panel (`?open=<id>`, shareable):
  instructions, items, measurement points, decision rule, versions, and the actions that fit the person (edit draft,
  publish, new version, or request a change). "New checklist" and "New version" open the editor in a wide side panel
  with a fixed Close / Save draft / Publish footer. Nothing opens at the bottom of the table any more. The page has
  Current / All versions tabs and a search.
- **Checklist on the job**: the job's Overview shows "Service checklist · CODE vN" with its items (first 6, then
  "Show all"), its measurement points and a link to the checklist.
- **D-15, extra checklist items (decision; no permission change)**: only the Technical reviewer writes and
  publishes checklists (docs/21). On a job, the coordinator, the service manager or the assigned technician use
  "Ask for an extra item": that sends a checklist change request (`kind: revision`, linked to the job) to the
  reviewer's request queue. The reviewer adds the item in a new version. Jobs that have not started then use it;
  work already started keeps its version. Letting coordinators edit a job's checklist directly would change who
  writes controlled technical content, so it is the user's call and is not built.
- **Technician work steps**: the measurements step is listed only when the service measures (calibration,
  electrical safety), the checklist has measurement points, values were already recorded, or the technician taps
  "Add a measured value" (in the notes step). So PM, repair and inspection jobs no longer show a measurements step
  they don't need. The service rules in `shared/services.ts` are unchanged: a required measurement still blocks
  submission. Each step also shows a small progress bar, next to "Step n of m".
- **Technician bottom bar (phone)**: Today, My jobs and Completion, shown on those three pages only. On a job the
  work form keeps the bottom edge for its save bar and "Next" button.
- **Instruments**: the company instrument list is off the technician's menu and section. Technicians still choose
  the planned and actually used reference instruments inside the job, with the suitability checks (the server
  offers the instruments for that job). The office keeps the Reference instruments page.
- **Company assets apart from client work (menu)**: the menus now have a "Delivery" group (schedule, jobs, intake,
  lab board, completion) and a "Company assets" group (reference instruments, company inventory) near the bottom.
  This splits the coordinator's long Daily work list. The service manager also sees Company inventory, which the
  server already lets them read (`reports.read`/`quality.manage`).
- **Owner of company assets (recommendation; no permission change)**: today `instruments.manage` and
  `custody.manage` (inventory edits) sit with the Service Coordinator (and the retired custody role). Recommended:
  give ownership of reference instruments and company inventory (calibration due dates, suitability, stock) to the
  **Service manager**, who already holds `instruments.invalidate` and the quality duty, and keep client equipment
  custody (intake and return) with the coordinator. Moving the permission would change the six-role model, so it
  is the user's decision and was not done.
- **Toasts**: every action that reports "done" or an error now also shows a toast (top right on desktop, top on
  phones): white card, tone edge and icon, dismissable. Success after 4 s, errors after 7 s, and duplicates are
  merged. The inline success lines remain for screen readers only (`sr-only text-ok`). Inline error lines stay
  visible next to the form.
- **Sidebar bottom**: left empty on purpose. Profile, notifications and Sign out are in the top bar, and the
  collapse button is the burger. A version or help line there would add noise without a task.
- **Overview clock**: not added. The Overview already shows today's date, every device shows the time, and a
  ticking clock draws the eye without helping with any task.
- **Sign-in line**: it reads "For BITS Biomedical personnel only." again; the line stays hidden until the company
  name has loaded, so the generic fallback never shows. The page is otherwise unchanged.
- Screenshots: `docs/screenshots/batch-ux/`.
