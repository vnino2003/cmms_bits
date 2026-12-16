import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SERVER_ROOT } from '../config';

/**
 * Starts the BUILT server (dist/main.js) on a free port with a throw-away local database and
 * checks health, the CSRF guard, authentication and the packaged web app (if built).
 * Run `npm run build` first.
 */
const entry = resolve(SERVER_ROOT, 'dist', 'main.js');
if (!existsSync(entry)) {
  console.error('dist/main.js not found: run "npm run build" first.');
  process.exit(1);
}
const port = await new Promise<number>((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as { port: number }).port;
    s.close(() => ok(p));
  });
});
const dir = mkdtempSync(join(tmpdir(), 'bsp-smoke-'));
const child = spawn(process.execPath, [entry], {
  env: { ...process.env, DATABASE_URL: '', BSP_PROFILE: 'development', BSP_PORT: String(port), BSP_LOCAL_DB: join(dir, 'smoke.db.gz'), BSP_UPLOAD_DIR: join(dir, 'uploads') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));
const base = `http://127.0.0.1:${port}`;
const checks: [string, boolean][] = [];
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 500));
    up = await fetch(`${base}/api/v1/health`).then((r) => r.ok, () => false);
  }
  checks.push(['health endpoint answers', up]);
  const health = up ? await (await fetch(`${base}/api/v1/health`)).json() : {};
  checks.push(['identifies as the service-provider app', health.app === 'biomed-service-provider']);
  checks.push(['CSRF header required', (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 403]);
  checks.push(['authentication required', (await fetch(`${base}/api/v1/jobs`)).status === 401]);
  const home = await fetch(`${base}/`);
  const headers = home.headers;
  checks.push(['security headers present', headers.get('x-content-type-options') === 'nosniff']);
  checks.push(['no web app served by the API process', home.status === 404]);
  const foreign = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1', origin: 'https://evil.example' }, body: '{}' });
  checks.push(['foreign Origin refused', foreign.status === 403 && (await foreign.json()).error?.code === 'origin_not_allowed']);
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
if (checks.some(([, ok]) => !ok)) {
  console.error(output);
  process.exit(1);
}
console.log('Smoke test passed.');
