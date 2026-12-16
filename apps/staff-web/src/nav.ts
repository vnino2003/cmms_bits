import type { ProviderRole } from '@bsp/shared';
import type { useSession } from './stores/session';

type S = ReturnType<typeof useSession>;
export interface NavItem {
  to: string;
  label: string;
  icon: string;
  exact?: boolean;
}
export interface NavGroup {
  name: string;
  items: NavItem[];
}

/*
 * ROLE WORKSPACES (docs/18-FOUR-ROLES-AND-FIELD-WORK.md; first introduced in docs/13).
 *
 * Each provider role has its own menu, built from the ROLE and not from broad permissions (several
 * roles hold `jobs.read_all`, so a permission-built menu made coordinator, operations, reviewer,
 * signatory and billing look alike). A person with several roles sees the union of their menus.
 *
 * `SECTIONS` decides which pages a role may open at all (the router guard uses it, so a direct URL
 * to a page outside the person's workspace goes back to the overview). This is presentation only:
 * the server still checks the session, the permission and the client scope on every request.
 */

/** A page area: the first path segment(s) of its routes. */
export type Section =
  | 'inquiries' | 'requests' | 'quotations' | 'jobs' | 'visits' | 'intake' | 'documents'
  | 'equipment' | 'instruments' | 'procedures' | 'catalog' | 'complaints' | 'billing' | 'accreditation'
  | 'audit' | 'clients' | 'users' | 'integrations' | 'settings' | 'email' | 'training' | 'lab' | 'inventory' | 'messages';

const I = {
  overview: { to: '/app', label: 'Overview', icon: 'home', exact: true },
  today: { to: '/app', label: 'Today', icon: 'today', exact: true },
  // docs/34: one place for client e-mail on every record.
  messages: { to: '/messages', label: 'Messages', icon: 'mail' },
  inquiries: { to: '/inquiries', label: 'Inquiries & quotes', icon: 'inbox' },
  requests: { to: '/requests', label: 'Service requests', icon: 'requests' },
  toQuote: { to: '/requests?status=scoped', label: 'Waiting for a quote', icon: 'requests' },
  quotations: { to: '/quotations', label: 'Quotations', icon: 'quotations' },
  quoteApproval: { to: '/quotations?status=pending_internal_approval', label: 'Quotation approval', icon: 'approvals' },
  schedule: { to: '/visits', label: 'Schedule', icon: 'calendar' },
  jobs: { to: '/jobs', label: 'Jobs', icon: 'workorders' },
  jobsAssign: { to: '/jobs', label: 'Jobs & assignment', icon: 'workorders' },
  myJobs: { to: '/jobs', label: 'My jobs', icon: 'tasks' },
  reviewQueue: { to: '/jobs?queue=review', label: 'Review queue', icon: 'review' },
  issueQueue: { to: '/jobs?queue=issuance', label: 'Issue queue', icon: 'signature' },
  intake: { to: '/intake', label: 'Equipment intake & return', icon: 'property' },
  // docs/35: role shortcuts to the queues that replaced the Service completion and Receipt sets pages.
  signoff: { to: '/jobs?queue=completion', label: 'Sign-off & closure', icon: 'receipts' },
  toSend: { to: '/documents?status=to_deliver', label: 'Documents to send', icon: 'receipts' },
  documents: { to: '/documents', label: 'Issued documents', icon: 'documents' },
  complaints: { to: '/complaints', label: 'Concerns & complaints', icon: 'complaints' },
  training: { to: '/training-desk', label: 'Training', icon: 'training' },
  clients: { to: '/clients', label: 'Clients & contacts', icon: 'clients' },
  clientsRead: { to: '/clients', label: 'Client information', icon: 'clients' },
  equipment: { to: '/equipment', label: 'Client equipment', icon: 'equipment' },
  // docs/31: find a unit by its QR label (or code, serial, asset tag).
  scan: { to: '/scan', label: 'Scan a unit', icon: 'scan' },
  lab: { to: '/lab', label: 'Lab board', icon: 'property' },
  inventory: { to: '/inventory', label: 'Company inventory', icon: 'catalog' },
  instruments: { to: '/instruments', label: 'Reference instruments', icon: 'instruments' },
  procedures: { to: '/procedures', label: 'Service checklists', icon: 'checklists' },
  catalog: { to: '/catalog', label: 'Equipment catalog', icon: 'catalog' },
  assignment: { to: '/jobs?queue=prepare', label: 'Jobs to prepare', icon: 'tasks' },
  billingRecords: { to: '/billing', label: 'Billing', icon: 'billing' },
  billing: { to: '/billing', label: 'Billing status', icon: 'billing' },
  billingReports: { to: '/billing', label: 'Billing reports', icon: 'billing' },
  accreditation: { to: '/accreditation', label: 'Accreditation scope', icon: 'accreditation' },
  audit: { to: '/audit', label: 'Audit log', icon: 'audit' },
  staff: { to: '/users', label: 'Staff and access', icon: 'users' },
  integrations: { to: '/admin/integrations', label: 'Hospital connections', icon: 'integrations' },
  email: { to: '/settings/email', label: 'Company e-mail', icon: 'mail' },
  settings: { to: '/settings', label: 'Settings', icon: 'settings' },
} satisfies Record<string, NavItem>;

