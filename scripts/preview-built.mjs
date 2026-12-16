// Serves the BUILT apps against a throw-away COPY of the fictional e2e database
// (test-results/e2e.db.gz, written by `npm run test:e2e`). For visual checks beside a running demo:
// it never opens backend/data/ and uses its own upload folder.
//   public website  http://public.localhost:5186
//   staff app       http://staff.localhost:5187
//   API             http://127.0.0.1:8791 (private; both apps proxy /api to it)
import { copyFileSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const src = resolve('test-results/e2e.db.gz');
if (!existsSync(src) || !existsSync(resolve('apps/public-web/dist/index.html')) || !existsSync(resolve('apps/staff-web/dist/index.html'))) {
  console.error('Run `npm run build` and `npm run test:e2e` first (builds both apps, creates test-results/e2e.db.gz).');
  process.exit(1);
}
const db = resolve('test-results/preview.db.gz');
copyFileSync(src, db);
const uploads = resolve('test-results/preview-uploads');
mkdirSync(uploads, { recursive: true });
if (existsSync(resolve('test-results/e2e-uploads'))) cpSync(resolve('test-results/e2e-uploads'), uploads, { recursive: true });
const origins = { BSP_PUBLIC_WEB_ORIGIN: 'http://public.localhost:5186', BSP_STAFF_WEB_ORIGIN: 'http://staff.localhost:5187' };
const env = (extra) => ({ ...process.env, ...origins, ...extra });
const procs = [
  spawn(process.execPath, ['backend/dist/main.js'], { stdio: 'inherit', env: env({ BSP_PROFILE: 'demo', BSP_PORT: '8791', BSP_LOCAL_DB: db, BSP_UPLOAD_DIR: uploads }) }),
  spawn('npm run preview -w apps/public-web', { shell: true, stdio: 'inherit', env: env({ BSP_PUBLIC_WEB_PORT: '5186', BSP_API_PROXY: 'http://127.0.0.1:8791' }) }),
  spawn('npm run preview -w apps/staff-web', { shell: true, stdio: 'inherit', env: env({ BSP_STAFF_WEB_PORT: '5187', BSP_API_PROXY: 'http://127.0.0.1:8791' }) }),
];
const stop = () => procs.forEach((p) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) : p.kill()));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
