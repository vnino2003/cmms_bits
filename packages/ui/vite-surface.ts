import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin, UserConfig } from 'vite';
import { surfaceAllowsApi, type Surface } from '../../shared/src/surfaces.ts';

/*
 * One Vite configuration factory for both web apps (docs/10-PUBLIC-AND-STAFF-APPS.md). Each app is
 * its own Vite project with its own index.html, entry, router and output folder; this only shares
 * the plumbing: Vue + Tailwind, the @bsp/ui alias, the brand assets, a strict port, and a
 * same-origin /api proxy restricted to what that surface may reach (the same rule as deploy/Caddyfile).
 *
 * Nothing here is a secret: Vite exposes only VITE_* variables to the browser, and this config reads
 * none. The proxy keeps the browser's Host header (changeOrigin off) so the backend can tell which
 * surface a request came through.
 */
export type { Surface };

export const DEFAULT_PORTS: Record<Surface, number> = { public: 5174, staff: 5175 };

function apiGate(surface: Surface): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = req.url ?? '/';
    if (!url.startsWith('/api/') && url !== '/api') return next();
    // Only this surface's API paths are proxied; anything else under /api answers 404 JSON (never the SPA's HTML).
    if (surfaceAllowsApi(surface, url.split('?')[0]!)) return next();
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
  };
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Pages opened on a bare loopback name (http://localhost:5175/jobs) are sent to this surface's
 * configured host name (http://staff.localhost:5175/jobs), so the staff cookie is always set for, and
 * only sent to, the staff host. Same path, fixed host: nothing from the request picks the target host.
 */
function canonicalHost(origin: string): Connect.NextHandleFunction {
  const want = new URL(origin);
  return (req, res, next) => {
    const host = (req.headers.host ?? '').toLowerCase();
    const name = host.replace(/:\d+$/, '');
    const isPage = (req.method === 'GET' || req.method === 'HEAD') && String(req.headers.accept ?? '').includes('text/html') && !(req.url ?? '').startsWith('/api');
    // Pages are never cached (as in deploy/Caddyfile): Back after sign-out must not restore a page.
    if (!(req.url ?? '').startsWith('/assets/') && !(req.url ?? '').startsWith('/api')) {
      const set = res.setHeader.bind(res);
      res.setHeader = (k: string, val: number | string | readonly string[]) => set(k, k.toLowerCase() === 'cache-control' ? 'no-store' : val);
      res.setHeader('Cache-Control', 'no-store');
    }
    if (!isPage || host === want.host || !LOOPBACK.has(name)) return next();
    const path = (req.url ?? '/').startsWith('/') && !(req.url ?? '').startsWith('//') ? req.url! : '/';
    res.statusCode = 302;
    res.setHeader('Location', want.origin + path);
    res.end();
  };
}

function surfaceGate(surface: Surface, origin: string): Plugin {
  const hint = (logger: { info: (m: string) => void }) => logger.info(`  ➜  ${surface === 'public' ? 'Public website' : 'Staff application'}: ${origin}/  (open this address)`);
  return {
    name: `bsp-${surface}-api-gate`,
    configureServer: (server) => {
      server.middlewares.use(canonicalHost(origin));
      server.middlewares.use(apiGate(surface));
      server.httpServer?.once('listening', () => setTimeout(() => hint(server.config.logger), 50));
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(canonicalHost(origin));
      server.middlewares.use(apiGate(surface));
      server.httpServer?.once('listening', () => setTimeout(() => hint(server.config.logger), 50));
    },
  };
}

export function surfaceConfig(surface: Surface, appRoot: string): UserConfig {
  const env = process.env;
  const port = Number((surface === 'public' ? env.BSP_PUBLIC_WEB_PORT : env.BSP_STAFF_WEB_PORT) || env.BSP_WEB_PORT || DEFAULT_PORTS[surface]);
  const api = env.BSP_API_PROXY || 'http://127.0.0.1:8788';
  const proxy = { '/api': { target: api, changeOrigin: false, xfwd: false } };
  // Development over https (e.g. a phone on the same Wi-Fi: browsers allow the camera only on https). Optional.
  const tlsCert = env.BSP_DEV_TLS_CERT, tlsKey = env.BSP_DEV_TLS_KEY;
  const https = tlsCert && tlsKey && existsSync(tlsCert) && existsSync(tlsKey) ? { cert: readFileSync(tlsCert), key: readFileSync(tlsKey) } : undefined;
  // The browser address for this surface. Must match the backend's BSP_*_WEB_ORIGIN (same variables).
  const origin = ((surface === 'public' ? env.BSP_PUBLIC_WEB_ORIGIN : env.BSP_STAFF_WEB_ORIGIN) || `http://${surface}.localhost:${port}`).replace(/\/+$/, '');
  return {
    root: appRoot,
    plugins: [surfaceGate(surface, origin), vue(), tailwindcss()],
    publicDir: fileURLToPath(new URL('./public', import.meta.url)),
    resolve: { alias: { '@bsp/ui': fileURLToPath(new URL('./src', import.meta.url)) } },
    envPrefix: 'BSP_PUBLIC_VITE_', // nothing uses it; keeps every other BSP_* variable out of the bundle
    build: { outDir: 'dist', emptyOutDir: true },
    // `localhost` and its *.localhost subdomains (public.localhost, staff.localhost) are allowed by Vite.
    // cors: false. Vite would otherwise answer cross-origin preflights for any *.localhost origin, which
    // would let the public site's pages call the staff API; the backend refuses such calls anyway.
    // Behind the LAN port switch (scripts/showcase-ui.mjs --lan), the browser reaches this server on another port.
    server: { port, strictPort: true, proxy, cors: false, https, hmr: env.BSP_DEV_HMR_CLIENT_PORT ? { clientPort: Number(env.BSP_DEV_HMR_CLIENT_PORT) } : undefined },
    preview: { port, strictPort: true, proxy, cors: false },
  };
}
