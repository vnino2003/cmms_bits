# Public landing page, client and staff sign-in, client palette

> **Update 8 Dec 2026:** the client sign-in, access applications, nominations and retired-notice pages described below were removed. Old client addresses are ordinary not-found pages. Current state: [docs/15-CLIENT-PORTAL-REMOVAL.md](15-CLIENT-PORTAL-REMOVAL.md).

> **Superseded in part (7 Dec 2026):** the hospital client portal is retired. Client sign-in, the `/login` chooser, `/apply` access applications and client-side actions described here no longer apply; see [docs/09-INTERNAL-FIRST-DIRECTION.md](09-INTERNAL-FIRST-DIRECTION.md).

Date: 7 December 2026. Provider project only. No change to the hospital project, the corporate website, production configuration, existing records, or the integration contract (`integration-v1` 1.0-rc3, 90 fixtures, digest `80ddf896…c6a69`, re-verified unchanged).

## 1. Route plan (applied)

| Path | Before | Now | Notes |
|---|---|---|---|
| `/` | Signed-in overview | **Public landing page** (`LandingView`) | Signed-in visitors see "Go to workspace" instead of the sign-in buttons |
| `/app` | — | **Signed-in overview** (`DashboardView`, unchanged) | Nav "Overview / Today / Home", brand link, post-login default, change-password exit |
| `/login` | Generic sign-in | **Chooser** (client portal / staff); passes a validated `next` on | Old bookmarks keep working; it signs nobody in |
| `/client/login` | — | Client portal sign-in (`PortalLoginView`, `portal=client`) | Apply link, inquiry link, back link |
| `/staff/login` | — | Staff sign-in (`PortalLoginView`, `portal=staff`) | No registration; recovery = administrator sets a temporary password (no e-mail reset) |
| `/inquiry`, `/apply`, `/submitted` | Public | Unchanged (header links now: Home, Client portal) | |
| All workspace paths (`/jobs/:id`, `/requests/:id`, `/receipts`, `/documents`, `/notifications`, `/admin/integrations/...`) | | **Unchanged** | Notification links are stored as these paths (none pointed at `/`), so they keep working |
| Unknown path | → `/` | → `/app` (sign-in first if needed) | |
| `/api/v1/*`, `/api/integrations/v1/*`, file downloads | | **Unchanged** | File authorization unchanged |

`BSP_PUBLIC_ORIGIN` and generated links did not change; no global search-and-replace was done.

## 2. Authentication: one engine, two presentations

- `POST /api/v1/auth/login` accepts an optional `portal: 'client' | 'staff'` (anything else gives 422). **After** the password is proven, a mismatch with `users.kind` returns `403 wrong_portal`, with `fields.portal` naming the right portal. No session cookie is set, and `auth.login_wrong_portal` is audited. A wrong password still returns only `401 invalid_credentials`, so the portal gives no hint about the account kind. Without `portal`, sign-in behaves as before (scripts and tests).
- The portal value only narrows who may sign in on that page. It never grants a role. Authorization stays server-side: `ROLE_PERMISSIONS`, `scopeClause` and `assertInScope`. A client session gets 403/404 from provider endpoints (test: `login-portals.test.ts`).
- Frontend guard: provider-only pages carry `meta.staff`. A hospital account that opens one by URL is sent to `/app`, and query parameters are ignored. `meta.perm` is unchanged.
- **Return URLs** (`lib/portal.ts → safeNext`):
  - Only same-origin app paths are allowed.
  - Rejected: absolute or protocol-relative URLs, backslashes, control characters, `/api/`, `/`, and public or sign-in pages.
  - Anything rejected falls back to `/app`.
  - The check runs after sign-in, in the router guard, and before passing `next` between sign-in pages.
- **Forced password change** is unchanged: the guard sends the person to `/change-password` until it is done, then on to `/app`.
- **Logout and session expiry** go to the sign-in page of the account's own portal. The portal is remembered in `sessionStorage` for the expiry case; without it, the chooser is shown.
- **Caching:** the app shell HTML is served with `Cache-Control: no-store`, so it stays out of the browser cache and the back/forward cache after sign-out. API responses were already `no-store`.

## 3. Visual identity and assets

- **Reference** inspected as rendered (built-in browser, desktop 1280 and mobile 375). Claude in Chrome was not connected.
  - White header with grey semibold navigation and a square green "Contact Us" button.
  - Dark photographic hero with a large white headline.
  - Square green uppercase buttons, `rgb(0,128,0)`.
  - Light uppercase section titles over a short green rule.
  - Image tiles for services, a dark "Work with us" band, and a dark three-column footer.
  - Font: Montserrat.
- **Client logo:** `frontend/public/brand/client/bits-biomedical-logo.png`.
  - Retrieved from the company website at the project owner's request on 7 Dec 2026. Provenance and SHA-256 are in `docs/BRAND-ASSETS.md`.
  - Used unmodified: in the site header, on the sign-in pages (on a white plate on dark panels) and in the workspace shell (`BrandMark`). If the file is missing, a text wordmark or the earlier app symbol is shown instead.
- **Workspace palette** (`style.css @theme`):
  - Accent `#008000`, hover `#006400`, soft `#e8f3e8`.
  - Neutral greys and `#222` ink, replacing the earlier blue and navy.
  - "OK" status moved to teal-green `#0f6b52`, so it stays distinct from the accent.
  - Warn, bad, info and violet status colours are unchanged.
  - Favicon, fallback symbol and `theme-color` were updated to match.
