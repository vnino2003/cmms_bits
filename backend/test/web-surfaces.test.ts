import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig, startupBlockers } from '../src/config';
import { DEMO_USERS } from '../src/scripts/fixtures';
import { PASSWORD, makeWorld, type World } from './helpers';

/*
 * Public website and staff application as two surfaces of one backend (docs/10). The surface is NOT
 * authorization: these tests check that each host exposes only its own API, that browser mutations
 * need an allowed Origin, that links and the OAuth callback use the configured origins, and that the
 * staff session cookie stays host-only. Fictional data only; no real e-mail or Google call.
 */
const PUBLIC = 'public.localhost:5174';
const STAFF = 'staff.localhost:5175';
const PUBLIC_ORIGIN = `http://${PUBLIC}`;
const STAFF_ORIGIN = `http://${STAFF}`;

async function login(w: World, host: string, origin?: string) {
  return w.app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { host, 'content-type': 'application/json', 'x-bsp-request': '1', ...(origin ? { origin } : {}) },
    body: JSON.stringify({ email: DEMO_USERS.admin, password: PASSWORD }),
  });
}
const anti = (w: World) => ({ idempotency_key: randomUUID(), website: '', form_started_at: w.clock.now.getTime() - 90_000 });
const inquiry = (w: World) => ({
  organization_name: 'Surface Clinic (fictional)',
  contact_name: 'Sam Surface',
  contact_email: 'sam@surface-clinic.test',
  message: 'Please quote a calibration.',
  lines: [{ service_type: 'calibration', equipment_description: 'Infusion pump', qty: 1 }],
  ...anti(w),
});

describe('configuration: two origins, no ambiguous single origin', () => {
  it('defaults to separate local host names (cookies are per host, not per port)', () => {
    const c = loadConfig(['node', 'x'], { BSP_PROFILE: 'test' });
    expect(c.publicWebOrigin).toBe('http://public.localhost:5174');
    expect(c.staffWebOrigin).toBe('http://staff.localhost:5175');
    expect(c.emailOAuthRedirectUri).toBe('http://staff.localhost:5175/api/v1/email/oauth/callback');
    expect(c.integrationBaseUrl).toBe('http://staff.localhost:5175/api/integrations/v1');
    expect(c.publicStaffLink).toBe(false);
    expect(startupBlockers(c)).toEqual([]);
  });

  it('blocks the retired BSP_PUBLIC_ORIGIN, same-host origins, paths, a callback off the staff origin, and http in production', () => {
    const block = (env: Record<string, string>) => startupBlockers(loadConfig(['node', 'x'], { BSP_PROFILE: 'test', ...env })).join('\n');
    expect(block({ BSP_PUBLIC_ORIGIN: 'https://service.example.ph' })).toContain('BSP_PUBLIC_ORIGIN is retired');
    expect(block({ BSP_PUBLIC_WEB_ORIGIN: 'http://localhost:5174', BSP_STAFF_WEB_ORIGIN: 'http://localhost:5174' })).toContain('different host names');
    expect(block({ BSP_STAFF_WEB_ORIGIN: 'https://staff.example.ph/app' })).toContain('origin only');
    expect(block({ BSP_EMAIL_OAUTH_REDIRECT_URI: 'https://evil.example/cb' })).toContain('must be on the staff origin');
    const prod = startupBlockers(loadConfig(['node', 'x'], { BSP_PROFILE: 'production', DATABASE_URL: 'postgres://x@db/x', BSP_PUBLIC_WEB_ORIGIN: 'http://www.example.ph', BSP_STAFF_WEB_ORIGIN: 'https://staff.example.ph' })).join('\n');
    expect(prod).toContain('BSP_PUBLIC_WEB_ORIGIN starting with https://');
    const ok = startupBlockers(loadConfig(['node', 'x'], { BSP_PROFILE: 'production', DATABASE_URL: 'postgres://x@db/x', BSP_PUBLIC_WEB_ORIGIN: 'https://www.example.ph', BSP_STAFF_WEB_ORIGIN: 'https://staff.example.ph/' }));
    expect(ok).toEqual([]);
  });
});

