import type { Context } from 'hono';
import { surfaceAllowsApi, type Surface } from '@bsp/shared/surfaces';
import type { Config } from '../config';
import { ApiError } from './errors';

/*
 * Two web surfaces, one backend (docs/10-PUBLIC-AND-STAFF-APPS.md). Each surface's same-origin proxy
 * (Vite in development, Caddy in production) forwards only its own API paths and keeps the browser's
 * Host header; the backend applies the same allowlist again here, so a misconfigured proxy cannot
 * expose the staff API on the public host.
 *
 * This is NOT authorization. Staff routes still require a valid session and the right permission on
 * every request; the surface only narrows what each host exposes.
 */

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
};

/** Which surface a request came through, by Host (X-Forwarded-Host only behind a trusted proxy). Null: direct call. */
export function requestSurface(c: Context, cfg: Config): Surface | null {
  const raw = (cfg.trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host') ?? '';
  const host = raw.split(',')[0]!.trim().toLowerCase();
  if (!host) return null;
  if (host === hostOf(cfg.publicWebOrigin)) return 'public';
  if (host === hostOf(cfg.staffWebOrigin)) return 'staff';
  return null;
}

/** 404 for an API path the request's surface does not expose (same rule as the proxies). */
export function enforceSurface(c: Context, cfg: Config) {
  const surface = requestSurface(c, cfg);
  if (surface && !surfaceAllowsApi(surface, c.req.path)) throw new ApiError(404, 'not_found', 'Not found');
}

const isPublicApi = (path: string) => path === '/api/v1/public' || path.startsWith('/api/v1/public/');

/**
 * Origin check for state-changing browser calls (in addition to the custom-header CSRF check).
 * Sibling subdomains are same-site, so SameSite cookies alone do not stop a request from the public
 * host: only the staff origin may call staff endpoints; the public forms may be posted from either
 * web origin. Calls without an Origin header (server-to-server, CLI, tests) are not browser
 * cross-site requests unless Sec-Fetch-Site says so.
 */
export function enforceOrigin(c: Context, cfg: Config) {
  const origin = c.req.header('origin');
  const allowed = isPublicApi(c.req.path) ? [cfg.publicWebOrigin, cfg.staffWebOrigin] : [cfg.staffWebOrigin];
  if (origin !== undefined) {
    if (!allowed.includes(origin)) throw new ApiError(403, 'origin_not_allowed', 'This request did not come from an allowed page');
  } else if (c.req.header('sec-fetch-site') === 'cross-site') {
    throw new ApiError(403, 'origin_not_allowed', 'This request did not come from an allowed page');
  }
}
