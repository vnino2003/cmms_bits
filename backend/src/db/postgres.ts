import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { Db, Queryable } from './types';

pg.types.setTypeParser(1082, (v) => v); // DATE as 'YYYY-MM-DD'
pg.types.setTypeParser(1700, (v) => Number(v)); // NUMERIC
pg.types.setTypeParser(20, (v) => Number(v)); // BIGINT (centavos stay far below 2^53)

/**
 * ssl: 'verify' checks the server certificate (with sslCa, a PEM file such as Supabase's root CA);
 * 'require' encrypts without checking the certificate. Leave sslmode out of the URL: pg would let it
 * override these settings.
 */
export function createPostgresDb(
  connectionString: string,
  opts: { ssl?: 'off' | 'require' | 'verify'; sslCa?: string | null; schema?: string | null; log?: (m: string, e?: Record<string, unknown>) => void } = {},
): Db {
  const ssl =
    opts.ssl === 'verify' ? { rejectUnauthorized: true, ...(opts.sslCa ? { ca: readFileSync(opts.sslCa, 'utf8') } : {}) } : opts.ssl === 'require' ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({ connectionString, max: 10, ssl, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  pool.on('error', (err) => opts.log?.('database connection error', { error: err.message }));
  // Every table lives in one schema (Supabase: "bsp", not exposed by its Data API). Set per connection,
  // so it does not depend on role settings reaching the pooler. Validated as a plain identifier in config.
  if (opts.schema) pool.on('connect', (client) => void client.query(`set search_path to "${opts.schema}"`).catch((err: Error) => opts.log?.('search_path failed', { error: err.message })));
  return {
    kind: 'postgres',
    async tx(fn) {
      const client = await pool.connect();
      const q: Queryable = { query: async <R>(sql: string, params?: unknown[]) => (await client.query(sql, params as unknown[])).rows as R[] };
      try {
        await client.query('begin');
        await client.query(`set local timezone = 'UTC'`);
        const result = await fn(q);
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => void (await pool.query(sql)),
    async withLock(key, fn) {
      const client = await pool.connect();
      try {
        await client.query('select pg_advisory_lock($1)', [key]);
        return await fn();
      } finally {
        await client.query('select pg_advisory_unlock($1)', [key]).catch(() => undefined);
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
