import { renderDoc, templateContentRevision } from './docTemplates';
import { ASSESSMENT_ARRANGEMENT_LABEL, ASSESSMENT_CONCLUSION_LABEL, DOC_KIND_LABEL, OUTCOME_LABEL, type AssessmentArrangement, type AssessmentConclusion, type AssessmentFindings, SERVICE_LOCATION_LABEL, SERVICE_TYPE_LABEL, VERIFICATION_STATUS_LABEL, formatPeso, type DocKind, type Outcome, type Reading, type ServiceLocation, type ServiceType, type Verification, readingKind, serviceProfile } from '@bsp/shared';
import { sha256 } from '../auth/password';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import type { CurrentUser } from '../http/context';
import { type DocModel, type Section } from '../pdf/render';
import { has } from './access';
import { audit } from './audit';
import { saveFile } from './files';
import { clientUsersWith, notify } from './notify';
import { nextNumber } from './numbering';
import { getSettings } from './settings';

/**
 * Controlled templates. The revision label is printed on every page and stored with each issued
 * document. These are SYSTEM BASELINE templates built from public content requirements (see
 * docs/01-DECISIONS-AND-RESEARCH-BASIS.md); the provider replaces them with its approved forms.
 */
export const TEMPLATES: Record<DocKind, { key: string; revision: string }> = {
  quotation: { key: 'QTN-TPL', revision: '3' },
  calibration_certificate: { key: 'CAL-TPL', revision: '3' },
  test_report: { key: 'TST-TPL', revision: '3' },
  service_report: { key: 'SRV-TPL', revision: '3' },
  service_summary: { key: 'SUM-TPL', revision: '3' },
  receiving_slip: { key: 'RCV-TPL', revision: '3' },
  completion_acknowledgment: { key: 'ACK-TPL', revision: '3' },
};
/* Revision 2 (docs/17): identity block, headline result, kept-together signatures. Revision 1 PDFs stay as
 * issued (stored files with their SHA-256; never re-rendered). Still a reference baseline, not a company form. */
export const templateLabel = (k: DocKind) => `Template ${TEMPLATES[k].key} rev ${TEMPLATES[k].revision} · reference baseline layout, pending company approval (not an approved company form)`;

const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  if (typeof d === 'string') return d.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

export async function providerBlock(q: Queryable) {
  const s = await getSettings(q);
  return { name: s.provider_name, address: s.provider_address, contact: s.provider_contact };
}

/* ------------------------------------------------------------------ job documents */

export interface JobDocData {
  job: Record<string, any>;
  result: Record<string, any>;
  references: Record<string, any>[];
  reviewer: Record<string, any> | null;
  /** Accreditations claimed: only the scopes of the scope items that this result's readings were recorded under (D3). */
  accreditations: Record<string, any>[];
  /** Scope items (of those scopes) still in force: a reading under any other item is reported as not accredited. */
  liveItemIds: string[];
}

export async function loadJobDocData(q: Queryable, jobId: string): Promise<JobDocData> {
  const [job] = await q.query<Record<string, any>>(
    `select j.*, o.name as client_name, o.address as client_address, o.contact_phone as client_contact, s.name as site_name, s.address as site_address,
            e.serial_no, e.asset_tag, e.description as equipment_description, m.name as model, m.category, f.name as manufacturer, r.number as request_number,
            (select l.assessment_terms from request_lines l where l.id = j.request_line_id) as assessment_terms,
            (select coalesce(nullif(l.problem, ''), r.description) from request_lines l where l.id = j.request_line_id) as reported_problem
       from service_jobs j join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join client_equipment e on e.id = j.equipment_id
       join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join service_requests r on r.id = j.request_id where j.id = $1`,
    [jobId],
  );
  if (!job) throw notFound('Job');
  const [result] = await q.query<Record<string, any>>(
    `select w.*, u.full_name as performer_name, u.position_title as performer_title from work_results w join users u on u.id = w.performer_user_id
      where w.job_id = $1 and w.status = 'approved' order by w.version desc limit 1`,
    [jobId],
  );
  if (!result) throw conflict('This job has no technically reviewed result to report');
  const references = await q.query<Record<string, any>>('select * from result_reference_uses where result_id = $1 order by instrument_tag', [result.id]);
  const [reviewer] = await q.query<Record<string, any>>(
    `select t.*, u.full_name, u.position_title from technical_reviews t join users u on u.id = t.reviewer_user_id where t.result_id = $1 and t.decision = 'approve' order by t.at desc limit 1`,
    [result.id],
  );
  // D3: accreditation is claimed per measurement, never per service type. Only scopes referenced by a
  // reading's scope item are named, and the scope must still be in force on the service date.
  const itemIds = [...new Set(((result.readings ?? []) as Reading[]).map((r) => r.scope_item_id).filter((x): x is string => Boolean(x)))];
  const live = itemIds.length
    ? await q.query<{ item_id: string; scope_id: string }>(
        `select i.id as item_id, s.id as scope_id from accreditation_scope_items i join accreditation_scopes s on s.id = i.scope_id
          where i.id = any($1::uuid[]) and i.revoked_at is null and s.revoked_at is null and s.service_type = $3 and s.valid_from <= $2 and s.valid_until >= $2`,
        [itemIds, result.service_date, job.service_type],
      )
    : [];
  const scopeIds = [...new Set(live.map((l) => l.scope_id))];
  const accreditations = scopeIds.length ? await q.query<Record<string, any>>('select * from accreditation_scopes where id = any($1::uuid[]) order by body', [scopeIds]) : [];
  return { job, result, references, reviewer: reviewer ?? null, accreditations, liveItemIds: live.map((l) => l.item_id) };
}

