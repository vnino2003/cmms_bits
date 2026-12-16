import { DOC_KIND_LABEL } from '@bsp/shared';
import { date, label } from '@bsp/ui/format';

/**
 * The next action on a record and who is responsible for it (docs/17). Derived only from the record's
 * own state, with the same owners as the Overview pipeline and queues; it never grants anything: the
 * buttons for a step still appear only for people the server allows.
 */
export interface NextStepInfo {
  action: string;
  owner: string;
  tone: 'info' | 'warn' | 'bad' | 'done';
  note?: string;
}

export function requestNext(r: any, lines: any[], quotations: any[]): NextStepInfo {
  const pending = lines.filter((l) => l.status === 'pending').length;
  const latest = (st: string) => quotations.find((q) => q.status === st);
  // Diagnosis / assessment first (docs/23): a free or agreement assessment needs its terms and the client's permission.
  const asmOpen = lines.filter((l) => l.status === 'pending' && l.service_type === 'assessment' && l.assessment_terms?.arrangement !== 'diagnostic_fee');
  if (['scoped', 'in_delivery'].includes(r.status) && asmOpen.length) {
    const noTerms = asmOpen.some((l) => !l.assessment_terms);
    return { action: noTerms ? 'Record the assessment arrangement and authorized checks, then the client’s permission to assess' : 'Record the client’s permission to assess (creates the assessment job)', owner: 'Service coordinator', tone: 'warn', note: 'Permission to assess never authorizes repair, parts or other charges' };
  }
  switch (r.status) {
    case 'submitted':
      return { action: 'Review the request, link every unit, check the service checklist for each line and confirm the scope', owner: 'Service coordinator', tone: 'info' };
    case 'needs_clarification':
      return { action: 'Waiting for the client’s answer to the clarification question', owner: 'Client requester (follow-up: service coordinator)', tone: 'warn' };
    case 'scoped': {
      const internal = latest('pending_internal_approval');
      if (internal) return { action: `Approve or return the pricing of ${internal.number} Rev ${internal.rev_no}`, owner: 'Service manager (not the preparer)', tone: 'info' };
      const issued = latest('issued');
      if (issued) return { action: `Record the client’s decision on ${issued.number} Rev ${issued.rev_no}`, owner: 'Client approver decides; service coordinator records it', tone: 'info', note: `Valid until ${date(issued.valid_until)}` };
      const draft = latest('draft') ?? latest('revision_requested');
      if (draft) return { action: `Complete and issue quotation ${draft.number}`, owner: 'Service coordinator', tone: 'info' };
      return { action: pending ? `Prepare a quotation, or authorize under an agreement in force (${pending} ${pending === 1 ? 'line' : 'lines'} pending)` : 'Every line is decided', owner: 'Service coordinator', tone: 'info' };
    }
    case 'in_delivery':
      return {
        action: pending ? `Jobs in progress; ${pending} ${pending === 1 ? 'line is' : 'lines are'} still to be authorized` : 'Jobs in progress: follow each job below',
        owner: 'Service manager oversees; each job has its own owner',
        tone: 'info',
      };
    case 'completed':
      return { action: 'Completed: every job is closed or cancelled', owner: '', tone: 'done' };
    case 'declined':
      return { action: 'Declined', owner: '', tone: 'done', note: r.status_reason };
    case 'withdrawn':
      return { action: 'Withdrawn', owner: '', tone: 'done', note: r.status_reason };
    default:
      return { action: label(r.status), owner: '', tone: 'done' };
  }
}

const docFor = (serviceType: string) =>
  serviceType === 'assessment' ? 'assessment report' : DOC_KIND_LABEL[serviceType === 'calibration' ? 'calibration_certificate' : serviceType === 'electrical_safety' ? 'test_report' : 'service_report'].toLowerCase();

