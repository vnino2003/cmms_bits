import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** backend/ folder (works from src/ with tsx and from dist/ after build). */
export const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export type Profile = 'development' | 'demo' | 'production' | 'test';

export interface Config {
  profile: Profile;
  port: number;
  host: string;
  databaseUrl: string | null;
  databaseSsl: 'off' | 'require' | 'verify';
  /** PEM file with the CA that signs the database server certificate (DATABASE_SSL=verify), e.g. Supabase's root CA. */
  databaseSslCa: string | null;
  /** PostgreSQL schema for every table (search_path on each connection); Supabase: "bsp", outside the Data API. */
  databaseSchema: string | null;
  /**
   * 'demo' marks a hosted client-demo/staging deployment (docs/CLIENT-DEMO-DEPLOYMENT.md): production
   * hardening (HTTPS, secure cookies, PostgreSQL) but real e-mail stays off unless BSP_EMAIL_ALLOW_REAL=1,
   * and then only to BSP_EMAIL_ALLOWLIST. Demo seeding refuses any database without this marker.
   */
  deployment: 'standard' | 'demo';
  /** Lower-case addresses and @domains real e-mail may go to; empty = no restriction (not allowed in a demo deployment). */
  emailAllowlist: string[];
  localDbFile: string | null;
  uploadDir: string;
  cookieName: string;
  secureCookies: boolean;
  /**
   * Origins of the two web apps (docs/10-PUBLIC-AND-STAFF-APPS.md). Links in e-mails and redirects are
   * built from these, never from the request. The backend also tells the surfaces apart by Host.
   */
  publicWebOrigin: string;
  staffWebOrigin: string;
  /** Gmail OAuth callback: a fixed URL on the staff origin, registered in the Google Cloud project. */
  emailOAuthRedirectUri: string;
  /** Base URL connected hospital systems use for integration-v1 (shown to administrators). */
  integrationBaseUrl: string;
  /** Whether the public website shows a "Staff access" link (to the staff origin). Off by default. */
  publicStaffLink: boolean;
  /** Set when the retired single-origin variable BSP_PUBLIC_ORIGIN is still configured. */
  legacyPublicOrigin: string | null;
  trustProxy: boolean;
  /** integration-v1: this provider's system id toward connected hospitals. */
  integrationSystemId: string;
  /** integration-v1 API (/api/integrations/v1). Sandbox milestone: never enabled in production. */
  integrationEnabled: boolean;
  /** Key for secrets stored in the database (AES-256-GCM). Production: BSP_SECRET_KEY only. */
  secretKey: string | null;
  /** Folder for the development key file when BSP_SECRET_KEY is not set (development/demo only). */
  dataDir: string;
  /**
   * Real e-mail sending (Gmail API). Off outside production unless BSP_EMAIL_ALLOW_REAL=1 is set
   * deliberately: development and tests use the local test sink and never send real mail.
   */
  emailAllowReal: boolean;
}

/** Names used by the separate hospital CMMS: never reuse them (localhost cookies are not isolated by port). */
const RESERVED_COOKIES = ['cmms_session'];

export function loadConfig(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): Config {
  const demo = argv.includes('--demo') || env.BSP_PROFILE === 'demo';
  const profile: Profile = (env.BSP_PROFILE as Profile) || (demo ? 'demo' : env.NODE_ENV === 'production' ? 'production' : 'development');
  const dataDir = resolve(SERVER_ROOT, 'data');
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  return {
    profile,
    port: Number(env.BSP_PORT || 8788),
    host: env.BSP_HOST || (profile === 'production' ? '0.0.0.0' : '127.0.0.1'),
    databaseUrl,
    databaseSsl: (env.DATABASE_SSL as Config['databaseSsl']) || 'off',
    databaseSslCa: env.DATABASE_SSL_CA?.trim() || null,
    databaseSchema: env.DATABASE_SCHEMA?.trim() || null,
    deployment: env.BSP_DEPLOYMENT === 'demo' ? 'demo' : 'standard',
    emailAllowlist: (env.BSP_EMAIL_ALLOWLIST ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    localDbFile: databaseUrl ? null : resolve(env.BSP_LOCAL_DB || resolve(dataDir, demo ? 'provider-demo.db.gz' : 'provider.db.gz')),
    uploadDir: resolve(env.BSP_UPLOAD_DIR || resolve(dataDir, demo ? 'demo-uploads' : 'uploads')),
    cookieName: env.BSP_COOKIE_NAME || 'bsp_session',
    secureCookies: profile === 'production',
    publicWebOrigin: origin(env.BSP_PUBLIC_WEB_ORIGIN) ?? 'http://public.localhost:5174',
    staffWebOrigin: origin(env.BSP_STAFF_WEB_ORIGIN) ?? 'http://staff.localhost:5175',
    emailOAuthRedirectUri: env.BSP_EMAIL_OAUTH_REDIRECT_URI?.trim() || `${origin(env.BSP_STAFF_WEB_ORIGIN) ?? 'http://staff.localhost:5175'}/api/v1/email/oauth/callback`,
    integrationBaseUrl: (env.BSP_INTEGRATION_BASE_URL?.trim() || `${origin(env.BSP_STAFF_WEB_ORIGIN) ?? 'http://staff.localhost:5175'}/api/integrations/v1`).replace(/\/+$/, ''),
    publicStaffLink: env.BSP_PUBLIC_STAFF_LINK === '1',
    legacyPublicOrigin: env.BSP_PUBLIC_ORIGIN?.trim() || null,
    trustProxy: env.TRUST_PROXY === 'true',
    integrationSystemId: env.BSP_INTEGRATION_SYSTEM_ID || 'provider-sandbox-01',
    integrationEnabled: profile !== 'production' && env.BSP_INTEGRATION !== 'off',
    secretKey: env.BSP_SECRET_KEY?.trim() || (profile === 'test' ? 'test-only-secret-key-not-for-real-use' : null),
    dataDir,
    emailAllowReal: (profile === 'production' && env.BSP_DEPLOYMENT !== 'demo') || env.BSP_EMAIL_ALLOW_REAL === '1',
  };
}

/** Normalizes a configured origin (scheme://host[:port], nothing else); undefined when unset, raw text when invalid. */
function origin(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password ? u.origin : v;
  } catch {
    return v;
  }
}
const isOrigin = (v: string) => {
  try {
    return new URL(v).origin === v;
  } catch {
    return false;
  }
};

