/*
 * The two web surfaces (docs/10-PUBLIC-AND-STAFF-APPS.md). One backend serves both; each surface's
 * same-origin /api proxy (Vite in development, Caddy in production) forwards only its own API paths,
 * and the backend applies the same rule again by Host. A surface is NOT an authorization mechanism:
 * every staff call is still checked for a session and permissions by the backend.
 */
export type Surface = 'public' | 'staff';

/** Path (no query) is suspicious if it could mean something else after normalization. */
const ODD = /(\/\/|\\|\/\.\.?(\/|$)|%2e|%2f|%5c|[\u0000-\u001f\u007f])/i;

/** Whether `path` (URL path without query) may be reached through the given surface's API proxy. */
export function surfaceAllowsApi(surface: Surface, path: string): boolean {
  if (ODD.test(path)) return false;
  if (surface === 'public') return path === '/api/v1/health' || path === '/api/v1/public' || path.startsWith('/api/v1/public/');
  return path === '/api/v1' || path.startsWith('/api/v1/') || path === '/api/integrations/v1' || path.startsWith('/api/integrations/v1/');
}

/** First path segment of every page the staff workspace served when one app hosted both. */
export const FORMER_STAFF_SEGMENTS = [
  'staff', 'login', 'app', 'change-password', 'inquiries', 'training-desk', 'requests', 'quotations', 'jobs', 'visits', 'receipts',
  'documents', 'equipment', 'catalog', 'instruments', 'procedures', 'complaints', 'billing', 'clients', 'users', 'admin', 'settings', 'accreditation', 'audit', 'notifications',
] as const;
