# Client demo deployment: Vercel, VPS and Supabase

This guide puts a **private demo** of the staff application online for prospective clients. Everything in it is **fictional**. It is not the hospital CMMS and not a production system. Nothing here has been pushed or deployed yet: each step below is for you to run.

```
 Browser ──https──▶  staff-demo.<your-domain>   (Vercel: staff app only)
                         │  /api/v1/*  /api/integrations/v1/*   (proxied, same origin for the browser)
                         ▼
                     api-demo.<your-domain>     (VPS: Caddy HTTPS ─▶ API container, uploads folder)
                         │  TLS, session pooler :5432, role bsp_app, schema bsp
                         ▼
                     Supabase PostgreSQL
```

- **Vercel serves only the staff application.** The public website code (`apps/public-web`) stays in the repository but is not deployed.
- **The VPS runs the API as one long-running process.** It sends the e-mail outbox every 30 s and runs reminders and quotation expiry every 15 min, so it must not run as a Vercel function.
- **Supabase is only the database.** Staff sign-in stays in the backend (its own sessions and passwords): no Supabase Auth, no anon or service keys, no Storage.
- **Uploaded files and issued PDFs stay on the VPS disk.** They are served only through the API, after the session and permission checks. There are no public buckets and no guessable links.

## 1. What is ready in the repository

| Area | Done |
|---|---|
| Repository hygiene | `.gitignore` and `.dockerignore` keep out databases, uploads, PDFs, backups, credential files, `.env` files, certificates, logs, test output, `docs/screenshots/` (about 200 MB of PNG) and `film/` (the promo video project, about 800 MB, with a local API key). With them, `git add` takes about 860 files and no secrets. |
| Secrets scan | No real secret is in the files that will be committed. **`film/.env` holds a real ElevenLabs API key.** It is ignored and stays on your PC; rotate it only if you ever shared that folder. The GitHub repository was empty when checked, so there is no history to clean. |
| Staff app on Vercel | `scripts/vercel-build-staff.mjs`: builds `apps/staff-web`, checks the bundle for secrets, and writes `.vercel/output`. The routes proxy the API to the VPS, serve the app with SPA fallback, and add security headers (CSP, HSTS, `noindex`, no caching of `index.html`, a year of caching for hashed assets). |
| VPS | `deploy/demo/docker-compose.yml` (API + Caddy, restart `unless-stopped`, health check, rotated logs, persistent uploads folder), `deploy/demo/Caddyfile` (HTTPS, API paths only, 30 MB body limit), `deploy/demo/.env.example`. |
| Supabase | `deploy/demo/supabase-setup.sql`: creates the restricted role `bsp_app` and its own schema `bsp`, which the Data API does not expose. The backend gained `DATABASE_SSL=verify` with `DATABASE_SSL_CA`, and `DATABASE_SCHEMA`. |
| Demo safety | `BSP_DEPLOYMENT=demo`: a banner on every staff page ("Demo environment… fictional…"). E-mail is held on the server unless `BSP_EMAIL_ALLOW_REAL=1` **and** `BSP_EMAIL_ALLOWLIST` are set, and the server refuses to start with only the first. Every send is checked against the allowlist. Hospital integration is off (production profile). The "Public website" links are hidden when no public site is deployed. |
| Demo data | `npm run demo:load -w backend`: copies the fictional showcase into the demo database and gives each staff account a **new random password**, written only to `backend/data/demo-deploy-credentials.txt` (git-ignored). Its guards are described in step 5. |
| Tests | `backend/test/demo-deployment.test.ts` (allowlist, startup checks, banner flag). The loader and the restricted role were tested against a real PostgreSQL 17 (section 10). |

## 2. What you need first

1. **A domain or subdomains you control**, for example `staff-demo.yourcompany.com` (Vercel) and `api-demo.yourcompany.com` (VPS). You must be able to edit their DNS.
2. **The VPS**: Ubuntu 22.04 or 24.04 with SSH access, a public IP, and ports 80 and 443 free. At least 2 GB RAM is recommended for the Docker build; with 1 GB, add swap.
3. **A Supabase project.** Pick the region closest to the VPS, e.g. Singapore for the Philippines.
4. **A Vercel account** connected to the GitHub account that owns `vnino2003/cmms_bits`.
5. **On this PC**: Git, Node 22, and an SSH client (included in Windows).

