// integration-v1 SANDBOX with the provider UI (fictional data only; never production).
//   API  http://127.0.0.1:8790  database backend/data/integration-sandbox.db.gz (create it with the
//        command in docs/04 §4 step 1; its fictional passwords are in the .credentials.txt beside it)
//   UI   http://staff.localhost:5176  (staff app) → Administration → Hospital connections
// Leaves the normal demo (public 5174 / staff 5175 / API 8788), the hospital CMMS and its containers alone.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(`${root}backend/data/integration-sandbox.db.gz`)) {
  console.error('Sandbox database missing. Create it first (docs/04-INTEGRATION-SANDBOX-MILESTONE1.md §4 step 1).');
  process.exit(1);
}
const ORIGINS = { BSP_STAFF_WEB_ORIGIN: 'http://staff.localhost:5176', BSP_PUBLIC_WEB_ORIGIN: 'http://public.localhost:5177' };
const env = (extra) => ({ ...process.env, ...ORIGINS, ...extra });
const procs = [
  spawn('npx tsx src/main.ts', {
    cwd: `${root}backend`,
    shell: true,
    stdio: 'inherit',
    env: env({ BSP_PROFILE: 'development', BSP_PORT: '8790', BSP_LOCAL_DB: 'data/integration-sandbox.db.gz', BSP_UPLOAD_DIR: 'data/integration-sandbox-uploads', BSP_INTEGRATION_SYSTEM_ID: 'provider-sandbox-01' }),
  }),
  // Staff app only (the integration admin screens). --bypass-lock: the normal staff app may run from the same folder on 5175.
  spawn('npx vite --bypass-lock', { cwd: `${root}apps/staff-web`, shell: true, stdio: 'inherit', env: env({ BSP_STAFF_WEB_PORT: '5176', BSP_API_PROXY: 'http://127.0.0.1:8790' }) }),
];
// Stop the whole process tree (on Windows the shell wrapper alone would leave node running).
const stop = () => procs.forEach((p) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) : p.kill()));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
