import type { Context } from 'hono';
import type { ClientAuthorityKind, Permission } from '@bsp/shared';
import type { Config } from '../config';
import type { Db, Queryable } from '../db/types';

export interface Authority {
  id: string;
  kind: ClientAuthorityKind;
  site_id: string | null;
}

export interface CurrentUser {
  id: string;
  email: string;
  full_name: string;
  kind: 'provider' | 'client';
  roles: string[];
  permissions: Permission[];
  /** Client users: their organization. Provider users: null. */
  client_org_id: string | null;
  client_org_name: string | null;
  /** Provider users: null = every client, else the clients they may see. Client users: [own org]. */
  client_scope: string[] | null;
  /** Client users: authorities in force today. */
  authorities: Authority[];
  must_change_password: boolean;
  session_id: string;
}

export interface Services {
  config: Config;
  db: Db;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  /** Current instant; replaced in tests. */
  now: () => Date;
}

export type AppEnv = {
  Variables: {
    services: Services;
    requestId: string;
    user: CurrentUser;
  };
};

export type Ctx = Context<AppEnv>;

export const svc = (c: Ctx) => c.get('services');
export const me = (c: Ctx) => c.get('user');
export const tx = <T>(c: Ctx, fn: (q: Queryable) => Promise<T>) => svc(c).db.tx(fn);

export function clientIp(c: Ctx): string {
  if (svc(c).config.trustProxy) {
    const fwd = c.req.header('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean);
    if (fwd?.length) return fwd[fwd.length - 1]!.slice(0, 64);
  }
  const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return socket ?? 'local';
}