/** Configurations that are genuinely unsafe stop the server; returns the blocking problems. */
export function startupBlockers(c: Config): string[] {
  const out: string[] = [];
  if (RESERVED_COOKIES.includes(c.cookieName)) out.push(`BSP_COOKIE_NAME "${c.cookieName}" belongs to the hospital CMMS; use a distinct name.`);
  if (c.legacyPublicOrigin) out.push('BSP_PUBLIC_ORIGIN is retired: set BSP_PUBLIC_WEB_ORIGIN (public website) and BSP_STAFF_WEB_ORIGIN (staff application) instead, and remove BSP_PUBLIC_ORIGIN (docs/10).');
  for (const [name, v] of [['BSP_PUBLIC_WEB_ORIGIN', c.publicWebOrigin], ['BSP_STAFF_WEB_ORIGIN', c.staffWebOrigin]] as const)
    if (!isOrigin(v)) out.push(`${name} must be an origin only (scheme://host[:port], no path), got "${v}"`);
  if (isOrigin(c.publicWebOrigin) && isOrigin(c.staffWebOrigin) && new URL(c.publicWebOrigin).host === new URL(c.staffWebOrigin).host)
    out.push('BSP_PUBLIC_WEB_ORIGIN and BSP_STAFF_WEB_ORIGIN must use different host names (the staff session cookie is host-only; ports do not separate cookies).');
  if (!c.emailOAuthRedirectUri.startsWith(c.staffWebOrigin + '/')) out.push('BSP_EMAIL_OAUTH_REDIRECT_URI must be on the staff origin (BSP_STAFF_WEB_ORIGIN): the callback needs the staff session.');
  if (!['off', 'require', 'verify'].includes(c.databaseSsl)) out.push(`DATABASE_SSL must be off, require or verify, got "${c.databaseSsl}"`);
  if (c.databaseSchema && !/^[a-z_][a-z0-9_]*$/.test(c.databaseSchema)) out.push('DATABASE_SCHEMA must be a plain lower-case identifier (e.g. bsp)');
  if (c.databaseSslCa && c.databaseSsl !== 'verify') out.push('DATABASE_SSL_CA is only used with DATABASE_SSL=verify');
  if (c.deployment === 'demo' && c.emailAllowReal && !c.emailAllowlist.length)
    out.push('A demo deployment may send real e-mail only to an explicit BSP_EMAIL_ALLOWLIST (addresses or @domains); set it or remove BSP_EMAIL_ALLOW_REAL.');
  if (c.profile === 'production') {
    if (!c.databaseUrl) out.push('Production needs DATABASE_URL (PostgreSQL); the embedded local database is for development/demo only.');
    for (const [name, v] of [['BSP_PUBLIC_WEB_ORIGIN', c.publicWebOrigin], ['BSP_STAFF_WEB_ORIGIN', c.staffWebOrigin], ['BSP_EMAIL_OAUTH_REDIRECT_URI', c.emailOAuthRedirectUri], ['BSP_INTEGRATION_BASE_URL', c.integrationBaseUrl]] as const)
      if (!v.startsWith('https://')) out.push(`Production needs ${name} starting with https://`);
  }
  return out;
}