- **Not copied:** photographs, client and partner logos, testimonials, accreditation claims, and site text. The hero uses a CSS pegboard and dot pattern with a line-drawn waveform instead of a photograph.
- **Font:** Inter, which is already bundled, is used instead of Montserrat. No new font download or dependency was added.

### Asset gaps (to obtain from BITS Biomedical Inc.)
1. Written permission to use the logo in this portal.
2. A vector (SVG) or high-resolution logo master. The current PNG is 300 × 174 px.
3. Licensed photographs, if photographic hero and service tiles are wanted.
4. Confirmation of the provider name, address and contact in Settings. The landing page shows these only once they are set; the demo shows the fictional name.

## 4. Landing page content: sources

Every statement describes a service the provider lists publicly, or behaviour this system verifiably enforces:
- revisioned quotations;
- approver decision on the exact total;
- variations;
- per-unit jobs;
- reference-certificate validity check;
- technical review and authorized-signatory issuance;
- amendments that supersede with a reason;
- intake and return slips;
- separate receipt sets ("receipt is not acceptance");
- two-hospital isolation;
- verified account applications.

The page is honest about these limits:
- PM is stated not to include calibration unless added and authorized.
- Training is "on request; no online booking or course catalogue".
- Accreditation is stated to apply to the provider's laboratory activities, **not to this software**.

The page contains no statistics, testimonials, client logos, partner names, certification claims, demo passwords or workspace data. The e2e test asserts this.

## 5. Verification (7 Dec 2026)

- `npm run typecheck`: clean. `npm run build`: OK.
- `npm test`: shared 10/10, backend 71/71. New: `backend/test/login-portals.test.ts` (5) covers:
  - right portal;
  - wrong portal → 403 with no cookie, audited;
  - wrong password gives no hint;
  - unknown portal → 422;
  - a client session is refused on provider endpoints.
- `npx playwright test`: 7/7. New: `e2e/landing-and-login.spec.ts` (3) covers:
  - sections, CTAs, no private content or claims, no overflow at 1280 and 375;
  - mobile menu focus, Escape and anchor close;
  - reduced motion (content fully visible, no reveal);
  - client and staff sign-in, wrong portal both ways;
  - four open-redirect attempts → `/app`;
  - a hospital account refused on provider URLs, including with `?role=`;
  - deep link → portal sign-in → same page;
  - notification links;
  - the `/login` chooser keeping `next`;
  - forced password change on a fictional account the test creates.

  Existing journeys and hospital-connections specs were re-run and pass. Screenshots are in `test-results/landing/`.
- Contract `verify.mjs`: 90 fixtures, checksum OK.
- Browser check on the built preview (port 8791, a copy of the fictional e2e database):
  - landing page at desktop and mobile;
  - client sign-in page;
  - staff sign-in → `/app` in the new palette with the logo;
  - sign-out → `/staff/login`;
  - no horizontal overflow at 375.

  The browser pane was in the background, so CSS transitions did not run there. Screenshots were taken with transitions disabled; the reveal animation itself was checked in Playwright.

## 6. Limitations

- There is no self-service password reset (no e-mail in scope). Recovery goes through an administrator's temporary password.
- The rate limiter is in-memory and per-instance, as before.
- The `/login` chooser header's "Client portal" button does not carry `next`; the chooser cards do.
- Montserrat is not bundled. See §3.

## 7. Update (7 Dec 2026, later): quieter staff access, step-by-step forms, workspace polish

- **Staff sign-in is no longer prominent.** It was removed from the header, the mobile menu, the client sign-in page and the footer's Portal list. What remains is a small "Staff" link in the footer's bottom bar (contrast kept at AA) and a small text link under the `/login` chooser, which now leads with the client portal. Staff bookmark `/staff/login`. The wrong-portal message still links to the right page, but only after a correct password.
- **`/inquiry` and `/apply` are four-step wizards** (`components/site/FormWizard.vue`):
  - A progress bar with "Step n of 4" and a percentage, plus a numbered step list (finished steps get a check mark and can be revisited).
  - "Continue" checks only the current step with the browser's own validation, highlights invalid fields of that step, and moves focus to the next step's heading.
  - The last step is a review with "Edit" links.
  - Steps — inquiry: hospital → equipment lines → location and schedule → review and consent. Application: organization → about you → portal role (choice cards with plain-language duties) → review.
  - The payload and server checks are unchanged: timing, honeypot, rate limit, idempotency.
- **`PublicFrame`** now uses the site look: white header with the logo, dark title band, a raised form card and a "What happens next" side panel. The confirmation page matches.
- **Workspace polish:**
  - White sidebar with the logo, an organization line and an initials avatar card.
  - Overview KPI tiles are separate cards with a green (or amber, when something waits) top bar; the empty grey filler cells are gone.
  - Page headers get a green eyebrow with a short rule.
  - Cards use a neutral shadow.
- **Verified:** typecheck clean, build OK, Playwright 7/7. The journey test now walks both wizards: it checks that an empty step blocks Continue, focus moves to the step heading, the progress value changes and the review totals are right. Browser checks: inquiry steps 1–2 at desktop, application at 375 px (no overflow), and the staff overview.
