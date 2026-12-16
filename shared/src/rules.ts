import type { AssessmentFindings, JobStatus, Outcome, QuoteRevStatus, VerificationStatus } from './domain';
import { QUANTITIES, serviceProfile, unitsOf, type MeasurementKind } from './services';

/* ---------------------------------------------------------------- money (integer centavos) */

export interface QuoteLineInput {
  qty: number;
  unit_price_cents: number;
}
export interface QuoteTotals {
  subtotal_cents: number;
  discount_cents: number;
  taxable_cents: number;
  vat_cents: number;
  total_cents: number;
}

/**
 * Exact quotation arithmetic in integer centavos. Prices are VAT-exclusive; VAT is applied to
 * (subtotal - discount) at `vat_rate_bp` basis points (1200 = 12%) and rounded half-up once.
 * The rate is a provider setting to be confirmed with its accountant; nothing here is tax advice.
 */
export function computeQuoteTotals(lines: QuoteLineInput[], discount_cents: number, vat_rate_bp: number): QuoteTotals {
  for (const l of lines) {
    if (!Number.isInteger(l.qty) || l.qty <= 0) throw new Error('Quantity must be a positive whole number');
    if (!Number.isInteger(l.unit_price_cents) || l.unit_price_cents < 0) throw new Error('Unit price must be whole centavos ≥ 0');
  }
  if (!Number.isInteger(discount_cents) || discount_cents < 0) throw new Error('Discount must be whole centavos ≥ 0');
  if (!Number.isInteger(vat_rate_bp) || vat_rate_bp < 0 || vat_rate_bp > 10000) throw new Error('VAT rate out of range');
  const subtotal = lines.reduce((s, l) => s + l.qty * l.unit_price_cents, 0);
  if (discount_cents > subtotal) throw new Error('Discount cannot exceed the subtotal');
  const taxable = subtotal - discount_cents;
  const vat = Math.floor((taxable * vat_rate_bp + 5000) / 10000);
  return { subtotal_cents: subtotal, discount_cents, taxable_cents: taxable, vat_cents: vat, total_cents: taxable + vat };
}

