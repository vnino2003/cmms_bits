export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db {
  readonly kind: 'pglite' | 'postgres';
  /** Runs fn in one transaction. Throwing rolls everything back. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  withLock?<T>(key: number, fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
