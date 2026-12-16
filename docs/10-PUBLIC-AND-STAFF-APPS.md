# Public website and staff application: two apps, one backend

> **Update 8 Dec 2026:** the client sign-in, access applications, nominations and retired-notice pages described below were removed. Old client addresses are ordinary not-found pages. Current state: [docs/15-CLIENT-PORTAL-REMOVAL.md](15-CLIENT-PORTAL-REMOVAL.md).

Date: 7 December 2026. Provider project only. The hospital CMMS, the corporate website, DNS, production hosting and the frozen integration contract were not changed. Nothing was deployed, no real e-mail was sent, no data was reseeded and no password was changed outside the throw-away e2e database.

## 1. What changed

Before, one Vite app served the public pages and the staff workspace on one origin. Now:

```
apps/public-web/   PUBLIC website: landing and services, Request a Quote, Contact, Training and registration,
                   submission confirmation, retired-portal notice, "staff application moved" page. No sign-in,
                   no session store, no shell, no staff route, no assistant.
apps/staff-web/    STAFF application: sign-in, forced password change, AppShell with role navigation, Cal,
                   every workspace page (inbox, clients, quotations, jobs, review/issuance, custody, completion,
                   training desk, billing, quality, audit, settings, e-mail/outbox, Hospital Connections),
                   its own not-found page.
packages/ui/       Shared source (bundled by each app): API client, formatting, design tokens and CSS, UI kit
                   (buttons, fields, dialogs, badges, toasts…), wordmark and public-info helper, brand assets
                   and favicon, and the one Vite "surface" config both apps use.
shared/            Unchanged domain rules, plus surfaces.ts (the per-surface API allowlist, used by Vite and backend).
backend/           One API, one database, one upload folder. Serves no web files any more.
contracts/         integration-v1 frozen contract (unchanged).
deploy/            Caddyfile with two site blocks; docker-compose with api + web (Caddy) + db.
```

Each app has its own `index.html`, `main.ts`, router, root component, `tsconfig.json`, `vite.config.ts` and `dist/`. Nothing was copied twice: shared code lives only in `packages/ui` (and `shared`). The public bundle is checked to contain no staff code (`npm run check:bundles`).

The data path is unchanged: public form → `/api/v1/public/*` → database → staff inbox / training desk.

## 2. Commands and local URLs

| Command | What |
|---|---|
| `npm run dev` | API + public + staff (ONE backend) |
| `npm run dev:api` / `dev:public` / `dev:staff` | one process |
| `npm run dev:demo`, `npm run demo:run` | same, on the fictional demo database |
| `npm run build:public` / `build:staff` / `build:api` | each independently |
| `npm run build` | all three |
| `npm run typecheck` | shared, backend, packages/ui, both apps |
| `npm test` | shared + backend suites |
| `npm run check:bundles` | public bundle has no staff code; no secrets in either bundle |
| `npm run test:e2e` | built apps + API in Chromium |

| Surface | Local URL | Port (strict) |
|---|---|---|
| Public website | http://public.localhost:5174 | 5174 |
| Staff application | http://staff.localhost:5175 | 5175 |
| API (private) | http://127.0.0.1:8788 | 8788 |

The hospital CMMS ports and database are not used. Opening `http://localhost:5175/x` redirects to `http://staff.localhost:5175/x` (fixed host, same path), so the session cookie is always set for the staff host name.

**Cookies and localhost.** Cookies are not isolated by port: a cookie set by `localhost:5175` is also sent to `localhost:5174`. That is why the apps use two host names. `public.localhost` and `staff.localhost` are different hosts, and the host-only staff cookie is never sent to the public one. Browsers resolve `*.localhost` to this computer. Node on Windows does not, so test code that runs outside the browser uses `localhost:<port>`.

## 3. Configuration

| Variable | Read by | Meaning |
|---|---|---|
| `BSP_PUBLIC_WEB_ORIGIN` | backend, Vite | Public website origin (default `http://public.localhost:5174`) |
| `BSP_STAFF_WEB_ORIGIN` | backend, Vite | Staff application origin (default `http://staff.localhost:5175`) |
| `BSP_PORT`, `BSP_HOST` | backend | API bind (8788, 127.0.0.1 locally, 0.0.0.0 in the container) |
| `BSP_EMAIL_OAUTH_REDIRECT_URI` | backend | Gmail OAuth callback; default `<staff origin>/api/v1/email/oauth/callback`; must be on the staff origin |
| `BSP_INTEGRATION_BASE_URL` | backend | integration-v1 base shown to admins; default `<staff origin>/api/integrations/v1` |
| `BSP_PUBLIC_STAFF_LINK` | backend | `1` shows a quiet "Staff access" link (to the staff origin) on the public site; off by default |
| `BSP_PUBLIC_WEB_PORT`, `BSP_STAFF_WEB_PORT`, `BSP_API_PROXY` | Vite | Dev and preview ports and the API they proxy to |
| `BSP_PUBLIC_DOMAIN`, `BSP_STAFF_DOMAIN` | compose, Caddy | Production host names |
| `BSP_PUBLIC_ORIGIN` | — | **Retired.** The server refuses to start while it is set |