export function jobNext(j: any, opts: { documents: any[]; results: any[]; closureGaps?: string[]; procedureRequests?: any[]; assessment?: any }): NextStepInfo {
  const tech = j.assignee_name ? `Technician: ${j.assignee_name}` : 'Technician (not yet assigned)';
  const last = opts.results.at(-1);
  // Not started and no usable checklist: the office attaches one (or the Technical reviewer publishes one first).
  if (['ready_to_schedule', 'scheduled'].includes(j.status) && (!j.procedure_id || (j.procedure_status && j.procedure_status !== 'active'))) {
    const asked = (j.procedure_requests ?? opts.procedureRequests ?? []).some((r: any) => r.status === 'open' && r.kind !== 'revision');
    return asked
      ? { action: 'A service checklist was requested: waiting for the Technical reviewer to publish it, then attach it', owner: 'Technical reviewer, then the Service coordinator or Service manager', tone: 'warn' }
      : { action: 'Attach the applicable service checklist (the technician cannot start without one)', owner: 'Service coordinator or Service manager', tone: 'warn' };
  }
  switch (j.status) {
    case 'ready_to_schedule':
      // docs/25: assigning a technician and agreeing the date are separate preparation steps.
      if (!j.assignee_user_id) return { action: j.service_location === 'on_site' ? 'Assign a technician and agree the visit date' : 'Assign a technician', owner: 'Service coordinator or Service manager', tone: 'info' };
      if (j.service_location === 'on_site' && !j.visit_id) return { action: 'Agree the visit date with the client', owner: 'Service coordinator or Service manager', tone: 'info', note: `${j.assignee_name} is assigned and may prepare meanwhile.` };
      return { action: 'Start work', owner: tech, tone: 'info' };
    case 'scheduled':
      return { action: `Start work${j.planned_date ? ` on ${date(j.planned_date)}` : ''}`, owner: tech, tone: 'info' };
    case 'in_progress':
      if ((opts as any).openReassignment) return { action: 'Decide the reassignment request', owner: 'Service manager', tone: 'warn', note: `Asked by ${(opts as any).openReassignment.requested_by_name}: ${(opts as any).openReassignment.reason}. ${j.assignee_name} stays assigned until then.` };
      if (j.service_location === 'provider_workshop' && !j.received_at) return { action: 'Record receipt of the unit (intake slip), then do the work', owner: 'Service coordinator, then the technician', tone: 'info' };
      return { action: 'Record the results and submit them for technical review', owner: tech, tone: 'info' };
    case 'on_hold':
      if (j.hold_reason === 'waiting_client_authorization') return { action: 'Waiting for the client to authorize the variation quotation', owner: 'Client approver decides; service coordinator records it', tone: 'warn', note: j.hold_note };
      return { action: `On hold: ${label(j.hold_reason)}. Resolve, then resume`, owner: j.assignee_name ? `${tech}; the Service manager follows up` : 'Service manager', tone: 'warn', note: j.hold_note };
    case 'awaiting_review':
      return { action: `Technically review result version ${last?.version ?? ''}`.trim(), owner: `Technical reviewer (not ${last?.performer_name ?? 'the performer'})`, tone: 'info' };
    case 'returned_for_correction':
      return { action: 'Correct the result and submit it again', owner: tech, tone: 'warn', note: last?.reviews?.at(-1)?.reason };
    case 'reviewed': {
      const issued = opts.documents.some((d) => d.status === 'issued' && ['calibration_certificate', 'test_report', 'service_report'].includes(d.kind));
      // Diagnosis / assessment (docs/23): the repair decision is the client's; while it is open, say who moves next.
      const a = opts.assessment;
      if (j.service_type === 'assessment' && a) {
        const meanwhile = issued ? undefined : 'Meanwhile the Authorized signatory can issue the assessment report';
        const qn = a.follow_up?.quotation_number ? ` ${a.follow_up.quotation_number}` : '';
        if (a.state === 'to_quote') return { action: 'Prepare the repair quotation from the reviewed findings', owner: 'Service coordinator', tone: 'warn', note: meanwhile };
        if (a.state === 'quotation_in_preparation') return { action: `Price and send the repair quotation${qn}`, owner: 'Service coordinator', tone: 'info', note: meanwhile };
        if (a.state === 'awaiting_client') return { action: `Waiting for the client’s decision on the repair quotation${qn}`, owner: 'Client · follow-up: Service coordinator', tone: 'warn', note: meanwhile };
        if (a.state === 'revision_requested') return { action: `Revise the repair quotation${qn} as the client asked`, owner: 'Service coordinator', tone: 'warn', note: meanwhile };
      }
      if (!issued) return { action: `Issue the ${docFor(j.service_type)}`, owner: `Authorized signatory with that scope (not ${last?.performer_name ?? 'the performer'})`, tone: 'info' };
      // docs/27: once the document is issued, the derived completion stage says what is next and whose move it is.
      const c = (opts as { completion?: { stage: string; owner: string; blockers: string[]; path?: string } | null }).completion;
      if (c?.stage) {
        const ACTION: Record<string, string> = {
          not_ready: c.blockers[0] ?? 'Finish what closure needs',
          form_to_prepare: 'Prepare the Service Sheet',
          awaiting_signed_copy: 'Have the Service Sheet signed and upload the complete scan',
          returned: 'Upload a corrected signed Service Sheet',
          for_review: 'Signed Service Sheet review',
          follow_up: c.blockers[0] ?? 'Send or hand over the issued document',
          ready_to_close: 'Check the obligations and close the job',
        };
        if (ACTION[c.stage]) return { action: ACTION[c.stage]!, owner: c.owner, tone: c.stage === 'returned' ? 'bad' : c.stage === 'for_review' || c.stage === 'follow_up' ? 'warn' : 'info', note: 'Under Documents & closure' };
      }
      const gaps = opts.closureGaps ?? [];
      if (gaps.length) return { action: gaps[0]!, owner: 'Service coordinator follows up; Service manager closes', tone: 'info', note: gaps.length > 1 ? `${gaps.length - 1} more open ${gaps.length - 1 === 1 ? 'item' : 'items'} for closure` : undefined };
      return { action: 'Close the job', owner: 'Service manager', tone: 'info' };
    }
    case 'closed':
      return { action: `Closed${j.closed_at ? ` on ${date(j.closed_at)}` : ''}`, owner: '', tone: 'done' };
    case 'closed_with_exception':
      return { action: 'Closed with an authorized exception (not client-signed)', owner: '', tone: 'done', note: j.close_reason };
    case 'cancelled':
      return { action: 'Cancelled', owner: '', tone: 'done', note: j.close_reason };
    default:
      return { action: label(j.status), owner: '', tone: 'done' };
  }
}

