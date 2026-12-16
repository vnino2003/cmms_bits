import type { Page } from '@playwright/test';

/** Host names of the two built apps under test (playwright.config.ts starts them). */
export const PUBLIC_URL = 'http://public.localhost:5184';
export const STAFF_URL = 'http://staff.localhost:5185';
/**
 * The same servers by a name Node itself can resolve, for machine-to-machine calls made from the test
 * process (a hospital system calling integration-v1, plain HTTP checks). Browsers resolve *.localhost
 * to this computer; Node on Windows does not, so session calls run inside the page instead (apiInPage).
 */
export const PUBLIC_LOOPBACK = 'http://localhost:5184';
export const STAFF_LOOPBACK = 'http://localhost:5185';

export interface InPageResponse {
  status: number;
  contentType: string;
  body: any;
  /** The request never completed (blocked by the browser, e.g. cross-origin without CORS). */
  blocked?: string;
}

/**
 * An API call made by the page itself, exactly as the app makes it: same-origin cookies, the
 * browser's own Origin header, the CSRF header. `url` is a path on the page's origin, or an absolute URL.
 */
export async function apiInPage(page: Page, method: string, url: string, data?: unknown): Promise<InPageResponse> {
  return page.evaluate(
    async ([m, u, d]) => {
      try {
        const r = await fetch(u as string, {
          method: m as string,
          credentials: 'same-origin',
          headers: { 'x-bsp-request': '1', ...(d === undefined ? {} : { 'content-type': 'application/json' }) },
          body: d === undefined ? undefined : JSON.stringify(d),
        });
        const text = await r.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        return { status: r.status, contentType: r.headers.get('content-type') ?? '', body };
      } catch (e) {
        return { status: 0, contentType: '', body: null, blocked: String(e) };
      }
    },
    [method, url, data] as const,
  );
}
