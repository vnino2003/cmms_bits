/**
 * Vocabulary shared by API and web app. Each status family is an INDEPENDENT dimension:
 * none of them is derived from, or overwrites, another (PROJECT_BRIEF §2).
 */

export const SERVICE_TYPES = ['repair', 'pm', 'inspection', 'calibration', 'electrical_safety', 'assessment', 'other'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];
export const SERVICE_TYPE_LABEL: Record<ServiceType, string> = {
  repair: 'Repair',
  pm: 'Preventive maintenance',
  inspection: 'Inspection (performance/safety check)',
  calibration: 'Calibration',
  electrical_safety: 'Electrical safety test (ground resistance / leakage current)',
  assessment: 'Diagnosis / assessment (inspect and test only)',
  other: 'Other service',
};

/**
 * Diagnosis / assessment first (docs/23): the provider examines the unit before the repair quotation.
 * Permission to assess is recorded with its arrangement; it never authorizes repair, parts or other charges.
 * A free assessment is authorized by the recorded consent (no zero-value quotation); a diagnostic fee is
 * chargeable and goes through the normal quotation; an assessment under a service agreement uses the contract.
 */
export const ASSESSMENT_ARRANGEMENTS = ['free', 'diagnostic_fee', 'service_agreement'] as const;
export type AssessmentArrangement = (typeof ASSESSMENT_ARRANGEMENTS)[number];
export const ASSESSMENT_ARRANGEMENT_LABEL: Record<AssessmentArrangement, string> = {
  free: 'Free assessment (no charge)',
  diagnostic_fee: 'Diagnostic fee (quoted and accepted separately)',
  service_agreement: 'Covered by an existing service agreement',
};
/** Where the assessment points. None of these is a pass/fail result or a completed repair. */
export const ASSESSMENT_CONCLUSIONS = ['repair_recommended', 'no_fault_found', 'beyond_economical_repair', 'further_diagnosis_needed'] as const;
export type AssessmentConclusion = (typeof ASSESSMENT_CONCLUSIONS)[number];
export const ASSESSMENT_CONCLUSION_LABEL: Record<AssessmentConclusion, string> = {
  repair_recommended: 'Repair recommended',
  no_fault_found: 'No fault found',
  beyond_economical_repair: 'Not economical to repair',
  further_diagnosis_needed: 'Further diagnosis needed (outside the authorized scope)',
};
export type AssessmentFindings = { conclusion: AssessmentConclusion; recommended_work: string; parts_needed: { description: string; qty: number }[]; limitations: string };

export const SERVICE_LOCATIONS = ['on_site', 'provider_workshop'] as const;
export type ServiceLocation = (typeof SERVICE_LOCATIONS)[number];
export const SERVICE_LOCATION_LABEL: Record<ServiceLocation, string> = {
  on_site: 'On site (client premises)',
  provider_workshop: 'Provider workshop (unit pulled out)',
};

// 'portal' stays only so that older request rows keep their recorded channel (shown as historical).
export const REQUEST_CHANNELS = ['portal', 'web_inquiry', 'hospital_integration', 'phone', 'email', 'walk_in', 'contract_schedule'] as const;
/** Channels a coordinator may record when encoding on behalf of a client (web inquiries are converted, never retyped). */
export const ENCODED_CHANNELS = ['phone', 'email', 'walk_in', 'contract_schedule'] as const;

export const INQUIRY_STATUSES = ['new', 'in_review', 'clarification', 'converted', 'closed'] as const;
export const APPLICATION_STATUSES = ['submitted', 'clarification', 'approved', 'rejected'] as const;
export const PREFERRED_LOCATIONS = ['on_site', 'provider_workshop', 'either'] as const;
export type RequestChannel = (typeof REQUEST_CHANNELS)[number];

