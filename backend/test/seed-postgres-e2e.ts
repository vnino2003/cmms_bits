import { createPostgresDb } from '../src/db/postgres';
import { migrate } from '../src/db/migrate';
import { seedFixtures } from '../src/scripts/fixtures';

/**
 * Test-only: loads the FICTIONAL fixtures into an EMPTY PostgreSQL database for the e2e run
 * (scenario 41). Refuses a database that already has users, so it can never seed real data.
 *   BSP_E2E_DATABASE_URL=postgres://... BSP_DEMO_PASSWORD=... npx tsx backend/test/seed-postgres-e2e.ts
 */
const url = process.env.BSP_E2E_DATABASE_URL?.trim();
const password = process.env.BSP_DEMO_PASSWORD?.trim();
if (!url || !password) throw new Error('Set BSP_E2E_DATABASE_URL and BSP_DEMO_PASSWORD');
const db = createPostgresDb(url);
try {
  await migrate(db);
  const [row] = await db.tx((q) => q.query<{ n: number }>('select count(*)::int as n from users'));
  if (row!.n > 0) throw new Error('Refusing: the target database already has users. Use an empty, throw-away database.');
  await db.tx((q) => seedFixtures(q, password));
  console.log('Fictional e2e fixtures loaded into PostgreSQL');
} finally {
  await db.close();
}
