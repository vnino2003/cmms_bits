/** What each showcase account does under the six-role model (docs/20), written to the credentials file. */
export const ROLE_NOTE: Partial<Record<string, string>> = {
  admin: 'System admin: staff accounts and roles, settings, e-mail, hospital connections',
  coord: 'Service coordinator: requests, checklist per line, quotations, scheduling, follow-up (start here)',
  ops: 'Service manager: assignment, pricing approval, attaching checklists, quality, closure',
  tech1: 'Technician (phone): records and submits the work',
  tech2: 'Technician',
  reviewer: 'Technical reviewer: keeps the service checklists; checks submitted results (never their own work)',
  signatory: 'Authorized signatory: signs and issues certificates and reports (never for their own work)',
  // Earlier showcase accounts, deactivated when the showcase moved to one account per role (kept, with history).
  commercial: 'Service coordinator (quotations)',
  custody: 'Service coordinator (custody)',
  billing: 'Service coordinator (billing)',
  quality: 'Service manager (quality)',
  revsign: 'Technical reviewer and Authorized signatory',
};

/** The one account per role used in the showcase walkthrough, in the order of the work. */
export const SHOWCASE_ACCOUNTS = ['coord', 'ops', 'tech1', 'tech2', 'reviewer', 'signatory', 'admin'] as const;