export function formatPeso(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}PHP ${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** "1,234.50" → 123450. Rejects more than two decimals. */
export function parsePesoToCents(text: string): number {
  const t = text.replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error('Enter an amount like 1500 or 1500.50');
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number(f.padEnd(2, '0'));
}

/* ---------------------------------------------------------------- dates (YYYY-MM-DD strings) */

export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Calendar date in Asia/Manila for an instant. */
export function manilaDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/* ---------------------------------------------------------------- reference certificates */

export interface CertificateLike {
  calibration_date: string;
  valid_until_stated: string | null;
  provider_due_date: string | null;
  status: 'active' | 'superseded' | 'invalidated';
}

/**
 * The date after which this certificate may no longer be relied on: the EARLIER of the
 * certificate's own stated validity and the provider-assigned due date. Either may be absent
 * (a certificate often states no validity); if both are absent the certificate cannot be used.
 */
export function certificateEffectiveDue(c: CertificateLike): string | null {
  const dates = [c.valid_until_stated, c.provider_due_date].filter((d): d is string => Boolean(d));
  if (!dates.length) return null;
  return dates.sort()[0]!;
}

export type CertificateCheck =
  | { ok: true; due: string }
  | { ok: false; reason: 'invalidated' | 'no_due_date' | 'not_yet_calibrated' | 'expired'; due: string | null };

/**
 * Was this certificate usable ON THE SERVICE DATE (not today)? A renewal recorded later never
 * validates earlier work, and an invalidated certificate is never selectable.
 */
export function checkCertificateOn(c: CertificateLike, serviceDate: string): CertificateCheck {
  const due = certificateEffectiveDue(c);
  if (c.status === 'invalidated') return { ok: false, reason: 'invalidated', due };
  if (!due) return { ok: false, reason: 'no_due_date', due };
  if (serviceDate < c.calibration_date) return { ok: false, reason: 'not_yet_calibrated', due };
  if (serviceDate > due) return { ok: false, reason: 'expired', due };
  return { ok: true, due };
}

/* ---------------------------------------------------------------- quotation */

export function quoteAcceptable(rev: { status: QuoteRevStatus; valid_until: string }, today: string): { ok: boolean; reason?: string } {
  if (rev.status !== 'issued') return { ok: false, reason: 'Only an issued revision awaiting decision can be accepted' };
  if (today > rev.valid_until) return { ok: false, reason: 'This quotation revision has expired; ask the provider for a new revision' };
  return { ok: true };
}

/* ---------------------------------------------------------------- service job state machine */

export type JobAction =
  | 'schedule'
  | 'unschedule'
  | 'start'
  | 'hold'
  | 'resume'
  | 'submit'
  | 'approve'
  | 'return'
  | 'reopen'
  | 'close'
  | 'close_with_exception'
  | 'cancel';

const T: Record<JobAction, { from: JobStatus[]; to: JobStatus | null }> = {
  schedule: { from: ['ready_to_schedule', 'scheduled', 'on_hold'], to: 'scheduled' },
  // docs/25: a job taken out of its visit before the work starts goes back to "ready to schedule".
  unschedule: { from: ['scheduled'], to: 'ready_to_schedule' },
  start: { from: ['scheduled', 'ready_to_schedule'], to: 'in_progress' },
  hold: { from: ['ready_to_schedule', 'scheduled', 'in_progress', 'returned_for_correction'], to: 'on_hold' },
  resume: { from: ['on_hold'], to: null }, // back to the status before the hold
  submit: { from: ['in_progress', 'returned_for_correction'], to: 'awaiting_review' },
  approve: { from: ['awaiting_review'], to: 'reviewed' },
  return: { from: ['awaiting_review'], to: 'returned_for_correction' },
  // Reviewed but NOT yet issued: the reviewer or signatory sends it back for a corrected version (docs/17).
  // After issue the only correction path is an amendment (a new document revision).
  reopen: { from: ['reviewed'], to: 'returned_for_correction' },
  close: { from: ['reviewed'], to: 'closed' },
  close_with_exception: { from: ['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction', 'reviewed'], to: 'closed_with_exception' },
  cancel: { from: ['ready_to_schedule', 'scheduled', 'on_hold'], to: 'cancelled' },
};

export function jobTransition(action: JobAction, from: JobStatus): JobStatus | 'previous' | null {
  const t = T[action];
  if (!t.from.includes(from)) return null;
  return t.to ?? 'previous';
}

export const TERMINAL_JOB: JobStatus[] = ['closed', 'closed_with_exception', 'cancelled'];

/**
 * docs/25: whether the technician's work has begun. Before that a job is assigned or reassigned normally; after it a
 * change of technician is a handover authorized by the Service manager. A hold keeps the state it was put on from.
 */
export function jobWorkStarted(status: string, statusBeforeHold?: string | null): boolean {
  const s = status === 'on_hold' ? (statusBeforeHold ?? 'ready_to_schedule') : status;
  return ['in_progress', 'returned_for_correction'].includes(s);
}
/** Submitted or later: corrections follow review and amendment controls, never reassignment. */
export const JOB_PAST_HANDOVER: string[] = ['awaiting_review', 'reviewed', 'closed', 'closed_with_exception', 'cancelled'];

export const REASSIGNMENT_REASONS = ['unavailable', 'emergency', 'specialist', 'workload', 'other'] as const;
export type ReassignmentReason = (typeof REASSIGNMENT_REASONS)[number];
export const REASSIGNMENT_REASON_LABEL: Record<ReassignmentReason, string> = {
  unavailable: 'Not available (leave, another commitment)',
  emergency: 'Emergency',
  specialist: 'Needs another specialist or competence',
  workload: 'Workload',
  other: 'Other',
};
export const MESSAGE_TOPICS = ['general', 'clarification', 'scheduling', 'quotation', 'access', 'results', 'follow_up'] as const;
export type MessageTopic = (typeof MESSAGE_TOPICS)[number];
export const MESSAGE_TOPIC_LABEL: Record<MessageTopic, string> = {
  general: 'General',
  clarification: 'Clarification',
  scheduling: 'Scheduling',
  quotation: 'Quotation',
  access: 'Access to the unit or site',
  results: 'Released results',
  follow_up: 'Follow-up',
};

/**
 * An unverified (not yet reviewed) pass never masks a reviewed failure: the job's standing
 * outcome is the latest REVIEWED result. Returns null when nothing has been reviewed yet.
 */
export function standingOutcome(results: { outcome: Outcome; status: 'submitted' | 'approved' | 'returned'; version: number }[]): Outcome | null {
  const approved = results.filter((r) => r.status === 'approved').sort((a, b) => b.version - a.version);
  return approved[0]?.outcome ?? null;
}

/* ---------------------------------------------------------------- checklist / readings validation */

export interface ChecklistItem {
  key: string;
  label: string;
  kind: 'check' | 'reading' | 'text';
  unit?: string;
  required: boolean;
}
export interface ChecklistAnswer {
  key: string;
  value: string; // 'pass' | 'fail' | 'na' for checks; number text for readings; free text
}
export interface Reading {
  parameter: string;
  unit: string;
  nominal?: string;
  as_found?: string;
  as_left?: string;
  uncertainty?: string;
  limit_text?: string;
  result?: 'pass' | 'fail' | 'na';
  /**
   * Accredited-scope item this measurement falls under (docs/11, D3), or null/absent when it is not
   * covered. Only readings with an item may carry the accreditation statement on the document.
   */
  scope_item_id?: string | null;
  /** Snapshot of the scope item (parameter and range) at submission, printed on the document. */
  scope_item_label?: string;
  /** docs/24: how this value is recorded (absent on results before docs/24: derived from the service type). */
  kind?: MeasurementKind;
  /** Measured quantity (QUANTITIES key): drives the unit list and the instrument suitability check. */
  quantity?: string | null;
  /** The checklist template's measurement point this row answers, and whether the template requires it. */
  point_key?: string | null;
  required?: boolean;
  /** Why a required point was not measured (result N/A with no value). */
  na_reason?: string;
  /** The instrument that measured this value (one of the result's references) and the snapshot of its check. */
  instrument_id?: string | null;
  instrument_tag?: string;
  suitability?: { status: 'suitable' | 'unverified' | 'unsuitable'; reasons: string[]; exception?: string | null } | null;
}

/** Post-service verification on a repair or PM result (docs/11, D1). */
export interface Verification {
  status: VerificationStatus;
  method?: string;
  summary?: string;
  reason?: string;
}

/**
 * Deterministic completeness check. It never invents limits: the outcome stated by the
 * technician must not contradict the recorded answers (a failed item cannot be "pass").
 */
/** A reading's kind: stated on the row, otherwise what the service records (results before docs/24). */
export const readingKind = (r: { kind?: MeasurementKind | null }, serviceType: string): MeasurementKind => r.kind ?? serviceProfile(serviceType).kind;
const blank = (v?: string | null) => !String(v ?? '').trim();

export function validateResult(input: {
  service_type: string;
  outcome: Outcome;
  checklist_items: ChecklistItem[];
  answers: ChecklistAnswer[];
  readings: Reading[];
  references_count: number;
  decision_rule?: string | null;
  findings: string;
  verification?: Verification | null;
  assessment?: AssessmentFindings | null;
}): string[] {
  const errors: string[] = [];
  const byKey = new Map(input.answers.map((a) => [a.key, a.value.trim()]));
  for (const item of input.checklist_items) {
    const v = byKey.get(item.key);
    if (item.required && (v === undefined || v === '')) errors.push(`Checklist item "${item.label}" is required`);
    if (v && item.kind === 'check' && !['pass', 'fail', 'na'].includes(v)) errors.push(`Checklist item "${item.label}" must be pass, fail or n/a`);
  }
  const anyFail = [...byKey.entries()].some(([k, v]) => v === 'fail' && input.checklist_items.find((i) => i.key === k)?.kind === 'check') || input.readings.some((r) => r.result === 'fail');
  if (anyFail && (input.outcome === 'pass' || input.outcome === 'pass_with_limitation')) {
    errors.push('A failed checklist item or reading cannot be recorded with a passing outcome');
  }
  // Unassessed state: a reading is never "pass" by default. Each one recorded needs an explicit assessment.
  for (const r of input.readings) {
    if (!r.result || !['pass', 'fail', 'na'].includes(r.result)) errors.push(`Reading "${r.parameter || '(unnamed)'}" is not assessed yet: choose Pass, Fail or N/A`);
  }
  if (!input.findings.trim()) errors.push('Findings are required');
  // Measurements (docs/24): what each one needs depends on how it is recorded, not on a generic form.
  const profile = serviceProfile(input.service_type);
  const performed = input.outcome !== 'not_performed';
  const word = profile.kind === 'safety_test' ? 'Test' : profile.kind === 'calibration_point' ? 'Point' : 'Measurement';
  if (performed && profile.measurements === 'required' && !input.readings.length) {
    errors.push(profile.kind === 'safety_test' ? 'An electrical safety test needs at least one test result' : 'Calibration needs at least one reading');
  }
  for (const r of input.readings) {
    const kind = readingKind(r, input.service_type);
    const name = r.parameter.trim() || '(unnamed)';
    if (r.kind && r.kind !== profile.kind) errors.push(`"${name}" is recorded as ${r.kind.replace('_', ' ')}, which does not belong to this service`);
    if (!r.parameter.trim()) errors.push(`Each ${word.toLowerCase()} needs a name`);
    // Not applicable: a required point that was not measured says why; nothing else is asked of it.
    if (r.result === 'na' && blank(r.as_found)) {
      if (blank(r.na_reason)) errors.push(`${word} "${name}": say why it is not applicable`);
      continue;
    }
    if (!performed) continue;
    if (blank(r.unit)) errors.push(`${word} "${name}" needs a unit`);
    if (r.quantity && r.quantity !== 'other' && r.unit && unitsOf(r.quantity).length && !unitsOf(r.quantity).includes(r.unit)) {
      errors.push(`${word} "${name}": ${r.unit} is not a unit of ${(QUANTITIES as Record<string, { label: string }>)[r.quantity]?.label ?? r.quantity}`);
    }
    if (kind === 'calibration_point') {
      if (blank(r.as_found)) errors.push(`Reading "${r.parameter}" needs an as-found value`);
      if (input.outcome !== 'fail' && blank(r.as_left)) errors.push(`Reading "${r.parameter}" needs an as-left value`);
    } else if (kind === 'safety_test') {
      if (blank(r.as_found)) errors.push(`Test "${r.parameter}" needs the measured value`);
      if (blank(r.limit_text)) errors.push(`Test "${r.parameter}" needs the limit it is judged against`);
    } else if (blank(r.as_found)) errors.push(`Measurement "${name}" needs the value measured (or remove it)`);
    // A Pass/Fail judgement is made against a stated limit; "no limit" is recorded as N/A (information only).
    if ((r.result === 'pass' || r.result === 'fail') && blank(r.limit_text)) errors.push(`${word} "${name}" is judged ${r.result} but has no limit: enter the limit, or choose N/A`);
    // Instruments: calibration points and safety tests name the instrument that measured them (docs/24).
    if (kind !== 'check' && blank(r.instrument_id)) errors.push(`${word} "${name}": choose the instrument that measured it`);
  }
  if (performed && profile.instruments === 'required' && input.references_count < 1) {
    errors.push(profile.kind === 'safety_test' ? 'An electrical safety test needs the test instrument used, with a valid certificate' : 'Calibration needs at least one reference instrument with a valid certificate');
  }
  if (performed && profile.conformity && (input.outcome === 'pass' || input.outcome === 'fail' || input.outcome === 'pass_with_limitation') && !input.decision_rule?.trim()) {
    errors.push(profile.kind === 'safety_test' ? 'A pass/fail statement needs the decision rule from the test method' : 'A pass/fail statement needs the decision rule from the approved method');
  }
  // Post-service verification (D1): repair and PM results state whether the unit was verified after the work.
  if ((input.service_type === 'repair' || input.service_type === 'pm') && input.outcome !== 'not_performed') {
    const v = input.verification;
    if (!v) errors.push('State the post-service verification (performed, not applicable or not performed)');
    else if (v.status === 'performed' && !v.summary?.trim()) errors.push('Describe the verification performed and its result');
    else if (v.status !== 'performed' && !v.reason?.trim()) errors.push('Give the reason the verification was not performed or does not apply');
  }
  // Diagnosis / assessment (docs/23): findings and a recommendation, never a conformity statement or a repair.
  if (input.service_type === 'assessment' && input.outcome !== 'not_performed') {
    if (input.outcome !== 'measurements_only') errors.push('An assessment records findings and a recommendation; it has no pass/fail outcome');
    const a = input.assessment;
    if (!a) errors.push('State the conclusion of the assessment');
    else {
      if (a.conclusion === 'repair_recommended' && !a.recommended_work.trim()) errors.push('Describe the recommended repair');
      if (!a.limitations.trim()) errors.push('State the limitations of the assessment (what was not checked or could not be confirmed), or "None"');
    }
  }
  return [...new Set(errors)];
}

/* ---------------------------------------------------------------- numbering */

export function formatDocNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(5, '0')}`;
}