export function jobDocKind(serviceType: string): DocKind {
  if (serviceType === 'calibration') return 'calibration_certificate';
  if (serviceType === 'electrical_safety') return 'test_report';
  return 'service_report';
}

export async function buildJobDocModel(
  q: Queryable,
  data: JobDocData,
  opts: { number: string; revision: number; draft: boolean; issuedAt: Date | null; signatory: { name: string; title: string } | null; amendment?: { reason: string; previous: string } | null },
): Promise<DocModel> {
  const { job, result, references, reviewer, accreditations, liveItemIds } = data;
  const kind = jobDocKind(job.service_type);
  const outcome = result.outcome as Outcome;
  const isCal = kind === 'calibration_certificate';
  const isTest = kind === 'test_report';
  const title = isCal
    ? outcome === 'fail' || outcome === 'not_performed'
      ? 'Calibration Report'
      : 'Calibration Certificate'
    : isTest
      ? 'Electrical Safety Test Report'
      : job.service_type === 'assessment'
        ? 'Diagnosis / Assessment Report'
        : `${SERVICE_TYPE_LABEL[job.service_type as ServiceType]} Report`;
  const assessment = job.service_type === 'assessment' ? ((result.assessment ?? null) as AssessmentFindings | null) : null;
  const terms = job.service_type === 'assessment' ? ((job.assessment_terms ?? null) as { arrangement: AssessmentArrangement; scope_conditions: string; disassembly_allowed: boolean } | null) : null;
  const readings = (result.readings ?? []) as Reading[];
  // Only readings recorded under a scope item still in force carry the accreditation (D3).
  const liveItems = new Set(liveItemIds);
  const claimed = accreditations.length > 0;
  const accredited = (r: Reading) => (r.scope_item_id && liveItems.has(r.scope_item_id) ? 'Yes' : 'No');
  const verification = (result.verification ?? null) as Verification | null;
  const parts = (result.parts ?? []) as { description: string; qty: number }[];
  const answers = (result.checklist_answers ?? []) as { key: string; label?: string; value: string }[];
  // docs/24: sections follow the service. A maintenance or repair report does not carry calibration columns or
  // empty conformity rows; a measurement taken during it is shown as such.
  const profile = serviceProfile(job.service_type);
  const instrumentCol = readings.some((r) => r.instrument_tag);
  const notApplicable = (r: Reading) => r.result === 'na' && !String(r.as_found ?? '').trim();
  const value = (r: Reading, v: string | undefined) => (notApplicable(r) ? `Not applicable: ${r.na_reason ?? ''}` : v ?? '');
  const checkResult = (r: Reading) => ({ pass: 'Within limit', fail: 'Outside limit', na: 'Not judged' })[r.result ?? 'na'] ?? '';
  const checks = readings.filter((r) => readingKind(r, job.service_type) === 'check');
  const sections: Section[] = [
    {
      heading: 'Customer and item',
      kind: 'kv',
      rows: [
        ['Customer address', job.client_address],
        ['Site', `${job.site_name}${job.site_address ? ' — ' + job.site_address : ''}`],
        ['Item description', job.equipment_description || job.category || '—'],
      ],
    },
    {
      heading: 'Service details',
      kind: 'kv',
      rows: [
        ['Location of work', `${SERVICE_LOCATION_LABEL[job.service_location as ServiceLocation]}${job.service_location === 'on_site' ? ' — ' + job.site_name : ''}`],
        ['Date received', job.received_at ? fmtDate(job.received_at) : job.service_location === 'on_site' ? 'Not applicable (on site)' : '—'],
        ['Date(s) of performance', fmtDate(result.service_date)],
        ['Service checklist / method', result.procedure_label || 'Not stated'],
        ...(profile.conformity || result.environment ? ([['Environmental conditions', result.environment || 'Not recorded']] as [string, string][]) : []),
      ],
    },
  ];
  if (job.service_type === 'repair' && job.reported_problem) sections.push({ heading: 'Reported fault', kind: 'text', text: job.reported_problem });
  if (isTest) {
    sections.push({
      heading: 'Test results',
      kind: 'table',
      columns: [
        { label: 'Test', width: 3.4 },
        { label: 'Unit', width: 1 },
        { label: 'Measured', width: 1.5, align: 'right' },
        { label: 'Limit (per method)', width: 2 },
        { label: 'Uncertainty', width: 1.4 },
        { label: 'Result', width: 1, align: 'center' },
        ...(instrumentCol ? [{ label: 'Instrument', width: 1.4 }] : []),
        ...(claimed ? [{ label: 'Accredited', width: 1.1, align: 'center' as const }] : []),
      ],
      rows: readings.map((r) => [r.parameter, r.unit, value(r, r.as_found), r.limit_text ?? '', r.uncertainty?.trim() || 'not stated', r.result ?? '', ...(instrumentCol ? [r.instrument_tag ?? ''] : []), ...(claimed ? [accredited(r)] : [])]),
      empty: 'No tests recorded',
    });
  } else if (isCal) {
    sections.push({
      heading: 'Results',
      kind: 'table',
      columns: [
        { label: 'Parameter', width: 3 },
        { label: 'Unit', width: 1.2 },
        { label: 'Nominal / setting', width: 1.6, align: 'right' },
        { label: 'As found', width: 1.5, align: 'right' },
        { label: 'As left', width: 1.5, align: 'right' },
        { label: 'Uncertainty', width: 1.5 },
        { label: 'Limit (per method)', width: 2 },
        { label: 'Result', width: 1.1, align: 'center' },
        ...(instrumentCol ? [{ label: 'Instrument', width: 1.4 }] : []),
        ...(claimed ? [{ label: 'Accredited', width: 1.1, align: 'center' as const }] : []),
      ],
      rows: readings.map((r) => [r.parameter, r.unit, r.nominal ?? '', value(r, r.as_found), r.as_left ?? '', r.uncertainty?.trim() || 'not stated', r.limit_text ?? '', r.result ?? '', ...(instrumentCol ? [r.instrument_tag ?? ''] : []), ...(claimed ? [accredited(r)] : [])]),
      empty: 'No readings recorded',
    });
  } else if (checks.length) {
    // Measurements taken during maintenance, repair, inspection or diagnosis: value, unit and any limit only.
    sections.push({
      heading: 'Measurements taken during the service',
      kind: 'table',
      columns: [
        { label: 'Measurement', width: 3.4 },
        { label: 'Value', width: 1.6, align: 'right' },
        { label: 'Unit', width: 1 },
        { label: 'Limit', width: 2 },
        { label: 'Assessment', width: 1.5, align: 'center' },
        ...(instrumentCol ? [{ label: 'Instrument', width: 1.4 }] : []),
      ],
      rows: checks.map((r) => [r.parameter, value(r, r.as_found), r.unit, r.limit_text || '—', checkResult(r), ...(instrumentCol ? [r.instrument_tag ?? ''] : [])]),
    });
  }
  if (answers.length) {
    sections.push({ heading: 'Checklist', kind: 'table', columns: [{ label: 'Item', width: 6 }, { label: 'Answer', width: 2 }], rows: answers.map((a) => [a.label ?? a.key, a.value]) });
  }
  if (terms) {
    sections.push({
      heading: 'Authorized scope of the assessment',
      kind: 'kv',
      rows: [
        ['Arrangement', ASSESSMENT_ARRANGEMENT_LABEL[terms.arrangement]],
        ['Authorized diagnostic activities', terms.scope_conditions],
        ['Disassembly', terms.disassembly_allowed ? 'Permitted within the stated scope' : 'Not permitted'],
      ],
    });
  }
  sections.push(
    { heading: assessment ? 'Findings' : profile.labels.findings, kind: 'text', text: result.findings },
    { heading: assessment ? 'Checks performed' : isCal ? 'Work performed (including adjustments)' : profile.labels.work, kind: 'text', text: result.work_performed || 'None recorded' },
  );
  if (assessment) {
    sections.push({
      heading: 'Conclusion and recommendation',
      kind: 'kv',
      rows: [
        ['Conclusion', ASSESSMENT_CONCLUSION_LABEL[assessment.conclusion as AssessmentConclusion]],
        ['Recommended work', assessment.recommended_work || 'None'],
        ['Limitations of this assessment', assessment.limitations || 'None stated'],
      ],
    });
    if (assessment.parts_needed?.length) sections.push({ heading: 'Parts needed (not supplied)', kind: 'table', columns: [{ label: 'Part', width: 6 }, { label: 'Qty', width: 1, align: 'right' }], rows: assessment.parts_needed.map((p) => [p.description, String(p.qty)]) });
  }
  if (verification) {
    sections.push({
      heading: 'Post-service verification',
      kind: 'kv',
      rows: [
        ['Verification', VERIFICATION_STATUS_LABEL[verification.status]],
        ...(verification.method?.trim() ? ([['Method / checks', verification.method]] as [string, string][]) : []),
        ...(verification.status === 'performed' ? ([['Result of verification', verification.summary ?? '']] as [string, string][]) : ([['Reason', verification.reason ?? '']] as [string, string][])),
      ],
    });
  }
  if (!assessment && String(result.limitations ?? '').trim()) sections.push({ heading: 'Limitations', kind: 'text', text: result.limitations });
  if (parts.length) sections.push({ heading: profile.parts === 'replaced' ? 'Parts replaced' : 'Parts used', kind: 'table', columns: [{ label: 'Part', width: 6 }, { label: 'Qty', width: 1, align: 'right' }], rows: parts.map((p) => [p.description, String(p.qty)]) });
  // A report of work that used no instrument does not carry an empty traceability table.
  if (profile.instruments === 'required' || references.length) sections.push({
    heading: profile.instruments === 'required' ? 'Reference instruments (metrological traceability)' : 'Test instruments used',
    kind: 'table',
    columns: [
      { label: 'Instrument', width: 3 },
      { label: 'Certificate no.', width: 2 },
      { label: 'Issued by', width: 2.5 },
      { label: 'Calibrated', width: 1.4 },
      { label: 'Valid until', width: 1.4 },
    ],
    rows: references.map((r) => [`${r.instrument_tag} — ${r.instrument_label}`, r.cert_no, r.issuer, fmtDate(r.calibration_date), fmtDate(r.effective_due)]),
    empty: 'No reference instrument used',
  });
  sections.push({
    heading: 'Recommendation',
    kind: 'kv',
    rows: [
      ...(profile.conformity || result.decision_rule ? ([['Decision rule', result.decision_rule || (outcome === 'measurements_only' ? 'No conformity statement made' : 'Not stated')]] as [string, string][]) : []),
      ['Recommendation', result.recommendation || '—'],
      ...(result.safety_concern ? ([['Safety concern reported', result.safety_concern]] as [string, string][]) : []),
      ...(job.client_agreed_interval ? ([['Calibration interval (agreed with customer)', job.client_agreed_interval]] as [string, string][]) : []),
    ],
  });
  if (opts.amendment) sections.push({ heading: 'Amendment', kind: 'kv', rows: [['Replaces', opts.amendment.previous], ['Reason / changes', opts.amendment.reason]] });

  const notes = [
    ...(assessment
      ? ['This report records the findings of a diagnosis / assessment and a recommendation only. The unit was not repaired under this service. It does not authorize repair, replacement parts or further charges: any repair is quoted and authorized separately.']
      : []),
    isCal ? 'The results relate only to the item calibrated, as received and on the date(s) stated.' : isTest ? 'The results relate only to the item tested, on the date(s) stated.' : 'The results relate only to the item serviced, on the date(s) stated.',
    'This document shall not be reproduced except in full without the written approval of the issuing provider.',
    'Measurement uncertainty is shown only where it was determined under the stated method; "not stated" means it was not reported.',
    'This document records the provider’s technical findings. It is not an authorization to use the equipment on patients: return to clinical use is decided by the customer organization.',
    ...(claimed
      ? accreditations.map(
          (a) =>
            `Accreditation: ${a.statement} (${a.body}, ${a.standard}, certificate ${a.certificate_no}). It covers only the results marked "Yes" in the Accredited column; results marked "No" are outside the accredited scope.`,
        )
      : ['No accreditation is claimed for this document.']),
    ...(verification
      ? ['Post-service verification is part of this repair / preventive maintenance service. A calibration certificate or an electrical safety test report is issued only for a separately quoted calibration or electrical safety test.']
      : []),
  ];
  return {
    title,
    number: opts.number,
    revision: opts.revision,
    draft: opts.draft,
    issuedAt: opts.issuedAt,
    provider: await providerBlock(q),
    meta: [
      ['Customer', job.client_name],
      ['Request / job', `${job.request_number} / ${job.number}`],
      ['Item', `${job.manufacturer} ${job.model}`],
      ['Serial / asset tag', `${job.serial_no}${job.asset_tag ? ' / ' + job.asset_tag : ''}`],
      ['Service', SERVICE_TYPE_LABEL[job.service_type as ServiceType]],
      ['Date(s) performed', fmtDate(result.service_date)],
      ['Date of issue', opts.issuedAt ? fmtDate(opts.issuedAt) : 'Not issued (draft)'],
      ['Result version', `v${result.version}`],
    ],
    result: {
      label: isCal ? 'Calibration outcome' : isTest ? 'Overall test result' : assessment ? 'Assessment conclusion' : 'Service outcome',
      value: assessment ? ASSESSMENT_CONCLUSION_LABEL[assessment.conclusion as AssessmentConclusion] : OUTCOME_LABEL[outcome],
      detail: [result.decision_rule ? `Decision rule: ${result.decision_rule}` : outcome === 'measurements_only' ? 'No conformity statement made.' : null, result.safety_concern ? `Safety concern reported: ${result.safety_concern}` : null].filter(Boolean).join('  ·  ') || undefined,
      tone: outcome === 'pass' ? 'pass' : outcome === 'fail' || result.safety_concern ? 'fail' : 'neutral',
    },
    sections,
    notes,
    signatures: [
      { role: 'Performed by', name: result.performer_name, detail: `${result.performer_title || 'Technician'} · ${fmtDate(result.service_date)}` },
      { role: 'Technically reviewed by', name: reviewer?.full_name ?? '', detail: reviewer ? `${reviewer.position_title || 'Reviewer'} · ${fmtDate(reviewer.at)}` : '' },
      { role: 'Authorized for issue by', name: opts.signatory?.name ?? '', detail: opts.signatory ? `${opts.signatory.title || 'Authorized signatory'} · issued in the system under a personal login` : '' },
    ],
    templateLabel: templateLabel(kind),
  };
}

