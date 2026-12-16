/*
 * Shared wording for the audit log and record history (docs/17 §6): readable action names and the page
 * of the record an entry belongs to. Unknown actions fall back to their own words, so new events still read.
 */
const ACTION: Record<string, string> = {
  'job.created': 'Job created (work authorized)',
  'job.assigned': 'Technician assigned',
  'job.unassigned': 'Technician unassigned',
  'job.submit': 'Result submitted for technical review',
  'job.approve': 'Technical review: approved',
  'job.return': 'Technical review: returned for correction',
  'job.document_issued': 'Document issued',
  'job.slip_issued': 'Return slip issued',
  'job.safety_concern': 'Safety concern recorded',
  'job.follow_up_proposed': 'Follow-up proposed',
  'job.reference_invalidated': 'Reference instrument certificate invalidated',
  'job.completion_form_generated': 'Completion form generated (earlier process)',
  'job.completion_scan_uploaded': 'Signed client copy uploaded',
  'job.completion_signed': 'Signed client copy accepted',
  'job.service_sheet_generated': 'Service sheet prepared',
  'job.service_sheet_clarification': 'Decision on results corrected after signing',
  'job.signature_exception_requested': 'Signature exception asked',
  'job.signature_exception_decided': 'Signature exception decided',
  'job.close': 'Job closed',
  'job.cancel': 'Job cancelled',
  'job.reopen': 'Returned for correction before issue',
  'job.start': 'Work started',
  'job.result_submitted': 'Result submitted for technical review',
  'job.review_approve': 'Technical review: approved',
  'job.review_return': 'Technical review: returned for correction',
  'job.reopened_before_issue': 'Returned for correction before issue',
  'job.variation_raised': 'Variation raised',
  'job.custody': 'Custody recorded',
  'job.closed': 'Job closed',
  'job.closed_with_exception': 'Job closed with an exception',
  'job.cancelled': 'Job cancelled',
  'job.hold': 'Put on hold',
  'job.resume': 'Resumed',
  'job.schedule': 'Visit scheduled',
  'document.issued': 'Document issued',
  'document.amended': 'Amendment issued (supersedes the earlier revision)',
  'document.withdrawn': 'Document withdrawn',
  'request.submitted': 'Request received',
  'request.scoped': 'Scope confirmed',
  'request.clarification_asked': 'Clarification asked',
  'request.lines_added': 'Units added',
  'request.line_linked': 'Unit linked to a line',
  'request.line_cancelled': 'Line cancelled',
  'request.declined': 'Request declined',
  'request.withdrawn': 'Request withdrawn',
  'request.authorized_by_contract': 'Authorized under a service agreement',
  'quotation.created': 'Quotation prepared',
  'quotation.revision_started': 'New revision started',
  'quotation.submitted_internal': 'Submitted for internal pricing approval',
  'quotation.internal_approve': 'Pricing approved internally',
  'quotation.internal_reject': 'Pricing returned internally',
  'quotation.issued': 'Quotation issued',
  'quotation.accepted_recorded': 'Client acceptance recorded',
  'quotation.declined_recorded': 'Client decline recorded',
  'quotation.revision_requested_recorded': 'Client asked for a revision',
  'receipt.paper_submitted': 'Signed receipt uploaded',
  'receipt.paper_accepted': 'Signed receipt accepted',
  'receipt.paper_returned': 'Signed receipt returned',
  'receipt.concern': 'Client concern recorded',
  'receipt.closed_without_receipt': 'Closed without receipt (exception)',
  'completion.form_generated': 'Completion form generated (earlier process)',
  'completion.evidence_uploaded': 'Signed client copy uploaded',
  'completion.evidence_accepted': 'Signed client copy accepted',
  'completion.evidence_returned': 'Signed client copy returned',
  'completion.service_sheet_generated': 'Service sheet prepared',
  'completion.service_sheet_clarification': 'Decision on results corrected after signing',
  'completion.signature_exception_requested': 'Signature exception asked',
  'completion.signature_exception_approved': 'Signature exception approved (not a client signature)',
  'completion.signature_exception_declined': 'Signature exception declined',
  'completion.form_voided': 'Completion form voided',
  'correspondence.sent': 'E-mail sent',
  'correspondence.draft_saved': 'E-mail draft saved',
  'correspondence.draft_discarded': 'E-mail draft discarded',
  'correspondence.incoming_recorded': 'Client reply recorded',
  'file.uploaded': 'File attached',
  'file.removed': 'File removed',
  'auth.login': 'Signed in',
  'auth.login_failed': 'Sign-in failed',
  'user.created': 'Account created',
  'user.roles_changed': 'Roles changed',
  'user.scope_changed': 'Client scope changed',
  'user.deactivated': 'Account deactivated',
  'user.activated': 'Account activated',
  'user.password_reset': 'Password reset',
  'audit.exported': 'Audit log exported (CSV)',
};

export function actionLabel(action: string): string {
  if (ACTION[action]) return ACTION[action]!;
  const [head, ...rest] = action.split('.');
  const words = (rest.length ? rest.join(' ') : head!).replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Route to the record an entry is about (null when there is no page for it). */
export function recordLink(kind: string | null, id: string | null, ref?: string | null): string | null {
  if (!kind || !id) return null;
  const q = encodeURIComponent(ref ?? id);
  switch (kind) {
    case 'job': return `/jobs/${id}`;
    case 'request': return `/requests/${id}`;
    case 'quotation': return `/quotations/${id}`;
    case 'inquiry': return `/inquiries/${id}`;
    case 'client': return `/clients/${id}`;
    case 'equipment': return `/equipment/${id}`;
    case 'inventory': return `/inventory/${id}`;
    case 'connection': return `/admin/integrations/connections/${id}`;
    case 'complaint': return `/complaints?view=&q=${q}`;
    case 'visit': return `/visits?view=all&q=${q}`;
    case 'user': return `/users?view=all&q=${q}`;
    default: return null;
  }
}

export const RECORD_KIND_LABEL: Record<string, string> = {
  job: 'Job', request: 'Request', request_line: 'Request line', quotation: 'Quotation', quotation_revision: 'Quotation revision', document: 'Document',
  receipt: 'Client acknowledgment', completion_form: 'Completion form', correspondence: 'Message', inquiry: 'Inquiry', complaint: 'Complaint', visit: 'Visit',
  client_org: 'Client', site: 'Site', department: 'Department', contract: 'Service agreement', client_authority: 'Client authority', equipment: 'Client unit',
  client_equipment: 'Client unit', inventory_item: 'Inventory item', integration_connection: 'Hospital connection', user: 'Account', settings: 'Settings',
};
export const kindLabel = (k: string) => RECORD_KIND_LABEL[k] ?? k.replace(/_/g, ' ');
