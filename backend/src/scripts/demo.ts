import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadConfig, SERVER_ROOT } from '../config';
import { migrate, openDb } from '../db/migrate';
import { DEMO_USERS, seedFixtures } from './fixtures';

/**
 * Creates the FICTIONAL demonstration database (provider-demo.db.gz + demo-uploads) used by
 * `npm run dev:demo`. Never touches the normal local database, PostgreSQL or any other system.
 *
 *   npm run demo            create it if missing
 *   npm run demo -- --reset delete and recreate the demo database only
 */
const config = loadConfig(['node', 'demo', '--demo'], { ...process.env, DATABASE_URL: '', BSP_PROFILE: 'demo' });
const file = config.localDbFile!;
if (!file.endsWith('provider-demo.db.gz') && !process.env.BSP_LOCAL_DB) throw new Error('Refusing: demo target is not the demo database file');
const reset = process.argv.includes('--reset');
if (existsSync(file)) {
  if (!reset) {
    console.log(`Demo database already exists: ${file}\nUse "npm run demo -- --reset" to recreate it.`);
    process.exit(0);
  }
  rmSync(file, { force: true });
  rmSync(config.uploadDir, { recursive: true, force: true });
}
mkdirSync(config.uploadDir, { recursive: true });
const password = process.env.BSP_DEMO_PASSWORD || `Demo-${randomBytes(6).toString('base64url')}-1`;
const db = await openDb(config);
try {
  await migrate(db);
  await db.tx((q) => seedFixtures(q, password));
} finally {
  await db.close();
}
// A custom target (e.g. the e2e run's BSP_LOCAL_DB) must not overwrite the real demo's credentials file.
const credFile = process.env.BSP_LOCAL_DB ? `${file}.credentials.txt` : resolve(SERVER_ROOT, 'data', 'demo-credentials.txt');
mkdirSync(dirname(credFile), { recursive: true });
const lines = [
  'FICTIONAL DEMO ACCOUNTS (local demo database only; not for real use)',
  `Password for every demo account: ${password}`,
  '',
  ...Object.entries(DEMO_USERS).map(([k, e]) => `${e.padEnd(30)} ${k}`),
];
writeFileSync(credFile, lines.join('\n') + '\n');
console.log(lines.join('\n'));
console.log(`\nDemo database: ${file}\nCredentials also written to ${credFile} (git-ignored).\nStart it with: npm run dev:demo`);