Startup refuses:
- origins that are not bare origins;
- both apps on the same host name;
- an OAuth callback that is not on the staff origin;
- in production, any of these that is not `https://`.

Vite exposes only `BSP_PUBLIC_VITE_*` variables to the browser, and nothing uses that prefix. The apps get origins at runtime from `/api/v1/public/info`, which carries config values, never secrets.

## 4. Link audit

| Link | Where it points |
|---|---|
| Inquiry acknowledgment (to the sender) | No link (reference only) |
| Training registration received (to the registrant) | `<public origin>/training/<session>` |
| New-inquiry alert (to the company) | `<staff origin>/inquiries/<id>` (sign-in required) |
| New-training-registration alert | `<staff origin>/training-desk/sessions/<id>` (sign-in required) |
| In-app notifications, outbox, job and admin links | Relative paths inside the staff app |
| Issued documents and uploads | `/api/v1/files/<id>` on the staff host only: session plus permission check. JSON 404 on the public host |
| Gmail OAuth callback | Fixed, configured staff URL. After the callback: `<staff origin>/settings/email?google=<result>`, with nothing taken from the query |
| Staff login → public pages | `<public origin>/inquiry`, `/training`, `/contact` (from config) |
| Public "moved" page → staff app | `<staff origin><matched path>`, only for former staff paths, with no query |
| integration-v1 | `BSP_INTEGRATION_BASE_URL` (default on the staff host) |

## 5. Production routing (deploy/Caddyfile)

- **Public host:**
  - `/api/v1/health` and `/api/v1/public/*` go to `api:8788`.
  - Any other `/api/*` returns JSON 404.
  - Everything else is the public SPA (`try_files … /index.html`).
  - Former staff paths therefore render the "staff application moved" page.
- **Staff host:**
  - `/api/v1/*` and `/api/integrations/v1/*` go to `api:8788`.
  - Any other `/api/*` returns JSON 404.
  - Everything else is the staff SPA. `X-Robots-Tag: noindex`.
- **Both hosts:**
  - HSTS, nosniff, DENY framing and the CSP on pages.
  - `index.html` is `no-store`; hashed assets are cached immutably.
- **Containers:**
  - Only Caddy publishes ports (80/443).
  - The API and PostgreSQL are reachable only on the compose network.
  - The volumes `bsp_pgdata` and `bsp_uploads` (files and issued PDFs) persist across rebuilds.
- **The backend repeats the per-host rule** (`backend/src/http/surfaces.ts`, by Host): a misconfigured proxy still cannot expose the staff API on the public host.
- **Dockerfile:** one build with two targets: `api` (backend only) and `web` (Caddy plus both `dist/` folders). The build fails if `check:bundles` fails.

## 6. Security

- **A subdomain is not authorization.** Every staff route still checks the session and the permission. The surface rule only narrows what each host exposes.
- **Staff cookie `bsp_session`:**
  - host-only (no `Domain`), HttpOnly, `Secure` in production, `Path=/`;
  - expiry and revocation unchanged (7-day absolute, idle timeout, revoked on reset or deactivation).
  - `SameSite=Lax`, not `Strict`, because the Gmail OAuth callback is a top-level navigation that must carry the admin's session.
- **CSRF:** the `X-BSP-Request` header is still required. In addition:
  - A browser `Origin` on a state-changing call must be the staff origin, or either web origin for `/api/v1/public/*`. Otherwise 403 `origin_not_allowed`. Sibling subdomains are same-site, so SameSite alone is not enough.
  - A call with no Origin but `Sec-Fetch-Site: cross-site` is refused.
- **CORS:** none. Vite's default dev CORS is turned off, and there is no wildcard or credentialed CORS anywhere.
- **OAuth:** unchanged otherwise. Fixed callback, single-use state bound to the admin, password re-authentication, encrypted client secret and refresh token.
- **Redirects:** `safeNext` accepts only same-origin app paths and now also rejects encoded slashes and backslashes. The public site never redirects automatically.

