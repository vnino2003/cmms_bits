/*
 * Sign-in. There is ONE login: provider staff. Hospital people are contacts without a login. Nothing
 * here grants access: the server validates the account kind and permissions on every request.
 */
export const WORKSPACE_HOME = '/app';
export const STAFF_LOGIN = '/staff/login';

/** Public pages a return URL must never point to (it would loop or leave the workspace). */
const PUBLIC_PREFIXES = ['/login', '/staff/login', '/inquiry', '/submitted', '/contact', '/training'];

/**
 * Validates a post-login return URL: only a same-origin app path. Rejects absolute and
 * protocol-relative URLs, backslash tricks, control characters, the API, and public pages.
 * Anything doubtful falls back to the workspace home.
 */
export function safeNext(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2000) return WORKSPACE_HOME;
  if (!raw.startsWith('/') || raw.startsWith('//') || /%(2f|5c)/i.test(raw) || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return WORKSPACE_HOME;
  let url: URL;
  try {
    url = new URL(raw, 'http://app.invalid');
  } catch {
    return WORKSPACE_HOME;
  }
  if (url.origin !== 'http://app.invalid') return WORKSPACE_HOME;
  const path = url.pathname;
  if (path === '/' || path.startsWith('/api/') || PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) return WORKSPACE_HOME;
  return path + url.search + url.hash;
}
