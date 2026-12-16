import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, newToken } from '../src/auth/password';
import { makeWorld, PASSWORD, type World } from './helpers';

/*
 * Staff sign-in is the only login. Hospital people are named contacts without a login: a contact
 * keeps its records and attribution but never signs in, not with an old password, not with an old
 * session cookie, not through a URL or query parameter. Hospital CMMS connections use integration-v1
 * (its own credentials and routes), never a person's login.
 */
let w: World;
beforeAll(async () => {
  w = await makeWorld();
  // A contact row that still carries an old password hash (older data is kept as it is).
  const hash = await hashPassword(PASSWORD);
  await w.db.tx((q) => q.query(`update users set password_hash = $1 where email = 'requester@hospital-a.test'`, [hash]));
});

const login = (email: string, password: string, extra: Record<string, unknown> = {}) =>
  w.app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bsp-request': '1' },
    body: JSON.stringify({ email, password, ...extra }),
  });

describe('staff sign-in', () => {
  it('signs staff in', async () => {
    for (const email of ['ops@provider.test', 'admin@provider.test']) {
      const res = await login(email, PASSWORD);
      expect(res.status, email).toBe(200);
      expect(res.headers.get('set-cookie')).toContain('bsp_session=');
    }
  });

  it('extra fields in the sign-in body grant nothing', async () => {
    const res = await login('ops@provider.test', PASSWORD, { portal: 'provider_admin', role: 'provider_admin', roles: ['provider_admin'] });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const me = await (await w.app.request('/api/v1/me', { headers: { cookie } })).json();
    expect(me.roles).toEqual(['service_manager']);
  });
});

describe('client contacts never sign in', () => {
  it('a contact with a correct old password is refused exactly like a wrong password: no session, audited', async () => {
    const res = await login('requester@hospital-a.test', PASSWORD);
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie') ?? '').not.toContain('bsp_session=');
    expect((await res.json()).error.code).toBe('invalid_credentials');
    const wrong = await login('requester@hospital-a.test', 'not-the-password');
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error.code).toBe('invalid_credentials');
    const [row] = await w.db.tx((q) => q.query<{ n: number }>("select count(*)::int as n from audit_logs where action = 'auth.login_refused_contact'"));
    expect(row!.n).toBeGreaterThanOrEqual(1);
  });

  it('an old client session cookie opens nothing, whatever path or query parameter is used', async () => {
    const { token, hash } = newToken();
    await w.db.tx((q) => q.query(`insert into sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 day')`, [w.fx.users.aApprover, hash]));
    const cookie = `bsp_session=${token}`;
    for (const path of ['/me', '/requests', '/quotations', '/receipts', '/documents', '/workspace', '/inquiries?role=provider_admin', '/jobs?as=staff']) {
      const res = await w.app.request(`/api/v1${path}`, { headers: { cookie } });
      expect(res.status, path).toBe(401);
    }
  });

  it('the former client-only routes no longer exist', async () => {
    const coord = await w.as('coord');
    const id = '00000000-0000-0000-0000-000000000000';
    for (const [method, path] of [
      ['POST', '/portal/nominations'],
      ['GET', '/applications'],
      ['POST', `/applications/${id}/approve`],
      ['POST', `/quotations/revisions/${id}/decision`],
      ['POST', `/receipts/${id}/acknowledge`],
    ] as const) {
      const res = method === 'GET' ? await coord.get(path) : await coord.post(path, {});
      expect(res.status, path).toBe(404);
    }
    const pub = await w.app.request('/api/v1/public/applications', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bsp-request': '1' }, body: '{}' });
    expect([401, 404]).toContain(pub.status); // not served (falls through to the sign-in check)
  });

  it('client contacts are records, not accounts', async () => {
    const admin = await w.as('admin');
    const coord = await w.as('coord');
    // Even when a caller asks for a login, a client person is created as a contact without one.
    // IT administration holds no client authority (docs/16): only client managers record client people.
    expect((await admin.post('/admin/users', { kind: 'client', client_org_id: w.fx.orgA, email: 'x@hospital-a.test', full_name: 'X', authorities: [{ kind: 'requester', site_id: null, basis: 'Memo (fictional)', effective_from: '2026-12-01' }] })).status).toBe(403);
    const viaAdmin = await coord.post('/admin/users', {
      kind: 'client',
      client_org_id: w.fx.orgA,
      email: 'newperson@hospital-a.test',
      full_name: 'New Person',
      authorities: [{ kind: 'requester', site_id: null, basis: 'Memo (fictional)', effective_from: '2026-12-01' }],
      portal_access: true,
    });
    expect(viaAdmin.status).toBe(201);
    expect(viaAdmin.body.temporary_password).toBeNull();
    const [np] = await w.db.tx((q) => q.query<{ password_hash: string | null }>('select password_hash from users where id = $1', [viaAdmin.body.id]));
    expect(np!.password_hash).toBeNull();
    // A contact is created without any login.
    const ct = await coord.post(`/clients/${w.fx.orgA}/contacts`, {
      full_name: 'Carlo Contact',
      position_title: 'Property officer',
      email: 'carlo@hospital-a.test',
      phone: '0900 000 0000',
      designations: [{ kind: 'receiver', site_id: w.fx.siteAMain, basis: 'Office memo 12-2026 (fictional)', effective_from: '2026-12-01' }],
    });
    expect(ct.status).toBe(201);
    const [row] = await w.db.tx((q) => q.query<{ password_hash: string | null; kind: string }>('select password_hash, kind from users where id = $1', [ct.body.id]));
    expect(row).toEqual({ password_hash: null, kind: 'client' });
    expect((await login('carlo@hospital-a.test', 'anything-at-all-1')).status).toBe(401);
    // A contact without e-mail is allowed (phone or walk-in contacts).
    expect((await coord.post(`/clients/${w.fx.orgA}/contacts`, { full_name: 'Walk-in Nurse' })).status).toBe(201);
    // Contacts stay visible to staff with their designations and history.
    const detail = await coord.get(`/clients/${w.fx.orgA}`);
    expect(detail.body.contacts.map((c: any) => c.full_name)).toEqual(expect.arrayContaining(['Carlo Contact', 'Rene Requester', 'Paz Approver']));
  });
});