## 7. Compatibility and migration

- **Data:** accounts, sessions, records, uploads, PDFs and audit history are untouched. There is no migration, and the API paths are the same.
- **Old single domain:**
  - Use it as `BSP_PUBLIC_DOMAIN`. Old staff bookmarks then show "The staff application has moved", with a link to the staff host.
  - Old client-portal paths (`/client/*`, `/apply`, `/portal/*`) still show the retired notice on the public host, and a notice on the staff host.
- **Staff sessions:** existing sessions were cookies for the old host, so staff sign in once on the new staff host.
- **Gmail OAuth:**
  - The authorized redirect URI in the Google Cloud project must change to `https://<staff host>/api/v1/email/oauth/callback`.
  - If a mailbox was connected, reconnect it after that change.
- **integration-v1:**
  - The frozen contract, pairing, credentials, mappings and idempotency are unchanged.
  - The machine API moves from `https://<old domain>/api/integrations/v1` to `BSP_INTEGRATION_BASE_URL` (default on the staff host). This is a base-URL change that partner hospitals must make on their side. In this milestone the API is sandbox-only (not mounted in production), so no production partner is affected.
- **Env:** replace `BSP_DOMAIN` and `BSP_PUBLIC_ORIGIN` with `BSP_PUBLIC_DOMAIN` and `BSP_STAFF_DOMAIN`. Compose derives the origins from them.
- **Repository:** `frontend/` is removed. The new paths are listed in §1.

## 8. Verification (7 Dec 2026)

**Automated checks**
- `npm run typecheck`: clean (shared, backend, `packages/ui`, `public-web`, `staff-web`).
- `npm test`:
  - shared: 12/12, including the new `surfaces.test.ts`;
  - backend: 93/93, including the new `web-surfaces.test.ts` (9 tests).
- The new backend tests cover:
  - config defaults and blockers;
  - the public host answering only health and `/public`, even with a valid staff session;
  - no cookie set on the public host;
  - 401 for anonymous staff calls;
  - cookie attributes;
  - the Origin allowlist;
  - inquiry and training e-mail link origins;
  - mocked Gmail OAuth (fixed callback, wrong and reused state, password re-auth, redirect to the staff origin, callback not reachable on the public host).
- `npm run build:public`, `build:staff` and `build`: OK. `check:bundles`: OK.
- `contracts/.../verify.mjs`: 90 fixtures, checksum `80ddf896…ffc6a69` OK.

**Playwright: 8/8**, on the built apps plus one API, three processes at once:
- the public site, desktop and mobile:
  - only `/api/v1/public` calls;
  - no cookies;
  - no staff link.
- per-surface API, JSON 404s and SPA fallback.
- public-site navigation:
  - the "moved" page;
  - not-found pages on both apps;
  - the loopback redirect.
- the retired portal.
- sign-in:
  - safe sign-in and open-redirect attempts;
  - a deep-link resume;
  - a host-only cookie with no session on the public host.
- no cross-origin staff calls from the public page.
- document access:
  - protected file access returns 401 when signed out;
  - Back after sign-out does not show a workspace page.
- password and session:
  - forced password change;
  - revocation by password reset (in a second browser context);
  - the staff mobile layout.
- the two staff journeys.
- the public inquiry: public site → staff inbox → convert.
- training registration: public site → training desk confirm; capacity unchanged.
- Hospital Connections (the machine API through the staff host).

**Manual check, `npm run dev` (in-app browser)**
- Run on spare ports with a copy of the e2e database, because 5174 and 8788 were taken by a demo that was already running.
- `localhost:5195` redirected to `staff.localhost`. Sign-in resumed `/jobs?queue=review`, and the cookie was invisible to JavaScript.
- On the public host, `/app` showed the "moved" page and `/api/v1/me` returned JSON 404.

## 9. Not verified / limitations

- **Caddy was not run.** Docker was not running on this machine, so the Caddyfile and Dockerfile were not executed. The same rules were tested through the Vite proxies and the backend gate. Run `docker compose … config` and a staging deploy before production.
- `npm run demo:run` on the default ports (public 5174, staff 5175, API 8788) was started after the old demo was stopped; both apps load. (Sign-in there was not exercised: it uses your demo password.)
- **`*.localhost` needs a current browser** (Chrome, Edge, Firefox). For other tools, use `localhost:<port>` (redirects to the right host name) or a hosts-file entry.
- **`scripts/sandbox-ui.mjs`** was updated to the staff app (staff.localhost:5176) but was not run in this pass.
