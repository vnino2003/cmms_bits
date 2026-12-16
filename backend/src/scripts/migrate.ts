import { loadConfig } from '../config';
import { migrate, openDb } from '../db/migrate';

/** Applies pending migrations to the configured database (DATABASE_URL, else the local file). */
const config = loadConfig();
const db = await openDb(config);
try {
  const ran = await migrate(db, (m) => console.log(m));
  console.log(ran.length ? `Applied ${ran.length} migration(s).` : 'Database is up to date.');
  console.log(`Target: ${config.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : config.localDbFile}`);
} finally {
  await db.close();
}
