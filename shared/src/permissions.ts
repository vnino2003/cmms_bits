/**
 * Provider staff responsibilities (docs/20-SIX-ROLES.md, 9 Dec 2026; supersedes the four roles of docs/18).
 *
 * SIX active roles, the ones an ISO/IEC 17025-style service lab separates:
 *   System admin · Service coordinator · Service manager · Technician · Technical reviewer · Authorized signatory.
 * A person may hold several; the union of permissions applies. Separation of duties is enforced on the
 * server however roles are combined: no self-review without the recorded exception, never issuing for
 * one's own work, a second person accepting signed evidence, no self-grant.
 *
 * Granting the Technical reviewer or Authorized signatory role needs a recorded basis (the company's
 * designation). An Authorized signatory signs only the document kinds in their signatory scope; the scopes
 * are recorded with the role (all report kinds by default) and narrowed by revoking one.
 *
 * Client (hospital) people are named CONTACTS without a login. Their designations (requester / approver / receiver…) are recorded in
 * client_authorities and checked when staff record a decision or signed evidence on their behalf.
 */

export const PERMISSIONS = [
  'users.manage', // create/deactivate accounts, assign roles (never own)
  'settings.manage',
  'audit.read',
  'clients.manage', // client orgs, sites, departments, client contacts/authorities
  'integrations.manage', // pairing invitations, connection activation/suspension (integration-v1)
  'equipment.manage', // client equipment registry
  'catalog.manage', // maintain categories, manufacturers and models; correct and merge duplicates
  'requests.manage', // triage, clarification, on-behalf encoding
  'quotations.manage', // draft/issue quotation revisions, record PO evidence
  'quotations.approve_internal', // provider pricing approval when required by settings
  'contracts.manage',
  'jobs.read_all', // see every job in client scope (not only assigned)
  'jobs.assign', // visits, scheduling, assignment, reassignment queue
  'jobs.work', // perform assigned work
  'jobs.review', // technical review
  'jobs.close', // provider closure / closure with exception
  'jobs.handover', // docs/25: change the technician of work that has started; decide reassignment requests
  'procedures.manage',
  'authorizations.manage', // record technical-review authorizations and signatory scopes (never one's own)
  'documents.issue', // plus an active signatory scope
  'documents.withdraw',
  'templates.manage',
  'custody.manage', // client equipment custody: pickup, intake, return, lab board (client-service work)
  'assets.manage', // docs/32: company-owned inventory, locations, custodians, checkout and return
  'instruments.manage', // reference instrument register and calibration certificates
  'instruments.invalidate',
  'quality.manage', // complaints / nonconforming work, accreditation scope records
  'billing.manage',
  'reports.read',
  'training.manage', // training programs, sessions, registrations, attendance (internal-first, docs/09)
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PROVIDER_ROLES = [
  'provider_admin',
  'coordinator',
  'service_manager',
  'technician',
  'reviewer',
  'signatory',
  // docs/32: company-owned assets and reference instruments, apart from client-service coordination.
  'asset_officer',
  // Retired roles (no longer granted; existing holders keep exactly their former access until an
  // administrator moves them deliberately; see RETIRED_ROLE_MOVE).
  'ops_manager',
  'commercial',
  'quality',
  'custody',
  'billing',
] as const;
export type ProviderRole = (typeof PROVIDER_ROLES)[number];

export const ACTIVE_ROLES = ['provider_admin', 'coordinator', 'service_manager', 'technician', 'reviewer', 'signatory', 'asset_officer'] as const;
export type ActiveRole = (typeof ACTIVE_ROLES)[number];
export const RETIRED_ROLES: ProviderRole[] = ['ops_manager', 'commercial', 'quality', 'custody', 'billing'];
export const isRetiredRole = (r: string) => (RETIRED_ROLES as string[]).includes(r);
/** @deprecated kept for older imports: every retired role is "legacy". */
export const LEGACY_ROLES = RETIRED_ROLES;
export const isLegacyRole = isRetiredRole;

export const ROLE_LABEL: Record<ProviderRole, string> = {
  provider_admin: 'System admin',
  coordinator: 'Service coordinator',
  service_manager: 'Service manager',
  technician: 'Technician',
  ops_manager: 'Operations manager (retired role)',
  commercial: 'Commercial officer (retired role)',
  reviewer: 'Technical reviewer',
  signatory: 'Authorized signatory',
  asset_officer: 'Asset & instrument officer',
  quality: 'Quality manager (retired role)',
  custody: 'Lab / custody officer (retired role)',
  billing: 'Billing officer (retired role)',
};

export const ROLE_PURPOSE: Record<ActiveRole, string> = {
  provider_admin: 'Staff accounts, permissions and authorizations, settings, company e-mail and hospital-system connections.',
  coordinator: 'Clients, contacts and equipment records, the catalog, inquiries, requests, quotations, agreements, client responses, billing, client equipment pickup/return and follow-up. Plans the instruments a job needs (the register itself is kept by the Asset & instrument officer).',
  service_manager: 'Supervises delivery and assignment, approves pricing, attaches service checklists to jobs, quality concerns, document control and final closure.',
  technician: 'Performs assigned work and records the actual service: checklist, measurements, findings, parts, verification and evidence.',
  reviewer: 'Keeps the service checklist templates (drafts, versions, publishing) and checks submitted results against the checklist, the reference certificates and the decision rule; approves or returns. Never their own work.',
  signatory: 'Signs and issues the certificate or report for reviewed work, within their signatory scope. Never for work they performed.',
  asset_officer: 'Company-owned inventory, locations and custodians, reference instruments and their calibration certificates, and checkout/return of company items. Not client equipment, not technical review.',
};

/**
 * Where each retired role's work went, and the suggested move for its holders. A move is made by an
 * administrator who sees the access gained and lost; it is never applied automatically.
 * `review`: the holder's technical-review responsibility is carried over as an explicit authorization.
 */
export const RETIRED_ROLE_MOVE: Record<string, { to: ActiveRole; review?: boolean; note: string }> = {
  ops_manager: { to: 'service_manager', note: 'Supervision, assignment oversight, pricing approval and closure are Service manager work.' },
  commercial: { to: 'coordinator', note: 'Quotations and agreements are Service coordinator work.' },
  quality: { to: 'service_manager', note: 'Quality concerns, document control and withdrawal are Service manager work.' },
  custody: { to: 'coordinator', note: 'Custody records and reference instruments are Service coordinator work.' },
  billing: { to: 'coordinator', note: 'Billing records are Service coordinator work.' },
};

export const ROLE_PERMISSIONS: Record<ProviderRole, Permission[]> = {
  // IT and access administration only: no client, commercial, technical or signing authority of their own.
  provider_admin: ['users.manage', 'settings.manage', 'audit.read', 'integrations.manage', 'authorizations.manage'],
  coordinator: [
    'clients.manage', 'equipment.manage', 'catalog.manage', 'requests.manage', 'quotations.manage', 'contracts.manage',
    'jobs.read_all', 'jobs.assign', 'custody.manage', 'billing.manage', 'training.manage',
  ],
  // jobs.review and documents.issue are NOT here: they belong to the Technical reviewer and Authorized signatory roles.
  service_manager: [
    'jobs.read_all', 'jobs.assign', 'jobs.work', 'jobs.close', 'jobs.handover', 'quotations.approve_internal',
    'quality.manage', 'templates.manage', 'documents.withdraw', 'instruments.invalidate', 'reports.read', 'audit.read',
  ],
  technician: ['jobs.work'],
  // Service checklist templates are controlled technical content: the Technical reviewer writes and publishes them (docs/21).
  reviewer: ['jobs.read_all', 'jobs.review', 'procedures.manage'],
  // Issuing also needs an active signatory scope for the document kind (checked on issue).
  signatory: ['jobs.read_all', 'documents.issue'],
  // docs/32: keeps the company's own things; sees job numbers in instrument usage, not client job records.
  asset_officer: ['assets.manage', 'instruments.manage'],
  // Retired roles: exactly their former access (competency management no longer exists).
  ops_manager: ['jobs.read_all', 'jobs.assign', 'jobs.close', 'jobs.handover', 'quotations.approve_internal', 'reports.read', 'audit.read', 'training.manage'],
  commercial: ['quotations.manage', 'contracts.manage', 'jobs.read_all'],
  quality: ['jobs.read_all', 'templates.manage', 'quality.manage', 'instruments.invalidate', 'documents.withdraw', 'audit.read', 'reports.read'],
  custody: ['instruments.manage', 'custody.manage', 'jobs.read_all'],
  billing: ['billing.manage', 'jobs.read_all'],
};

/**
 * Since docs/20 access comes from ROLES only. A signatory scope narrows which document kinds an Authorized
 * signatory signs; it no longer grants anything by itself. Earlier technical-review authorizations were
 * converted to the Technical reviewer role (migration 012) and are kept as history.
 */
export const SIGNATORY_SCOPE_PERMISSIONS: Permission[] = [];
export const REVIEW_AUTHORIZATION_PERMISSIONS: Permission[] = [];
/** Roles whose holder may receive a signatory scope. */
export const SIGNATORY_ELIGIBLE_ROLES: ProviderRole[] = ['signatory'];
export const REVIEW_ELIGIBLE_ROLES: ProviderRole[] = ['reviewer'];
/** Report kinds a new Authorized signatory signs unless narrowed. */
export const DEFAULT_SIGNATORY_KINDS = ['calibration_certificate', 'test_report', 'service_report', 'service_summary'] as const;

/** Roles that carry commercial, supervisory, technical or signing authority: granting needs a recorded basis. */
export const AUTHORITY_ROLES: ProviderRole[] = ['service_manager', 'coordinator', 'reviewer', 'signatory'];

export interface Authorizations { signing?: boolean; review?: boolean }

export function permissionsFor(roles: readonly string[], auth: boolean | Authorizations = {}): Permission[] {
  const a: Authorizations = typeof auth === 'boolean' ? { signing: auth } : auth;
  const set = new Set<Permission>();
  for (const r of roles) for (const p of ROLE_PERMISSIONS[r as ProviderRole] ?? []) set.add(p);
  if (a.signing) for (const p of SIGNATORY_SCOPE_PERMISSIONS) set.add(p);
  if (a.review) for (const p of REVIEW_AUTHORIZATION_PERMISSIONS) set.add(p);
  return [...set];
}
