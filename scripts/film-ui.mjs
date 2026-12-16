// FILM demo environment (fictional data only; used to capture the product film in film/).
//   API     http://127.0.0.1:8795   database backend/data/film-demo.db.gz, uploads backend/data/film-uploads
//   staff   http://staff.localhost:5192
//   public  http://public.localhost:5193
// Create the database first: npm run demo:film -w backend  (accounts in backend/data/film-credentials.txt).
// Leaves the normal demo, the showcase and their databases alone.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(`${root}backend/data/film-demo.db.gz`)) {
  console.error('Film database missing. Create it first: npm run demo:film -w backend');
  process.exit(1);
}
const ORIGINS = { BSP_STAFF_WEB_ORIGIN: 'http://staff.localhost:5192', BSP_PUBLIC_WEB_ORIGIN: 'http://public.localhost:5193' };
const env = (extra) => ({ ...process.env, ...ORIGINS, ...extra });
const procs = [
  spawn('npx tsx src/main.ts', { cwd: `${root}backend`, shell: true, stdio: 'inherit', env: env({ BSP_PROFILE: 'development', BSP_PORT: '8795', BSP_LOCAL_DB: 'data/film-demo.db.gz', BSP_UPLOAD_DIR: 'data/film-uploads' }) }),
  spawn('npx vite --bypass-lock', { cwd: `${root}apps/staff-web`, shell: true, stdio: 'inherit', env: env({ BSP_STAFF_WEB_PORT: '5192', BSP_API_PROXY: 'http://127.0.0.1:8795' }) }),
  spawn('npx vite --bypass-lock', { cwd: `${root}apps/public-web`, shell: true, stdio: 'inherit', env: env({ BSP_PUBLIC_WEB_PORT: '5193', BSP_API_PROXY: 'http://127.0.0.1:8795' }) }),
];
const stop = () => procs.forEach((p) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) : p.kill()));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