/* ------------------------------------------------------------------ quotation */

export async function buildQuotationModel(q: Queryable, revisionId: string, opts: { draft: boolean; issuedAt: Date | null }): Promise<DocModel> {
  const [rev] = await q.query<Record<string, any>>(
    `select qr.*, qt.number, qt.is_variation, o.name as client_name, o.address as client_address, r.number as request_number, s.name as site_name, u.full_name as issued_by_name, u.position_title as issued_by_title
       from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join client_orgs o on o.id = qr.client_org_id join service_requests r on r.id = qt.request_id
       join sites s on s.id = r.site_id left join users u on u.id = qr.issued_by where qr.id = $1`,
    [revisionId],
  );
  if (!rev) throw notFound('Quotation');
  const lines = await q.query<Record<string, any>>('select * from quote_lines where revision_id = $1 order by position, id', [revisionId]);
  return {
    title: rev.is_variation ? 'Variation Quotation' : 'Quotation',
    number: rev.number,
    revision: rev.rev_no,
    draft: opts.draft,
    issuedAt: opts.issuedAt,
    provider: await providerBlock(q),
    meta: [
      ['Customer', rev.client_name],
      ['Address', rev.client_address],
      ['Site', rev.site_name],
      ['Reference request', rev.request_number],
      ['Date', opts.issuedAt ? fmtDate(opts.issuedAt) : 'Not issued (draft)'],
      ['Valid until', fmtDate(rev.valid_until)],
    ],
    sections: [
      {
        heading: 'Items',
        kind: 'table',
        columns: [
          { label: '#', width: 0.5, align: 'right' },
          { label: 'Description', width: 6 },
          { label: 'Qty', width: 0.8, align: 'right' },
          { label: 'Unit price', width: 1.8, align: 'right' },
          { label: 'Amount', width: 1.8, align: 'right' },
        ],
        rows: lines.map((l, i) => [String(i + 1), l.description, String(l.qty), formatPeso(Number(l.unit_price_cents)), formatPeso(Number(l.line_total_cents))]),
      },
      {
        heading: 'Totals',
        kind: 'totals',
        rows: [
          ['Subtotal', formatPeso(Number(rev.subtotal_cents))],
          ['Less discount', formatPeso(Number(rev.discount_cents))],
          [`VAT (${(rev.vat_rate_bp / 100).toFixed(2)}%)`, formatPeso(Number(rev.vat_cents))],
          ['Total (VAT inclusive)', formatPeso(Number(rev.total_cents))],
        ],
      },
      { heading: 'Scope', kind: 'text', text: rev.scope_notes || '—' },
      { heading: 'Exclusions', kind: 'text', text: rev.exclusions || '—' },
      { heading: 'Turnaround', kind: 'text', text: rev.turnaround || '—' },
      { heading: 'Terms and conditions', kind: 'text', text: rev.terms || '—' },
    ],
    notes: [
      'This quotation is not an invoice. Prices are in Philippine pesos.',
      'Work starts only after written authorization of THIS revision by the customer’s authorized approver (purchase order or signed quotation referencing this number and revision).',
      'Additional parts or services found necessary during work are quoted separately and require separate authorization.',
    ],
    signatures: [
      { role: 'Prepared and issued by', name: rev.issued_by_name ?? '', detail: rev.issued_by_title ?? '' },
      // Signing this revision is one of the accepted forms of client authorization (with a PO or written approval).
      { role: 'Accepted for the customer (authorized approver)', name: ' ', detail: 'Printed name, position and date. PO no. (if any):' },
    ],
    templateLabel: templateLabel('quotation'),
  };
}

