import { describe, expect, it } from 'vitest';
import { loadConfig, startupBlockers } from '../src/config';
import { recipientsOutsideAllowlist } from '../src/core/mail';
import { makeWorld } from './helpers';

/*
 * Client-demo deployment safeguards (docs/CLIENT-DEMO-DEPLOYMENT.md): a demo server never sends real
 * e-mail unless an explicit allowlist is set, refuses bad database settings, and tells the staff app
 * to show the demo banner. Fictional addresses only.
 */
const PROD = {
  BSP_PROFILE: 'production',
  DATABASE_URL: 'postgres://x@db/x',
  BSP_PUBLIC_WEB_ORIGIN: 'https://public.invalid',
  BSP_STAFF_WEB_ORIGIN: 'https://staff-demo.example.test',
};
const cfg = (env: Record<string, string>) => loadConfig(['node', 'x'], env);

describe('client-demo configuration', () => {
  it('a production profile in demo mode holds e-mail in the test sink by default', () => {
    expect(cfg(PROD).emailAllowReal).toBe(true);
    const demo = cfg({ ...PROD, BSP_DEPLOYMENT: 'demo' });
    expect(demo.deployment).toBe('demo');
    expect(demo.emailAllowReal).toBe(false);
    expect(startupBlockers(demo)).toEqual([]);
  });

  it('refuses real e-mail in demo mode without an allowlist', () => {
    const blockers = startupBlockers(cfg({ ...PROD, BSP_DEPLOYMENT: 'demo', BSP_EMAIL_ALLOW_REAL: '1' })).join('\n');
    expect(blockers).toMatch(/BSP_EMAIL_ALLOWLIST/);
    const ok = cfg({ ...PROD, BSP_DEPLOYMENT: 'demo', BSP_EMAIL_ALLOW_REAL: '1', BSP_EMAIL_ALLOWLIST: 'Tester@Example.test, @qa.example.test' });
    expect(startupBlockers(ok)).toEqual([]);
    expect(ok.emailAllowlist).toEqual(['tester@example.test', '@qa.example.test']);
  });

  it('checks the database TLS and schema settings', () => {
    const block = (env: Record<string, string>) => startupBlockers(cfg({ ...PROD, ...env })).join('\n');
    expect(block({ DATABASE_SSL: 'yes' })).toMatch(/DATABASE_SSL must be/);
    expect(block({ DATABASE_SSL: 'require', DATABASE_SSL_CA: '/certs/ca.crt' })).toMatch(/DATABASE_SSL_CA/);
    expect(block({ DATABASE_SCHEMA: 'bsp; drop table x' })).toMatch(/DATABASE_SCHEMA/);
    expect(block({ DATABASE_SSL: 'verify', DATABASE_SSL_CA: '/certs/ca.crt', DATABASE_SCHEMA: 'bsp' })).toBe('');
  });

  it('the allowlist matches whole addresses and @domains only', () => {
    const c = cfg({ ...PROD, BSP_DEPLOYMENT: 'demo', BSP_EMAIL_ALLOW_REAL: '1', BSP_EMAIL_ALLOWLIST: 'tester@example.test,@qa.example.test' });
    expect(recipientsOutsideAllowlist(c, ['Tester@Example.test', 'Ana <ana@qa.example.test>'])).toEqual([]);
    expect(recipientsOutsideAllowlist(c, ['biomed@hospital.example', 'x@notqa.example.test', 'tester@example.test.evil'])).toEqual([
      'biomed@hospital.example',
      'x@notqa.example.test',
      'tester@example.test.evil',
    ]);
  });
});

describe('public info in a demo deployment', () => {
  it('tells the staff app to show the demo banner', async () => {
    const w = await makeWorld();
    const info = async () => (await (await w.app.request('/api/v1/public/info', { headers: { host: 'staff.localhost:5175' } })).json()) as Record<string, unknown>;
    expect((await info()).demo_environment).toBe(false);
    w.config.deployment = 'demo';
    const demo = await info();
    expect(demo.demo_environment).toBe(true);
    expect(demo.demo_email).toBe('test_sink');
  }, 30_000);
});
