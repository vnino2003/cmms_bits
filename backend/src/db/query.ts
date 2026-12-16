import { notFound } from '../http/errors';
import type { Queryable } from './types';

export async function one<T>(q: Queryable, sql: string, params?: unknown[], what?: string): Promise<T> {
  const rows = await q.query<T>(sql, params);
  if (!rows[0]) throw notFound(what);
  return rows[0];
}

export async function maybeOne<T>(q: Queryable, sql: string, params?: unknown[]): Promise<T | null> {
  const rows = await q.query<T>(sql, params);
  return rows[0] ?? null;
}

export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