/* ------------------------------------------------------------------ visit summary and receiving slip */

export async function buildVisitSummaryModel(q: Queryable, visitId: string, opts: { number: string; revision: number; draft: boolean; issuedAt: Date | null; signatory: { name: string; title: string } | null }): Promise<DocModel> {
  const [v] = await q.query<Record<string, any>>(
    `select v.*, o.name as client_name, o.address as client_address, s.name as site_name from visits v join client_orgs o on o.id = v.client_org_id join sites s on s.id = v.site_id where v.id = $1`,
    [visitId],
  );
  if (!v) throw notFound('Visit');
  const jobs = await q.query<Record<string, any>>(
    `select j.number, j.service_type, j.status, j.hold_reason, j.standing_outcome, e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer
       from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
      where j.visit_id = $1 order by j.number`,
    [visitId],
  );
  const tools = await q.query<Record<string, any>>(
    `select distinct r.instrument_tag, r.instrument_label, r.cert_no, r.issuer, r.effective_due
       from result_reference_uses r join work_results w on w.id = r.result_id join service_jobs j on j.id = w.job_id where j.visit_id = $1 order by r.instrument_tag`,
    [visitId],
  );
  const statusText = (j: Record<string, any>) =>
    j.standing_outcome ? `${OUTCOME_LABEL[j.standing_outcome as Outcome]}` : j.status === 'on_hold' ? `Not completed — ${String(j.hold_reason).replace(/_/g, ' ')}` : `Not completed — ${String(j.status).replace(/_/g, ' ')}`;
  return {
    title: 'Service Summary',
    number: opts.number,
    revision: opts.revision,
    draft: opts.draft,
    issuedAt: opts.issuedAt,
    provider: await providerBlock(q),
    meta: [
      ['Customer', v.client_name],
      ['Site', v.site_name],
      ['Visit', `${v.number} · planned ${fmtDate(v.planned_date)}${v.original_planned_date !== v.planned_date ? ` (originally ${fmtDate(v.original_planned_date)})` : ''}`],
      ['Date of issue', opts.issuedAt ? fmtDate(opts.issuedAt) : 'Not issued (draft)'],
    ],
    sections: [
      {
        heading: 'Equipment and status',
        kind: 'table',
        columns: [
          { label: 'Job', width: 1.6 },
          { label: 'Equipment', width: 3 },
          { label: 'Serial / tag', width: 2 },
          { label: 'Service', width: 1.6 },
          { label: 'Reviewed outcome / status', width: 3 },
        ],
        rows: jobs.map((j) => [j.number, `${j.manufacturer} ${j.model}`, `${j.serial_no}${j.asset_tag ? ' / ' + j.asset_tag : ''}`, SERVICE_TYPE_LABEL[j.service_type as ServiceType], statusText(j)]),
      },
      {
        heading: 'Test and measuring tools used',
        kind: 'table',
        columns: [
          { label: 'Instrument', width: 3 },
          { label: 'Certificate no.', width: 2 },
          { label: 'Issued by', width: 2.5 },
          { label: 'Valid until', width: 1.5 },
        ],
        rows: tools.map((t) => [`${t.instrument_tag} — ${t.instrument_label}`, t.cert_no, t.issuer, fmtDate(t.effective_due)]),
        empty: 'None recorded',
      },
    ],
    notes: [
      'Each unit’s detailed results are in its own report/certificate. Units listed as "not completed" remain open with the reason shown.',
      'This summary does not return any equipment to clinical use.',
    ],
    signatures: [{ role: 'Authorized for issue by', name: opts.signatory?.name ?? '', detail: opts.signatory?.title ?? '' }],
    templateLabel: templateLabel('service_summary'),
  };
}

