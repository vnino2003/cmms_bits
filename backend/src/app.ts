import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { ZodError } from 'zod';
import { authRoutes, meRoutes } from './auth/routes';
import { loadUser, unauthenticated } from './auth/session';
import { ApiError, fromDbError, fromZodError } from './http/errors';
import type { AppEnv, Services } from './http/context';
import { enforceOrigin, enforceSurface } from './http/surfaces';
import { adminRoutes } from './modules/admin';
import { clientRoutes } from './modules/clients';
import { catalogRoutes } from './modules/catalog';
import { equipmentRoutes } from './modules/equipment';
import { instrumentRoutes } from './modules/instruments';
import { inquiryRoutes, publicRoutes } from './modules/intake';
import { jobRoutes, visitRoutes } from './modules/jobs';
import { scheduleRoutes } from './modules/schedule';
import { custodyRoutes, jobOperationRoutes, visitJobRoutes } from './modules/operations';
import { movementRoutes } from './modules/movements';
import { instrumentPlanRoutes } from './modules/instrumentPlans';
import { quotationRoutes } from './modules/quotations';
import { complaintRoutes, receiptRoutes } from './modules/receipts';
import { workspaceRoutes } from './modules/workspace';
import { inventoryRoutes, labRoutes } from './modules/inventory';
import { historyRoutes } from './modules/history';
import { procedureRoutes } from './modules/procedures';
import { accreditationRoutes, billingRoutes, dashboardRoutes, documentRoutes, fileRoutes, notificationRoutes, quotationPreviewRoutes } from './modules/records';
import { requestRoutes } from './modules/requests';
import { integrationAdminRoutes } from './integration/admin';
import { integrationApi } from './integration/api';
import { completionRoutes } from './modules/completion';
import { communicationsRoutes } from './modules/communications';
import { correspondenceRoutes, emailAdminRoutes } from './modules/email';
import { deliveryRoutes } from './modules/deliveries';
import { labelRoutes, scanRoutes } from './modules/labels';
import { docTemplateRoutes } from './modules/docTemplates';
import { planningRoutes, visitPlanningRoutes } from './modules/planning';
import { publicTrainingRoutes, trainingRoutes } from './modules/training';

const CSRF_HEADER = 'x-bsp-request';

export function createApp(services: Services) {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('services', services);
    c.set('requestId', randomUUID());
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!c.res.headers.get('content-security-policy')) {
      c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    }
    if (services.config.profile === 'production') c.header('Strict-Transport-Security', 'max-age=31536000');
    if (c.req.path.startsWith('/api/') && !c.res.headers.get('cache-control')) c.header('Cache-Control', 'no-store');
  });

  app.onError((err, c) => {
    const e = err instanceof ApiError ? err : err instanceof ZodError ? fromZodError(err) : fromDbError(err);
    if (e) return c.json({ error: { code: e.code, message: e.message, fields: e.fields, details: e.details, request_id: c.get('requestId') } }, e.status as 400);
    services.log('unhandled error', { request_id: c.get('requestId'), error: (err as Error).message, stack: (err as Error).stack?.split('\n').slice(0, 4).join(' | ') });
    return c.json({ error: { code: 'internal', message: 'Something went wrong', request_id: c.get('requestId') } }, 500);
  });

  // Each web host exposes only its own API paths (public: health and /public; staff: the rest).
  app.use('/api/*', async (c, next) => {
    enforceSurface(c, services.config);
    await next();
  });

  const api = new Hono<AppEnv>();
  // CSRF: state-changing calls must carry a custom header that cross-site forms cannot send, and a
  // browser Origin must be an allowed web origin for that endpoint (sibling subdomains are same-site).
  api.use('*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (c.req.header(CSRF_HEADER) !== '1') throw new ApiError(403, 'csrf', 'Missing request header');
      enforceOrigin(c, services.config);
    }
    await next();
  });
  api.get('/health', (c) => c.json({ ok: true, app: 'biomed-service-provider', profile: services.config.profile, db: services.db.kind }));
  // Logout reads the session if present.
  api.use('/auth/logout', async (c, next) => {
    const u = await loadUser(c);
    if (u) c.set('user', u);
    await next();
  });
  api.route('/auth', authRoutes);
  // Public intake (no account): inquiries and training registration. Returns only a reference.
  api.route('/public/training', publicTrainingRoutes);
  api.route('/public', publicRoutes);

  api.use('*', async (c, next) => {
    const u = await loadUser(c);
    if (!u) throw unauthenticated();
    c.set('user', u);
    const p = c.req.path;
    if (u.must_change_password && !p.endsWith('/me') && !p.endsWith('/change-password')) throw new ApiError(403, 'password_change_required', 'Choose a new password first');
    await next();
  });
  api.route('/', meRoutes);
  api.route('/admin', adminRoutes);
  api.route('/clients', clientRoutes);
  api.route('/catalog', catalogRoutes);
  api.route('/equipment', equipmentRoutes);
  api.route('/instruments', instrumentRoutes);
  api.route('/procedures', procedureRoutes);
  api.route('/accreditation', accreditationRoutes);
  api.route('/requests', requestRoutes);
  api.route('/inquiries', inquiryRoutes);
  api.route('/quotations', quotationRoutes);
  api.route('/quotation-revisions', quotationPreviewRoutes);
  api.route('/jobs', jobRoutes);
  api.route('/jobs', jobOperationRoutes);
  api.route('/visits', visitRoutes);
  api.route('/schedule', scheduleRoutes);
  api.route('/visits', visitJobRoutes);
  api.route('/visits', visitPlanningRoutes);
  api.route('/planning', planningRoutes);
  api.route('/custody', custodyRoutes);
  api.route('/movements', movementRoutes);
  api.route('/jobs', instrumentPlanRoutes);
  api.route('/receipts', receiptRoutes);
  api.route('/complaints', complaintRoutes);
  api.route('/documents', documentRoutes);
  api.route('/deliveries', deliveryRoutes);
  api.route('/labels', labelRoutes);
  api.route('/document-templates', docTemplateRoutes);
  api.route('/scan', scanRoutes);
  api.route('/files', fileRoutes);
  api.route('/billing', billingRoutes);
  api.route('/notifications', notificationRoutes);
  api.route('/dashboard', dashboardRoutes);
  api.route('/workspace', workspaceRoutes);
  api.route('/integrations', integrationAdminRoutes);
  api.route('/email', emailAdminRoutes);
  api.route('/correspondence', correspondenceRoutes);
  api.route('/communications', communicationsRoutes);
  api.route('/completion', completionRoutes);
  api.route('/training', trainingRoutes);
  api.route('/inventory', inventoryRoutes);
  api.route('/lab', labRoutes);
  api.route('/history', historyRoutes);
  api.all('*', () => {
    throw new ApiError(404, 'not_found', 'Not found');
  });

  app.route('/api/v1', api);

  // integration-v1 (frozen contract 1.0-rc3): machine API for connected hospital CMMS. Bearer only, no
  // cookies or CSRF header. Sandbox milestone: never mounted in production.
  if (services.config.integrationEnabled) app.route('/api/integrations/v1', integrationApi(services));

  // The web apps are served by their own hosts (Caddy in production, Vite locally), not by this API
  // process (docs/10). Anything else answers 404.
  return app;
}
