# 12 — Staff workspace redesign

Scope: everything after staff sign-in in `apps/staff-web`. The public website (`apps/public-web`,
`packages/ui/src/site/*`) and the staff sign-in page (which shares the public look) are unchanged.
No backend, database, permission, workflow or integration-v1 change was made.

## Where things live (confirmed in the repo)

| Area | Folder |
| --- | --- |
| Staff app (shell, nav, views) | `apps/staff-web/src` |
| Staff-only design layer | `apps/staff-web/src/styles/staff.css` (imported last by `apps/staff-web/src/main.css`) |
| Public website | `apps/public-web`, `packages/ui/src/site/*` |
| Shared base tokens/CSS | `packages/ui/src/style.css` (unchanged, used by both apps) |
| Shared UI kit (used only by staff) | `packages/ui/src/components/ui/*` |
| Backend | `backend/src` (`/workspace` queues, `/dashboard` counts) |
| Integration contract | `contracts/integration-v1` (frozen, untouched) |

## Research (what was actually consulted)

Mobbin requires an account and was **not** accessed. The following public sources were read
through search summaries; no product screens were inspected directly.

- Linear, [How we redesigned the Linear UI](https://linear.app/now/how-we-redesigned-the-linear-ui) and
  [Behind the latest design refresh](https://linear.app/now/behind-the-latest-design-refresh): the
  "inverted L" chrome (sidebar + thin header) that frames the content; a sidebar that recedes
  (smaller icons, muted inactive text) once you have navigated. **Adapted:** light 232px sidebar,
  muted inactive items, one accent for the current page, thin top bar.
- IBM Carbon, [Data table style](https://carbondesignsystem.com/components/data-table/style) and
  [usage](https://carbondesignsystem.com/components/data-table/usage/): fixed row heights, header matching
  row size, hover kept on for scanning, taller rows only for two-line content. **Adapted:** ~44px
  rows with a second muted line for secondary facts (site, request number), sentence-case headers.
- ServiceTitan, [Dispatching](https://help.servicetitan.com/docs/dispatching) and
  [Daily/Weekly dispatch board](https://help.servicetitan.com/docs/use-the-new-daily-and-weekly-dispatch-board):
  status always visible on the job, work grouped by who must act. **Adapted:** every queue states its
  next step and owner; the overview shows where work is waiting and on whom.
- GitHub, [Command palette](https://docs.github.com/en/get-started/accessibility/github-command-palette):
  keyboard-first navigation, a single shortcut, scoped results. **Adapted:** one "Go to" control.

No other product's branding, colours, illustrations or copy was used.

## Direction

- **Shell.** Light sidebar (BITS logo, grouped destinations, notifications and account at the foot)
  replaces the dark green sidebar and its "Provider workspace" boxes. Desktop top bar holds the
  breadcrumb and the only "Go to…" control. On phones and tablets: a top bar (menu, logo, Go to,
  notifications) and a slide-in drawer with the same navigation. The bottom dock was removed so
  nothing is duplicated or covers sticky actions.
- **Go to (command palette).** Kept, because the role-filtered page list is long for managers.
  One entry point per layout (top bar control; Ctrl/⌘ K). It lists only pages the person's own
  navigation shows, plus "New service request" where allowed. The duplicate sidebar "Jump to…"
  box and the header "Jump to" button were removed; the old `packages/ui` JumpTo component is gone.
- **Cal assistant removed.** `components/assistant/*` (launcher, mascot, panel) and `lib/cal-guide.ts`
  were deleted along with the shell's assistant state, `inert` handling, layout class, keyboard
  handling and floating position rules. Cal had no backend part; nothing else depended on it.
- **Overview.** The greeting, role chips and the 10-card metric wall were replaced by:
  "Needs your action" (live `/workspace` queues with work, own assignments first, then by urgency;
  each shows count, next step, owner, and the first records), "Where work is waiting" (live
  `/dashboard` counts by stage and owner, hidden for technician-only accounts and gated by the same
  permissions as before), and recent activity. Empty queues collapse into one "Show N clear queues" link.
- **Tokens (staff only).** Canvas `#f6f7f6`, white surfaces, 1px lines, no card shadows; radius
  5/6/8/12; 14px body, 13.5px tables, 12px meta, 20–22px titles; BITS green `#008000` only for primary
  actions, current location and focus. Status colours always carry a text label.
- **Primitives.** `.card`, `.tbl`, `.btn`, `.chip` (now a quiet segmented control, not black pills),
  `.input`, `.label`, `.h1/.page-title/.record-eyebrow` (same look as `PageHeader`), plus new
  `.facts` (record summary strip) and `.callout`. `UiButton`, `UiDialog`, `StateBlock`, `Pager`,
  `ToastHost`, `PageHeader`, `NavIcon` (size prop, shell icons) were tuned to match.
- **Motion.** 180ms page fade, drawer slide, dialog fade/scale; no staggered reveals or hover lifts.
  All cancelled by `prefers-reduced-motion` (shared rule).

## Page inventory (all signed-in routes)

Every page below inherits the new shell, tokens and primitives. Pages marked ✎ also had markup changes.

| Route | Page | Notes |
| --- | --- | --- |
| `/app` | Overview ✎ | Rebuilt around queues and ownership |
| `/inquiries`, `/inquiries/:id` | Inquiries & quotes, inquiry detail ✎ | Header spacing |
| `/requests`, `/requests/new`, `/requests/:id` | Service requests ✎ | Detail: facts strip (client/site, requester, received, source) |
| `/quotations`, `/quotations/:id` | Quotations ✎ | Header spacing |
| `/jobs`, `/jobs/:id` | Jobs, job detail ✎ | Detail: facts strip, hold callout, history as a timeline |
| `/visits` | Visits | |
| `/receipts` | Custody & receipts | |
| `/documents` | Issued documents | |
| `/complaints` | Concerns & complaints | |
| `/training-desk`, `/training-desk/sessions/:id` | Training | |
| `/applications`, `/applications/:id` | Retired access applications | |
| `/equipment`, `/instruments`, `/procedures`, `/catalog` | Equipment & references | |
| `/billing`, `/accreditation`, `/audit` | Records ✎ (audit: loading/empty/error states, search field) | Accreditation scope items kept intact |
| `/clients`, `/clients/:id` | Clients & contacts ✎ | Search, empty state, labelled create form |
| `/users` | Provider staff | |
| `/admin/integrations`, `/admin/integrations/connections/:id` | Hospital connections | Functionality and wording unchanged |
| `/settings`, `/settings/email` | Settings ✎, E-mail & outbox | Settings: readable labels bound to inputs |
| `/notifications` | Notifications ✎ | Unread marker, loading/empty/error states |
| `/change-password` | Profile & password ✎ | Shows name and sign-in e-mail |

## Fixes found while checking

- Job detail showed an empty "Actions" panel when the only actions available were handled in their own
  sections (e.g. closed jobs). It now appears only when it has a control, titled "Next step".
- On phones, the readings table in a result card widened the whole page. A staff-wide rule now makes
  whatever directly holds a `.tbl` scroll sideways instead.
- `/settings` rendered blank for accounts without `settings.manage`. The route now carries the same
  `settings.manage` guard its nav entry already used (server unchanged), and the page shows load errors.
- The access-admin overview no longer lists job pipeline stages it cannot open.

## Screenshots

`docs/screenshots/staff-redesign/` — desktop (coordinator, access admin, quality), tablet and
mobile (technician, coordinator, drawer), from the built preview with fictional e2e data.

## Not changed (deliberately)

Business rules, permissions, router guards, API calls, workflow wording used by the e2e suite,
`WorkForm` verification fieldset, electrical-safety/test-report handling, accreditation scope
items, completion evidence and closure rules, the integration-v1 contract and its admin semantics.