export async function buildReceivingSlipModel(q: Queryable, custodyId: string, opts: { number: string; issuedAt: Date }): Promise<DocModel> {
  const [ev] = await q.query<Record<string, any>>(
    `select c.*, j.number as job_number, o.name as client_name, s.name as site_name, e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer, u.full_name as recorded_by_name
       from custody_events c join service_jobs j on j.id = c.job_id join client_orgs o on o.id = c.client_org_id join sites s on s.id = j.site_id
       join client_equipment e on e.id = c.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join users u on u.id = c.recorded_by where c.id = $1`,
    [custodyId],
  );
  if (!ev) throw notFound('Custody event');
  const label = ev.kind === 'received_from_client' ? 'Receiving / Pull-out Slip' : 'Equipment Return Slip';
  return {
    title: label,
    number: opts.number,
    revision: 0,
    draft: false,
    issuedAt: opts.issuedAt,
    provider: await providerBlock(q),
    meta: [
      ['Customer', ev.client_name],
      ['Site', ev.site_name],
      ['Job', ev.job_number],
      ['Date and time', new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ev.at))],
    ],
    sections: [
      { heading: 'Equipment', kind: 'kv', rows: [['Manufacturer / model', `${ev.manufacturer} / ${ev.model}`], ['Serial number', ev.serial_no], ['Asset tag', ev.asset_tag || '—']] },
      { heading: 'Accessories', kind: 'text', text: ev.accessories || 'None listed' },
      { heading: 'Condition', kind: 'text', text: ev.condition || 'Not described' },
      { heading: 'Notes', kind: 'text', text: ev.notes || '—' },
    ],
    notes: ['This slip records custody only. It is not a technical finding.'],
    signatures: [
      { role: ev.kind === 'received_from_client' ? 'Released by (customer)' : 'Received by (customer)', name: ev.counterparty_name, detail: '' },
      { role: 'Recorded by (provider)', name: ev.recorded_by_name, detail: '' },
    ],
    templateLabel: templateLabel('receiving_slip'),
  };
}