describe('surfaces: each host exposes only its own API', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
  });

  it('public host: health and /public only; the staff API answers 404 there even with a valid session', async () => {
    expect((await w.app.request('/api/v1/health', { headers: { host: PUBLIC } })).status).toBe(200);
    const info = await w.app.request('/api/v1/public/info', { headers: { host: PUBLIC } });
    expect(info.status).toBe(200);
    const body = (await info.json()) as any;
    expect(body).toMatchObject({ public_web_origin: PUBLIC_ORIGIN, staff_web_origin: STAFF_ORIGIN, show_staff_link: false });
    // No sign-in on the public host: no session cookie can be created there.
    const l = await login(w, PUBLIC, PUBLIC_ORIGIN);
    expect(l.status).toBe(404);
    expect(l.headers.get('set-cookie')).toBeNull();
    // A valid staff session presented to the public host still gets nothing.
    const staffLogin = await login(w, STAFF, STAFF_ORIGIN);
    expect(staffLogin.status).toBe(200);
    const cookie = staffLogin.headers.get('set-cookie')!.split(';')[0]!;
    for (const p of ['/api/v1/me', '/api/v1/jobs', '/api/v1/inquiries', '/api/v1/email/config', '/api/v1/files/00000000-0000-0000-0000-000000000000', '/api/integrations/v1/ping', '/api/v1/public/../jobs', '/api/v1/public/%2e%2e/jobs']) {
      const r = await w.app.request(p, { headers: { host: PUBLIC, cookie } });
      expect(r.status, p).toBe(404);
      expect(r.headers.get('content-type'), p).toContain('application/json');
    }
    // The same session works on the staff host (the surface does not replace authorization).
    expect((await w.app.request('/api/v1/me', { headers: { host: STAFF, cookie } })).status).toBe(200);
  });

  it('staff host: anonymous calls are refused by authentication, not by the surface', async () => {
    for (const p of ['/api/v1/me', '/api/v1/jobs', '/api/v1/inquiries', '/api/v1/email/config']) expect((await w.app.request(p, { headers: { host: STAFF } })).status, p).toBe(401);
    // A public-website visitor's browser holds no staff cookie: the public API does not set one.
    const sub = await w.app.request('/api/v1/public/inquiries', { method: 'POST', headers: { host: PUBLIC, origin: PUBLIC_ORIGIN, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(inquiry(w)) });
    expect(sub.status).toBe(201);
    expect(sub.headers.get('set-cookie')).toBeNull();
  });

  it('staff session cookie: host-only (no Domain), HttpOnly, SameSite=Lax, path /', async () => {
    const r = await login(w, STAFF, STAFF_ORIGIN);
    const sc = r.headers.get('set-cookie')!;
    expect(sc).toMatch(/^bsp_session=/);
    expect(sc).toContain('HttpOnly');
    expect(sc).toContain('SameSite=Lax');
    expect(sc).toContain('Path=/');
    expect(sc.toLowerCase()).not.toContain('domain=');
  });
});

describe('Origin allowlist on state-changing calls (sibling subdomains are same-site)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
  });

  it('staff endpoints accept only the staff origin; public forms accept either web origin', async () => {
    expect((await login(w, STAFF, STAFF_ORIGIN)).status).toBe(200);
    for (const bad of [PUBLIC_ORIGIN, 'https://evil.example', 'null', 'http://localhost:5175', 'http://staff.localhost:5175.evil.example']) {
      const r = await login(w, STAFF, bad);
      expect(r.status, bad).toBe(403);
      expect(((await r.json()) as any).error.code).toBe('origin_not_allowed');
    }
    const post = (origin: string) =>
      w.app.request('/api/v1/public/inquiries', { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(inquiry(w)) });
    expect((await post(PUBLIC_ORIGIN)).status).toBe(201);
    expect((await post(STAFF_ORIGIN)).status).toBe(201);
    expect((await post('https://evil.example')).status).toBe(403);
    // No Origin but the browser says cross-site: refused. The custom header is still required too.
    const xs = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json', 'x-bsp-request': '1' }, body: '{}' });
    expect(xs.status).toBe(403);
    const noHeader = await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { origin: STAFF_ORIGIN, 'content-type': 'application/json' }, body: '{}' });
    expect(((await noHeader.json()) as any).error.code).toBe('csrf');
  });
});

