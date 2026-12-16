# Design system refresh: references, direction, implementation

> **Update 8 Dec 2026:** the client sign-in, access applications, nominations and retired-notice pages described below were removed. Old client addresses are ordinary not-found pages. Current state: [docs/15-CLIENT-PORTAL-REMOVAL.md](15-CLIENT-PORTAL-REMOVAL.md).

> **Superseded in part (7 Dec 2026):** the hospital client portal is retired. Client sign-in, the `/login` chooser, `/apply` access applications and client-side actions described here no longer apply; see [docs/09-INTERNAL-FIRST-DIRECTION.md](09-INTERNAL-FIRST-DIRECTION.md).

Date: 7 December 2026. Provider project only. The hospital CMMS, the corporate website, the integration contract, the backend rules, the authorization model and the data are unchanged.

## 1. References actually inspected

Each reference was opened and inspected as a rendered page in the built-in browser on 7 Dec 2026.

| URL | What was looked at | Pattern taken | Why it fits, and what was deliberately not taken |
|---|---|---|---|
| https://www.bitsbiomedical.com/ (earlier the same day, see docs/07 §3) | Header, hero, buttons, section titles, footer | Brand green `#008000`, white header, dark hero band, dark footer | It is the client's brand. Not taken: square uppercase buttons and light uppercase titles. They read as dated next to the operational UI and clashed with the rounded app controls. |
| https://www.getmaintainx.com/ | Home page: hero, product sections, "Work orders" tab with floating UI cards | Product UI shown as floating cards on a tinted panel; status chips with icon and label (Open / In progress / On hold / Done); one strong CTA colour | It is a maintenance and CMMS product, so the closest operational analogue. Not taken: stock industrial photographs, vendor badges and customer logos, which we have no rights or facts for. |
| https://www.agilitihealth.com/ | Home page: hero, service icon list, "Nationwide support" counters | Calm navy-on-white clinical tone; services as an icon list with short labels | It is a hospital medical-equipment service company with a similar audience. **Anti-pattern noted:** its animated counters showed "0+" and "0/7" until animated. We show no statistics at all, and never numbers that depend on an animation. |
| https://service-manual.nhs.uk/design-system/patterns/complete-multiple-tasks | Task list with a status per task | A visible status for each step, and finished steps marked | It is healthcare and accessibility-led. Used in the wizard step list and the workspace queue cards. |
| https://service-manual.nhs.uk/design-system/patterns/check-answers | "Check your answers" summary list with "Change" links | A review step before submit, with per-section Change/Edit | Already in the intake wizards. Kept, and restyled as a summary list. |
| https://carbondesignsystem.com/components/data-table/usage/ (served at carbondesignsystem.com/building-blocks/core/components/data-table/guidelines) | Live data-table demo | Tinted header row, quiet row dividers, a toolbar above the table (search, filters), consistent row height | An enterprise operations table pattern. Used for the `.tbl` / `.data-table` style and the list toolbars. Not taken: IBM Plex and the zero-radius look. |
| https://linear.app/ | Home page product UI: sidebar, activity feed | Dense, quiet sidebar with group labels and a crisp active state; an activity feed with actor and time; keyboard "jump to" | It is a modern benchmark for operational software polish. Not taken: the dark theme for the whole app, which is wrong for bright clinical environments and printed records. |

Tried and not used: polaris-react.shopify.com/components/tables/index-table now redirects to a general Shopify developer page without the component, so nothing was taken from it. Mobbin was not used because it needs a paid login.

## 2. Direction: "clinical precision"

The product serves hospital engineering staff and provider operations. Trust, legibility and calm matter more than decoration. The chosen direction:

- **One brand, two workspaces.** The BITS green (`#008000`, measured) stays the single action colour. A deep green-black (`#0c2417`) is the brand's dark surface. It is used for the public hero, the sign-in brand panel and the **provider staff sidebar**. The **hospital client portal** uses a light sidebar with the hospital's name, so staff and client sessions are easy to tell apart at a glance. This is a visual cue only. Access stays enforced by the server (`users.kind`, roles, authorities and scope).
- **Shape.** One radius scale everywhere: 8 px for controls, 12 px for cards, 16 px for large panels and dialogs. Sentence-case buttons. Previously the public site used square uppercase buttons and the app used rounded ones.
- **Type.** Inter (already bundled), now loaded with its optical-size axis, so large headings get the display cut automatically. No new font or package. Tabular figures for counts and money.
- **Neutrals.** Slightly green-tinted greys (`#f4f6f5` canvas), so the brand green sits naturally. Every text colour is at least 4.5:1 on its background.
- **Status.** Status colour is never the only signal: every badge has a text label, and receipt, commercial and technical states stay separate badges.
- **Imagery.** There are no photographs, because no licensed images were supplied. The hero shows the real six-step service lifecycle as an interface card, labelled as an illustration, with no records or numbers.
- **Motion.** Short (150–350 ms) and functional: page enter, staggered cards, hover lift on links that navigate, wizard progress and the dialog sheet. All of it is cancelled by `prefers-reduced-motion`. No counters or animations that hide content until they run.