/* ------------------------------------------------------------------ issuance */

async function assertSignatory(q: Queryable, u: CurrentUser, kind: DocKind) {
  if (!has(u, 'documents.issue')) throw forbidden('Only an authorized signatory can issue this document');
  const [s] = await q.query(`select 1 from signatory_scopes where user_id = $1 and doc_kind = $2 and revoked_at is null`, [u.id, kind]);
  if (!s) throw forbidden(`You have no signatory scope for ${DOC_KIND_LABEL[kind]}`);
}

async function storeDocument(
  q: Queryable,
  uploadDir: string,
  u: CurrentUser,
  row: { number: string; revision: number; client_org_id: string; site_id: string; kind: DocKind; job_id?: string | null; visit_id?: string | null; quotation_revision_id?: string | null; result_id?: string | null; supersedes_id?: string | null; amendment_reason?: string | null },
  pdf: Buffer,
  issuedAt: Date,
) {
  const [doc] = await q.query<{ id: string }>(`select gen_random_uuid() as id`);
  const file = await saveFile(q, uploadDir, pdf, {
    client_org_id: row.client_org_id,
    owner_kind: 'document',
    owner_id: doc!.id,
    visibility: 'client',
    kind: row.kind,
    original_name: `${row.number}-rev${row.revision}.pdf`,
    uploaded_by: u.id,
  });
  await q.query(
    `insert into documents (id, number, revision, client_org_id, kind, template_key, template_revision, job_id, visit_id, quotation_revision_id, result_id, supersedes_id, amendment_reason, file_id, sha256, issued_by, issued_at, site_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      doc!.id,
      row.number,
      row.revision,
      row.client_org_id,
      row.kind,
      TEMPLATES[row.kind].key,
      await templateRevisionLabel(q, row.kind),
      row.job_id ?? null,
      row.visit_id ?? null,
      row.quotation_revision_id ?? null,
      row.result_id ?? null,
      row.supersedes_id ?? null,
      row.amendment_reason ?? null,
      file.id,
      file.sha256,
      u.id,
      issuedAt,
      row.site_id,
    ],
  );
  return { id: doc!.id, sha256: file.sha256 };
}

/**
 * Issue (or amend) the technical document of a reviewed job. Exactly one live document per job and
 * kind: a duplicate click hits the unique index; an amendment supersedes explicitly and keeps the
 * previous bytes.
 */
export async function issueJobDocument(q: Queryable, uploadDir: string, u: CurrentUser, jobId: string, now: Date, amendmentReason: string | null) {
  const [job] = await q.query<{ id: string; status: string; service_type: string; client_org_id: string; site_id: string; number: string; service_location: string }>(
    'select id, status, service_type, client_org_id, site_id, number, service_location from service_jobs where id = $1 for update',
    [jobId],
  );
  if (!job) throw notFound('Job');
  const kind = jobDocKind(job.service_type);
  await assertSignatory(q, u, kind);
  if (!['reviewed', 'closed'].includes(job.status)) throw conflict('Only a technically reviewed job can have its report/certificate issued');
  const data = await loadJobDocData(q, jobId);
  // Separation: a signatory who also holds a technical role never signs the result they performed.
  if (data.result.performer_user_id === u.id) throw forbidden('You performed this work; another authorized signatory issues its document');
  const [live] = await q.query<{ id: string; number: string; revision: number; result_id: string }>(`select id, number, revision, result_id from documents where job_id = $1 and kind = $2 and status = 'issued' for update`, [jobId, kind]);
  if (live && !amendmentReason) throw conflict('A document is already issued for this job; issue an amendment with a reason to change it', 'already_issued');
  if (!live && amendmentReason) throw invalid('There is no issued document to amend');
  const number = live ? live.number : await nextNumber(q, kind, now);
  const revision = live ? live.revision + 1 : 0;
  const [sig] = await q.query<{ full_name: string; position_title: string }>('select full_name, position_title from users where id = $1', [u.id]);
  const model = await buildJobDocModel(q, data, {
    number,
    revision,
    draft: false,
    issuedAt: now,
    signatory: { name: sig!.full_name, title: sig!.position_title },
    amendment: live ? { reason: amendmentReason!, previous: `${live.number} Rev ${live.revision}` } : null,
  });
  const pdf = await renderDoc(q, model);
  if (live) await q.query(`update documents set status = 'superseded', status_reason = $2, status_changed_by = $3, status_changed_at = now() where id = $1`, [live.id, `Superseded by Rev ${revision}: ${amendmentReason}`, u.id]);
  const stored = await storeDocument(q, uploadDir, u, { number, revision, client_org_id: job.client_org_id, site_id: job.site_id, kind, job_id: jobId, result_id: data.result.id, supersedes_id: live?.id ?? null, amendment_reason: amendmentReason }, pdf, now);
  await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'document_issued',$4,true,$5)`, [
    jobId,
    job.client_org_id,
    u.id,
    `${DOC_KIND_LABEL[kind]} ${number} Rev ${revision} issued${amendmentReason ? ' (amendment: ' + amendmentReason + ')' : ''}`,
    JSON.stringify({ document_id: stored.id, sha256: stored.sha256 }),
  ]);
  // Separate receipt sets (R3 / C5): this document gets its OWN documents set. An amendment replaces
  // only the set that holds the superseded revision; any other pending set (e.g. a unit return) is untouched.
  const [set] = await q.query<{ id: string }>(`insert into receipts (job_id, client_org_id, document_ids, set_kind) values ($1,$2,$3,'documents') returning id`, [jobId, job.client_org_id, [stored.id]]);
  if (live) {
    const old = await q.query<{ id: string; status: string }>(`select id, status from receipts where job_id = $1 and $2 = any(document_ids) and replaced_by_id is null for update`, [jobId, live.id]);
    for (const o of old) {
      // Undecided sets are superseded; a set already acknowledged or under concern keeps its outcome in history.
      const undecided = ['pending', 'closed_without_receipt'].includes(o.status);
      await q.query(
        `update receipts set replaced_by_id = $2, status = case when $3 then 'superseded' else status end, status_reason = case when $3 then $4 else status_reason end,
                decided_at = case when $3 then now() else decided_at end where id = $1`,
        [o.id, set!.id, undecided, `Superseded by ${number} Rev ${revision}: ${amendmentReason}`],
      );
    }
    if (old[0]) await q.query('update receipts set replaces_id = $2 where id = $1', [set!.id, old[0].id]);
  }
  await notify(q, await clientUsersWith(q, job.client_org_id, 'receiver', job.site_id), `${DOC_KIND_LABEL[kind]} issued for job ${job.number}`, `/jobs/${jobId}`, 'job', jobId, job.client_org_id);
  await audit(q, u.id, amendmentReason ? 'document.amended' : 'document.issued', 'document', stored.id, job.client_org_id, { number, revision, sha256: stored.sha256, result_id: data.result.id, template: TEMPLATES[kind] });
  return { id: stored.id, number, revision, sha256: stored.sha256 };
}

