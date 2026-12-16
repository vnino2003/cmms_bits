import { describe, expect, it } from 'vitest';
import { surfaceAllowsApi } from './surfaces';

describe('surface API allowlist', () => {
  it('public surface reaches only health and /public', () => {
    for (const p of ['/api/v1/health', '/api/v1/public/info', '/api/v1/public/inquiries', '/api/v1/public/training/sessions']) expect(surfaceAllowsApi('public', p)).toBe(true);
    for (const p of ['/api/v1/me', '/api/v1/auth/login', '/api/v1/jobs', '/api/v1/files/x', '/api/v1/publicx', '/api/integrations/v1/ping', '/api/v1/public/../jobs', '/api/v1/public/%2e%2e/jobs', '/api/v1/public//x', '/api/v1/public\\..\\jobs'])
      expect(surfaceAllowsApi('public', p)).toBe(false);
  });
  it('staff surface reaches the authenticated API and the integration API', () => {
    for (const p of ['/api/v1/me', '/api/v1/auth/login', '/api/v1/public/info', '/api/integrations/v1/ping']) expect(surfaceAllowsApi('staff', p)).toBe(true);
    for (const p of ['/api/v2/x', '/api/v1x', '/api/v1/../x']) expect(surfaceAllowsApi('staff', p)).toBe(false);
  });
});