## 3. What was implemented

See §4 for the file list. In short:

1. **Tokens** (`style.css @theme`): brand scale, neutrals, radii, shadows, optical-size Inter.
2. **Shared components**:
   - `UiButton` and `.btn`.
   - Inputs, `.chip` as segmented filters, `.card`.
   - `details.card` as collapsible sections with a chevron.
   - `.tbl` / `.data-table`, `.kv` as a summary list.
   - `StatusBadge` and `PageHeader`.
   - `StateBlock` with an icon in the empty state.
   - `UiDialog`, `Pager` and the toast.
3. **App shell**:
   - Dark provider sidebar and light client sidebar.
   - Desktop top bar with a breadcrumb (group › page), a "Jump to" palette (Ctrl/⌘ K, only the pages the signed-in person's navigation already shows) and notifications.
   - Mobile top bar and dock restyled.
   - Content width capped at 1200 px.
4. **Overview**: a greeting, role chips, KPI cards and queue cards with a status rail, plus an activity timeline.
5. **Public site**:
   - Header, hero with the lifecycle illustration, service cards, a connected process timeline, the documents band, the CTA band and the footer.
   - `/login` chooser, both sign-in pages, `PublicFrame` and the wizards, all on the same tokens.

## 4. Files

See `docs/07-PUBLIC-LANDING-AND-LOGIN.md` for the routing and authentication context. Files changed in this pass:

- `frontend/src/style.css`.
- `frontend/src/components/site/site.css`.
- `components/AppShell.vue`, `components/ui/*`, `components/BrandMark.vue`, `components/PublicFrame.vue`, `components/site/*`.
- New: `components/ui/JumpTo.vue`.
- `views/DashboardView.vue`, `views/LandingView.vue`, `views/PortalLoginView.vue`, `views/LoginView.vue`, `views/PublicSubmittedView.vue`.

## 5. Defects found while redesigning (fixed in the UI layer only)

None of these touched business logic, the API or the contract.

1. **Initials in the shell were wrong.** `split(/s+/)` split names on the letter "s" instead of on whitespace. Fixed to `/\s+/`.
2. **The page scrolled sideways on job records.** The uploader's file input and its "Internal / Visible to client" selector could not wrap. The uploader is now a styled picker that wraps, keeps a real, focusable file input and shows the chosen file name.
3. **Wide tables stretched the page.**
   - Visually hidden (`sr-only`, absolutely positioned) labels inside table cells escaped the table's scroll container.
   - A wide table could also widen a grid column.
   - Fix: table scrollers are now the containing block (`position: relative`) and size from the layout (`contain: inline-size`), so the table scrolls inside its card.
   - Tables with 7 or more columns get a 980 px minimum width *inside* their scroller, so record numbers and units no longer break into one-word lines at 1024 px.
4. **Test environment only:** a stale `test-results/e2e.db.gz.lock` left by an earlier interrupted run blocked Playwright. Its pid now belonged to an unrelated Chrome process. The leftover lock file was removed; the database itself was not touched.

## 6. Verification (7 Dec 2026)

- `npm run typecheck`: clean (shared, backend, frontend). `npm run build`: OK.
- `npm test`: shared 10/10, backend 71/71.
- `npx playwright test`: 7/7, run twice, the second time on the final build. Covers landing, sign-in, wrong portal, safe redirects, deep links, forced password change, both wizards, the request → quotation → job → review → issuance → receipt journey, and Hospital Connections.
- Contract `contracts/integration-v1/tools/verify.mjs`: 90 fixtures, checksum OK (unchanged).
- Built-preview browser checks (port 8791, a throw-away copy of the fictional e2e database):
  - Overview, lists, records and admin pages at 1024 × 768 as each of: operations manager, provider admin, technician and hospital requester.
  - Mobile at 375 px: client overview and the inquiry wizard.
  - Horizontal-overflow sweep across 31 workspace routes (all 4 roles), all within the viewport after the fixes in §5.
  - Ctrl+K "Jump to": filter, arrow keys, Enter navigates, Escape closes.
- Screenshots: `docs/screenshots/2026-12-07-redesign/` (1366 × 860 and 390 × 844, reduced motion).

## 7. Limitations

- No photographs: none were supplied or licensed. The hero uses an interface illustration instead.
- There is no dark-mode theme. The workspace is light, and only the provider sidebar is dark.
- Some older record pages still lay out their action forms as plain stacked cards. They now share the new tokens, but their information architecture was not reworked, to avoid changing behaviour.
- A table placed directly in a card without a scroll wrapper (e.g. quotation revision lines) still compresses on narrow screens, as before.
- The built-preview server lists its static files at start-up, so it must be restarted after each build. This is a local-tooling note, not a production issue.
