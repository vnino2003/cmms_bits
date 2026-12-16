/*
 * Where a job is in its life (docs/29 §11), DERIVED from the job's own records: assignment, submitted
 * results, technical review, the issued document, the signed Service Sheet, sending of the documents, the unit's
 * return (workshop) and closure. Shared by the progress stepper and the closure checklist; it decides nothing.
 */
export type StepState = 'done' | 'current' | 'pending' | 'blocked' | 'skipped';
export interface JobStep { key: string; label: string; state: StepState; note: string; title?: string }
export interface JobFacts { job: any; results: any[]; documents: any[]; receipts: any[]; forms: any[]; state: any | null; closureGaps: string[] }

export const MAIN_DOC_KINDS = ['calibration_certificate', 'test_report', 'service_report'];
export function jobSteps(props: JobFacts): JobStep[] {
  // docs/28 §5: the server derives the job's progress from its records (one source for the job page, lists and
  // completion): assigned → technician submitted (+ signed sheet alongside) → technical review → report released →
  // report sent (→ unit returned) → closed by the Service manager. The local derivation below is only a fallback.
  if (Array.isArray(props.state?.progress) && props.state.progress.length) return props.state.progress as JobStep[];
  return legacyJobSteps(props);
}
function legacyJobSteps(props: JobFacts): JobStep[] {
  const j = props.job;
  const st: string = j.status;
  const reviewed = ['reviewed', 'closed', 'closed_with_exception'].includes(st);
  const issued = props.documents.find((d) => d.status === 'issued' && MAIN_DOC_KINDS.includes(d.kind));
  const last = props.results.at(-1);
  const out: JobStep[] = [];
  out.push({ key: 'assigned', label: 'Assigned', state: j.assignee_user_id ? 'done' : 'current', note: j.assignee_name ?? 'No technician yet' });
  const workState: StepState = st === 'returned_for_correction' ? 'blocked' : last && st !== 'in_progress' ? 'done' : j.assignee_user_id ? 'current' : 'pending';
  out.push({ key: 'work', label: 'Work submitted', state: workState, note: st === 'returned_for_correction' ? 'Returned for correction' : last ? `Version ${last.version}` : st === 'in_progress' ? 'In progress' : st === 'on_hold' ? 'On hold' : 'Not started' });
  out.push({ key: 'review', label: 'Technical review', state: reviewed ? 'done' : st === 'awaiting_review' ? 'current' : 'pending', note: reviewed ? 'Approved' : st === 'awaiting_review' ? 'Waiting for the reviewer' : '' });
  out.push({ key: 'issued', label: 'Report issued', state: issued ? 'done' : reviewed ? 'current' : 'pending', note: issued ? `${issued.number}${issued.revision ? ` Rev ${issued.revision}` : ''}` : reviewed ? 'With the signatory' : '' });
  if (props.state?.path !== 'none' && (j.service_location === 'on_site' || props.forms.length)) {
    const accepted = props.forms.some((f) => f.status === 'accepted');
    const open = props.forms.find((f) => f.status === 'open');
    const underReview = open?.evidence?.some((e: any) => e.status === 'submitted');
    const returned = open?.evidence?.some((e: any) => e.status === 'returned');
    out.push({
      key: 'signed', label: 'Signed Service Sheet',
      state: accepted ? 'done' : returned && !underReview ? 'blocked' : open ? 'current' : 'pending',
      note: accepted ? 'Reviewed by a second person' : underReview ? 'Signed Service Sheet review pending' : returned ? 'Scan returned' : open ? 'Awaiting the signed copy' : '',
      title: 'The client signs what was done on the visit. It is not technical review and not receipt of a report.',
    });
  }
  const docSets = props.receipts.filter((r) => r.set_kind !== 'unit_return' && !['superseded', 'withdrawn'].includes(r.status));
  const pendingDocs = docSets.filter((r) => r.status === 'pending');
  // docs/34: sending/hand-over of the documents is enough. A receipt step appears only for a connected hospital case
  // (or a company rule shown as a closure item); optional receipts are history, never an outstanding step.
  const receiptExpected = Boolean(props.state?.connected) || props.closureGaps.some((g) => /receipt/i.test(g));
  if (receiptExpected) out.push({
    key: 'receipt', label: props.state?.connected ? 'Hospital receipt' : 'Documents received', state: docSets.length && !pendingDocs.length ? 'done' : docSets.length ? 'current' : 'pending',
    note: docSets.length ? (pendingDocs.length ? `${pendingDocs.length} acknowledgment${pendingDocs.length === 1 ? '' : 's'} pending` : 'Receipt resolved') : '',
    title: 'Receipt acknowledges delivery of the documents only. It is not acceptance of the work or clinical release.',
  });
  if (j.service_location !== 'on_site') {
    const back = j.unit_return?.state === 'returned';
    const ack = back && (j.unit_return?.signed_form || j.unit_return?.earlier_receipt);
    out.push({
      key: 'unit', label: 'Unit returned', state: ack ? 'done' : back ? 'current' : 'pending',
      note: ack ? 'Signed return form on file' : back ? 'Attach the signed return form' : 'At the workshop',
      title: 'Managed in Equipment intake & return: the client-signed return/hand-over form acknowledges the unit.',
    });
  }
  const closed = st === 'closed' || st === 'closed_with_exception';
  out.push({ key: 'closed', label: 'Closed', state: closed ? 'done' : props.state?.stage === 'ready_to_close' ? 'current' : 'pending', note: st === 'closed_with_exception' ? 'With an exception (not client-signed)' : closed ? 'By the Service manager' : props.state?.stage === 'ready_to_close' ? 'Service manager checks and closes' : props.closureGaps.length && reviewed ? `${props.closureGaps.length} item${props.closureGaps.length === 1 ? '' : 's'} open` : '' });
  // Only the first unfinished step is "current": later ones wait.
  let seen = false;
  for (const s of out) {
    if (s.state === 'current' || s.state === 'blocked') { if (seen && s.state === 'current' && !['signed', 'receipt', 'unit'].includes(s.key)) s.state = 'pending'; seen = true; }
  }
  return out;
}
export const STEP_WORD: Record<StepState, string> = { done: 'Done', current: 'In progress', pending: 'Not yet', blocked: 'Needs correction', skipped: 'Not needed' };