/** Group order in the sidebar; a role's items are placed in these groups. */
/*
 * docs/29 §15: work for clients comes first (Daily work, Delivery, Clients & equipment, Technical, Records); the
 * company's own things (reference instruments, company inventory) sit apart in "Company assets", near the bottom.
 */
const GROUPS = ['Daily work', 'Delivery', 'Clients & equipment', 'Technical', 'Equipment & lab', 'Records', 'Company assets', 'Administration'] as const;
type G = (typeof GROUPS)[number];

interface Workspace { menu: [G, NavItem][]; sections: Section[] }

export const WORKSPACES: Record<ProviderRole, Workspace> = {
  /* ---------- the six roles (docs/20) */
  provider_admin: {
    menu: [['Administration', I.staff], ['Administration', I.settings], ['Administration', I.email], ['Administration', I.integrations], ['Administration', I.audit]],
    sections: ['users', 'settings', 'email', 'integrations', 'audit'],
  },
  // Client-facing office work: intake to quotation, records, custody, billing and follow-up.
  coordinator: {
    menu: [
      ['Daily work', I.messages], ['Daily work', I.inquiries], ['Daily work', I.requests], ['Daily work', I.quotations], ['Daily work', I.complaints], ['Daily work', I.training],
      ['Delivery', I.schedule], ['Delivery', I.jobs], ['Delivery', I.intake], ['Delivery', I.lab], ['Delivery', I.toSend],
      ['Clients & equipment', I.clients], ['Clients & equipment', I.equipment], ['Clients & equipment', I.scan], ['Clients & equipment', I.catalog],
      ['Records', I.documents], ['Records', I.billingRecords],
    ],
    // docs/32: company assets moved to the Asset & instrument officer; the coordinator plans instruments inside the job
    // and may still open the register (read-only) from there.
    sections: ['messages', 'inquiries', 'requests', 'quotations', 'jobs', 'visits', 'intake', 'documents', 'complaints', 'training', 'lab', 'equipment', 'clients', 'catalog', 'billing', 'instruments'],
  },
  // Supervision of delivery, attaching service checklists, quality and closure. Review and issue belong to their own roles.
  service_manager: {
    menu: [
      ['Daily work', I.jobs], ['Daily work', I.assignment], ['Daily work', I.schedule], ['Daily work', I.intake], ['Daily work', I.quoteApproval], ['Daily work', I.signoff], ['Daily work', I.messages], ['Daily work', I.complaints],
      ['Technical', I.procedures], ['Technical', I.accreditation],
      ['Clients & equipment', I.clients], ['Clients & equipment', I.equipment], ['Clients & equipment', I.scan],
      ['Records', I.documents], ['Records', I.billingReports], ['Records', I.audit],
      ['Company assets', I.instruments], ['Company assets', I.inventory],
    ],
    sections: ['jobs', 'visits', 'quotations', 'requests', 'intake', 'messages', 'complaints', 'procedures', 'instruments', 'accreditation', 'clients', 'equipment', 'documents', 'billing', 'audit', 'lab', 'inventory'],
  },
  // `equipment` opens only the units of the technician's own jobs (the server enforces it).
  technician: {
    // The assigned checklist is on each job; checklist templates are not part of the technician's workspace.
    // docs/29 §15: no company instrument list either; the technician picks reference instruments inside the job
    // (planned and actually used, with the suitability checks), from the instruments the server offers for it.
    // docs/31: the office prints the sheet; the signed copy is uploaded in the job's own "Signed service sheet" step.
    menu: [['Daily work', I.myJobs], ['Daily work', I.scan]],
    sections: ['jobs', 'equipment'],
  },
  // Keeps the service checklist templates; checks submitted results against them and the reference certificates.
  reviewer: {
    menu: [['Daily work', I.reviewQueue], ['Technical', I.procedures], ['Technical', I.instruments], ['Clients & equipment', I.equipment]],
    sections: ['jobs', 'procedures', 'instruments', 'equipment', 'documents'],
  },
  // Signs and issues certificates and reports for reviewed work.
  signatory: {
    menu: [['Daily work', I.issueQueue], ['Records', I.documents], ['Clients & equipment', I.equipment]],
    sections: ['jobs', 'documents', 'equipment'],
  },
  // docs/32: the company's own things — inventory, locations, custodians, reference instruments and certificates.
  asset_officer: {
    menu: [['Company assets', I.inventory], ['Company assets', I.instruments]],
    sections: ['inventory', 'instruments'],
  },
  /* ---------- retired roles: the former menus, kept while the holder still has the former access */
  ops_manager: {
    menu: [
      ['Daily work', I.schedule], ['Daily work', I.jobs], ['Daily work', I.quoteApproval], ['Daily work', I.signoff], ['Daily work', I.intake], ['Daily work', I.messages], ['Daily work', I.complaints], ['Daily work', I.training],
      ['Clients & equipment', I.clients], ['Clients & equipment', I.equipment], ['Records', I.billingReports], ['Records', I.audit],
    ],
    sections: ['jobs', 'visits', 'quotations', 'requests', 'intake', 'messages', 'complaints', 'training', 'billing', 'audit', 'clients', 'equipment', 'documents'],
  },
  commercial: {
    menu: [['Daily work', I.quotations], ['Daily work', I.toQuote], ['Daily work', I.messages], ['Clients & equipment', I.clientsRead]],
    sections: ['quotations', 'requests', 'messages', 'clients', 'jobs', 'equipment'],
  },
  quality: {
    menu: [['Records', I.complaints], ['Records', I.accreditation], ['Records', I.documents], ['Technical', I.instruments], ['Records', I.audit]],
    sections: ['complaints', 'accreditation', 'instruments', 'audit', 'jobs', 'documents', 'equipment'],
  },
  custody: {
    menu: [['Equipment & lab', I.intake], ['Equipment & lab', I.lab], ['Equipment & lab', I.inventory], ['Equipment & lab', I.instruments], ['Clients & equipment', I.equipment]],
    sections: ['intake', 'lab', 'inventory', 'instruments', 'jobs', 'equipment'],
  },
  billing: {
    menu: [['Records', I.billing], ['Records', I.documents]],
    sections: ['billing', 'documents', 'jobs', 'equipment'],
  },
};

