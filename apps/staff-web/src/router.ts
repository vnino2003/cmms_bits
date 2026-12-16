import type { Permission } from '@bsp/shared';
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { safeNext, STAFF_LOGIN, WORKSPACE_HOME } from './lib/signin';
import { canOpen } from './nav';
import { useSession } from './stores/session';

const v = (name: string) => () => import(`./views/${name}.vue`);
/** Provider-only pages: a hospital account is sent back to its own overview (the server refuses the data too). */
const staff = { staff: true };

/*
 * STAFF application (apps/staff-web, its own origin; docs/10-PUBLIC-AND-STAFF-APPS.md). The public
 * website (landing, quotation request, contact, training registration) is a separate app on the
 * public origin. Nothing here grants access: the server checks the session and permissions on
 * every request; the meta flags below only decide what the browser shows.
 */
const routes: RouteRecordRaw[] = [
  { path: '/', redirect: WORKSPACE_HOME },
  { path: STAFF_LOGIN, name: 'staff-login', component: v('StaffLoginView'), meta: { public: true, signIn: true } },
  { path: '/login', redirect: (to) => ({ path: STAFF_LOGIN, query: to.query }) },
  // Public-website addresses are not part of this app: a notice with a link to the configured public
  // origin (never a redirect built from the address itself). Any other unknown address is not found.
  ...['/inquiry', '/contact', '/training', '/training/:id', '/submitted'].map((path) => ({ path, component: v('NotFoundView'), meta: { public: true }, props: { kind: 'public-site' } })),
  // Signed-in workspace.
  { path: WORKSPACE_HOME, name: 'home', component: v('DashboardView') },
  { path: '/inquiries', name: 'inquiries', component: v('InquiriesView'), meta: staff },
  { path: '/inquiries/:id', name: 'inquiry', component: v('InquiryDetailView'), meta: staff },
  { path: '/training-desk', name: 'training-desk', component: v('TrainingDeskView'), meta: { staff: true, perm: 'training.manage' } },
  { path: '/training-desk/sessions/:id', name: 'training-session', component: v('TrainingSessionView'), meta: { staff: true, perm: 'training.manage' } },
  { path: '/change-password', name: 'change-password', component: v('ChangePasswordView') },
  { path: '/requests', name: 'requests', component: v('RequestsView') },
  { path: '/requests/new', name: 'request-new', component: v('RequestNewView'), meta: { perm: 'requests.manage' } },
  { path: '/requests/:id', name: 'request', component: v('RequestDetailView') },
  { path: '/quotations', name: 'quotations', component: v('QuotationsView') },
  { path: '/quotations/:id', name: 'quotation', component: v('QuotationDetailView') },
  { path: '/jobs', name: 'jobs', component: v('JobsView') },
  // The work steps are ?step=…: the page stays mounted while the technician moves between them (docs/19 §4).
  { path: '/jobs/:id', name: 'job', component: v('JobDetailView'), meta: { keepOnQuery: true } },
  { path: '/visits', name: 'visits', component: v('VisitsView') },
  // docs/35: the standalone Receipt sets and Service completion pages were removed. Old links and notifications land
  // where the work is now: returned units on Equipment intake & return, document follow-up on Issued documents,
  // sign-off and closure on Jobs. Only fixed values are read from the old query (never a free redirect).
  { path: '/receipts', redirect: (to) => (to.query.set_kind === 'documents' ? { path: '/documents', query: { status: 'to_deliver' } } : { path: '/intake', query: { state: 'acknowledge' } }) },
  { path: '/completion', redirect: (to) => ({ path: '/jobs', query: { queue: 'completion', ...(typeof to.query.stage === 'string' && /^[a-z_]{2,30}$/.test(to.query.stage) ? { stage: to.query.stage } : {}) } }) },
  { path: '/intake', name: 'intake', component: v('IntakeView'), meta: { keepOnQuery: true } },
  { path: '/movements/:id', name: 'movement', component: v('MovementDetailView') },
  { path: '/documents', name: 'documents', component: v('DocumentsView') },
  { path: '/equipment', name: 'equipment', component: v('EquipmentView') },
  { path: '/equipment/:id', name: 'equipment-unit', component: v('EquipmentDetailView') },
  // docs/31: scan or find a unit by its label (every provider; the server applies scope and job access).
  { path: '/scan', name: 'scan', component: v('ScanView') },
  { path: '/catalog', name: 'catalog', component: v('CatalogView'), meta: staff },
  { path: '/instruments', name: 'instruments', component: v('InstrumentsView'), meta: staff },
  { path: '/instruments/:id', name: 'instrument', component: v('InstrumentDetailView'), meta: staff },
  { path: '/procedures', name: 'procedures', component: v('ProceduresView'), meta: { ...staff, keepOnQuery: true } },
  { path: '/complaints', name: 'complaints', component: v('ComplaintsView') },
  { path: '/billing', name: 'billing', component: v('BillingView'), meta: staff },
  { path: '/clients', name: 'clients', component: v('ClientsView') },
  { path: '/clients/:id', name: 'client', component: v('ClientDetailView') },
  { path: '/users', name: 'users', component: v('UsersView'), meta: staff },
  { path: '/admin/integrations', name: 'integrations', component: v('HospitalConnectionsView'), meta: { staff: true, perm: 'integrations.manage' } },
  { path: '/admin/integrations/connections/:id', name: 'integration-connection', component: v('HospitalConnectionDetailView'), meta: { staff: true, perm: 'integrations.manage' } },
  { path: '/settings', name: 'settings', component: v('SettingsView'), meta: { staff: true, perm: 'settings.manage' } },
  { path: '/settings/email', name: 'settings-email', component: v('EmailSettingsView'), meta: { staff: true, perm: 'settings.manage' } },
  { path: '/settings/documents', name: 'settings-documents', component: v('DocumentTemplatesView'), meta: { staff: true, perm: 'settings.manage' } },
  { path: '/accreditation', name: 'accreditation', component: v('AccreditationView'), meta: staff },
  { path: '/audit', name: 'audit', component: v('AuditView'), meta: staff },
  { path: '/notifications', name: 'notifications', component: v('NotificationsView') },
  // docs/34: the communication center (Inbox, Unassigned, Drafts, Sent, Failed, Templates).
  { path: '/messages', name: 'messages', component: v('CommunicationsView'), meta: { keepOnQuery: true } },
  { path: '/lab', name: 'lab', component: v('LabBoardView'), meta: staff },
  { path: '/inventory', name: 'inventory', component: v('InventoryView'), meta: staff },
  { path: '/inventory/:id', name: 'inventory-item', component: v('InventoryItemView'), meta: staff },
  { path: '/:rest(.*)*', name: 'not-found', component: v('NotFoundView'), meta: { public: true }, props: { kind: 'not-found' } },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: (to, from, saved) => {
    // Back to a list: its rows load after the route resolves, so wait (briefly) until the page is tall
    // enough to return to the same place instead of stopping at the top of a half-built page.
    if (saved) return restoreWhenTall(saved.top ?? 0);
    if (to.hash) return { el: to.hash, top: 80 };
    // Same page, other filters, tab or step: stay where you are. A new page starts at its top.
    if (to.path === from.path) return undefined;
    return { top: 0 };
  },
});