/*
 * A service request's progress (docs/29 §11), from its status, lines, quotations and jobs:
 * received, scope confirmed, quoted, authorized, jobs in delivery, completed.
 */
export function requestSteps(r: any, lines: any[], quotations: any[], jobs: any[]): JobStep[] {
  const st: string = r.status;
  const scoped = !['submitted', 'needs_clarification'].includes(st);
  const authorized = lines.filter((l) => l.status === 'authorized').length;
  const live = lines.filter((l) => l.status !== 'cancelled').length;
  const accepted = quotations.find((q) => q.status === 'accepted');
  const openQ = quotations.find((q) => ['draft', 'pending_internal_approval', 'issued', 'revision_requested'].includes(q.status));
  const ended = ['closed', 'closed_with_exception', 'cancelled'];
  const closedJobs = jobs.filter((j) => ended.includes(j.status)).length;
  const out: JobStep[] = [
    { key: 'received', label: 'Received', state: 'done', note: r.requester_name ?? '' },
    { key: 'scope', label: 'Scope confirmed', state: scoped ? 'done' : st === 'needs_clarification' ? 'blocked' : 'current', note: scoped ? `${live} unit${live === 1 ? '' : 's'}` : st === 'needs_clarification' ? 'Waiting for the client' : 'To triage' },
    { key: 'quote', label: 'Quotation', state: accepted || authorized ? 'done' : openQ ? 'current' : scoped ? 'current' : 'pending', note: accepted ? `${accepted.number} accepted` : openQ ? `${openQ.number} · ${String(openQ.status).replace(/_/g, ' ')}` : authorized ? 'Contract basis' : '' },
    { key: 'authorized', label: 'Authorized', state: authorized ? 'done' : 'pending', note: authorized ? `${authorized} of ${live} line${live === 1 ? '' : 's'}` : '' },
    { key: 'delivery', label: 'Jobs in delivery', state: st === 'completed' ? 'done' : jobs.length ? 'current' : 'pending', note: jobs.length ? `${closedJobs} of ${jobs.length} closed` : '' },
    { key: 'completed', label: 'Completed', state: st === 'completed' ? 'done' : 'pending', note: '' },
  ];
  let seen = false;
  for (const s of out) if (s.state === 'current' || s.state === 'blocked') { if (seen) s.state = 'pending'; seen = true; }
  return out;
}