export async function issueVisitSummary(q: Queryable, uploadDir: string, u: CurrentUser, visitId: string, now: Date) {
  await assertSignatory(q, u, 'service_summary');
  const [v] = await q.query<{ client_org_id: string; site_id: string; number: string }>('select client_org_id, site_id, number from visits where id = $1 for update', [visitId]);
  if (!v) throw notFound('Visit');
  const [live] = await q.query<{ id: string; number: string; revision: number }>(`select id, number, revision from documents where visit_id = $1 and kind = 'service_summary' and status = 'issued'`, [visitId]);
  const number = live?.number ?? (await nextNumber(q, 'service_summary', now));
  const revision = live ? live.revision + 1 : 0;
  const [sig] = await q.query<{ full_name: string; position_title: string }>('select full_name, position_title from users where id = $1', [u.id]);
  const pdf = await renderDoc(q, await buildVisitSummaryModel(q, visitId, { number, revision, draft: false, issuedAt: now, signatory: { name: sig!.full_name, title: sig!.position_title } }));
  if (live) await q.query(`update documents set status = 'superseded', status_reason = 'Superseded by updated summary', status_changed_by = $2, status_changed_at = now() where id = $1`, [live.id, u.id]);
  const stored = await storeDocument(q, uploadDir, u, { number, revision, client_org_id: v.client_org_id, site_id: v.site_id, kind: 'service_summary', visit_id: visitId, supersedes_id: live?.id ?? null, amendment_reason: live ? 'Updated summary' : null }, pdf, now);
  await notify(q, await clientUsersWith(q, v.client_org_id, 'receiver', v.site_id), `Service summary issued for visit ${v.number}`, `/documents`, 'document', stored.id, v.client_org_id);
  await audit(q, u.id, 'document.issued', 'document', stored.id, v.client_org_id, { number, revision, sha256: stored.sha256, kind: 'service_summary' });
  return { id: stored.id, number, revision };
}