describe('link origins: e-mails and the OAuth callback use configured origins', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    w.config.emailAllowReal = false;
  });

  const outbox = (subjectLike: string) => w.db.tx((q) => q.query<any>('select category, body_text from email_outbox where subject like $1', [subjectLike]));

  it('inquiry: the internal alert links to the staff origin; the acknowledgment has no staff link', async () => {
    const r = await w.app.request('/api/v1/public/inquiries', { method: 'POST', headers: { host: PUBLIC, origin: PUBLIC_ORIGIN, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(inquiry(w)) });
    const ref = ((await r.json()) as any).reference as string;
    const rows = await outbox(`%${ref}%`);
    const alert = rows.find((x) => x.category === 'internal_alert')!;
    const ack = rows.find((x) => x.category === 'acknowledgment')!;
    expect(alert.body_text).toMatch(new RegExp(`${STAFF_ORIGIN}/inquiries/[0-9a-f-]{36}`));
    expect(ack.body_text).not.toContain(STAFF_ORIGIN);
    expect(ack.body_text).not.toContain('/inquiries/');
  });

  it('training: the registrant gets the public session page, staff get the staff training desk', async () => {
    const sid = w.fx.trainingSession;
    const payload = { booking_type: 'individual', contact_name: 'Lia Link', contact_email: 'lia@link-clinic.test', participants: [{ full_name: 'Lia Link', email: 'lia@link-clinic.test', profession: 'Nurse' }], consent: true, ...anti(w) };
    const r = await w.app.request(`/api/v1/public/training/${sid}/register`, { method: 'POST', headers: { host: PUBLIC, origin: PUBLIC_ORIGIN, 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify(payload) });
    expect(r.status).toBe(201);
    const ref = ((await r.json()) as any).reference as string;
    const rows = await outbox(`%${ref}%`);
    expect(rows.find((x) => x.category === 'training')!.body_text).toContain(`${PUBLIC_ORIGIN}/training/${sid}`);
    expect(rows.find((x) => x.category === 'training')!.body_text).not.toContain(STAFF_ORIGIN);
    expect(rows.find((x) => x.category === 'internal_alert')!.body_text).toContain(`${STAFF_ORIGIN}/training-desk/sessions/${sid}`);
  });

  it('Gmail OAuth (mocked): fixed configured callback, state checked, admin re-auth, back to the staff origin', async () => {
    const admin = await w.as('admin');
    const cfg = (await admin.get('/email/config')).body.config;
    expect((await admin.put('/email/config', { ...cfg, current_password: PASSWORD, gmail_client_id: 'fictional.apps.googleusercontent.com', gmail_client_secret: 'fictional-secret-for-mock' })).status).toBe(200);
    w.config.emailAllowReal = true; // only for this mocked flow; the token endpoint is stubbed below
    expect((await admin.post('/email/oauth/start', { current_password: 'wrong-password-1' })).status).toBe(422);
    const start = await admin.post('/email/oauth/start', { current_password: PASSWORD });
    expect(start.status).toBe(200);
    const auth = new URL(start.body.url);
    expect(auth.searchParams.get('redirect_uri')).toBe(`${STAFF_ORIGIN}/api/v1/email/oauth/callback`);
    const state = auth.searchParams.get('state')!;
    const cookie = (await w.app.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: JSON.stringify({ email: DEMO_USERS.admin, password: PASSWORD }) })).headers.get('set-cookie')!.split(';')[0]!;
    const cb = (q: string) => w.app.request(`/api/v1/email/oauth/callback?${q}`, { headers: { host: STAFF, cookie } });

    // Wrong state: refused, back to the fixed staff path (nothing from the query is reused as a target).
    let r = await cb(`code=x&state=wrong&next=https://evil.example`);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${STAFF_ORIGIN}/settings/email?google=invalid`);

    // A fresh start, then the real state with a stubbed token endpoint.
    const again = new URL((await admin.post('/email/oauth/start', { current_password: PASSWORD })).body.url);
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) });
      return new Response(JSON.stringify({ refresh_token: 'fictional-refresh-token' }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    r = await cb(`code=fictional-code&state=${encodeURIComponent(again.searchParams.get('state')!)}`);
    expect(r.headers.get('location')).toBe(`${STAFF_ORIGIN}/settings/email?google=connected`);
    expect(calls).toHaveLength(1);
    expect(new URLSearchParams(calls[0]!.body).get('redirect_uri')).toBe(`${STAFF_ORIGIN}/api/v1/email/oauth/callback`);
    // The state is single-use.
    r = await cb(`code=fictional-code&state=${encodeURIComponent(again.searchParams.get('state')!)}`);
    expect(r.headers.get('location')).toBe(`${STAFF_ORIGIN}/settings/email?google=invalid`);
    expect(state).not.toBe(again.searchParams.get('state'));
    // The callback is a staff endpoint: not reachable through the public host.
    expect((await w.app.request('/api/v1/email/oauth/callback?code=x&state=y', { headers: { host: PUBLIC, cookie } })).status).toBe(404);
  });
});