export function quotationNext(rev: any): NextStepInfo {
  switch (rev?.status) {
    case 'draft':
      return { action: 'Complete the lines and terms, then issue it (or ask for pricing approval when the policy requires it)', owner: 'Service coordinator', tone: 'info' };
    case 'pending_internal_approval':
      return { action: 'Approve or return the pricing', owner: 'Service manager (not the preparer)', tone: 'info' };
    case 'issued':
      return { action: 'Record the client’s decision with evidence (PO, signed quotation or written approval)', owner: 'Client approver decides; service coordinator records it', tone: 'info', note: `Valid until ${date(rev.valid_until)}` };
    case 'revision_requested':
      return { action: 'Prepare a new revision with the requested changes', owner: 'Service coordinator', tone: 'warn' };
    case 'accepted':
      return { action: 'Accepted: the authorized lines became jobs', owner: '', tone: 'done' };
    case 'declined':
      return { action: 'Declined by the client', owner: '', tone: 'done' };
    case 'expired':
      return { action: 'Expired without a decision', owner: 'Service coordinator may issue a new revision', tone: 'done' };
    case 'superseded':
      return { action: 'Superseded by a later revision', owner: '', tone: 'done' };
    default:
      return { action: label(rev?.status), owner: '', tone: 'done' };
  }
}

export function inquiryNext(i: any): NextStepInfo {
  const owner = i.owner_name ? `Owner: ${i.owner_name}` : 'Service coordinator (no owner yet)';
  switch (i.status) {
    case 'new':
      return { action: i.next_action || 'Verify the inquiry, then convert it to a request or reply', owner, tone: 'info', note: i.next_action_due ? `Due ${date(i.next_action_due)}` : undefined };
    case 'in_review':
      return { action: i.next_action || 'Finish the review and convert or close it', owner, tone: 'info', note: i.next_action_due ? `Due ${date(i.next_action_due)}` : undefined };
    case 'clarification':
      return { action: 'Waiting for the contact’s answer', owner: `Contact person (follow-up: ${i.owner_name ?? 'service coordinator'})`, tone: 'warn' };
    case 'converted':
      return { action: 'Converted to a service request', owner: '', tone: 'done' };
    case 'closed':
      return { action: 'Closed', owner: '', tone: 'done', note: i.close_reason };
    default:
      return { action: label(i.status), owner, tone: 'info' };
  }
}
