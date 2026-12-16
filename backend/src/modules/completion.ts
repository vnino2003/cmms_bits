import { renderDoc } from '../core/docTemplates';
import { Hono } from 'hono';
import { z } from 'zod';
import { COMPLETION_STAGE_LABEL, COMPLETION_STATEMENT, COMPLETION_TEMPLATE, RESOLVED_RECEIPT_STATUSES, SERVICE_SHEET_STATEMENT, SERVICE_SHEET_TEMPLATE, SERVICE_TYPE_LABEL, SIGNED_COPY_CHANNELS, jobLifecycle, manilaDate, type CompletionStage, type LifecycleInfo, type ReceiptStatus, type ServiceType } from '@bsp/shared';
import { sha256 } from '../auth/password';
import { assertInScope, has, ownJobsSql, requirePerm, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { providerBlock } from '../core/documents';
import { saveFile } from '../core/files';
import { notify, providerUsersWith } from '../core/notify';
import { nextNumber } from '../core/numbering';
import { getSettings, type Settings } from '../core/settings';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';

import { deliveryInfo } from './deliveries';
import { sheetPlanningProblems } from '../core/visitPlanning';
import { acknowledgeFromCompletion } from './receipts';

/*
 * SIGNED CLIENT COMPLETION EVIDENCE (docs/09 §5) — the normal closure requirement.
 *  1. Technical work reviewed, report/certificate issued, workshop unit returned.
 *  2. The system generates a completion form from stored records for one or more jobs of one request
 *     and site: units, exact document numbers/revisions/hashes, return slips. Its content is frozen
 *     and hashed; the PDF is stored.
 *  3. An authorized client representative signs the paper; staff upload the COMPLETE scan.
 *  4. A different authorized person reviews it. Upload alone is never approval.
 *  5. Only accepted evidence of a form that still matches the current documents satisfies closure.
 * The signed statement confirms receipt/completion facts only: never technical safety, acceptance of
 * results or clinical release. Accepting it acknowledges exactly the receipt sets listed on the form.
 */

interface FormJob {
  job_id: string;
  job_number: string;
  unit: string;
  service_type: string;
  service_location: string;
  documents: { id: string; number: string; revision: number; kind: string; sha256: string }[];
  return_slips: { id: string; number: string; revision: number; sha256: string; receipt_id: string | null; returned_at: string | null; accessories: string; condition: string }[];
  receipt_ids: string[];
}
/** docs/28: what a service sheet lists. Printed before the visit; no document, result or report is on it. */
interface SheetJob { job_id: string; job_number: string; unit: string; serial_no: string; asset_tag: string; service_type: string; service_location: string; scope: string; checklist: string; technician: string }
export interface SheetContent { form_number: string; kind: 'service_sheet'; template: string; client: string; site: string; site_address: string; request_number: string; visit: { id: string; number: string; planned_date: string | null } | null; generated_at: string; jobs: SheetJob[]; statement: string }
export interface FormContent {
  form_number: string;
  template: string;
  client: string;
  site: string;
  request_number: string;
  generated_at: string;
  jobs: FormJob[];
  statement: string;
}

/** What the form must list for a job NOW: live issued report/certificate and the current return slip(s). */
async function currentDeliverables(q: Queryable, jobId: string) {
  const documents = await q.query<{ id: string; number: string; revision: number; kind: string; sha256: string }>(
    `select id, number, revision, kind, sha256 from documents where job_id = $1 and status = 'issued' and kind in ('calibration_certificate','test_report','service_report') order by number`,
    [jobId],
  );
  const slips = await q.query<{ id: string; number: string; revision: number; sha256: string; receipt_id: string; returned_at: Date | null; accessories: string; condition: string }>(
    `select d.id, d.number, d.revision, d.sha256, r.id as receipt_id, ce.at as returned_at, ce.accessories, ce.condition
       from receipts r join documents d on d.id = any(r.document_ids) left join custody_events ce on ce.id = r.custody_event_id
      where r.job_id = $1 and r.set_kind = 'unit_return' and r.status not in ('superseded','withdrawn') and d.status = 'issued' order by ce.at`,
    [jobId],
  );
  const docSets = await q.query<{ id: string; document_ids: string[] }>(`select id, document_ids from receipts where job_id = $1 and set_kind <> 'unit_return' and status not in ('superseded','withdrawn')`, [jobId]);
  const docIds = new Set(documents.map((d) => d.id));
  // Only sets whose every member is on the form (receipt boundaries are never widened).
  const receipt_ids = [...docSets.filter((s) => s.document_ids.length && s.document_ids.every((d) => docIds.has(d))).map((s) => s.id), ...slips.map((s) => s.receipt_id)];
  return {
    documents,
    return_slips: slips.map((s) => ({ ...s, returned_at: s.returned_at ? new Date(s.returned_at).toISOString() : null })),
    receipt_ids,
  };
}

/** A form is current for a job when its listed documents and slips are exactly the job's live ones. */
function sameDeliverables(listed: FormJob, now: Awaited<ReturnType<typeof currentDeliverables>>) {
  const a = listed.documents.map((d) => `${d.id}:${d.revision}`).sort().join();
  const b = now.documents.map((d) => `${d.id}:${d.revision}`).sort().join();
  const c = listed.return_slips.map((d) => d.id).sort().join();
  const d = now.return_slips.map((s) => s.id).sort().join();
  return a === b && c === d;
}

/** Receipt sets that still block closure (moved from jobs.ts; same wording). */
export async function receiptClosureGaps(q: Queryable, jobId: string): Promise<string[]> {
  const sets = await q.query<{ set_kind: string; status: string; docs: string | null }>(
    `select r.set_kind, r.status, (select string_agg(d.number || ' Rev ' || d.revision, ', ') from documents d where d.id = any(r.document_ids)) as docs
       from receipts r where r.job_id = $1 order by r.requested_at`,
    [jobId],
  );
  if (!sets.length) return ['Client receipt of the issued report/certificate (or a recorded closure-without-receipt exception)'];
  const out: string[] = [];
  for (const s of sets) {
    if (RESOLVED_RECEIPT_STATUSES.includes(s.status as ReceiptStatus)) continue;
    const what = s.set_kind === 'unit_return' ? `Unit return receipt (slip ${s.docs ?? ''})` : `Receipt of ${s.docs ?? 'documents'}`;
    out.push(s.status === 'concern_raised' ? `${what}: the client raised a concern; resolve it, then close with a recorded exception if needed` : `${what} (or a recorded closure-without-receipt exception)`);
  }
  return out;
}

/*
 * docs/28 / docs/34 — which signed client evidence acknowledges the work, per job:
 *  - 'none': hospital-connected case where the company does not also require a provider-signed record (the hospital's
 *    own receipt decides; a provider sheet never substitutes for it);
 *  - 'service_sheet': the signed Service Sheet of the visit (every other job).
 * The generic "completion form" (earlier process) is retired: it is never required and never generated again. A job
 * that already has an ACCEPTED one keeps it as its work acknowledgment (history is honoured, not re-asked).
 */
export type EvidencePath = 'service_sheet' | 'none';
export async function evidencePath(q: Queryable, jobId: string, s?: Settings): Promise<EvidencePath> {
  const settings = s ?? (await getSettings(q));
  const [j] = await q.query<{ channel: string }>('select sr.channel from service_jobs j join service_requests sr on sr.id = j.request_id where j.id = $1', [jobId]);
  if (j?.channel === 'hospital_integration' && !settings.integrated_closure_requires_signed_form) return 'none';
  return 'service_sheet';
}

/** An accepted completion form of the earlier process on this job (history that already acknowledges the work). */
export async function legacyAcknowledgment(q: Queryable, jobId: string): Promise<{ id: string; number: string; file_id: string } | null> {
  const [f] = await q.query<{ id: string; number: string; file_id: string }>(
    `select f.id, f.number, f.file_id from completion_forms f join completion_form_jobs fj on fj.form_id = f.id
      where fj.job_id = $1 and f.kind = 'completion' and f.status = 'accepted' order by f.accepted_at desc nulls last limit 1`,
    [jobId],
  );
  return f ?? null;
}

type SheetRow = { id: string; number: string; status: string; file_id: string; generated_at: Date; content: SheetContent };
type EvidenceRow = { id: string; file_id: string; status: string; uploaded_by: string; uploaded_by_id: string; uploaded_at: Date; received_via: string; review_note: string | null; reviewed_by: string | null; signer_name: string; signed_date: string };
const EVIDENCE_SQL = `select e.id, e.file_id, e.status, uu.full_name as uploaded_by, e.uploaded_by as uploaded_by_id, e.uploaded_at, e.received_via, e.review_note, ru.full_name as reviewed_by, e.signer_name, e.signed_date::text as signed_date
       from completion_evidence e join users uu on uu.id = e.uploaded_by left join users ru on ru.id = e.reviewed_by where e.form_id = $1`;

/** The job's service sheets: the open one (with its latest evidence) and the newest accepted one (with any correction since). */
async function sheetState(q: Queryable, jobId: string) {
  const sheets = await q.query<SheetRow>(
    `select f.id, f.number, f.status, f.file_id, f.generated_at, f.content from completion_forms f join completion_form_jobs fj on fj.form_id = f.id
      where fj.job_id = $1 and f.kind = 'service_sheet' and f.status <> 'void' order by f.generated_at desc, f.number desc`,
    [jobId],
  );
  const open = sheets.find((f) => f.status === 'open') ?? null;
  const [openEvidence] = open ? await q.query<EvidenceRow>(`${EVIDENCE_SQL} order by e.uploaded_at desc limit 1`, [open.id]) : [];
  const accepted = sheets.find((f) => f.status === 'accepted') ?? null;
  let acceptedEvidence: EvidenceRow | undefined;
  let clarification: { form_id: string; form_number: string; result_version: number; corrected_at: Date; decided: boolean; changes_acknowledged_work: boolean | null; note: string | null } | null = null;
  if (accepted) {
    [acceptedEvidence] = await q.query<EvidenceRow>(`${EVIDENCE_SQL} and e.status = 'accepted' order by e.reviewed_at desc limit 1`, [accepted.id]);
    // A result version after a return for correction, submitted after the signed copy was uploaded or on a later day than
    // the client signed: the signature covers the work as written on the sheet, not the correction. The Service manager
    // decides what that means. (A correction already on record when the sheet was signed and uploaded is covered by it.)
    const [corr] = acceptedEvidence
      ? await q.query<{ version: number; submitted_at: Date }>(
          `select version, submitted_at from work_results where job_id = $1 and version > 1 and (submitted_at > $3 or submitted_at >= (($2::date + 1)::timestamp at time zone 'Asia/Manila')) order by version desc limit 1`,
          [jobId, acceptedEvidence.signed_date, acceptedEvidence.uploaded_at],
        )
      : [];
    if (corr) {
      const [d] = await q.query<{ changes_acknowledged_work: boolean; note: string }>('select changes_acknowledged_work, note from service_sheet_clarifications where form_id = $1 and job_id = $2 and result_version = $3', [accepted.id, jobId, corr.version]);
      clarification = { form_id: accepted.id, form_number: accepted.number, result_version: corr.version, corrected_at: corr.submitted_at, decided: Boolean(d), changes_acknowledged_work: d?.changes_acknowledged_work ?? null, note: d?.note ?? null };
    }
  }
  return { open, openEvidence: openEvidence ?? null, accepted, acceptedEvidence: acceptedEvidence ?? null, clarification };
}

/** What still blocks the work-acknowledgment requirement on the service-sheet path (empty = satisfied). */
async function sheetGaps(q: Queryable, jobId: string): Promise<string[]> {
  const s = await sheetState(q, jobId);
  if (s.openEvidence?.status === 'submitted') return [`Signed service sheet ${s.open!.number}: waiting for review by a person who did not upload it (upload alone is not approval)`];
  if (s.accepted && !s.clarification) return [];
  if (!s.accepted && !s.open && (await legacyAcknowledgment(q, jobId))) return [];
  if (s.accepted && s.clarification && !s.clarification.decided) return [`Results were corrected (v${s.clarification.result_version}) after the client signed ${s.accepted.number}: the Service manager records whether the correction changes the work the client acknowledged`];
  if (s.accepted && s.clarification?.decided && !s.clarification.changes_acknowledged_work) return [];
  const x = await signatureException(q, jobId);
  const why = s.accepted
    ? `The correction changes the acknowledged work: a new signed service sheet is needed (${s.accepted.number} stays as signed)`
    : x?.status === 'approved'
      ? `No client signature (exception approved by ${x.decided_by}: ${x.reason}): upload the signed service sheet if it is obtained later, or close with a recorded exception`
      : 'Signed service sheet, reviewed and accepted (or close with an authorized exception)';
  if (s.openEvidence?.status === 'returned') return [`${why}: the uploaded copy of ${s.open!.number} was returned for correction`];
  return [why];
}

/**
 * Issued documents on the service-sheet path: delivered (sent from Messages, or a recorded receipt) — and, only when the
 * company requires it, acknowledged as received. Sent is never treated as received. A client concern always blocks.
 */
async function documentFollowUpGaps(q: Queryable, jobId: string, s: Settings): Promise<string[]> {
  const out: string[] = [];
  const sets = await q.query<{ set_kind: string; status: string; document_ids: string[]; docs: string | null }>(
    `select r.set_kind, r.status, r.document_ids, (select string_agg(d.number || ' Rev ' || d.revision, ', ') from documents d where d.id = any(r.document_ids)) as docs
       from receipts r where r.job_id = $1 and r.status not in ('superseded','withdrawn') order by r.requested_at`,
    [jobId],
  );
  for (const x of sets) if (x.status === 'concern_raised') out.push(`${x.set_kind === 'unit_return' ? 'Returned unit' : `Receipt of ${x.docs ?? 'documents'}`}: the client raised a concern; resolve it, then close with a recorded exception if needed`);
  const docs = await q.query<{ id: string; number: string; revision: number; file_id: string }>(
    `select id, number, revision, file_id from documents where job_id = $1 and status = 'issued' and kind in ('calibration_certificate','test_report','service_report') order by number`,
    [jobId],
  );
  for (const d of docs) {
    const name = `${d.number} Rev ${d.revision}`;
    const set = sets.find((x) => x.set_kind !== 'unit_return' && x.document_ids.includes(d.id));
    const received = Boolean(set && RESOLVED_RECEIPT_STATUSES.includes(set.status as ReceiptStatus));
    if (s.document_receipt_required_for_closure) {
      if (!received && set?.status !== 'concern_raised') out.push(`Receipt of ${name}: the company requires the client's confirmation (or a recorded closure-without-receipt exception)`);
      continue;
    }
    if (!s.document_delivery_required_for_closure || received) continue;
    const m = await dispatchStatus(q, d.id, d.file_id);
    if (m === 'sent') continue;
    out.push(m === 'queued' ? `${name} is in the outbox but not sent yet` : m === 'failed' ? `${name}: the e-mail failed — send it again or record another delivery (a failed message is not sent)` : `Send ${name} to the client (company e-mail) or record how it was delivered (hand-over, courier, other)`);
  }
  // docs/34: a returned unit is acknowledged by the signed return form (unitReturnGaps), never by a second receipt.
  return out;
}

/**
 * docs/30: an issued revision counts as delivered when the company e-mail says `sent` or a delivery made another way
 * (hand-over, external e-mail, courier, other) is recorded. Queued and failed e-mail never count. Never "received".
 */
async function dispatchStatus(q: Queryable, docId: string, _fileId: string): Promise<'sent' | 'queued' | 'failed' | null> {
  const s = (await deliveryInfo(q, docId)).state;
  return s === 'sent' || s === 'recorded' || s === 'received' ? 'sent' : s === 'none' ? null : s;
}

type JobFacts = { status: string; service_location: string; channel: string; assignee_user_id: string | null };
const jobFacts = async (q: Queryable, jobId: string) =>
  (await q.query<JobFacts>('select j.status, j.service_location, sr.channel, j.assignee_user_id from service_jobs j join service_requests sr on sr.id = j.request_id where j.id = $1', [jobId]))[0];

/**
 * docs/28 §2a: the default standalone ON-SITE job needs the client-signed Service Sheet uploaded before the technician
 * submits results. Workshop jobs (the client is not present during the work) and connected cases are not gated; the
 * earlier completion-form process keeps its own rules.
 */
export async function sheetGateApplies(q: Queryable, jobId: string, s?: Settings): Promise<boolean> {
  const j = await jobFacts(q, jobId);
  if (!j || j.service_location !== 'on_site' || j.channel === 'hospital_integration') return false;
  if (await legacyAcknowledgment(q, jobId)) return false;
  return (await evidencePath(q, jobId, s)) === 'service_sheet';
}

export type SignatureException = { id: string; status: 'requested' | 'approved' | 'declined'; reason_kind: string; reason: string; contact_name: string; requested_by: string; requested_by_id: string; requested_at: Date; decided_by: string | null; decided_at: Date | null; decision_note: string | null };
/** The job's latest signature exception (requested, approved or declined), if any. */
export async function signatureException(q: Queryable, jobId: string): Promise<SignatureException | null> {
  const [x] = await q.query<SignatureException>(
    `select x.id, x.status, x.reason_kind, x.reason, x.contact_name, ru.full_name as requested_by, x.requested_by as requested_by_id, x.requested_at, du.full_name as decided_by, x.decided_at, x.decision_note
       from signature_exceptions x join users ru on ru.id = x.requested_by left join users du on du.id = x.decided_by where x.job_id = $1 order by x.requested_at desc limit 1`,
    [jobId],
  );
  return x ?? null;
}

/**
 * Why the technician cannot submit yet on a gated job (null = may submit). A signed scan on this job's service sheet
 * that is waiting for review or accepted satisfies it — upload is the prerequisite, not prior acceptance. A returned
 * scan, a removed file, a generic attachment or a sheet that was only printed does not. An approved signature
 * exception lets the work be submitted, but is never counted as signed evidence.
 */
export async function submissionSheetGap(q: Queryable, jobId: string): Promise<string | null> {
  if (!(await sheetGateApplies(q, jobId))) return null;
  const [ok] = await q.query(
    `select 1 from completion_evidence e join completion_forms f on f.id = e.form_id join completion_form_jobs fj on fj.form_id = f.id join files fl on fl.id = e.file_id
      where fj.job_id = $1 and f.kind = 'service_sheet' and f.status <> 'void' and e.status in ('submitted','accepted') and fl.removed_at is null and fl.size_bytes > 0 limit 1`,
    [jobId],
  );
  if (ok) return null;
  const x = await signatureException(q, jobId);
  if (x?.status === 'approved') return null;
  const s = await sheetState(q, jobId);
  if (x?.status === 'requested') return 'Waiting for the Service manager to decide on the signature exception you asked for (or upload the signed Service Sheet)';
  if (s.open && s.openEvidence?.status === 'returned') return `The signed Service Sheet ${s.open.number} was returned for correction (${s.openEvidence.review_note ?? ''}): upload a corrected signed copy before submitting`;
  return s.open
    ? `Upload the client-signed Service Sheet ${s.open.number} before submitting the results (save draft stays available). If the client representative cannot sign, ask for an authorized exception.`
    : 'No Service Sheet has been prepared for this job yet: the office (Service coordinator) prepares and prints it before the visit. Your entries are saved as a draft; once the client representative signs the sheet, upload it here. If the client representative cannot sign, ask for an authorized exception.';
}

/**
 * Workshop return (docs/28 §4, docs/34): the client-signed return/hand-over form IS the client's acknowledgment of the
 * unit — the scan attached to the delivery (or to the direct return) in Equipment intake & return. Nothing else is
 * asked: no receipt set, no second signature. A unit-return receipt set resolved under the earlier process also counts.
 */
export type UnitReturnInfo = {
  state: 'not_received' | 'at_workshop' | 'on_the_way' | 'returned';
  at: Date | null; handed_to: string | null; slip: { id: string; number: string } | null;
  signed_form: { file_id: string; source: 'delivery' | 'return' } | null; earlier_receipt: boolean;
  movement: { id: string; number: string; status: string; jobs: string[] } | null; concern: boolean;
};
export async function unitReturnInfo(q: Queryable, jobId: string): Promise<UnitReturnInfo> {
  const [last] = await q.query<{ id: string; kind: string; at: Date; counterparty_name: string; evidence_file_id: string | null }>(
    'select id, kind, at, counterparty_name, evidence_file_id from custody_events where job_id = $1 order by at desc, created_at desc limit 1',
    [jobId],
  );
  // The return delivery of this job: the delivered one at the hand-over time, else the open one.
  const [mv] = await q.query<{ id: string; number: string; status: string; handover_evidence_file_id: string | null; handover_at: Date | null; jobs: string[] }>(
    `select m.id, m.number, m.status, m.handover_evidence_file_id, m.handover_at,
            (select array_agg(j2.number order by j2.number) from unit_movement_jobs x join service_jobs j2 on j2.id = x.job_id where x.movement_id = m.id) as jobs
       from unit_movement_jobs mj join unit_movements m on m.id = mj.movement_id
      where mj.job_id = $1 and m.direction = 'delivery' and m.status <> 'cancelled'
      order by (m.status = 'delivered' and m.handover_at = $2) desc, m.created_at desc limit 1`,
    [jobId, last?.at ?? null],
  );
  const movement = mv ? { id: mv.id, number: mv.number, status: mv.status, jobs: mv.jobs ?? [] } : null;
  const base = { at: null, handed_to: null, slip: null, signed_form: null, earlier_receipt: false, movement, concern: false };
  if (!last) return { ...base, state: 'not_received' };
  if (last.kind !== 'returned_to_client') return { ...base, state: last.kind === 'dispatched_to_client' ? 'on_the_way' : 'at_workshop' };
  const [set] = await q.query<{ status: string; slip_id: string | null; slip: string | null }>(
    `select r.status, d.id as slip_id, d.number as slip from receipts r left join documents d on d.id = r.document_ids[1]
      where r.custody_event_id = $1 and r.set_kind = 'unit_return' order by r.requested_at desc limit 1`,
    [last.id],
  );
  const fromDelivery = mv && mv.status === 'delivered' && mv.handover_at && new Date(mv.handover_at).getTime() === new Date(last.at).getTime() ? mv.handover_evidence_file_id : null;
  const signed = last.evidence_file_id ? { file_id: last.evidence_file_id, source: 'return' as const } : fromDelivery ? { file_id: fromDelivery, source: 'delivery' as const } : null;
  return {
    ...base, state: 'returned', at: last.at, handed_to: last.counterparty_name,
    slip: set?.slip_id ? { id: set.slip_id, number: set.slip! } : null,
    signed_form: signed, earlier_receipt: Boolean(set && RESOLVED_RECEIPT_STATUSES.includes(set.status as ReceiptStatus)), concern: set?.status === 'concern_raised',
  };
}

export async function unitReturnGaps(q: Queryable, jobId: string): Promise<string[]> {
  const r = await unitReturnInfo(q, jobId);
  if (r.state !== 'returned' || r.signed_form || r.earlier_receipt || r.concern) return [];
  return [`Signed return form: attach the client-signed hand-over ${r.movement?.status === 'delivered' ? `to delivery ${r.movement.number}` : ''} (Equipment intake & return › Signed return form)`.replace('  ', ' ')];
}

/** Workshop jobs: a service sheet is optional; a scan someone uploaded is still reviewed before closure. */
async function workshopSheetGaps(q: Queryable, jobId: string): Promise<string[]> {
  const s = await sheetState(q, jobId);
  if (s.openEvidence?.status === 'submitted') return [`Signed service sheet ${s.open!.number}: waiting for review by a person who did not upload it`];
  return [];
}

/** Everything that blocks NORMAL closure besides review/issue/return, for this job's evidence path. */
export async function closureGaps(q: Queryable, jobId: string): Promise<string[]> {
  const s = await getSettings(q);
  const path = await evidencePath(q, jobId, s);
  if (path === 'none') return receiptClosureGaps(q, jobId);
  const j = await jobFacts(q, jobId);
  // Connected case: the hospital's receipt stays required as before; the signed sheet is in addition, never instead.
  if (j?.channel === 'hospital_integration')
    return [...(await receiptClosureGaps(q, jobId)), ...(j.service_location === 'on_site' ? await sheetGaps(q, jobId) : [...(await unitReturnGaps(q, jobId)), ...(await workshopSheetGaps(q, jobId))])];
  const follow = await documentFollowUpGaps(q, jobId, s);
  if (j?.service_location !== 'on_site') return [...follow, ...(await unitReturnGaps(q, jobId)), ...(await workshopSheetGaps(q, jobId))];
  return [...follow, ...(await sheetGaps(q, jobId))];
}

/*
 * docs/27 — where a job stands on service completion, DERIVED from its records each time it is asked:
 * job status, issued documents, custody (workshop only), receipt sets, completion forms and their evidence.
 * Nothing here is stored, so it can never disagree with the records it summarizes.
 */
export interface CompletionState {
  stage: CompletionStage | null;
  label: string;
  /** Who moves next, in words; `role` lets each screen say "you". */
  owner: string;
  role: 'technician' | 'coordinator' | 'manager' | 'reviewer' | 'signatory' | 'none';
  blockers: string[];
  connected: boolean;
  signed_form_required: boolean;
  primary_uploader: { id: string; name: string } | null;
  /** docs/28: which signed evidence this job uses, and its life stage (technician's part versus job closure). */
  path: EvidencePath;
  lifecycle: LifecycleInfo | null;
  /** follow_up detail: a clarification decision (manager) or document delivery/receipt (coordinator). */
  follow: 'clarification' | 'documents' | 'exception' | null;
  /** docs/28 §2a: a request or approval to submit without the client's signature (never signed evidence). */
  signature_exception: SignatureException | null;
  /** docs/28 §2a: true when the technician must upload the signed sheet before submitting (standalone on-site). */
  sheet_gate: boolean;
  /** An accepted completion form of the earlier process that already acknowledges this job's work (history). */
  legacy_ack: string | null;
  clarification: { form_id: string; form_number: string; result_version: number; corrected_at: Date; decided: boolean; changes_acknowledged_work: boolean | null; note: string | null } | null;
  form: { id: string; number: string; status: string; file_id: string; stale: boolean; generated_at: Date; jobs: string[]; kind?: 'service_sheet' | 'completion' } | null;
  evidence: { id: string; file_id: string; status: string; uploaded_by: string; uploaded_by_id: string; uploaded_at: Date; received_via: string; review_note: string | null; reviewed_by: string | null; signer_name: string; signed_date: string } | null;
}

export async function completionState(q: Queryable, jobId: string): Promise<CompletionState> {
  const path = await evidencePath(q, jobId);
  const [j] = await q.query<{ status: string; service_location: string; channel: string; issued: boolean; outcome: string | null }>(
    `select j.status, j.service_location, sr.channel,
            exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as issued,
            (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as outcome
       from service_jobs j join service_requests sr on sr.id = j.request_id where j.id = $1`,
    [jobId],
  );
  const lifecycle = j ? jobLifecycle(j.status, { issued: j.issued, outcome: j.outcome }) : null;
  const out = await sheetCompletionState(q, jobId, path);
  return { ...out, path, lifecycle, sheet_gate: await sheetGateApplies(q, jobId) };
}

const SHEET_LABEL: Partial<Record<CompletionStage, string>> = {
  form_to_prepare: 'Service sheet to prepare',
  awaiting_signed_copy: 'Awaiting signed service sheet',
  returned: 'Signed sheet returned',
  for_review: 'Signed Service Sheet review',
};

/** docs/28: the service-sheet path. Evidence moves on its own, before or after technical review and issuance. */
async function sheetCompletionState(q: Queryable, jobId: string, path: EvidencePath = 'service_sheet'): Promise<CompletionState> {
  const [j] = await q.query<{ status: string; service_location: string; assignee_user_id: string | null; assignee_name: string | null; channel: string; issued: boolean; outcome: string | null }>(
    `select j.status, j.service_location, j.assignee_user_id, au.full_name as assignee_name, sr.channel,
            exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as issued,
            (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as outcome
       from service_jobs j join service_requests sr on sr.id = j.request_id left join users au on au.id = j.assignee_user_id where j.id = $1`,
    [jobId],
  );
  const connected = j?.channel === 'hospital_integration';
  const primary = j?.assignee_user_id ? { id: j.assignee_user_id, name: j.assignee_name ?? '' } : null;
  const base = { connected, signed_form_required: j?.service_location === 'on_site' && path === 'service_sheet', primary_uploader: primary, form: null, evidence: null, follow: null, clarification: null, signature_exception: null, sheet_gate: false, legacy_ack: null } as const;
  const st = (stage: CompletionStage | null, owner: string, role: CompletionState['role'], blockers: string[], extra: Partial<CompletionState> = {}): CompletionState => ({ ...base, path, lifecycle: null, stage, label: stage ? SHEET_LABEL[stage] ?? COMPLETION_STAGE_LABEL[stage] : 'Not applicable', owner, role, blockers, ...extra });
  if (!j || j.status === 'cancelled') return st(null, '', 'none', []);
  if (j.status === 'closed' || j.status === 'closed_with_exception') {
    // A closed job still shows the signed sheet it was closed with (progress and history read it).
    const done = await sheetState(q, jobId);
    const f0 = done.accepted ?? done.open;
    const form = f0 ? { id: f0.id, number: f0.number, status: f0.status, file_id: f0.file_id, stale: false, generated_at: f0.generated_at, jobs: f0.content.jobs.map((x) => x.job_number), kind: 'service_sheet' as const } : null;
    return st('closed', '', 'none', [], { label: j.status === 'closed' ? 'Closed' : 'Closed with an exception (not client-signed)', form, evidence: done.acceptedEvidence ?? done.openEvidence, signature_exception: await signatureException(q, jobId) });
  }

  const s = await sheetState(q, jobId);
  const ready = await readinessGaps(q, jobId);
  const settings = await getSettings(q);
  const workshop = j.service_location !== 'on_site';
  const follow = [
    ...(connected ? await receiptClosureGaps(q, jobId) : await documentFollowUpGaps(q, jobId, settings)),
    ...(workshop ? await unitReturnGaps(q, jobId) : []),
  ];
  const life = jobLifecycle(j.status, { issued: j.issued, outcome: j.outcome });
  const others = [...ready.map((g) => `Waiting for: ${g}`), ...follow];
  const exception = await signatureException(q, jobId);
  const sheetOut = (f: SheetRow | null) => (f ? { id: f.id, number: f.number, status: f.status, file_id: f.file_id, stale: false, generated_at: f.generated_at, jobs: f.content.jobs.map((x) => x.job_number), kind: 'service_sheet' as const } : null);
  const backup = primary ? `${primary.name} (technician) · backup: Service coordinator` : 'Service coordinator';

  // 1. Signed evidence: actionable whatever the technical state is.
  if (s.openEvidence?.status === 'submitted')
    return st('for_review', `Service manager (not ${s.openEvidence.uploaded_by}, who uploaded it)`, 'manager', [`Signed ${s.open!.number} waiting for review (upload alone is not approval)`, ...others], { form: sheetOut(s.open), evidence: s.openEvidence });
  if (s.open && s.openEvidence?.status === 'returned')
    return st('returned', `${s.openEvidence.uploaded_by} (uploaded it) · backup: Service coordinator`, s.openEvidence.uploaded_by_id === j.assignee_user_id ? 'technician' : 'coordinator', [`Returned by ${s.openEvidence.reviewed_by ?? 'the reviewer'}: ${s.openEvidence.review_note ?? ''}`, ...others], { form: sheetOut(s.open), evidence: s.openEvidence });
  const clar = s.clarification;
  if (s.accepted && clar && !clar.decided)
    return st('follow_up', 'Service manager', 'manager', [`Results were corrected (v${clar.result_version}) after the client signed ${s.accepted.number}: record whether the correction changes the work the client acknowledged`, ...others], { form: sheetOut(s.accepted), evidence: s.acceptedEvidence, follow: 'clarification', clarification: clar, label: 'Corrected after signing · decision needed' });
  if (exception?.status === 'requested')
    return st('follow_up', `Service manager (not ${exception.requested_by}, who asked)`, 'manager', [`Signature exception asked by ${exception.requested_by}: ${exception.reason}`, ...others], { form: sheetOut(s.open ?? s.accepted), evidence: s.openEvidence, follow: 'exception', signature_exception: exception, label: 'Signature exception to decide' });
  // Workshop: the client was not present during the work; the unit's hand-over acknowledges the return instead.
  const legacy = s.accepted || s.open ? null : await legacyAcknowledgment(q, jobId);
  const satisfied = workshop || path === 'none' || Boolean(legacy) || Boolean(s.accepted && (!clar || !clar.changes_acknowledged_work));
  if (!satisfied) {
    const why = s.accepted
      ? [`The correction changes the work acknowledged on ${s.accepted.number}: a new signed service sheet is needed`]
      : exception?.status === 'approved'
        ? [`No client signature: exception approved by ${exception.decided_by} (${exception.reason}). Upload the signed sheet if obtained later, or close with a recorded exception`]
        : [];
    const approvedException = exception?.status === 'approved' && !s.accepted;
    if (s.open) return st('awaiting_signed_copy', approvedException ? 'Service coordinator (signed sheet obtained later) · or Service manager (exception closure)' : backup, approvedException ? 'coordinator' : primary ? 'technician' : 'coordinator', [...why, `Client representative signs ${s.open.number}; the complete scan is uploaded`, ...others], { form: sheetOut(s.open), evidence: s.openEvidence, clarification: clar, signature_exception: exception });
    return st('form_to_prepare', 'Service coordinator (prepares and prints it before the visit)', 'coordinator', [...why, 'No service sheet has been prepared for this job', ...others], { form: sheetOut(s.accepted), clarification: clar, signature_exception: exception });
  }
  // 2. Evidence accepted: what else normal closure needs.
  const extra = { form: sheetOut(s.accepted ?? s.open), evidence: s.acceptedEvidence ?? s.openEvidence, clarification: clar, signature_exception: exception, legacy_ack: legacy ? legacy.number : null };
  if (ready.length) {
    const first = ready[0]!;
    const who: [string, CompletionState['role']] = first.startsWith('technical') ? [life.owner || 'Technical reviewer', life.key === 'submitted' ? 'reviewer' : 'technician'] : first.startsWith('issued') ? ['Authorized signatory', 'signatory'] : ['Service coordinator (return of the unit)', 'coordinator'];
    return st('not_ready', who[0], who[1], others, { ...extra, label: life.label });
  }
  if (follow.length) return st('follow_up', connected ? 'Service coordinator (receipt is confirmed in the hospital system)' : 'Service coordinator', 'coordinator', follow, { ...extra, label: 'Office follow-up', follow: 'documents' });
  return st('ready_to_close', 'Service manager', 'manager', [], extra);
}

async function loadForm(q: Queryable, u: CurrentUser, id: string, lock = false) {
  const [f] = await q.query<{ id: string; number: string; kind: 'completion' | 'service_sheet'; client_org_id: string; site_id: string; request_id: string; status: string; content: FormContent | SheetContent; content_hash: string; file_id: string; generated_at: Date; channel: string }>(
    `select f.*, sr.channel from completion_forms f join service_requests sr on sr.id = f.request_id where f.id = $1${lock ? ' for update of f' : ''}`,
    [id],
  );
  return assertInScope(u, f, 'Completion form');
}

const canUpload = async (q: Queryable, u: CurrentUser, formId: string) => {
  if (has(u, 'custody.manage') || has(u, 'jobs.close') || has(u, 'jobs.assign')) return true;
  if (!has(u, 'jobs.work')) return false;
  const [a] = await q.query('select 1 from completion_form_jobs fj join service_jobs j on j.id = fj.job_id where fj.form_id = $1 and j.assignee_user_id = $2', [formId, u.id]);
  return Boolean(a);
};

export async function completionForJob(q: Queryable, jobId: string) {
  return q.query(
    `select f.id, f.number, f.kind, f.status, f.void_reason, f.generated_at, f.accepted_at, f.file_id, f.content_hash, gu.full_name as generated_by_name, (select v.number from visits v where v.id = f.visit_id) as visit_number,
            (select json_agg(json_build_object('job_id', fj.job_id, 'number', j.number) order by j.number) from completion_form_jobs fj join service_jobs j on j.id = fj.job_id where fj.form_id = f.id) as jobs,
            coalesce((select json_agg(json_build_object('id', e.id, 'status', e.status, 'signer_name', e.signer_name, 'signer_capacity', e.signer_capacity, 'signed_date', e.signed_date,
                                                       'file_id', e.file_id, 'file_sha256', e.file_sha256, 'uploaded_by', uu.full_name, 'uploaded_by_id', e.uploaded_by, 'uploaded_at', e.uploaded_at,
                                                       'reviewed_by', ru.full_name, 'reviewed_at', e.reviewed_at, 'review_note', e.review_note, 'original_custody', e.original_custody, 'received_via', e.received_via) order by e.uploaded_at)
                      from completion_evidence e join users uu on uu.id = e.uploaded_by left join users ru on ru.id = e.reviewed_by where e.form_id = f.id), '[]') as evidence
       from completion_forms f join completion_form_jobs x on x.form_id = f.id join users gu on gu.id = f.generated_by where x.job_id = $1 order by f.generated_at desc`,
    [jobId],
  );
}

export const completionRoutes = new Hono<AppEnv>()
  /**
   * docs/27: the Service completion workspace. Reviewed jobs (and jobs closed in the last 30 days) with their derived
   * stage, blockers and who moves next. A technician sees only their own jobs. Records are read, never copied.
   */
  .get('/workspace', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close', 'custody.manage', 'jobs.assign', 'jobs.work', 'jobs.read_all');
    return tx(c, async (q) => c.json(await completionWorkspace(q, u, svc(c).now())));
  })
  /** Jobs of the same request and site that can go on one form with this job (ready ones only). */
  .get('/candidates/:jobId', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close', 'custody.manage', 'jobs.assign', 'jobs.work');
    const jobId = param(c, 'jobId');
    return tx(c, async (q) => {
      const [j] = await q.query<{ client_org_id: string; site_id: string; request_id: string }>('select client_org_id, site_id, request_id from service_jobs where id = $1', [jobId]);
      assertInScope(u, j, 'Job');
      const rows = await q.query<{ id: string; number: string; status: string; service_location: string; unit: string }>(
        `select j.id, j.number, j.status, j.service_location, f.name || ' ' || m.name || ' SN ' || e.serial_no as unit
           from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
          where j.request_id = $1 and j.site_id = $2 and j.status = 'reviewed' order by j.number`,
        [j!.request_id, j!.site_id],
      );
      const out = [];
      for (const r of rows) out.push({ ...r, gaps: await readinessGaps(q, r.id) });
      return c.json({ items: out });
    });
  })
  /**
   * docs/34: the generic client completion form is retired. The signed Service Sheet acknowledges the work and the
   * recorded sending/hand-over covers the documents; no second form or signature is prepared. Earlier forms stay as
   * history (open, review, void).
   */
  .post('/forms', async (c) => {
    requirePerm(me(c), 'jobs.close', 'custody.manage', 'jobs.assign', 'jobs.work');
    throw conflict('Completion forms are no longer used: the signed Service Sheet acknowledges the work, and sending or handing over the issued documents is recorded on the job', 'completion_form_retired');
  })
  .get('/service-sheets/candidates/:jobId', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close', 'custody.manage', 'jobs.assign', 'jobs.work');
    const jobId = param(c, 'jobId');
    return tx(c, async (q) => {
      const [j] = await q.query<{ client_org_id: string; site_id: string; request_id: string; visit_id: string | null }>('select client_org_id, site_id, request_id, visit_id from service_jobs where id = $1', [jobId]);
      assertInScope(u, j, 'Job');
      const office = has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.close');
      const rows = await q.query<{ id: string; number: string; status: string; visit_id: string | null; visit_number: string | null; planned_date: string | null; assignee_user_id: string | null; technician: string | null; service_type: string; service_location: string; unit: string; sheet_number: string | null; sheet_status: string | null; sheet_pending: boolean | null }>(
        `select j.id, j.number, j.status, j.visit_id, v.number as visit_number, to_char(v.planned_date, 'YYYY-MM-DD') as planned_date, j.assignee_user_id, au.full_name as technician, j.service_type, j.service_location,
                f.name || ' ' || m.name || ' SN ' || e.serial_no as unit, sh.number as sheet_number, sh.status as sheet_status, sh.pending as sheet_pending
           from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
           left join visits v on v.id = j.visit_id left join users au on au.id = j.assignee_user_id
           left join lateral (select cf.number, cf.status, exists (select 1 from completion_evidence ce where ce.form_id = cf.id and ce.status = 'submitted') as pending
                                from completion_forms cf join completion_form_jobs fj on fj.form_id = cf.id
                               where fj.job_id = j.id and cf.kind = 'service_sheet' and cf.status <> 'void' order by cf.generated_at desc limit 1) sh on true
          where j.request_id = $1 and j.site_id = $2 and j.status not in ('closed','closed_with_exception','cancelled') order by j.number`,
        [j!.request_id, j!.site_id],
      );
      // A technician lists only their own jobs; the office sees every open job of this request and site. One paper is
      // for ONE visit: jobs of another visit (or not yet on a visit while this one is) are shown but cannot be added.
      const items = [];
      for (const r of rows.filter((x) => office || x.assignee_user_id === u.id)) {
        const sameVisit = (r.visit_id ?? null) === (j!.visit_id ?? null);
        const gaps: string[] = [];
        if (!sameVisit) gaps.push(r.visit_number ? `Another visit (${r.visit_number})` : 'Not on this visit');
        if ((await evidencePath(q, r.id)) !== 'service_sheet') gaps.push('Hospital-connected case (receipt in the hospital system)');
        if (r.sheet_pending) gaps.push(`${r.sheet_number}: a signed scan is waiting for review`);
        // docs/35: technician assigned and visit confirmed (on site).
        for (const x of await sheetPlanningProblems(q, [{ id: r.id, number: r.number, service_location: r.service_location, assignee_user_id: r.assignee_user_id, visit_id: r.visit_id }])) gaps.push(...x.problems);
        items.push({ ...r, same_visit: sameVisit, gaps, has_sheet: Boolean(r.sheet_number), suggested: sameVisit && !gaps.length && (!r.sheet_number || r.id === jobId) });
      }
      return c.json({ items, visit_id: j!.visit_id });
    });
  })
  /**
   * docs/28: generate the pre-filled paper Service Sheet before the visit (office, or the assigned technician). It lists the
   * request, client, site, visit, equipment and requested service, with space for the work actually done and the
   * client representative's acknowledgment. Frozen and hashed; the PDF is stored. No report is listed or implied.
   */
  .post('/service-sheets', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close', 'custody.manage', 'jobs.assign', 'jobs.work');
    const { job_ids, reason } = await body(c, z.object({ job_ids: z.array(uuid).min(1).max(30), reason: text(1000).default('') }));
    const now = svc(c).now();
    return tx(c, async (q) => {
      const jobs = await q.query<{ id: string; number: string; client_org_id: string; site_id: string; request_id: string; visit_id: string | null; status: string; service_type: string; service_location: string; assignee_user_id: string | null; technician: string | null; unit: string; serial_no: string; asset_tag: string; scope: string | null; checklist: string | null; client: string; site: string; site_address: string | null; request_number: string }>(
        `select j.id, j.number, j.client_org_id, j.site_id, j.request_id, j.visit_id, j.status, j.service_type, j.service_location, j.assignee_user_id, au.full_name as technician,
                f.name || ' ' || m.name as unit, e.serial_no, e.asset_tag, coalesce(nullif(l.problem, ''), sr.description) as scope, p.code || ' v' || p.revision || ' — ' || p.title as checklist,
                o.name as client, s.name as site, s.address as site_address, sr.number as request_number
           from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
           join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join service_requests sr on sr.id = j.request_id
           left join request_lines l on l.id = j.request_line_id left join procedures p on p.id = j.procedure_id left join users au on au.id = j.assignee_user_id
          where j.id = any($1::uuid[]) order by j.number for update of j`,
        [job_ids],
      );
      if (jobs.length !== new Set(job_ids).size) throw notFound('Job');
      for (const j of jobs) assertInScope(u, j, 'Job');
      const office = has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.close');
      if (!office && jobs.some((j) => j.assignee_user_id !== u.id)) throw forbidden('A technician prepares a service sheet only for jobs assigned to them');
      const first = jobs[0]!;
      if (jobs.some((j) => j.request_id !== first.request_id || j.site_id !== first.site_id)) throw invalid('One service sheet covers jobs of one request and one site');
      // docs/31: and of ONE visit — jobs done together. Separate visits get separate papers (the signature covers that visit only).
      if (new Set(jobs.map((j) => j.visit_id ?? '')).size > 1) throw invalid('These jobs are on different visits (or some are not scheduled on this visit): prepare one sheet per visit');
      const ended = jobs.filter((j) => ['closed', 'closed_with_exception', 'cancelled'].includes(j.status));
      if (ended.length) throw conflict(`${ended.map((j) => j.number).join(', ')} is no longer open`);
      // docs/35: on site, an assigned technician and ONE confirmed visit come first (assign → confirm → prepare).
      const planning = await sheetPlanningProblems(q, jobs);
      if (planning.length) throw invalid(`Not ready for a Service Sheet: ${planning.map((x) => `${x.number}: ${x.problems.join('; ')}`).join(' · ')}`, undefined, planning.map((x) => `${x.number}: ${x.problems.join('; ')}`));
      for (const j of jobs) if ((await evidencePath(q, j.id)) !== 'service_sheet') throw conflict(`${j.number} is a hospital-connected case: the hospital confirms receipt in its own system, no service sheet is prepared`);
      // An open sheet with a scan waiting for review is reviewed first; an accepted sheet is not repeated without a reason.
      const older = await q.query<{ id: string; number: string; pending: boolean }>(
        `select distinct f.id, f.number, exists (select 1 from completion_evidence e where e.form_id = f.id and e.status = 'submitted') as pending
           from completion_forms f join completion_form_jobs fj on fj.form_id = f.id where fj.job_id = any($1::uuid[]) and f.kind = 'service_sheet' and f.status = 'open'`,
        [job_ids],
      );
      if (older.some((o) => o.pending)) throw conflict(`A signed scan for ${older.find((o) => o.pending)!.number} is waiting for review; review it first`);
      for (const j of jobs) if (!(await sheetGaps(q, j.id)).length && !reason.trim()) throw conflict(`${j.number} already has an accepted signed service sheet; give a reason to prepare another (e.g. a second visit)`, 'sheet_satisfied');
      const visitIds = new Set(jobs.map((j) => j.visit_id));
      const visitId = visitIds.size === 1 ? first.visit_id : null;
      const [visit] = visitId ? await q.query<{ id: string; number: string; planned_date: string | null }>(`select id, number, to_char(planned_date, 'YYYY-MM-DD') as planned_date from visits where id = $1`, [visitId]) : [];
      const settings = await getSettings(q);
      const template = settings.service_sheet_template_approved && settings.service_sheet_template_ref.trim() ? settings.service_sheet_template_ref.trim() : SERVICE_SHEET_TEMPLATE;
      const number = await nextNumber(q, 'service_sheet', now);
      const listed: SheetJob[] = jobs.map((j) => ({ job_id: j.id, job_number: j.number, unit: j.unit, serial_no: j.serial_no, asset_tag: j.asset_tag ?? '', service_type: j.service_type, service_location: j.service_location, scope: j.scope ?? '', checklist: j.checklist ?? '', technician: j.technician ?? '' }));
      const content: SheetContent = { form_number: number, kind: 'service_sheet', template, client: first.client, site: first.site, site_address: first.site_address ?? '', request_number: first.request_number, visit: visit ?? null, generated_at: now.toISOString(), jobs: listed, statement: SERVICE_SHEET_STATEMENT };
      const hash = sha256(JSON.stringify(content));
      for (const o of older) await q.query(`update completion_forms set status = 'void', void_reason = $2 where id = $1`, [o.id, `Replaced by ${number}`]);
      const svcName = (t: string) => SERVICE_TYPE_LABEL[t as ServiceType] ?? t;
      const pdf = await renderDoc(q, {
        title: 'Service Sheet',
        number,
        revision: 0,
        noRevision: true,
        draft: false,
        // Not an issued document: the header says when it was prepared and what it is for.
        issuedAt: null,
        stateLabel: `Prepared ${manilaDate(now)} · for signature on site`,
        signatureHeading: 'Signatures (by hand)',
        provider: await providerBlock(q),
        meta: [
          ['Client', first.client],
          ['Site', `${first.site}${first.site_address ? ' — ' + first.site_address : ''}`],
          ['Service request', first.request_number],
          ['Visit', visit ? `${visit.number}${visit.planned_date ? ' · planned ' + visit.planned_date : ''}` : 'Date written below'],
          ['Prepared', manilaDate(now)],
          ['Content fingerprint', hash.slice(0, 16)],
        ],
        sections: [
          {
            heading: 'Equipment and requested service',
            kind: 'table',
            columns: [{ label: 'Job', width: 2 }, { label: 'Equipment / serial', width: 4 }, { label: 'Requested service', width: 3 }, { label: 'Scope / reported problem', width: 4 }],
            rows: listed.map((l) => [l.job_number, `${l.unit} · SN ${l.serial_no}${l.asset_tag ? ' · tag ' + l.asset_tag : ''}`, `${svcName(l.service_type)} · ${l.service_location === 'provider_workshop' ? 'Workshop' : 'On site'}${l.checklist ? '\n' + l.checklist : ''}`, l.scope || '—']),
          },
          {
            heading: 'Work actually done (technician, by hand)',
            kind: 'table',
            columns: [{ label: 'Job', width: 2 }, { label: 'Work performed / parts', width: 6 }, { label: 'Observations', width: 4 }, { label: 'Done? (yes / partly / no)', width: 2 }],
            // Writing lines (blank cells would print a dash).
            rows: listed.map((l) => [l.job_number, Array(3).fill('_'.repeat(34)).join('\n'), Array(3).fill('_'.repeat(22)).join('\n'), '[ ] yes\n[ ] partly\n[ ] no']),
          },
          { heading: 'Arrival / departure', kind: 'kv', rows: [['Date of visit', '____ / ____ / ________'], ['Time in / time out', '______ : ______   /   ______ : ______']] },
        ],
        notes: [
          SERVICE_SHEET_STATEMENT,
          'Results are entered in the provider system and reviewed separately; the official report or certificate is issued later and is not covered by this signature.',
          `Equipment not listed on this sheet is not covered. Return the FULL signed page: the provider uploads it to ${number} and a second person reviews it.`,
        ],
        signatures: [
          { role: 'Technician (signature and date)', name: listed.map((l) => l.technician).filter((x, i, a) => x && a.indexOf(x) === i).join(', ') || ' ', detail: 'Provider technician who did the work' },
          { role: 'Client representative (signature)', name: ' ', detail: 'Printed name and position / capacity:' },
          { role: 'Date signed by the client', name: ' ', detail: 'Department / ward:' },
        ],
        templateLabel: template === SERVICE_SHEET_TEMPLATE ? `Template ${SERVICE_SHEET_TEMPLATE} · proposed service sheet, awaiting company approval (not an approved company form)` : `Company form ${template}`,
      });
      const [form] = await q.query<{ id: string }>(
        `insert into completion_forms (number, client_org_id, site_id, request_id, template_revision, content, content_hash, generated_by, generated_at, kind, visit_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'service_sheet',$10) returning id`,
        [number, first.client_org_id, first.site_id, first.request_id, template, JSON.stringify(content), hash, u.id, now, visitId],
      );
      const saved = await saveFile(q, svc(c).config.uploadDir, pdf, { client_org_id: first.client_org_id, owner_kind: 'completion_form', owner_id: form!.id, visibility: 'internal', kind: 'service_sheet', original_name: `${number}.pdf`, uploaded_by: u.id });
      await q.query('update completion_forms set file_id = $2 where id = $1', [form!.id, saved.id]);
      for (const j of jobs) {
        await q.query('insert into completion_form_jobs (form_id, job_id) values ($1,$2)', [form!.id, j.id]);
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'service_sheet_generated',$4,false)`, [j.id, j.client_org_id, u.id, `Service sheet ${number} prepared for the visit${reason.trim() ? ` (${reason.trim()})` : ''}`]);
      }
      await audit(q, u.id, 'completion.service_sheet_generated', 'completion_form', form!.id, first.client_org_id, { number, jobs: jobs.map((j) => j.number), visit: visit?.number ?? null, content_hash: hash, voided: older.map((o) => o.number), reason: reason.trim() || null }, clientIp(c));
      const techs = [...new Set(jobs.map((j) => j.assignee_user_id).filter((x): x is string => Boolean(x) && x !== u.id))];
      if (techs.length) await notify(q, techs, `Service sheet ${number} ready: print it for the visit and have the client representative sign it`, `/jobs/${first.id}?tab=documents`, 'job', first.id, first.client_org_id);
      return c.json({ id: form!.id, number, file_id: saved.id, content_hash: hash }, 201);
    });
  })
  /**
   * docs/28: results were corrected after the client signed a service sheet. The Service manager records whether the
   * correction changes the work the client acknowledged. The signed sheet is never edited or re-dated.
   */
  .post('/forms/:id/clarification', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const input = await body(c, z.object({ job_id: uuid, changes_acknowledged_work: z.boolean(), note: reqText(2000) }));
    return tx(c, async (q) => {
      const f = await loadForm(q, u, id, true);
      if (f.kind !== 'service_sheet' || f.status !== 'accepted') throw conflict('A clarification is recorded on an accepted service sheet');
      if (!f.content.jobs.some((x) => x.job_id === input.job_id)) throw invalid('This job is not on the sheet');
      const s = await sheetState(q, input.job_id);
      if (!s.clarification || s.clarification.form_id !== id) throw conflict('No corrected result after this signature needs a decision');
      if (s.clarification.decided) return c.json({ ok: true, existing: true });
      await q.query('insert into service_sheet_clarifications (form_id, job_id, result_version, changes_acknowledged_work, note, decided_by) values ($1,$2,$3,$4,$5,$6)', [id, input.job_id, s.clarification.result_version, input.changes_acknowledged_work, input.note, u.id]);
      const note = input.changes_acknowledged_work
        ? `Corrected result v${s.clarification.result_version} changes the work acknowledged on ${f.number}: a new signed service sheet is needed. ${input.note}`
        : `Corrected result v${s.clarification.result_version} does not change the work acknowledged on ${f.number} (the signature is not approval of the correction). ${input.note}`;
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'service_sheet_clarification',$4,false)`, [input.job_id, f.client_org_id, u.id, note]);
      await audit(q, u.id, 'completion.service_sheet_clarification', 'completion_form', id, f.client_org_id, { job_id: input.job_id, result_version: s.clarification.result_version, changes_acknowledged_work: input.changes_acknowledged_work, note: input.note }, clientIp(c));
      return c.json({ ok: true }, 201);
    });
  })
  /**
   * docs/28 §2a: the client representative is unavailable or refuses to sign. The assigned technician (or the office)
   * asks, with the reason; a Service manager who did not ask decides. Approval only lets the results be submitted: it is
   * never signed evidence, and closure still needs the signed sheet or an exception closure.
   */
  .post('/jobs/:jobId/signature-exception', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.work', 'jobs.close', 'custody.manage', 'jobs.assign');
    const jobId = param(c, 'jobId');
    const input = await body(c, z.object({ reason_kind: z.enum(['signer_unavailable', 'signer_refused', 'other']), reason: reqText(2000), contact_name: text(200).default('') }));
    return tx(c, async (q) => {
      const [j] = await q.query<{ id: string; number: string; client_org_id: string; site_id: string; status: string; assignee_user_id: string | null }>('select id, number, client_org_id, site_id, status, assignee_user_id from service_jobs where id = $1 for update', [jobId]);
      assertInScope(u, j, 'Job');
      const office = has(u, 'jobs.close') || has(u, 'custody.manage') || has(u, 'jobs.assign');
      if (!office && j!.assignee_user_id !== u.id) throw forbidden('Only the assigned technician or the office asks for a signature exception');
      if (!(await sheetGateApplies(q, jobId))) throw conflict('This job does not need the signed Service Sheet before submission');
      if (!['scheduled', 'in_progress', 'returned_for_correction', 'on_hold', 'ready_to_schedule'].includes(j!.status)) throw conflict('The results were already submitted');
      if (input.reason.trim().length < 20) throw invalid('Say what happened (at least 20 characters): who was asked, and why they could not sign', { reason: 'Too short' });
      const existing = await signatureException(q, jobId);
      if (existing && ['requested', 'approved'].includes(existing.status)) throw conflict(existing.status === 'approved' ? 'An exception is already approved for this job' : 'An exception is already waiting for the Service manager');
      if (!(await submissionSheetGap(q, jobId))) throw conflict('A signed Service Sheet is already uploaded for this job; no exception is needed');
      const [x] = await q.query<{ id: string }>(
        `insert into signature_exceptions (job_id, client_org_id, reason_kind, reason, contact_name, requested_by) values ($1,$2,$3,$4,$5,$6) returning id`,
        [jobId, j!.client_org_id, input.reason_kind, input.reason.trim(), input.contact_name.trim(), u.id],
      );
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'signature_exception_requested',$4,false)`, [jobId, j!.client_org_id, u.id, `Signature exception asked (${input.reason_kind.replace(/_/g, ' ')}): ${input.reason.trim()}`]);
      await audit(q, u.id, 'completion.signature_exception_requested', 'job', jobId, j!.client_org_id, { exception_id: x!.id, ...input }, clientIp(c));
      await notify(q, (await providerUsersWith(q, 'jobs.close', j!.client_org_id)).filter((x2) => x2 !== u.id), `${j!.number}: signature exception to decide`, `/jobs/${jobId}?tab=documents`, 'job', jobId, j!.client_org_id);
      return c.json({ id: x!.id, status: 'requested' }, 201);
    });
  })
  .post('/signature-exceptions/:id/decide', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const input = await body(c, z.object({ decision: z.enum(['approve', 'decline']), note: reqText(2000) }));
    return tx(c, async (q) => {
      const [x] = await q.query<{ id: string; job_id: string; client_org_id: string; status: string; requested_by: string; number: string; site_id: string }>(
        'select x.id, x.job_id, x.client_org_id, x.status, x.requested_by, j.number, j.site_id from signature_exceptions x join service_jobs j on j.id = x.job_id where x.id = $1 for update of x',
        [id],
      );
      if (!x) throw notFound('Exception');
      assertInScope(u, { client_org_id: x.client_org_id, site_id: x.site_id }, 'Job');
      if (x.status !== 'requested') throw conflict('This exception was already decided');
      if (x.requested_by === u.id) throw forbidden('The person who asked for the exception cannot also decide it');
      const status = input.decision === 'approve' ? 'approved' : 'declined';
      await q.query('update signature_exceptions set status = $2, decided_by = $3, decided_at = $4, decision_note = $5 where id = $1', [id, status, u.id, svc(c).now(), input.note.trim()]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'signature_exception_decided',$4,false)`, [
        x.job_id, x.client_org_id, u.id,
        status === 'approved' ? `Signature exception approved: the results may be submitted without the signed sheet (not client-signed). ${input.note.trim()}` : `Signature exception declined: upload the signed Service Sheet. ${input.note.trim()}`,
      ]);
      await audit(q, u.id, `completion.signature_exception_${status}`, 'job', x.job_id, x.client_org_id, { exception_id: id, note: input.note }, clientIp(c));
      await notify(q, [x.requested_by], `${x.number}: signature exception ${status}`, `/jobs/${x.job_id}`, 'job', x.job_id, x.client_org_id);
      return c.json({ ok: true, status });
    });
  })
  .get('/forms/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.read_all', 'jobs.work', 'custody.manage', 'jobs.close');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const f = await loadForm(q, u, id);
      // A technician opens only a form that lists one of their own jobs.
      if (!(has(u, 'jobs.read_all') || has(u, 'custody.manage') || has(u, 'jobs.close')) && !(await canUpload(q, u, id))) throw forbidden('This form is outside your responsibilities');
      const evidence = await q.query('select e.*, uu.full_name as uploaded_by_name, ru.full_name as reviewed_by_name from completion_evidence e join users uu on uu.id = e.uploaded_by left join users ru on ru.id = e.reviewed_by where e.form_id = $1 order by e.uploaded_at', [id]);
      const signers = await q.query(
        `select a.id as authority_id, u.id as contact_id, u.full_name, u.position_title, a.kind, a.site_id from client_authorities a join users u on u.id = a.user_id
          where a.client_org_id = $1 and a.kind in ('receiver','admin') and a.revoked_at is null and (a.site_id is null or a.site_id = $2)
            and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) order by u.full_name`,
        [f.client_org_id, f.site_id, manilaDate(svc(c).now())],
      );
      return c.json({ form: f, evidence, signers });
    });
  })
  /** Upload step: the COMPLETE signed scan of this exact form. Evidence awaiting review; nothing is satisfied yet. */
  .post('/forms/:id/evidence', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const input = await body(c, z.object({ file_id: uuid, signer_authority_id: uuid, signer_capacity: reqText(200), signed_date: isoDate, original_custody: text(500).default(''), note: text(1000).default(''), received_via: z.enum(SIGNED_COPY_CHANNELS).optional() }));
    return tx(c, async (q) => {
      const f = await loadForm(q, u, id, true);
      if (!(await canUpload(q, u, id))) throw forbidden('You cannot upload signed evidence for this form');
      if (f.status !== 'open') throw conflict(f.status === 'void' ? 'This form was voided; use the current form' : 'This form was already accepted');
      const [open] = await q.query<{ id: string; file_id: string; uploaded_by: string; full_name: string }>(`select e.id, e.file_id, e.uploaded_by, u.full_name from completion_evidence e join users u on u.id = e.uploaded_by where e.form_id = $1 and e.status = 'submitted'`, [id]);
      // A retry of the same submission (same person, same file) answers with the existing one instead of failing.
      if (open && open.file_id === input.file_id && open.uploaded_by === u.id) return c.json({ id: open.id, status: 'submitted', existing: true });
      if (open) throw conflict(`A signed scan for this form is already waiting for review (uploaded by ${open.uploaded_by === u.id ? 'you' : open.full_name}); it does not need uploading again`);
      const [file] = await q.query<{ sha256: string }>(`select sha256 from files where id = $1 and owner_kind = 'completion_form' and owner_id = $2 and removed_at is null and kind = 'signed_completion'`, [input.file_id, id]);
      if (!file) throw invalid('Upload the signed scan to this exact form first (an active file of this form only)');
      // The identical scan that was returned (and is still on file) is not a correction. A returned scan whose file was
      // removed may be uploaded again: the problem was the missing file, not its content.
      const [same] = await q.query(
        `select 1 from completion_evidence e join files fl on fl.id = e.file_id where e.form_id = $1 and e.status = 'returned' and e.file_sha256 = $2 and fl.removed_at is null`,
        [id, file.sha256],
      );
      if (same) throw invalid('This is the same scan that was returned for correction: upload the corrected signed copy');
      // Never sign an unready or stale form: it must still list the current documents and return slips of every job.
      // (A service sheet lists no documents: it is signed at the visit, before any report exists.)
      const stale: string[] = [];
      if (f.kind === 'completion') for (const lj of f.content.jobs) if (!sameDeliverables(lj as FormJob, await currentDeliverables(q, lj.job_id))) stale.push(lj.job_number);
      if (stale.length) throw conflict(`${f.number} no longer matches the current documents of ${stale.join(', ')}: a new form must be prepared and signed`, 'stale_form');
      const [mine] = await q.query('select 1 from completion_form_jobs fj join service_jobs j on j.id = fj.job_id where fj.form_id = $1 and j.assignee_user_id = $2', [id, u.id]);
      const receivedVia = input.received_via ?? (mine ? 'handed_to_technician' : '');
      // The assigned technician is the primary uploader; anyone else is the backup and says how the copy reached them.
      if (!receivedVia) throw invalid('Say how the signed copy reached you (e-mail, office, courier…): the assigned technician normally uploads it', { received_via: 'Required' });
      const today = manilaDate(svc(c).now());
      if (input.signed_date > today) throw invalid('The signed date cannot be in the future', { signed_date: 'Future date' });
      if (input.signed_date < manilaDate(new Date(f.generated_at))) throw invalid('The signed date is before this form was generated', { signed_date: 'Before the form' });
      const [a] = await q.query<{ user_id: string; full_name: string }>(
        `select a.user_id, u.full_name from client_authorities a join users u on u.id = a.user_id
          where a.id = $1 and a.client_org_id = $2 and a.kind in ('receiver','admin') and a.revoked_at is null and a.effective_from <= $3 and (a.effective_to is null or a.effective_to >= $3) and (a.site_id is null or a.site_id = $4)`,
        [input.signer_authority_id, f.client_org_id, input.signed_date, f.site_id],
      );
      if (!a) throw invalid('The signer must be a recorded contact of this client designated to receive for this site on the signed date');
      const [ev] = await q.query<{ id: string }>(
        `insert into completion_evidence (form_id, client_org_id, file_id, file_sha256, signer_contact_id, signer_authority_id, signer_name, signer_capacity, signed_date, original_custody, note, uploaded_by, received_via)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [id, f.client_org_id, input.file_id, file.sha256, a.user_id, input.signer_authority_id, a.full_name, input.signer_capacity, input.signed_date, input.original_custody, input.note, u.id, receivedVia],
      );
      for (const jid of f.content.jobs.map((j) => j.job_id)) {
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'completion_scan_uploaded',$4,false)`, [jid, f.client_org_id, u.id, `Signed ${f.number} uploaded (${a.full_name}, ${input.signed_date}); awaiting review`]);
      }
      await notify(q, (await providerUsersWith(q, 'jobs.close', f.client_org_id)).filter((x) => x !== u.id), `Signed ${f.kind === 'service_sheet' ? 'service sheet' : 'completion form'} ${f.number} to review`, `/jobs/${f.content.jobs[0]!.job_id}`, 'job', f.content.jobs[0]!.job_id, f.client_org_id);
      await audit(q, u.id, 'completion.evidence_uploaded', 'completion_form', id, f.client_org_id, { evidence_id: ev!.id, file_id: input.file_id, sha256: file.sha256, signer: a.full_name, signed_date: input.signed_date, received_via: receivedVia }, clientIp(c));
      return c.json({ id: ev!.id, status: 'submitted' }, 201);
    });
  })
  /** Review step: a DIFFERENT person checks the scan against the printed form. No OCR, no auto-accept. */
  .post('/forms/:id/evidence/:eid/review', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const eid = param(c, 'eid');
    const input = await body(
      c,
      z.object({
        decision: z.enum(['accept', 'return']),
        note: text(1000).default(''),
        checks: z.object({ complete_page: z.boolean(), matches_form_number: z.boolean(), signature_and_date_present: z.boolean(), matches_jobs_and_equipment: z.boolean().optional() }).optional(),
      }),
    );
    return tx(c, async (q) => {
      const f = await loadForm(q, u, id, true);
      const [ev] = await q.query<{ id: string; status: string; uploaded_by: string; file_id: string; file_sha256: string; signer_contact_id: string; signer_authority_id: string; signer_name: string; signed_date: string }>(
        `select id, status, uploaded_by, file_id, file_sha256, signer_contact_id, signer_authority_id, signer_name, signed_date::text as signed_date from completion_evidence where id = $1 and form_id = $2 for update`,
        [eid, id],
      );
      if (!ev) throw notFound('Evidence');
      if (ev.status !== 'submitted') throw conflict('This evidence was already reviewed');
      if (ev.uploaded_by === u.id) throw forbidden('The person who uploaded the signed form cannot also accept it');
      const now = svc(c).now();
      if (input.decision === 'return') {
        if (!input.note.trim()) throw invalid('Say what must be corrected', { note: 'Required' });
        await q.query(`update completion_evidence set status = 'returned', reviewed_by = $2, reviewed_at = $3, review_note = $4 where id = $1`, [eid, u.id, now, input.note]);
        await notify(q, [ev.uploaded_by], `Signed ${f.number} returned for correction`, `/jobs/${f.content.jobs[0]!.job_id}`, 'job', f.content.jobs[0]!.job_id, f.client_org_id);
        await audit(q, u.id, 'completion.evidence_returned', 'completion_form', id, f.client_org_id, { evidence_id: eid, note: input.note }, clientIp(c));
        return c.json({ ok: true, status: 'returned' });
      }
      if (!input.checks || !Object.values(input.checks).every(Boolean)) throw invalid('Confirm the scan is the complete page of this form number, signed and dated, or return it');
      if (f.kind === 'service_sheet' && !input.checks.matches_jobs_and_equipment) throw invalid('Confirm the jobs and equipment written on the sheet are the ones listed, or return it');
      if (f.status !== 'open') throw conflict('This form is no longer open');
      // The file must still be the exact, active upload.
      const [file] = await q.query<{ sha256: string; removed_at: Date | null }>('select sha256, removed_at from files where id = $1', [ev.file_id]);
      if (!file || file.removed_at || file.sha256 !== ev.file_sha256) throw conflict('The uploaded scan was removed or changed; return it and upload again', 'evidence_removed');
      // Version check: the form must list the CURRENT documents and return slips of every job.
      const stale: string[] = [];
      if (f.kind === 'completion') for (const lj of f.content.jobs) if (!sameDeliverables(lj as FormJob, await currentDeliverables(q, lj.job_id))) stale.push(lj.job_number);
      if (stale.length) throw conflict(`The form no longer matches the current documents of ${stale.join(', ')} (amended or withdrawn after it was generated). Return this scan and sign a newly generated form.`, 'stale_form');
      await q.query(`update completion_evidence set status = 'accepted', reviewed_by = $2, reviewed_at = $3, review_note = $4 where id = $1`, [eid, u.id, now, input.note]);
      await q.query(`update completion_forms set status = 'accepted', accepted_at = $2 where id = $1`, [id, now]);
      let acknowledged = 0;
      for (const lj of f.content.jobs) {
        // A service sheet acknowledges the visit and work only: it never acknowledges receipt of any document.
        for (const rid of f.kind === 'completion' ? (lj as FormJob).receipt_ids : []) {
          if (await acknowledgeFromCompletion(q, rid, { contactId: ev.signer_contact_id, authorityId: ev.signer_authority_id, reviewerId: u.id, at: now, formNumber: f.number, evidenceId: eid })) acknowledged++;
        }
        await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'completion_signed',$4,true)`, [
          lj.job_id,
          f.client_org_id,
          u.id,
          f.kind === 'service_sheet'
            ? `Signed service sheet ${f.number} accepted (signed by ${ev.signer_name} on ${ev.signed_date}). Acknowledges the visit and the work as written only; not technical review, not a report, not a safety certification.`
            : `Client-signed completion form ${f.number} accepted (signed by ${ev.signer_name} on ${ev.signed_date}). Confirms receipt and completion of the listed items only; not a safety certification or clinical release.`,
        ]);
      }
      await audit(q, u.id, 'completion.evidence_accepted', 'completion_form', id, f.client_org_id, { evidence_id: eid, receipt_sets_acknowledged: acknowledged, checks: input.checks }, clientIp(c));
      return c.json({ ok: true, status: 'accepted', receipt_sets_acknowledged: acknowledged });
    });
  })
  .post('/forms/:id/void', async (c) => {
    const u = me(c);
    requirePerm(u, 'jobs.close');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(1000) }));
    return tx(c, async (q) => {
      const f = await loadForm(q, u, id, true);
      if (f.status !== 'open') throw conflict('Only an open form can be voided');
      const [open] = await q.query(`select 1 from completion_evidence where form_id = $1 and status = 'submitted'`, [id]);
      if (open) throw conflict('A scan is waiting for review; review it first');
      await q.query(`update completion_forms set status = 'void', void_reason = $2 where id = $1`, [id, reason]);
      await audit(q, u.id, 'completion.form_voided', 'completion_form', id, f.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/*
 * docs/28 §5: the job's progress, DERIVED from its records, for every screen that shows it (job page, lists, completion).
 * The main line is assignment → technician submission → technical review → report release → report sent
 * (→ unit returned, workshop) → completion check → closed. Signed evidence runs alongside ("parallel"): it can be
 * uploaded and reviewed before the report exists, so it never holds the main line in a false order.
 */
export type ProgressState = 'done' | 'current' | 'pending' | 'blocked' | 'skipped';
export interface ProgressStep { key: string; label: string; state: ProgressState; note: string; title?: string; parallel?: boolean }
export async function jobProgress(q: Queryable, jobId: string, cs: CompletionState, gaps: string[]): Promise<ProgressStep[]> {
  const [j] = await q.query<{ status: string; service_location: string; channel: string; assignee_name: string | null; hold_reason: string | null; versions: number; outcome: string | null }>(
    `select j.status, j.service_location, sr.channel, au.full_name as assignee_name, j.hold_reason,
            (select count(*)::int from work_results w where w.job_id = j.id) as versions,
            (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as outcome
       from service_jobs j join service_requests sr on sr.id = j.request_id left join users au on au.id = j.assignee_user_id where j.id = $1`,
    [jobId],
  );
  if (!j) return [];
  const st = j.status;
  const closed = st === 'closed' || st === 'closed_with_exception';
  const reviewed = st === 'reviewed' || closed;
  const submitted = ['awaiting_review', 'reviewed', 'closed', 'closed_with_exception'].includes(st);
  const out: ProgressStep[] = [];
  out.push({ key: 'assigned', label: 'Assigned', state: j.assignee_name ? 'done' : st === 'cancelled' ? 'skipped' : 'current', note: j.assignee_name ?? 'No technician yet' });
  const notPerformed = j.outcome === 'not_performed';
  out.push({
    key: 'work', label: 'Technician submitted',
    state: st === 'returned_for_correction' || st === 'on_hold' ? 'blocked' : submitted ? 'done' : j.assignee_name ? 'current' : 'pending',
    note: st === 'returned_for_correction' ? 'Returned for correction' : st === 'on_hold' ? `On hold${j.hold_reason ? `: ${j.hold_reason.replace(/_/g, ' ')}` : ''}` : submitted ? `Version ${j.versions}${notPerformed ? ' · work not performed' : ''}` : st === 'in_progress' ? 'Work in progress' : 'Not started',
    title: cs.sheet_gate ? 'On site, the client-signed Service Sheet is uploaded before the results are submitted.' : undefined,
  });
  // Signed evidence, alongside the main line.
  if (cs.path !== 'none' && (j.service_location === 'on_site' || cs.form)) {
    const legacy = !cs.form && cs.legacy_ack;
    const ev = cs.evidence;
    const x = cs.signature_exception;
    const accepted = cs.form?.status === 'accepted' && (!cs.clarification || cs.clarification.decided);
    let state: ProgressState = 'pending';
    let note = cs.form ? `${cs.form.number} prepared` : 'Not prepared yet';
    if (legacy) { state = 'done'; note = `Acknowledged earlier on ${cs.legacy_ack} (history)`; }
    else if (accepted && !(cs.clarification?.changes_acknowledged_work)) { state = 'done'; note = `${cs.form!.number} reviewed${ev?.reviewed_by ? ` by ${ev.reviewed_by}` : ''}`; }
    else if (cs.clarification && !cs.clarification.decided) { state = 'current'; note = 'Corrected after signing · decision needed'; }
    else if (ev?.status === 'submitted') { state = 'current'; note = `Uploaded by ${ev.uploaded_by} · Signed Service Sheet review pending`; }
    else if (ev?.status === 'returned') { state = 'blocked'; note = `Returned: ${ev.review_note ?? ''}`; }
    else if (x?.status === 'requested') { state = 'current'; note = 'Signature exception asked · Service manager decides'; }
    else if (x?.status === 'approved') { state = 'blocked'; note = 'No signature (exception approved)'; }
    else if (cs.form) state = 'current';
    out.push({
      key: 'signed', label: 'Signed Service Sheet', state, note, parallel: true,
      title: legacy ? 'This job was acknowledged on a form of the earlier process; it is kept as history and nothing more is asked.' : 'The client signs the work written on the sheet; the signed copy is reviewed by a second person (Signed Service Sheet review). Not technical approval, not a report, not receipt of a report.',
    });
  }
  out.push({ key: 'review', label: 'Technical review', state: reviewed ? 'done' : st === 'awaiting_review' ? 'current' : 'pending', note: reviewed ? 'Approved' : st === 'awaiting_review' ? 'With the Technical reviewer' : '' });
  const docs = await q.query<{ id: string; number: string; revision: number; file_id: string }>(
    `select id, number, revision, file_id from documents where job_id = $1 and status = 'issued' and kind in ('calibration_certificate','test_report','service_report') order by number`,
    [jobId],
  );
  out.push({ key: 'issued', label: 'Report released', state: docs.length ? 'done' : reviewed ? 'current' : 'pending', note: docs.length ? docs.map((d) => `${d.number}${d.revision ? ` Rev ${d.revision}` : ''}`).join(', ') : reviewed ? 'With the Authorized signatory' : '' });
  if (j.channel === 'hospital_integration') {
    const pending = (await receiptClosureGaps(q, jobId)).length;
    out.push({ key: 'receipt', label: 'Hospital receipt', state: !docs.length ? 'pending' : pending ? 'current' : 'done', note: docs.length ? (pending ? 'Awaiting the hospital receipt' : 'Resolved') : '', title: 'Connected case: the hospital confirms receipt in its own system.' });
  } else {
    let lastLabel = '';
    const states = await Promise.all(docs.map(async (d) => {
      const [set] = await q.query<{ status: string }>(`select status from receipts where job_id = $1 and set_kind <> 'unit_return' and $2 = any(document_ids) and status not in ('superseded','withdrawn') limit 1`, [jobId, d.id]);
      if (set && RESOLVED_RECEIPT_STATUSES.includes(set.status as ReceiptStatus)) return 'sent';
      const info = await deliveryInfo(q, d.id);
      lastLabel = info.label;
      return info.state === 'recorded' || info.state === 'received' ? 'sent' : info.state === 'none' ? 'to_send' : info.state;
    }));
    const all = states.length > 0 && states.every((x) => x === 'sent');
    const note = !docs.length ? '' : all ? (docs.length === 1 ? lastLabel : 'Delivered to the client') : states.includes('failed') ? 'E-mail failed · send again or record delivery' : states.includes('queued') ? 'In the outbox · not sent yet' : 'To send or hand over';
    out.push({ key: 'receipt', label: 'Report sent / handed over', state: !docs.length ? 'pending' : all ? 'done' : states.includes('failed') ? 'blocked' : 'current', note, title: 'Sent is not "received": the client may confirm receipt, but it is not required by default.' });
  }
  if (j.service_location !== 'on_site') {
    const [last] = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [jobId]);
    const back = last?.kind === 'returned_to_client';
    const ack = back && !(await unitReturnGaps(q, jobId)).length;
    out.push({
      key: 'unit', label: 'Unit returned', state: back ? (ack ? 'done' : 'current') : last ? 'pending' : 'pending',
      note: back ? (ack ? 'Handed over · signed return form on file' : 'Handed over · attach the signed return form') : last?.kind === 'dispatched_to_client' ? 'On the way back' : last ? 'At the workshop' : 'Not yet received',
      title: 'Managed in Equipment intake & return: the client-signed return/hand-over form acknowledges the unit; nothing else is asked.',
    });
  }
  out.push({
    key: 'closed', label: 'Closed by the Service manager',
    state: closed ? 'done' : cs.stage === 'ready_to_close' ? 'current' : 'pending',
    note: st === 'closed_with_exception' ? 'With an exception (not client-signed)' : closed ? 'Closed' : cs.stage === 'ready_to_close' ? 'Everything required is done · ready to close' : reviewed && gaps.length ? `${gaps.length} obligation${gaps.length === 1 ? '' : 's'} open` : '',
  });
  // Only the first unfinished step of the main line is "current"; later ones wait. Parallel evidence keeps its own state.
  let seen = false;
  for (const s of out) {
    if (s.parallel) continue;
    if (s.state === 'current' || s.state === 'blocked') {
      if (seen && s.state === 'current') s.state = 'pending';
      seen = true;
    }
  }
  return out;
}

/** What closure still waits for before the office follow-up (reviewed, issued report/certificate, unit returned). */
async function readinessGaps(q: Queryable, jobId: string): Promise<string[]> {
  const [j] = await q.query<{ status: string; service_location: string }>('select status, service_location from service_jobs where id = $1', [jobId]);
  const out: string[] = [];
  if (j?.status !== 'reviewed') out.push('technical review approval');
  const [doc] = await q.query(`select 1 from documents where job_id = $1 and status = 'issued' and kind in ('calibration_certificate','test_report','service_report')`, [jobId]);
  if (!doc) out.push('issued report/certificate');
  if (j?.service_location === 'provider_workshop') {
    const [last] = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [jobId]);
    if (last?.kind !== 'returned_to_client') out.push('unit returned to the client (turnover recorded)');
  }
  return out;
}

/** docs/27: the jobs a viewer follows on completion, each with its derived state and the viewer's own next action. */
export async function completionWorkspace(q: Queryable, u: CurrentUser, now: Date) {
  const p: unknown[] = [];
  const where = [scopeClause(u, p, 'j.client_org_id', 'j.site_id')];
  if (!has(u, 'jobs.read_all')) where.push(ownJobsSql(u, p));
  const since = new Date(now.getTime() - 30 * 864e5).toISOString();
  const rows = await q.query<Record<string, any>>(
        `select j.id, j.number, j.status, j.service_type, j.service_location, j.closed_at, j.request_id, sr.number as request_number, sr.channel,
                o.name as client_name, s.name as site_name, f.name || ' ' || m.name as unit, e.serial_no, e.id as equipment_id, j.assignee_user_id, au.full_name as assignee_name,
                (select string_agg(d.number || ' Rev ' || d.revision, ', ' order by d.number) from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as documents
           from service_jobs j join service_requests sr on sr.id = j.request_id join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id
           join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id left join users au on au.id = j.assignee_user_id
          where ${where.join(' and ')} and (j.status in ('awaiting_review','returned_for_correction','reviewed')
                 or (j.service_location = 'on_site' and j.assignee_user_id is not null and j.status in ('ready_to_schedule','scheduled','in_progress','on_hold'))
                 or (j.status not in ('cancelled','closed','closed_with_exception') and exists (select 1 from completion_form_jobs fj join completion_forms cf on cf.id = fj.form_id where fj.job_id = j.id and cf.status <> 'void'))
                 or (j.status not in ('cancelled','closed','closed_with_exception') and exists (select 1 from signature_exceptions sx where sx.job_id = j.id and sx.status = 'requested'))
                 or (j.status in ('closed','closed_with_exception') and j.closed_at > $${p.push(since)}::timestamptz))
          order by j.updated_at asc limit 300`,
        p,
      );
      const items = [];
      for (const r of rows) {
        const state = await completionState(q, r.id);
        items.push({ ...r, completion: state, my_action: myAction(u, r as { assignee_user_id: string | null }, state) });
      }
      const counts: Record<string, number> = {};
      for (const i of items) if (i.completion.stage) counts[i.completion.stage] = (counts[i.completion.stage] ?? 0) + 1;
  return { items, counts, mine: items.filter((i) => i.my_action).length };
}

/** What the viewer does next on this job's completion, or null when it is someone else's move. */
export function myAction(u: CurrentUser, r: { assignee_user_id: string | null }, s: CompletionState): string | null {
  const assignee = r.assignee_user_id === u.id;
  // The coordinator (custody / record keeping) prepares forms, files office copies and follows up receipts.
  const office = has(u, 'custody.manage');
  switch (s.stage) {
    case 'form_to_prepare':
      // docs/31: the office prepares and prints the sheet; the technician is not prompted to.
      return office ? 'Prepare the Service Sheet' : null;
    case 'awaiting_signed_copy':
      return assignee ? 'Have the Service Sheet signed and upload it' : null;
    case 'returned':
      return s.evidence?.uploaded_by_id === u.id || (assignee && s.role === 'technician') ? 'Upload the corrected signed copy' : null;
    case 'for_review':
      return has(u, 'jobs.close') && s.evidence?.uploaded_by_id !== u.id ? 'Signed Service Sheet review' : null;
    case 'follow_up':
      if (s.follow === 'clarification') return has(u, 'jobs.close') ? 'Decide on the corrected result' : null;
      if (s.follow === 'exception') return has(u, 'jobs.close') && s.signature_exception?.requested_by_id !== u.id ? 'Decide on the signature exception' : null;
      if (s.follow === 'documents') return office ? (s.blockers[0]?.startsWith('Signed return form') ? 'Attach the signed return form' : 'Send or hand over the issued document') : null;
      return office ? 'Follow up' : null;
    case 'ready_to_close':
      return has(u, 'jobs.close') ? 'Close the job' : null;
    default:
      return null;
  }
}