/** Resolves the saved position once the document can scroll that far (or after ~1.5 s, whichever first). */
function restoreWhenTall(top: number): Promise<{ top: number }> {
  return new Promise((resolve) => {
    const started = performance.now();
    const check = () => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (room >= top || performance.now() - started > 1500) resolve({ top });
      else requestAnimationFrame(check);
    };
    check();
  });
}

router.beforeEach(async (to) => {
  const s = useSession();
  if (!s.loaded) await s.load();
  if (to.meta.public) {
    // Already signed in: the sign-in page continues to the validated destination.
    if (s.me && to.meta.signIn) return s.me.must_change_password ? { name: 'change-password' } : safeNext(to.query.next);
    return true;
  }
  // Not signed in: the staff sign-in, keeping the requested path; it is validated again after sign-in.
  if (!s.me) return { path: STAFF_LOGIN, query: { next: to.fullPath } };
  if (s.me.must_change_password && to.name !== 'change-password') return { name: 'change-password' };
  // Only provider staff have a session (the server refuses any other account); belt and braces here.
  if (s.me.kind !== 'provider') return { path: STAFF_LOGIN };
  // Pages for one responsibility: hidden from accounts without it (the server enforces it as well).
  if (to.meta.perm && !s.can(to.meta.perm as Permission)) return { name: 'home' };
  // Role workspaces (nav.ts): a page outside every workspace this person holds is not shown.
  if (!canOpen(s, to.path)) return { name: 'home' };
  return true;
});