## 3. GitHub (you run this)

Git is already initialised in the project folder (`main` branch), with nothing committed. Check what will be committed, then commit and push:

```powershell
git status --short | Measure-Object -Line
```

```powershell
git add -A
```

```powershell
git status --short | Select-String -Pattern "\.env$|credentials|\.db|\.pem|\.key|uploads|film/|screenshots"
```

The last command must print nothing (`.env.example` files are fine). Then:

```powershell
git commit -m "Biomedical service-provider platform: initial commit"
```

```powershell
git remote add origin https://github.com/vnino2003/cmms_bits.git
```

```powershell
git push -u origin main
```

Keep the repository **private**. It contains the complete platform, not just the demo.

## 4. Supabase

1. **Create the project** and save the database password in your password manager. You will use it only for the one-time setup and the demo load.
2. Open **SQL Editor**. Paste `deploy/demo/supabase-setup.sql`, replace `REPLACE_WITH_A_LONG_RANDOM_PASSWORD` with a new long random password (this is `bsp_app`'s password), and run it. The last line should show schema `bsp` owned by `bsp_app`.
3. **Data API**: under Project Settings → Data API, disable it, or at least make sure `bsp` is **not** in the exposed schemas. It is not by default. The app never uses the Data API.
4. **Connection string**: click **Connect** → **Session pooler** (port **5432**; not the transaction pooler on 6543). The backend needs session-level advisory locks for migrations. Change the user to `bsp_app.<project-ref>` and put in `bsp_app`'s password. Leave out `?sslmode=…`, because TLS is set by `DATABASE_SSL`.
5. **SSL certificate**: under Database settings → SSL Configuration, download the certificate. On the VPS it becomes `deploy/demo/certs/supabase-ca.crt`.
6. **Backups**: the free plan has no automatic backups and pauses after a week without activity. Use the `pg_dump` commands in section 8 before every release. Daily backups need a paid plan.

## 5. VPS

On the VPS (as a user with sudo):

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # log out and back in
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

**DNS**: create an `A` record `api-demo.<your-domain>` → the VPS IP. Wait until `ping api-demo.<your-domain>` shows that IP.

Get the code. A private repository needs a GitHub deploy key or a fine-grained read-only token:

```bash
sudo mkdir -p /opt/bsp-demo && sudo chown $USER /opt/bsp-demo
git clone https://github.com/vnino2003/cmms_bits.git /opt/bsp-demo
cd /opt/bsp-demo
sudo mkdir -p /srv/bsp-demo/uploads && sudo chown -R 1000:1000 /srv/bsp-demo/uploads
cp deploy/demo/.env.example deploy/demo/.env && chmod 600 deploy/demo/.env
mkdir -p deploy/demo/certs   # copy supabase-ca.crt here (scp from your PC)
nano deploy/demo/.env        # fill in: domains, DATABASE_URL, BSP_SECRET_KEY (openssl rand -base64 48)
```

Start it. The first start also runs all database migrations in schema `bsp`:

```bash
export BSP_RELEASE=$(git rev-parse --short HEAD)
docker compose -f deploy/demo/docker-compose.yml --env-file deploy/demo/.env up -d --build
docker compose -f deploy/demo/docker-compose.yml --env-file deploy/demo/.env logs -f api   # Ctrl+C to stop following
curl https://api-demo.<your-domain>/api/v1/health
```

Expected: `{"ok":true,…,"profile":"production","db":"postgres"}`. If the API stops at start, its log names the setting it refused.

## 6. Demo data (from your PC)

The fictional showcase (`backend/data/provider-showcase.db.gz` and `backend/data/showcase-uploads/`) is on your PC, so load it from there **after** the API has started once (step 5).

In PowerShell, from the project folder. Use the Supabase `postgres` user through the **session pooler** (`postgres.<project-ref>`), only for this command:

```powershell
$env:BSP_DEPLOYMENT = 'demo'
$env:DEMO_ADMIN_DATABASE_URL = Read-Host 'Supabase session-pooler URL for the postgres user'
$env:DATABASE_SSL = 'verify'
$env:DATABASE_SSL_CA = 'C:\path\to\supabase-ca.crt'
npm run demo:load -w backend -- --confirm=aws-0-REGION.pooler.supabase.com
```

The loader refuses unless all of these hold:

- `BSP_DEPLOYMENT=demo` is set.
- `--confirm=` repeats the database host.
- Every migration has been applied.
- The database either has no staff account yet, or is already marked as a demo database, in which case `--reset` is required to replace it.

It never prints passwords. Close the PowerShell window afterwards so the URL leaves memory.

Then copy the uploaded files and PDFs to the VPS:

```powershell
scp -r backend\data\showcase-uploads\* youruser@api-demo.<your-domain>:/srv/bsp-demo/uploads/
```

```bash
sudo chown -R 1000:1000 /srv/bsp-demo/uploads   # on the VPS
```

**Demo accounts**: open `backend/data/demo-deploy-credentials.txt` on your PC. It lists one account per role, with a password that differs from the local showcase. Give each tester only their own login, through a private channel. Never put them in the repository, the app, a shared chat or an e-mail thread.

## 7. Vercel (staff app only)

1. **Add New → Project →** import `vnino2003/cmms_bits`.
2. Settings:
   - **Root Directory**: the repository root (leave empty).
   - **Framework Preset**: Other.
   - **Install Command**: `npm ci`.
   - **Build Command**: `node scripts/vercel-build-staff.mjs`.
   - **Output Directory**: leave the default; the script writes `.vercel/output`.
   - **Node.js version**: 22.x.
3. **Environment variable** (Production and Preview): `BSP_API_ORIGIN` = `https://api-demo.<your-domain>`. This is the only variable. It is not a secret and is never put into the JavaScript. Do **not** add database URLs or keys to Vercel.
4. **Deploy.** Then under Settings → Domains add `staff-demo.<your-domain>` and create the DNS record Vercel shows (usually a `CNAME` to `cname.vercel-dns.com`).
5. The staff domain must equal `BSP_STAFF_DOMAIN` on the VPS. The backend accepts sign-in and changes only from that exact origin.

Preview deployments (`*.vercel.app`) are on a different origin, so the backend rejects their sign-in on purpose. Test on the real staff domain.

## 8. Releases, rollback and backups

**Back up before every release.** Migrations only move forward. Run on the VPS, or any machine with `pg_dump` 17:

```bash
pg_dump "$ADMIN_SESSION_POOLER_URL" --schema=bsp --format=custom --file=bsp-$(date +%F-%H%M).dump
sudo tar -czf uploads-$(date +%F-%H%M).tar.gz -C /srv/bsp-demo uploads
```

Store both off the VPS. They are fictional, but they hold the testers' work.

**Release:**

```bash
cd /opt/bsp-demo && git fetch && git checkout <commit-or-tag>
export BSP_RELEASE=$(git rev-parse --short HEAD)
docker compose -f deploy/demo/docker-compose.yml --env-file deploy/demo/.env up -d --build
curl https://api-demo.<your-domain>/api/v1/health
```

Vercel redeploys the staff app on every push to `main`, so push the frontend and backend together.

**Rollback:**

- Code without a new migration: check out the previous commit and run the same `up -d --build`. The old image is reused if it is still cached as `bsp-api:<old tag>`.
- In Vercel: Deployments → the previous one → **Promote**.
- Restore the database only if a release damaged data. On Supabase this overwrites the demo database, so do it on purpose only:

```bash
pg_restore --clean --if-exists --no-owner --role=bsp_app --dbname="$ADMIN_SESSION_POOLER_URL" bsp-<date>.dump
```

**Reset the demo to the original showcase:** `npm run demo:load -w backend -- --confirm=<host> --reset`. This creates new passwords. Then copy `showcase-uploads` again.

**Logs:** `docker compose -f deploy/demo/docker-compose.yml logs --tail=200 api`, and the same with `caddy`. They are rotated at 10 MB × 5.

## 9. Environment variables

**VPS** (`deploy/demo/.env`). `docker-compose.yml` fixes the rest: `NODE_ENV=production`, `BSP_PROFILE=production`, `BSP_DEPLOYMENT=demo`, `TRUST_PROXY=true`, `BSP_STAFF_WEB_ORIGIN`, `BSP_UPLOAD_DIR`.

| Variable | Required | Secret | Meaning |
|---|---|---|---|
| `BSP_STAFF_DOMAIN` | yes | no | Staff host on Vercel, e.g. `staff-demo.yourcompany.com` |
| `BSP_API_DOMAIN` | yes | no | API host on the VPS (Caddy gets its certificate) |
| `BSP_PUBLIC_DOMAIN` | no | no | Leave unset: the public site is not deployed (`public.invalid`, its links hidden) |
| `DATABASE_URL` | yes | **yes** | Supabase session pooler, user `bsp_app.<ref>`, port 5432, no `sslmode` |
| `DATABASE_SCHEMA` | yes | no | `bsp` |
| `DATABASE_SSL` | yes | no | `verify` (or `require` only while testing) |
| `DATABASE_SSL_CA` | with verify | no | `/certs/supabase-ca.crt` (mounted from `deploy/demo/certs/`) |
| `BSP_SECRET_KEY` | yes | **yes** | Random 48 bytes, base64; encrypts stored mail credentials |
| `BSP_EMAIL_ALLOW_REAL` | no | no | `1` = really send e-mail; the demo then also needs the allowlist |
| `BSP_EMAIL_ALLOWLIST` | with the above | no | Comma list of addresses or `@domains` that may receive e-mail |
| `BSP_UPLOADS_DIR` | no | no | Uploads folder on the VPS (default `/srv/bsp-demo/uploads`) |
| `BSP_RELEASE` | no | no | Image tag (git commit) |

**Vercel:** only `BSP_API_ORIGIN` (`https://api-demo.<your-domain>`).

**Your PC, for `demo:load` only:** `BSP_DEPLOYMENT=demo`, `DEMO_ADMIN_DATABASE_URL` (secret), `DATABASE_SSL`, `DATABASE_SSL_CA`. Optional: `DEMO_SCHEMA` (default `bsp`) and `DEMO_SOURCE`.

## 10. What was verified and what was not

Verified on this PC on 2026-12-16 with a throwaway PostgreSQL 17 container set up like Supabase (roles `anon` and `authenticated`, then `deploy/demo/supabase-setup.sql`):

- The API in production + demo mode as `bsp_app` applied all 26 migrations. All 94 tables are in `bsp` (none in `public`), all owned by `bsp_app`.
- Health was OK, and `/public/info` returned `demo_environment: true` and `demo_email: test_sink`.
- `demo:load` refused without `BSP_DEPLOYMENT`, with a wrong `--confirm`, on a database with staff accounts but no demo marker, and on a second run without `--reset`.
- The real run copied 3,501 rows and set new passwords for 8 staff accounts.
- In the browser, against that database:
  - The banner shows on the sign-in page and in the workspace.
  - The "Public website" links are hidden.
  - An administrator signed in.
  - An issued PDF opened for a signed-in coordinator, and the same request without a session returned 401.
- The API Docker image (`--target api`, what the VPS builds) built and ran as the non-root `node` user against that database. With the proxy headers Caddy sends:
  - health was OK;
  - sign-in set `bsp_session` as `HttpOnly; Secure; SameSite=Lax` with no `Domain` (host-only);
  - a foreign `Origin` got 403;
  - the public host could not reach the staff API (404);
  - a cross-origin preflight got no CORS allow headers.
- `npm run typecheck`, `npm run build`, `npm run check:bundles` and the integration contract check passed.
- `npm test`: 208 of 210 passed in the full run. The 2 failures were 5-second timeouts under load: the new banner test (now given 30 s) and the CSRF test that was already flaky. Re-run, both files passed (19 of 19).
- `npm run test:e2e`: 10 of 10 passed.
- `node scripts/vercel-build-staff.mjs` produced the output with a placeholder API origin, and refuses non-https or path-bearing origins.

**Not verified** (needs your accounts or the live hosts):

- Supabase itself:
  - certificate verification through the pooler;
  - whether the `postgres` user may set `session_replication_role` for `demo:load`. Supabase's own restore guide uses it, but this was not tested there.
- Vercel itself: the external proxy, and the largest upload size it passes.
- The VPS: the Docker image build and Caddy's certificate.
- DNS.

The final checklist is section 12.

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| API exits at start: `Startup refused…` | The log names the setting. Common ones: an origin is not `https://`, `DATABASE_SSL_CA` is set without `verify`, or real e-mail is on in demo mode without an allowlist. |
| `self-signed certificate in certificate chain` / `unable to verify` | Wrong or missing CA file. Download it again from Supabase. To confirm the rest works, use `DATABASE_SSL=require` briefly, then go back to `verify`. |
| `password authentication failed` | The pooler user must be `bsp_app.<project-ref>`, not `bsp_app`. |
| Migrations hang or `advisory lock` errors | You used the transaction pooler (6543). Use the session pooler (5432) or the direct connection. |
| `relation … does not exist` | `DATABASE_SCHEMA=bsp` is missing, or the setup SQL was not run. |
| `demo:load`: `permission denied to set parameter "session_replication_role"` | Supabase did not allow the fast copy. Instead: (1) run a local PostgreSQL 17, run `supabase-setup.sql` there, start the API against it once, and run `demo:load` against it (this also sets the new passwords); (2) `pg_dump --schema=bsp -Fc` that local database; (3) stop the VPS API, empty the Supabase schema (`drop schema bsp cascade; create schema bsp authorization bsp_app;`), then `pg_restore --no-owner --role=bsp_app` the dump into it and start the API again. A full restore loads the data before it adds constraints and triggers. |
| Sign-in shows "This request did not come from an allowed page" | The site is opened on another host (e.g. `*.vercel.app`) or `BSP_STAFF_DOMAIN` does not match the Vercel domain exactly. |
| Sign-in works but the next page logs out | A cached old build, or the API host is used directly in the browser. Always use the staff domain. |
| Pages load but `/api/...` returns 404 from Vercel | `BSP_API_ORIGIN` was missing at build time. Set it and redeploy. |
| Uploaded photos or PDFs: "file not found" | `showcase-uploads` was not copied, or the owner is not uid 1000 (`chown -R 1000:1000 /srv/bsp-demo/uploads`). |
| "Too many sign-in attempts" for everyone | See the limits below (shared proxy IP). Wait 15 minutes, or restart the API to clear the counters. |

## 12. Known limits of this demo set-up

- **One API instance only.** Its timers (e-mail outbox, reminders, expiry) run in that process. Do not scale it to several containers.
- **Rate limits see Vercel's IP.** Requests arrive through Vercel, so the per-IP sign-in limit (100 per 15 min) is shared by all testers. The per-account limit (5) still protects each account.
- **Upload size through Vercel is unverified.** The app accepts files up to 10 MB. After deploying, upload a ~9 MB PDF once. If Vercel refuses it, serve the staff app from the VPS instead: the existing `deploy/docker-compose.yml` `web` target and `deploy/Caddyfile` already do that.
- **The API host can be reached directly.** That is harmless: sessions are host-only cookies of the staff domain, and every route still checks the session and permission. Vercel has no fixed outgoing IPs to restrict it to.
- **E-mail is held on the server by default.** Testers see notifications in the app's sent-mail view, not in a real inbox. To show real delivery, set the allowlist to your own test mailboxes only.
- **Hospital integration is off** in this profile. No hospital connection exists or can be activated.
- **Supabase free plan**: no automatic backups, and the project pauses after a week idle.
- **The demo is not access-protected beyond sign-in.** The sign-in page is visible to anyone with the address (marked `noindex`). For a closed demo, add Vercel Password Protection (paid) or share the address privately.

## 13. Checklist after deploying

1. `https://api-demo…/api/v1/health` shows `ok: true`, `profile: production`, `db: postgres`.
2. `https://staff-demo…` shows the amber demo banner, and no "Public website" link.
3. Sign in with each role from the credentials file. Each sees only its own work.
4. Open a job with a Service Sheet, a report, a certificate PDF and a photo. All open.
5. Open one PDF address in a private window. It must answer 401, not the file.
6. Upload a ~9 MB PDF (see limits).
7. Trigger an e-mail (e.g. a quotation send). It appears in the sent-mail view as held, and no real mail leaves.
8. Restart the API (`docker compose … restart api`). You stay signed in and the files are still there.
9. Take the first backup (section 8).