export const REQUEST_STATUSES = [
  'submitted',
  'needs_clarification',
  'scoped',
  'in_delivery',
  'completed',
  'declined',
  'withdrawn',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const LINE_STATUSES = ['pending', 'authorized', 'cancelled'] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export const QUOTE_REV_STATUSES = [
  'draft',
  'pending_internal_approval',
  'issued',
  'accepted',
  'declined',
  'revision_requested',
  'expired',
  'superseded',
] as const;
export type QuoteRevStatus = (typeof QUOTE_REV_STATUSES)[number];

export const JOB_STATUSES = [
  'ready_to_schedule',
  'scheduled',
  'in_progress',
  'on_hold',
  'awaiting_review',
  'returned_for_correction',
  'reviewed',
  'closed',
  'closed_with_exception',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const OPEN_JOB_STATUSES: JobStatus[] = [
  'ready_to_schedule',
  'scheduled',
  'in_progress',
  'on_hold',
  'awaiting_review',
  'returned_for_correction',
  'reviewed',
];

export const HOLD_REASONS = [
  'waiting_parts',
  'waiting_client_authorization',
  'waiting_client_access',
  'unit_in_use',
  'unit_not_found',
  'waiting_reference_instrument',
  'other',
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

export const OUTCOMES = ['pass', 'fail', 'pass_with_limitation', 'measurements_only', 'not_performed'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME_LABEL: Record<Outcome, string> = {
  pass: 'Pass (per stated decision rule)',
  fail: 'Fail',
  pass_with_limitation: 'Pass with limitation',
  measurements_only: 'Measurements reported, no conformity statement',
  not_performed: 'Not performed',
};

export const DOC_KINDS = [
  'quotation',
  'calibration_certificate',
  'test_report',
  'service_report',
  'service_summary',
  'receiving_slip',
  'completion_acknowledgment',
] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const DOC_KIND_LABEL: Record<DocKind, string> = {
  quotation: 'Quotation',
  calibration_certificate: 'Calibration certificate',
  test_report: 'Test report (electrical safety)',
  service_report: 'Service report',
  service_summary: 'Service summary (equipment status and test tools used)',
  receiving_slip: 'Receiving / pull-out slip',
  completion_acknowledgment: 'Completion acknowledgment (earlier process)',
};
/**
 * Post-service verification on repair and PM results (docs/11, decision D1): the functional, safety or
 * performance check done after the work and before the unit goes back. It is part of the repair/PM
 * service and is reported in the service report. A calibration certificate or an electrical safety
 * test report is issued only for a separately quoted calibration / electrical safety line.
 */
export const VERIFICATION_SERVICE_TYPES = ['repair', 'pm'] as const;
export const VERIFICATION_STATUSES = ['performed', 'not_applicable', 'not_performed'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_STATUS_LABEL: Record<VerificationStatus, string> = {
  performed: 'Performed',
  not_applicable: 'Not applicable to this unit',
  not_performed: 'Not performed',
};

/** Service types the frozen integration-v1 contract knows (CONTRACT.md [C1]); others never go out on it. */
export const INTEGRATION_V1_SERVICE_TYPES = ['repair', 'pm', 'calibration', 'inspection'] as const;

export const DOC_STATUSES = ['issued', 'superseded', 'withdrawn'] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export const CUSTODY_KINDS = ['received_from_client', 'dispatched_to_client', 'returned_to_client'] as const;
export type CustodyKind = (typeof CUSTODY_KINDS)[number];
/**
 * docs/27 §5: custody kinds that mean "physically at the provider workshop". 'returned_to_workshop' is written only when
 * receiving staff confirm that a unit came back after a delivery that did not happen. It is not a hand-over from the
 * client, never issues a slip, and is never entered through the manual custody form.
 */
export const AT_WORKSHOP_CUSTODY = ['received_from_client', 'returned_to_workshop'] as const;
export const CUSTODY_KIND_LABEL: Record<string, string> = {
  received_from_client: 'Received from the client',
  dispatched_to_client: 'Left the workshop (return delivery)',
  returned_to_client: 'Returned to the client',
  returned_to_workshop: 'Back at the workshop (delivery not completed)',
};

/*
 * docs/27: service completion stages, DERIVED from the records (job status, issued documents, custody, receipt sets,
 * completion forms and evidence). There is no separate editable completion status.
 */
export const COMPLETION_STAGES = ['not_ready', 'form_to_prepare', 'awaiting_signed_copy', 'returned', 'for_review', 'follow_up', 'ready_to_close', 'closed'] as const;
export type CompletionStage = (typeof COMPLETION_STAGES)[number];
export const COMPLETION_STAGE_LABEL: Record<CompletionStage, string> = {
  not_ready: 'Not ready yet',
  form_to_prepare: 'Service Sheet to prepare',
  awaiting_signed_copy: 'Awaiting signed Service Sheet',
  returned: 'Signed sheet returned for correction',
  for_review: 'Signed Service Sheet review',
  follow_up: 'Office follow-up',
  ready_to_close: 'Ready to close',
  closed: 'Closed',
};
/*
 * docs/28: the paper Service Sheet the technician brings to the visit. The client representative signs what was
 * done on that visit for the listed jobs. It is printed BEFORE any report exists, so it never claims one.
 */
export const SERVICE_SHEET_TEMPLATE = 'SS-TPL rev 1';
export const SERVICE_SHEET_STATEMENT =
  'Client acknowledgment: the technician named below attended on the date written and carried out the work written on this sheet for the listed equipment. ' +
  'This acknowledges the visit and the work as written only. It is not technical review of the results, not a report or certificate, ' +
  'not an equipment safety certification, and not receipt of any report (none existed when this sheet was signed).';
export const EVIDENCE_KIND_LABEL: Record<string, string> = { service_sheet: 'Signed Service Sheet', completion: 'Completion form (earlier process, history)' };

/*
 * docs/28: where a job is in its life, DERIVED from its status, whether its report/certificate is issued and the
 * latest result's outcome. "The technician's part is done" is separate from "the job is closed".
 */
export const JOB_LIFECYCLE = ['not_started', 'in_progress', 'on_hold', 'submitted', 'returned', 'awaiting_release', 'awaiting_completion', 'closed', 'closed_with_exception', 'cancelled'] as const;
export type JobLifecycle = (typeof JOB_LIFECYCLE)[number];
export interface LifecycleInfo { key: JobLifecycle; label: string; owner: string; technician_done: boolean }
export function jobLifecycle(status: string, opts: { issued?: boolean; outcome?: string | null } = {}): LifecycleInfo {
  const notPerformed = opts.outcome === 'not_performed';
  // Work recorded as not performed (or a failed unit) is never shown as completed work: the label says what happened.
  const what = notPerformed ? ' · work not performed' : opts.outcome === 'fail' ? ' · unit failed (see the report)' : opts.outcome === 'pass_with_limitation' ? ' · passed with limitation' : '';
  switch (status) {
    case 'ready_to_schedule':
    case 'scheduled':
      return { key: 'not_started', label: 'Work not started', owner: 'Technician', technician_done: false };
    case 'in_progress':
      return { key: 'in_progress', label: 'Work in progress', owner: 'Technician', technician_done: false };
    case 'on_hold':
      return { key: 'on_hold', label: 'On hold', owner: 'Service coordinator', technician_done: false };
    case 'awaiting_review':
      return { key: 'submitted', label: notPerformed ? 'Submitted: work not performed · awaiting technical review' : 'Work submitted · awaiting technical review', owner: 'Technical reviewer', technician_done: true };
    case 'returned_for_correction':
      return { key: 'returned', label: 'Returned for correction', owner: 'Technician', technician_done: false };
    case 'reviewed':
      return opts.issued
        ? { key: 'awaiting_completion', label: `Report issued · awaiting sending and closure${what}`, owner: 'Service coordinator · Service manager', technician_done: true }
        : { key: 'awaiting_release', label: `Awaiting report release${what}`, owner: 'Authorized signatory', technician_done: true };
    case 'closed':
      return { key: 'closed', label: `Closed${what}`, owner: '', technician_done: true };
    case 'closed_with_exception':
      return { key: 'closed_with_exception', label: 'Closed with an exception (not client-signed)', owner: '', technician_done: true };
    default:
      return { key: 'cancelled', label: 'Cancelled', owner: '', technician_done: false };
  }
}

export const SIGNED_COPY_CHANNELS = ['handed_to_technician', 'email', 'office', 'courier', 'other'] as const;
export const SIGNED_COPY_CHANNEL_LABEL: Record<string, string> = {
  handed_to_technician: 'Handed to the technician on site',
  email: 'Received by e-mail',
  office: 'Brought to the office',
  courier: 'Received by courier',
  other: 'Other',
};

export const RECEIPT_STATUSES = ['pending', 'acknowledged', 'concern_raised', 'closed_without_receipt', 'superseded', 'withdrawn'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];
/** Separate receipt sets (agreed design, contract 1.0-rc3 C5; one engine for provider-recorded evidence and integration). */
export const RECEIPT_SET_KINDS = ['documents', 'unit_return', 'legacy_combined'] as const;
export type ReceiptSetKind = (typeof RECEIPT_SET_KINDS)[number];
export const RECEIPT_SET_LABEL: Record<ReceiptSetKind, string> = {
  documents: 'Documents',
  unit_return: 'Returned unit',
  legacy_combined: 'Documents and unit (earlier format)',
};
/** Set statuses that no longer block job closure. A concern is NOT resolved: it needs follow-up first. */
export const RESOLVED_RECEIPT_STATUSES: ReceiptStatus[] = ['acknowledged', 'closed_without_receipt', 'superseded', 'withdrawn'];
/** Fixed display-only prefix for a late receipt after a provider exception (contract rule 6, L2). */
export const LATE_RECEIPT_PREFIX = 'Late receipt after exception: ';

export const INSTRUMENT_STATUSES = ['in_service', 'out_for_calibration', 'withdrawn', 'retired'] as const;
export type InstrumentStatus = (typeof INSTRUMENT_STATUSES)[number];

export const BILLING_STATUSES = ['not_invoiced', 'invoiced', 'paid', 'disputed', 'cancelled'] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

export const COMPLAINT_STATUSES = ['open', 'investigating', 'resolved'] as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export const CLIENT_AUTHORITY_KINDS = ['admin', 'requester', 'approver', 'receiver', 'viewer'] as const;
export type ClientAuthorityKind = (typeof CLIENT_AUTHORITY_KINDS)[number];
export const CLIENT_AUTHORITY_LABEL: Record<ClientAuthorityKind, string> = {
  admin: 'Hospital designated administrator/contact',
  requester: 'Authorized requester',
  approver: 'Authorized approver (quotations)',
  receiver: 'Authorized receiver',
  viewer: 'Read-only viewer',
};

/** Earlier combined statement. Kept verbatim for legacy_combined sets created before separate sets (PC12). */
export const RECEIPT_STATEMENT =
  'I confirm receipt of the listed equipment and/or documents on behalf of my organization. ' +
  'This is an acknowledgment of receipt only. It is not a technical safety certification and it does not ' +
  'return the equipment to clinical use; that decision remains with our organization.';

/** Document set: receipt of these exact document revisions only (PC2). */
export const RECEIPT_STATEMENT_DOCUMENTS =
  'I confirm my organization received the listed documents (exact numbers and revisions). ' +
  'This is an acknowledgment of receipt only. It is not acceptance of the work or results, it is not a technical safety certification, ' +
  'and it does not return any equipment to clinical use; that decision remains with our organization.';

/** Unit-return set: the unit on this return slip came back (PC2). */
export const RECEIPT_STATEMENT_UNIT_RETURN =
  'I confirm my organization received the unit listed on this return slip, with the accessories and condition as recorded. ' +
  'This is receipt only; it is not acceptance of the work or results, it does not acknowledge any report or certificate, ' +
  'and it does not return the unit to clinical use.';

export function receiptStatement(kind: string): string {
  if (kind === 'unit_return') return RECEIPT_STATEMENT_UNIT_RETURN;
  if (kind === 'legacy_combined') return RECEIPT_STATEMENT;
  return RECEIPT_STATEMENT_DOCUMENTS;
}

export const PH_TZ = 'Asia/Manila';

/* ------------------------------------------------------------------ internal-first direction (docs/09) */

/** How a client decision reached the provider (recorded on the client's behalf, never as a client click). */
export const DECISION_CHANNELS = ['email', 'letter', 'in_person', 'phone', 'fax', 'courier'] as const;
export type DecisionChannel = (typeof DECISION_CHANNELS)[number];

/**
 * Statement printed on the signed completion form. It confirms only the stated receipt/completion facts:
 * it is not a technical safety certification, not acceptance of the results and not a clinical release.
 */
export const COMPLETION_STATEMENT =
  'On behalf of my organization I confirm that the service work listed on this form was carried out and that we received the units and the documents listed here ' +
  '(exact numbers and revisions). This confirms receipt and completion of the listed items only. It is not a technical safety certification, ' +
  'it is not acceptance of the results, and it does not return any equipment to clinical use; that decision remains with our organization.';
export const COMPLETION_TEMPLATE = 'CMP-TPL rev 2';

export const INQUIRY_KINDS = ['quotation', 'general'] as const;
/** Derived case stage shown in the inbox (inquiry + linked request + latest quotation revision). */
export const CASE_STAGES = ['new', 'under_review', 'clarification', 'quotation_preparation', 'awaiting_client_decision', 'authorized', 'declined', 'closed'] as const;
export type CaseStage = (typeof CASE_STAGES)[number];
export const CASE_STAGE_LABEL: Record<CaseStage, string> = {
  new: 'New',
  under_review: 'Under review',
  clarification: 'Clarification',
  quotation_preparation: 'Quotation preparation',
  awaiting_client_decision: 'Awaiting client decision',
  authorized: 'Converted to authorized service',
  declined: 'Declined',
  closed: 'Closed',
};

export const TRAINING_SESSION_STATUSES = ['draft', 'open', 'closed', 'cancelled', 'completed'] as const;
export const TRAINING_BOOKING_STATUSES = ['pending', 'confirmed', 'waitlisted', 'cancelled'] as const;
export const TRAINING_PAYMENT_STATUSES = ['not_recorded', 'awaiting', 'paid', 'waived', 'not_applicable'] as const;
export const EMAIL_CATEGORIES = ['acknowledgment', 'internal_alert', 'training', 'correspondence', 'test'] as const;

/**
 * Labels for files attached to a job (docs/16 §6). An attachment is evidence, never an import:
 * - nothing is read out of it;
 * - the structured readings are what the technician entered;
 * - the official result is the reviewed result in the issued report or certificate.
 */
export const JOB_FILE_KINDS = ['photo', 'instrument_output', 'worksheet', 'supporting', 'photo_or_worksheet'] as const;
export type JobFileKind = (typeof JOB_FILE_KINDS)[number];
export const FILE_KIND_LABEL: Record<string, string> = {
  photo: 'Photo',
  instrument_output: 'Original instrument / analyzer output',
  worksheet: 'Field worksheet (scan)',
  supporting: 'Supporting document',
  photo_or_worksheet: 'Photo or worksheet',
  attachment: 'Attachment',
  signed_completion: 'Signed Service Sheet (scan)',
  signed_receipt: 'Signed receipt (scan)',
  client_authorization: 'Client authorization (PO / signed quotation)',
  calibration_certificate: 'Instrument calibration certificate',
};
/** Text exports from analyzers that may be attached as original output only (never parsed). */
export const TEXT_OUTPUT_EXTENSIONS = ['.csv', '.txt'] as const;