export async function issueQuotationDocument(q: Queryable, uploadDir: string, u: CurrentUser, revisionId: string, now: Date) {
  const [rev] = await q.query<{ client_org_id: string; number: string; rev_no: number; site_id: string }>(
    'select qr.client_org_id, qt.number, qr.rev_no, r.site_id from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join service_requests r on r.id = qt.request_id where qr.id = $1',
    [revisionId],
  );
  if (!rev) throw notFound('Quotation');
  const pdf = await renderDoc(q, await buildQuotationModel(q, revisionId, { draft: false, issuedAt: now }));
  return storeDocument(q, uploadDir, u, { number: rev.number, revision: rev.rev_no, client_org_id: rev.client_org_id, site_id: rev.site_id, kind: 'quotation', quotation_revision_id: revisionId }, pdf, now);
}

export async function issueReceivingSlip(q: Queryable, uploadDir: string, u: CurrentUser, custodyId: string, clientOrgId: string, siteId: string, jobId: string, now: Date) {
  const number = await nextNumber(q, 'receiving_slip', now);
  const pdf = await renderDoc(q, await buildReceivingSlipModel(q, custodyId, { number, issuedAt: now }));
  return storeDocument(q, uploadDir, u, { number, revision: 0, client_org_id: clientOrgId, site_id: siteId, kind: 'receiving_slip', job_id: null }, pdf, now).then(async (d) => {
    await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible, data) values ($1,$2,$3,'slip_issued',$4,true,$5)`, [jobId, clientOrgId, u.id, `Custody slip ${number}`, JSON.stringify({ document_id: d.id })]);
    return { ...d, number };
  });
}

export { sha256 };

/** Stored on each issued document: layout revision, then the company content revision used ("3.2"); "3" = code defaults. */
async function templateRevisionLabel(q: Queryable, kind: DocKind): Promise<string> {
  const n = await templateContentRevision(q, TEMPLATES[kind].key);
  return n ? `${TEMPLATES[kind].revision}.${n}` : TEMPLATES[kind].revision;
}
