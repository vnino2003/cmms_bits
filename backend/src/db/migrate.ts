import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SERVER_ROOT, type Config } from '../config';
import { createPgliteDb } from './pglite';
import { createPostgresDb } from './postgres';
import type { Db } from './types';

const MIGRATIONS_DIR = resolve(SERVER_ROOT, 'migrations');
const MIGRATION_LOCK = 0x42535031; // "BSP1"

export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  return db.withLock ? db.withLock(MIGRATION_LOCK, () => apply(db, log)) : apply(db, log);
}

async function apply(db: Db, log: (m: string) => void): Promise<string[]> {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const applied = new Set((await db.tx((q) => q.query<{ name: string }>('select name from schema_migrations'))).map((r) => r.name));
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    await db.exec(`begin;\n${sql}\ninsert into schema_migrations (name) values ('${file.replace(/'/g, "''")}');\ncommit;`);
    log(`applied ${file}`);
    ran.push(file);
  }
  return ran;
}

export async function openDb(cfg: Pick<Config, 'databaseUrl' | 'localDbFile' | 'databaseSsl'> & { databaseSslCa?: string | null; databaseSchema?: string | null }, log?: (m: string, e?: Record<string, unknown>) => void): Promise<Db> {
  return cfg.databaseUrl ? createPostgresDb(cfg.databaseUrl, { ssl: cfg.databaseSsl, sslCa: cfg.databaseSslCa ?? null, schema: cfg.databaseSchema ?? null, log }) : createPgliteDb(cfg.localDbFile);
}