/** Technical review is an AUTHORIZATION (docs/18): it adds the review queue to the person's menu. */
const REVIEWING: Workspace = { menu: [['Daily work', I.reviewQueue]], sections: ['jobs', 'documents', 'equipment'] };

/**
 * Signing authority is a SCOPE, not a role: a person with an active signatory scope (the server
 * then grants `documents.issue`) gets the issue queue and the issued documents on top of their role.
 */
const SIGNING: Workspace = { menu: [['Daily work', I.issueQueue], ['Records', I.documents]], sections: ['jobs', 'documents', 'equipment'] };
// Authorization queues come first in Daily work: they are the manager's time-critical steps.
const workspacesOf = (s: S): Workspace[] => [...(s.can('jobs.review') ? [REVIEWING] : []), ...(s.can('documents.issue') ? [SIGNING] : []), ...roles(s).map((r) => WORKSPACES[r])];

const roles = (s: S) => (s.me?.roles ?? []).filter((r): r is ProviderRole => r in WORKSPACES);
export const isTechnicianOnly = (s: S) => { const r = roles(s); return r.length > 0 && r.every((x) => x === 'technician'); };

export function navGroups(s: S): NavGroup[] {
  const seen = new Set<string>();
  const byGroup = new Map<G, NavItem[]>();
  for (const w of workspacesOf(s))
    for (const [g, item] of w.menu) {
      // Two roles can give the same page under different names (e.g. Jobs and My jobs): keep the first.
      const key = item.to.split('?')[0] + (item.to.includes('?') ? item.to : '');
      if (seen.has(key)) continue;
      seen.add(key);
      byGroup.set(g, [...(byGroup.get(g) ?? []), item]);
    }
  const head: NavGroup = { name: '', items: [isTechnicianOnly(s) ? I.today : I.overview] };
  return [head, ...GROUPS.filter((g) => byGroup.has(g)).map((g) => ({ name: g, items: byGroup.get(g)! }))];
}

export function sections(s: S): Set<Section> {
  return new Set(workspacesOf(s).flatMap((w) => w.sections));
}

/** Which workspace section a path belongs to (null: always open, e.g. overview, notifications, profile). */
export function sectionOf(path: string): Section | null {
  if (path.startsWith('/admin/integrations')) return 'integrations';
  if (path.startsWith('/settings/email')) return 'email';
  if (path.startsWith('/training-desk')) return 'training';
  const seg = path.split('/')[1] ?? '';
  const known: Section[] = ['messages', 'inquiries', 'requests', 'quotations', 'jobs', 'visits', 'intake', 'documents', 'equipment', 'instruments', 'procedures', 'catalog', 'complaints', 'billing', 'accreditation', 'audit', 'clients', 'users', 'settings', 'lab', 'inventory'];
  return (known as string[]).includes(seg) ? (seg as Section) : null;
}

/** May this person open the page at `to` (a path, optionally with a query)? */
export function canOpen(s: S, to: string): boolean {
  const sec = sectionOf(to.split('?')[0]!);
  return !sec || sections(s).has(sec);
}

/** Kept for pages that adapt their wording: technician-only accounts get the "my work" view. */
export type NavMode = 'provider' | 'technician' | 'access';
export function navMode(s: S): NavMode {
  const rs = roles(s);
  if (rs.length && rs.every((r) => r === 'provider_admin')) return 'access';
  if (isTechnicianOnly(s)) return 'technician';
  return 'provider';
}
