import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

// End-to-end check of the BUILT apps (run `npm run build` first) against a throw-away database:
// the embedded demo database by default, or an EMPTY throw-away PostgreSQL database when
// BSP_E2E_DATABASE_URL is set (scenario 41).
//
// Three processes, like production (docs/10): one backend and the two built web apps, each served by
// `vite preview` on its own host name with its own same-origin /api proxy (the same per-surface
// allowlist as deploy/Caddyfile):
//   API     http://127.0.0.1:8790          (private)
//   public  http://public.localhost:5184   (e2e PUBLIC_URL)
//   staff   http://staff.localhost:5185    (baseURL)
const API_PORT = 8790;
import { PUBLIC_URL, STAFF_URL } from './e2e/urls';
const pgUrl = process.env.BSP_E2E_DATABASE_URL?.trim() ?? '';
const PASSWORD = 'E2e-Fictional-Pass-1';
const origins = { BSP_PUBLIC_WEB_ORIGIN: PUBLIC_URL, BSP_STAFF_WEB_ORIGIN: STAFF_URL };
const api = `http://127.0.0.1:${API_PORT}`;
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'playwright-output',
  timeout: 90_000,
  workers: 1,
  use: { baseURL: STAFF_URL, trace: 'retain-on-failure' },
  webServer: [
    {
      command: pgUrl ? 'npx tsx backend/test/seed-postgres-e2e.ts && node backend/dist/main.js' : 'npm run demo -w backend -- --reset && node backend/dist/main.js',
      url: `${api}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...origins,
        BSP_PROFILE: 'demo',
        BSP_PORT: String(API_PORT),
        BSP_LOCAL_DB: resolve('test-results/e2e.db.gz'),
        BSP_UPLOAD_DIR: resolve(pgUrl ? 'test-results/e2e-pg-uploads' : 'test-results/e2e-uploads'),
        BSP_DEMO_PASSWORD: PASSWORD,
        BSP_E2E_DATABASE_URL: pgUrl,
        DATABASE_URL: pgUrl,
      },
    },
    {
      command: 'npm run preview -w apps/public-web',
      url: 'http://localhost:5184/',
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ...origins, BSP_PUBLIC_WEB_PORT: '5184', BSP_API_PROXY: api },
    },
    {
      command: 'npm run preview -w apps/staff-web',
      url: 'http://localhost:5185/',
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ...origins, BSP_STAFF_WEB_PORT: '5185', BSP_API_PROXY: api },
    },
  ],
});
