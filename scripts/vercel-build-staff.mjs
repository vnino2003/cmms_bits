// Vercel build for the STAFF application only (docs/CLIENT-DEMO-DEPLOYMENT.md).
//
// Vercel project settings: Root Directory = repository root, Framework Preset = Other,
// Install Command = npm ci, Build Command = node scripts/vercel-build-staff.mjs (output directory unused).
// Environment variable (Vercel project, all environments): BSP_API_ORIGIN = https://<api host on the VPS>
//
// It builds apps/staff-web and writes a Build Output API v3 bundle (.vercel/output):
//   /api/v1/* and /api/integrations/v1/*  -> proxied to BSP_API_ORIGIN (same path and query)
//   /assets/*                             -> hashed files, cached for a year
//   everything else                       -> index.html (SPA routing), never cached
// The browser only ever talks to the staff host, so the session cookie stays first-party and host-only
// (SameSite=Lax), and the backend's CSRF/Origin rules keep working unchanged. No secret reaches the
// bundle: BSP_API_ORIGIN is used only in the routing table, never in the JavaScript.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const raw = (process.env.BSP_API_ORIGIN ?? '').trim();
let api;
try {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new Error();
  api = u.origin;
} catch {
  console.error('BSP_API_ORIGIN must be the https origin of the backend, e.g. https://api-demo.example.com (no path).');
  process.exit(1);
}

const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
run('npm run build:staff');
run('node scripts/check-bundles.mjs --only=staff-web');

const dist = join(root, 'apps', 'staff-web', 'dist');
const out = join(root, '.vercel', 'output');
if (!existsSync(join(dist, 'index.html'))) throw new Error('apps/staff-web/dist/index.html missing after the build');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'static'), { recursive: true });
cpSync(dist, join(out, 'static'), { recursive: true });

// Same security headers as deploy/Caddyfile's staff host.
const security = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
  'x-robots-tag': 'noindex, nofollow',
};
const csp =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const config = {
  version: 3,
  routes: [
    // API: proxied to the VPS backend, never cached by Vercel.
    { src: '^/api/(v1|integrations/v1)(/.*)?$', dest: `${api}/api/$1$2`, headers: { 'cache-control': 'no-store' } },
    // Any other /api path: JSON 404, never the web page.
    { src: '^/api(/.*)?$', status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, dest: '/__api-not-found.json' },
    { src: '^/assets/(.*)$', headers: { ...security, 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    // Pages (index.html, also when served for / by the filesystem step): CSP and never cached.
    { src: '^/(?!assets/).*
    { handle: 'filesystem' },
    { src: '^/.*
  ],
};
writeFileSync(join(out, 'static', '__api-not-found.json'), JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
writeFileSync(join(out, 'config.json'), JSON.stringify(config, null, 2));
console.log(`Vercel output ready: .vercel/output (API proxied to ${api}).`);
, headers: { ...security, 'content-security-policy': csp, 'cache-control': 'no-store' }, continue: true },
    { handle: 'filesystem' },
    { src: '^/.*$', dest: '/index.html', headers: { 'cache-control': 'no-store', 'content-security-policy': csp } },
  ],
};
writeFileSync(join(out, 'static', '__api-not-found.json'), JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
writeFileSync(join(out, 'config.json'), JSON.stringify(config, null, 2));
console.log(`Vercel output ready: .vercel/output (API proxied to ${api}).`);
, dest: '/index.html' },
  ],
};
writeFileSync(join(out, 'static', '__api-not-found.json'), JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
writeFileSync(join(out, 'config.json'), JSON.stringify(config, null, 2));
console.log(`Vercel output ready: .vercel/output (API proxied to ${api}).`);
, headers: { ...security, 'content-security-policy': csp, 'cache-control': 'no-store' }, continue: true },
    { handle: 'filesystem' },
    { src: '^/.*$', dest: '/index.html', headers: { 'cache-control': 'no-store', 'content-security-policy': csp } },
  ],
};
writeFileSync(join(out, 'static', '__api-not-found.json'), JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
writeFileSync(join(out, 'config.json'), JSON.stringify(config, null, 2));
console.log(`Vercel output ready: .vercel/output (API proxied to ${api}).`);
