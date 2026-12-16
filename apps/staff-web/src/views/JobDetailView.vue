<script setup lang="ts">
import PdfLink from '../components/PdfLink.vue';
import RecordHistory from '../components/record/RecordHistory.vue';
import { ASSESSMENT_ARRANGEMENT_LABEL, ASSESSMENT_CONCLUSION_LABEL, CUSTODY_KINDS, DOC_KIND_LABEL, HOLD_REASONS, OUTCOME_LABEL, QUANTITIES, QUANTITY_KEYS, SERVICE_TYPE_LABEL, VERIFICATION_STATUS_LABEL, CUSTODY_KIND_LABEL } from '@bsp/shared';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, apiUrl, fileUrl } from '@bsp/ui/api';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import Badge from '@bsp/ui/components/Badge.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import CompletionPanel from '../components/CompletionPanel.vue';
import MessagesPanel from '../components/MessagesPanel.vue';
import ScheduleDialog from '../components/job/ScheduleDialog.vue';
import TechnicianPanel from '../components/job/TechnicianPanel.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import ScanPanel from '../components/ScanPanel.vue';
import ScanResult from '../components/ScanResult.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import FileList from '../components/FileList.vue';
import Uploader from '../components/Uploader.vue';
import WorkForm from '../components/WorkForm.vue';
import FactList from '../components/record/FactList.vue';
import NextStep from '../components/record/NextStep.vue';
import JobProgress from '../components/record/JobProgress.vue';
import RecordHeader from '../components/record/RecordHeader.vue';
import RecordSection from '../components/record/RecordSection.vue';
import DocumentDelivery from '../components/DocumentDelivery.vue';
import ResultVersion from '../components/record/ResultVersion.vue';
import JobContextBar from '../components/job/JobContextBar.vue';
import AcknowledgmentList from '../components/receipts/AcknowledgmentList.vue';
import { jobNext } from '../lib/nextStep';
import { STAGE_TONE } from '../lib/completion';
/** The life stage is written as a coloured line of text under the number, not a third badge (docs/29 §3.4). */
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, equipmentName, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import { canOpen } from '../nav';

const s = useSession();
const route = useRoute();
const id = route.params.id as string;
const d = ref<any>(null);
const techs = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
const f = reactive({
  assignee: '',
  reopen_reason: '',
  hold_reason: 'waiting_parts',
  note: '',
  review_reason: '',
  self_review_exception: '',
  instrument_confirmation: '',
  ex_instrument: '',
  ex_quantity: '',
  ex_reason: '',
  amendment_reason: '',
  reason: '',
  exception_reason: '',
  exception_file_id: '',
  procedure_id: '',
  proc_reason: '',
  ask_reason: '',
  extra_item: '',
  extra_why: '',
  arrangements: '',
  planned: [] as string[],
  interval: '',
  var_reason: '',
  var_lines: [{ description: '', qty: 1, price: '0.00' }],
  custody: { kind: 'received_from_client', at: '', accessories: '', condition: '', counterparty_name: '', notes: '' },
});
const j = computed(() => d.value?.job);
const has = (a: string) => Boolean(d.value?.actions.includes(a));
/** docs/24: readings whose instrument the records could not show as suitable, or used under an exception. */
const toConfirm = computed(() => (lastResult.value?.status === 'submitted' ? (lastResult.value.readings ?? []).filter((x: any) => x.suitability && (x.suitability.status !== 'suitable' || x.suitability.exception)) : []));
/** The reviewer may allow one instrument for one quantity on this job before submission, with the reason. */
const canException = computed(() => s.can('jobs.review') && j.value?.assignee_user_id !== s.me?.id && ['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction'].includes(j.value?.status));
const instrumentList = ref<any[]>([]);
async function loadInstrumentList() {
  if (!instrumentList.value.length) instrumentList.value = (await api.get('/instruments')).items;
}
const recordException = () =>
  run(async () => {
    await api.post(`/jobs/${id}/instrument-exceptions`, { instrument_id: f.ex_instrument, quantity: f.ex_quantity, reason: f.ex_reason });
    Object.assign(f, { ex_instrument: '', ex_quantity: '', ex_reason: '' });
    await load();
  }, 'Exception recorded');
const revokeException = (eid: string) =>
  run(async () => {
    const reason = window.prompt('Why is this exception withdrawn?');
    if (!reason) return;
    await api.post(`/jobs/${id}/instrument-exceptions/${eid}/revoke`, { reason });
    await load();
  }, 'Exception withdrawn');
const lastResult = computed(() => (d.value?.results.length ? d.value.results[d.value.results.length - 1] : null));
/** Only show the actions panel when it has a control to offer (other actions have their own sections). */
/** The assignee's work page (prepare before start, then record): docs/18 §7. */
/** docs/25: someone who is both the assignee and office staff switches between "My work" and "Office view". */
const officeView = computed(() => route.query.view === 'office');
const isAssignee = computed(() => j.value?.assignee_user_id === s.me?.id);
const hasOffice = computed(() => s.can('jobs.assign', 'jobs.review', 'documents.issue', 'jobs.close', 'custody.manage', 'requests.manage'));
const canWork = computed(() => (has('start') && isAssignee.value) || (has('submit') && ['in_progress', 'returned_for_correction'].includes(j.value.status)));
const showWork = computed(() => canWork.value && !officeView.value);
/** A step of the work page is open: the page header gives the step the screen. */
const inStep = computed(() => showWork.value && Boolean(route.query.step));
const workStarted = computed(() => ['in_progress', 'returned_for_correction'].includes(j.value.status));
/** The office attaches or corrects the service checklist while the work is not yet submitted (docs/21 §3). */
const canSetProc = computed(() => s.can('jobs.assign') && ['ready_to_schedule', 'scheduled', 'in_progress', 'on_hold', 'returned_for_correction'].includes(j.value?.status));
const notStarted = computed(() => ['ready_to_schedule', 'scheduled'].includes(j.value?.status));
const openIssues = computed(() => (d.value?.procedure_requests ?? []).filter((r: any) => r.status === 'open'));
const TERMINAL_JOB_STATES = ['closed', 'closed_with_exception', 'cancelled'];
/** docs/25 §7: a pickup or return delivery, in words (the movement page has the details). */
const mvText = (m: any) =>
  ({ to_schedule: 'to arrange', scheduled: `scheduled${m.planned_date ? ' ' + date(m.planned_date) : ''}${m.planned_time ? ' ' + m.planned_time : ''}`, collected: 'collected, in transit', received: `received ${dateTime(m.workshop_at)}`, dispatched: 'out for delivery', returning: 'not delivered, on the way back to the workshop', delivered: `delivered ${dateTime(m.handover_at)}`, cancelled: 'cancelled' } as Record<string, string>)[m.status] ?? m.status;
const TIER: Record<string, string> = { model: 'this model', category: 'this category', general: 'any unit' };
const instrumentChoices = ref<any[]>([]);
const needsInstruments = computed(() => ['calibration', 'electrical_safety'].includes(j.value?.service_type));
const setChecklist = () =>
  run(async () => {
    await api.post(`/jobs/${id}/procedure`, { procedure_id: f.procedure_id, client_agreed_interval: f.interval || null, reason: f.proc_reason });
    checklistDialog.value = false;
    f.procedure_id = '';
    f.proc_reason = '';
    await load();
  }, 'Checklist attached; the change is on the job history');
const askReviewer = () =>
  run(async () => {
    await api.post('/procedures/requests', { kind: 'new', job_id: id, reason: f.ask_reason });
    f.ask_reason = '';
    await load();
  }, 'Sent to the Technical reviewer');
/* docs/29 §15, decision D-15: anyone in the office (or the assigned technician) may ask the Technical reviewer for an
   extra checklist item on this job's checklist; the reviewer adds it in a new version, which jobs that have not started
   then use. Nobody but the reviewer edits a checklist. */
const extraOpen = ref(false);
const ckAll = ref(false);
const askExtraItem = () =>
  run(async () => {
    await api.post('/procedures/requests', { kind: 'revision', job_id: id, procedure_id: j.value.procedure_id, reason: `Add a checklist item: ${f.extra_item}${f.extra_why ? `\nWhy: ${f.extra_why}` : ''}` });
    f.extra_item = '';
    f.extra_why = '';
    extraOpen.value = false;
    await load();
  }, 'Sent to the Technical reviewer. They add it in a new version of the checklist.');
const saveArrangements = () =>
  run(async () => {
    await api.put(`/jobs/${id}/arrangements`, { arrangements: f.arrangements });
    editArr.value = false;
    await load();
  }, 'Arrangements saved; the technician sees them on the job');
const savePlanned = () =>
  run(async () => {
    await api.put(`/jobs/${id}/planned-instruments`, { instrument_ids: f.planned });
    planEdit.value = false;
    await load();
  }, 'Instruments planned; the technician confirms what is actually used');
/** docs/26: hold a planned instrument for the visit date; an overlap with another visit needs a reason. */
const planEdit = ref(false);
const overlap = reactive<Record<string, string>>({});
const clashFor = ref<string | null>(null);
async function reserve(p: any) {
  const done = await run(async () => {
    await api.post(`/jobs/${id}/instrument-reservations`, { instrument_id: p.id, override_reason: overlap[p.id] ?? '' });
    clashFor.value = null;
    await load();
  }, `${p.tag} reserved`);
  if (!done && p.clashes?.length) clashFor.value = p.id;
}
const release = (p: any) =>
  run(async () => {
    await api.post(`/jobs/${id}/instrument-reservations/${p.reservation.id}/release`, { reason: 'Released by the office' });
    await load();
  }, `${p.tag} released`);
/** The technician's "something stopping the work?" options sit under the steps, not above them. */
const showHelp = computed(() => showWork.value && (has('hold') || has('variation')));
const issuedMain = computed(() => d.value?.documents.find((x: any) => x.status === 'issued' && ['calibration_certificate', 'test_report', 'service_report'].includes(x.kind)));
const openRequest = computed(() => (d.value?.reassignment_requests ?? []).find((r: any) => r.status === 'open') ?? null);
const step = computed(() => (d.value ? jobNext(j.value, { documents: d.value.documents, results: d.value.results, closureGaps: d.value.closure_gaps, completion: d.value.completion_state, procedureRequests: d.value.procedure_requests, assessment: d.value.assessment, openReassignment: openRequest.value } as any) : null));
/** Whether the next step is the viewer's to do now (from the actions the server allows), or someone else's. */
const stepMine = computed(() => {
  if (!j.value) return false;
  const st = j.value.status;
  if (openRequest.value && has('decide_reassignment')) return true;
  if (notStarted.value && canSetProc.value && !j.value.procedure_id) return true;
  if (has('assign') && !j.value.assignee_user_id) return true;
  if (has('schedule') && st === 'ready_to_schedule' && j.value.service_location === 'on_site' && j.value.assignee_user_id) return true;
  if (isAssignee.value && (has('start') || has('submit'))) return true;
  if (st === 'awaiting_review') return has('review');
  if (st === 'reviewed') return issuedMain.value ? Boolean(d.value?.completion_my_action) : has('issue_document');
  return false;
});
/** The next-step line's button: where the viewer does their step (only when it is theirs). */
const stepCta = computed(() => {
  if (!stepMine.value || !j.value) return null;
  if (j.value.status === 'awaiting_review') return { tab: 'results', label: 'Open review' };
  if (j.value.status === 'reviewed') return { tab: 'documents', label: 'Go to documents' };
  return null;
});
/* Tabs of the office view (docs/25 §2): active work first, supporting records one click away. */
const TABS = ['overview', 'results', 'documents', 'messages', 'history'] as const;
const tab = computed(() => (TABS as readonly string[]).includes(String(route.query.tab)) ? String(route.query.tab) : 'overview');
const canMessage = computed(() => s.can('requests.manage', 'jobs.close', 'quotations.manage') && d.value?.job?.request_channel !== 'hospital_integration');
const setTab = (t: string) => router.replace({ query: { ...route.query, tab: t === 'overview' ? undefined : t } });
// docs/34: Send by e-mail opens the shared composer on Messages with this exact revision attached.
const messagesPanel = ref<InstanceType<typeof MessagesPanel> | null>(null);
async function emailDocument(docId: string) {
  await setTab('messages');
  await nextTick();
  messagesPanel.value?.compose({ document_ids: [docId], topic: 'results' });
}
const setView = (v: 'work' | 'office') => router.replace({ query: { view: v === 'office' ? 'office' : undefined } });
/* Preparation before the work starts: what is done, what is missing, and who may do it. */
const scheduleOpen = ref(false);
const prepGaps = computed(() => {
  if (!j.value || !notStarted.value) return [];
  const g = [...(d.value?.readiness ?? []).filter((x: string) => x !== 'No technician assigned')];
  if (!j.value.assignee_user_id) g.push('No technician assigned');
  if (j.value.service_location === 'on_site' && !j.value.visit_id) g.push('Visit date not agreed with the client');
  if (j.value.service_location === 'provider_workshop' && !d.value?.unit_custody?.in_custody) g.push('Unit not yet received at the workshop');
  return g;
});
const arrDialog = ref(false);
const approvers = ref<any[]>([]);
const arr = reactive({ to_location: '', authority_id: '', channel: 'email', decision_date: new Date().toLocaleDateString('en-CA'), reason: '' });
async function openArrangement() {
  Object.assign(arr, { to_location: j.value.service_location === 'on_site' ? 'provider_workshop' : 'on_site', authority_id: '', reason: '' });
  arrDialog.value = true;
  if (!approvers.value.length) {
    const c = await api.get(`/clients/${j.value.client_org_id}`).catch(() => null);
    approvers.value = (c?.contacts ?? []).flatMap((u: any) => (u.authorities ?? []).filter((a: any) => ['approver', 'admin'].includes(a.kind) && !a.revoked_at && (!a.site_id || a.site_id === j.value.site_id)).map((a: any) => ({ id: a.id, name: `${u.full_name} (${a.kind})` })));
  }
}
const saveArrangement = () =>
  run(async () => {
    await api.post(`/jobs/${id}/arrangement-change`, { ...arr, authority_id: arr.authority_id || null });
    arrDialog.value = false;
    await load();
  }, 'Arrangement changed and recorded on the job');
const editArr = ref(false);
const checklistDialog = ref(false);
/* Handover to me (docs/25 §4): the previous technician's draft, read only, can be copied into my own work. */
const handoverToMe = computed(() => (d.value?.handovers ?? []).find((h: any) => h.to_user_id === s.me?.id && isAssignee.value) ?? null);
const myDraftExists = ref<boolean | null>(null);
const prevDraft = ref<any>(null);
const prevOpen = ref(false);
async function readPrev() {
  prevDraft.value = (await api.get(`/jobs/${id}/handovers/${handoverToMe.value.id}/draft`)).draft;
  prevOpen.value = true;
}
const workKey = ref(0);
const copyPrev = () =>
  run(async () => {
    if (!prevDraft.value) prevDraft.value = (await api.get(`/jobs/${id}/handovers/${handoverToMe.value.id}/draft`)).draft;
    await api.put(`/jobs/${id}/draft`, prevDraft.value.payload);
    prevOpen.value = false;
    myDraftExists.value = true;
    workKey.value++;
  }, 'Copied into your work. The previous technician’s draft is unchanged.');
/* Diagnosis / assessment first (docs/23) */
const router = useRouter();
const asm = computed(() => d.value?.assessment ?? null);
const ASM_STATE: Record<string, string> = {
  findings_not_reviewed: 'Findings not reviewed yet: no repair is quoted before technical review',
  no_repair_to_quote: 'No repair recommended by the reviewed findings',
  to_quote: 'Reviewed findings ready: the repair quotation is to be prepared',
  quotation_in_preparation: 'Repair quotation in preparation',
  awaiting_client: 'Repair quotation sent: waiting for the client’s decision',
  revision_requested: 'The client asked for a revised repair quotation',
  repair_authorized: 'Repair authorized by the client: separate repair job',
  repair_declined: 'Repair declined by the client: the unit is NOT repaired',
};
async function proposeRepair() {
  let qid = '';
  if (await run(async () => (qid = (await api.post(`/jobs/${id}/propose-repair`, {})).quotation_id))) await router.push(`/quotations/${qid}`);
}
const docName = computed(() => (j.value?.service_type === 'calibration' ? 'calibration certificate' : j.value?.service_type === 'electrical_safety' ? 'electrical safety test report' : 'service report'));
// The coordinator follows up what is still open; the Service manager closes (docs/18 §2).
/** Closure only once the result is reviewed (docs/19 §6): it lives on Documents & closure; before that the only end is cancelling. */
const closing = computed(() => ['reviewed'].includes(j.value?.status));
const showClose = computed(() => s.isProvider && !closing.value && (has('cancel') || has('close_with_exception')));
const cs = computed(() => d.value?.completion_state ?? null);
/** docs/31: unit identity check by scan, from within this job (reads only). */
const scanOpen = ref(false);
const unitCheck = ref<any | null>(null);
/** docs/27: the completion overview is shown once the work is reviewed (or the job is closed). */
const sheetPath = computed(() => cs.value?.path === 'service_sheet');
/** docs/28: on the service-sheet path the signed sheet moves on its own, from before the visit; the earlier form only after review. */
const showCompletionState = computed(() => s.isProvider && cs.value?.stage && (sheetPath.value ? j.value?.status !== 'cancelled' : ['reviewed', 'closed', 'closed_with_exception'].includes(j.value?.status)));
const life = computed(() => cs.value?.lifecycle ?? null);
/** The assigned technician's view after submission: review state in plain words (docs/22). */
const mySubmission = computed(() => {
  if (!j.value || j.value.assignee_user_id !== s.me?.id || showWork.value || !d.value?.results.length) return null;
  const st = j.value.status;
  // docs/28: submitting finishes the technician's part; it is not closing the job.
  if (st === 'awaiting_review') return { text: 'Your part is done · waiting for technical review', sub: `Version ${lastResult.value?.version} was submitted. The Technical reviewer approves it or returns it to you. The job is not closed yet.`, tone: 'text-warn' };
  if (st === 'returned_for_correction') return { text: 'Returned to you for correction', sub: 'Open the job to see the reason and resubmit.', tone: 'text-bad' };
  if (st === 'reviewed') return { text: 'Your part is done · approved by the Technical reviewer', sub: issuedMain.value ? `The official document is issued. Next: ${life.value?.owner || 'the office'} (${life.value?.label ?? 'completion requirements'}). The job is not closed yet.` : `Next: the Authorized signatory issues the official ${docName.value}. The job is not closed yet.`, tone: 'text-ok' };
  if (st === 'closed') return { text: 'Job closed by the Service manager', sub: 'Every closure requirement was met.', tone: 'text-ok' };
  if (st === 'closed_with_exception') return { text: 'Job closed with an exception', sub: 'Recorded by the Service manager with a reason; not client-signed.', tone: 'text-ink-2' };
  return null;
});
/** docs/34: the Signed Service Sheet panel — on-site jobs on the sheet path, or wherever a sheet/earlier form is on record. */
const showCompletion = computed(() => s.isProvider && ((sheetPath.value && j.value?.service_location === 'on_site' && j.value?.status !== 'cancelled') || d.value?.completion?.length));
/** Optional receipts are shown only as history (any activity) or where they are genuinely required (connected case). */
const shownReceipts = computed(() => (d.value?.receipts ?? []).filter((r: any) => cs.value?.connected || r.evidence_count > 0 || !['pending', 'superseded', 'withdrawn'].includes(r.status)));
const showReceipts = computed(() => shownReceipts.value.length > 0);
const returnLabel = computed(() => {
  const r = d.value?.unit_return;
  if (!r) return { text: '', tone: 'neutral' as const };
  if (r.state === 'returned') return r.signed_form || r.earlier_receipt ? { text: 'Returned · signed form on file', tone: 'ok' as const } : { text: 'Returned · signed form missing', tone: 'warn' as const };
  return { text: r.state === 'on_the_way' ? 'Out for return delivery' : r.state === 'at_workshop' ? 'At the workshop' : 'Not received yet', tone: 'neutral' as const };
});

async function load() {
  d.value = await api.get(`/jobs/${id}`);
  if ((has('assign') || has('handover') || has('decide_reassignment')) && !techs.value.length) techs.value = (await api.get('/admin/users')).items.filter((u: any) => u.is_active && u.kind === 'provider' && u.roles.some((r: any) => ['technician', 'service_manager'].includes(r.role)));
  f.arrangements = j.value.arrangements ?? '';
  f.planned = (d.value.planned_instruments ?? []).map((i: any) => i.id);
  if (handoverToMe.value && myDraftExists.value === null) myDraftExists.value = Boolean((await api.get(`/jobs/${id}/draft`).catch(() => ({ draft: null }))).draft);
  if (canSetProc.value && needsInstruments.value && !instrumentChoices.value.length) instrumentChoices.value = (await api.get(`/instruments/selectable?service_date=${new Date().toLocaleDateString('en-CA')}`).catch(() => ({ items: [] }))).items;
}
onMounted(load);
const post = (path: string, data: unknown, msg: string) =>
  run(async () => {
    await api.post(`/jobs/${id}${path}`, data);
    await load();
  }, msg);
function variation() {
  return post('/variation', { reason: f.var_reason, lines: f.var_lines.map((l) => ({ description: l.description, qty: Number(l.qty), unit_price_cents: Math.round(Number(l.price) * 100) })) }, 'Variation quotation drafted; job is on hold until the client authorizes it');
}
</script>
<template>
  <div v-if="d">
    <!-- docs/35: parent request, visit, and the list this job was opened from (back, previous / next). -->
    <JobContextBar v-if="s.isProvider" v-show="!inStep" :job="j" />
    <RecordHeader v-show="!inStep" :type="`Service job · ${SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL]}`" :title="j.number" :state="life?.label ?? label(j.status)" :compact="showWork">
      <template #badges><Badge :value="j.status" /><span v-if="j.service_type === 'assessment' && asm?.reviewed" class="chip" data-assessment-conclusion>{{ ASSESSMENT_CONCLUSION_LABEL[asm.reviewed.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL] }}</span><Badge v-else-if="j.standing_outcome && j.service_type !== 'assessment'" :value="j.standing_outcome" /></template>
      <template v-if="s.isProvider && life" #state>
        <span v-if="s.isProvider && life" class="sr-only" data-lifecycle :data-key="life.key">{{ life.label }}</span>
      </template>
      <template #lead><span class="font-medium text-ink">{{ equipmentName(j) }}</span><span v-if="j.category" class="text-ink-3"> · {{ j.category }}</span></template>
      <template v-if="!showWork && s.isProvider" #progress><JobProgress :job="j" :results="d.results" :documents="d.documents" :receipts="d.receipts" :forms="d.completion ?? []" :state="cs" :closure-gaps="d.closure_gaps ?? []" /></template>
      <template v-if="!showWork" #next>
        <NextStep :step="step" :mine="stepMine">
          <template v-if="stepCta" #actions><button type="button" class="btn btn-primary btn-sm" data-next-cta @click="setTab(stepCta.tab)">{{ stepCta.label }}</button></template>
        </NextStep>
      </template>
      <template #subtitle>
        <dl class="hfacts">
          <div class="hfacts-wide"><dt>Client and site</dt><dd>{{ j.client_name }} · {{ j.site_name }}<template v-if="j.department_name"> · {{ j.department_name }}</template></dd></div>
          <div><dt>Where</dt><dd>{{ j.service_location === 'on_site' ? 'On site' : 'Provider workshop' }}</dd></div>
          <div data-source-request><dt>From request</dt><dd><RouterLink v-if="canOpen(s, '/requests')" class="link font-mono" :to="`/requests/${j.request_id}`">{{ j.request_number }}</RouterLink><span v-else class="font-mono">{{ j.request_number }}</span></dd></div>
          <div v-if="s.isProvider"><dt>Technician</dt><dd>{{ j.assignee_name ?? 'Not assigned' }}</dd></div>
          <div v-if="j.visit_number"><dt>Visit</dt><dd>{{ date(j.planned_date) }}<template v-if="j.planned_time"> · {{ j.planned_time }}</template></dd></div>
        </dl>
      </template>
      <template v-if="s.isProvider" #actions>
        <div v-if="canWork && hasOffice" class="seg" role="group" aria-label="View" data-view-switch>
          <button type="button" :aria-pressed="!officeView" @click="setView('work')">My work</button>
          <button type="button" :aria-pressed="officeView" @click="setView('office')">Office view</button>
        </div>
        <button v-if="!showWork && canMessage" class="btn" type="button" @click="setTab('messages')"><NavIcon name="mail" :size="15" />Message client</button>
        <!-- The internal worksheet is an office printout; the technician works from the page itself. -->
        <a v-if="!showWork" class="btn" :href="apiUrl(`/jobs/${id}/worksheet.pdf`)" target="_blank" rel="noopener"><NavIcon name="print" :size="15" />Worksheet (PDF)</a>
        <!-- docs/31: confirm the unit by its label (reads only; nothing is started or switched) -->
        <span v-if="showWork && !inStep" class="scan-hint-wrap" data-confirm-unit>
          <button type="button" class="btn" :class="unitCheck ? (unitCheck.match ? 'text-ok' : 'text-bad') : ''" data-scan-unit aria-describedby="scan-hint" @click="scanOpen = true"><NavIcon name="scan" :size="15" />{{ unitCheck ? (unitCheck.match ? 'Unit confirmed' : 'Different unit!') : 'Scan unit' }}</button>
          <span id="scan-hint" role="tooltip" class="scan-hint">Right unit? Scan its label to confirm before you work on it.</span>
        </span>
        <a v-if="!showWork && d.results.length && !issuedMain" class="btn" :href="apiUrl(`/jobs/${id}/draft.pdf`)" target="_blank" rel="noopener" title="Watermarked DRAFT — not the official report">Draft preview</a>
      </template>
    </RecordHeader>

    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <!-- ================= Technician: the work itself, nothing else (docs/25 §2) ================= -->
    <div v-if="showWork" class="space-y-4">
      <section v-if="handoverToMe && !inStep" class="rounded-lg border border-accent/30 bg-accent-soft/40 p-3 text-[13.5px]" data-handover-notice>
        <p class="font-semibold">Handed over to you from {{ handoverToMe.from_name ?? 'another technician' }}</p>
        <p>Reason: {{ handoverToMe.reason }}</p>
        <p v-if="handoverToMe.remaining_work">Remaining work: {{ handoverToMe.remaining_work }}</p>
        <p class="text-ink-3">{{ dateTime(handoverToMe.created_at) }} · by {{ handoverToMe.handed_over_by_name }}<template v-if="handoverToMe.result_versions"> · earlier result versions are kept under the job</template></p>
        <div v-if="handoverToMe.outgoing_draft_saved_at" class="mt-2 flex flex-wrap gap-2">
          <button class="btn btn-sm" type="button" @click="readPrev">Read {{ handoverToMe.from_name }}’s entries</button>
          <button v-if="myDraftExists === false" class="btn btn-sm btn-primary" type="button" :disabled="busy" data-copy-handover @click="copyPrev">Continue from those entries</button>
        </div>
      </section>
      <WorkForm :key="`${d.results.length}-${workStarted}-${workKey}`" :job="j" :last-result="lastResult" :files="d.files" :started="workStarted" :busy-outer="busy" :issues="d.procedure_requests" :planned="d.planned_instruments" :exceptions="d.instrument_exceptions" :assessment="d.assessment" :sheet-step="sheetPath && Boolean(cs?.sheet_gate) && isAssignee" @submitted="load" @uploaded="load" @reported="load" @start="post('/start', {}, 'Work started')">
        <!-- docs/31: the signed sheet is a step of the work (the office printed it before the visit) -->
        <template #sheet><CompletionPanel :job-id="id" :job-status="j.status" :completion="d.completion ?? []" :state="cs" :assignee-id="j.assignee_user_id" :assignee-name="j.assignee_name ?? null" @changed="load" /></template>
      </WorkForm>
      <!-- Less frequent: hold, extra work, reassignment — one quiet line until needed -->
      <details v-if="!inStep && (showHelp || has('request_reassignment'))" id="help" class="help-fold rounded-xl border border-line bg-surface" data-work-help>
        <summary class="cursor-pointer px-4 py-3 text-[14px] font-medium text-ink-2">Something stopping the work? <span class="font-normal text-ink-3">Hold · more work found · reassignment</span></summary>
        <div class="space-y-3 border-t border-line p-3">
        <details v-if="has('hold')" class="rounded-lg border border-line p-3">
          <summary class="cursor-pointer text-[14px] font-medium">Put the job on hold</summary>
          <p class="mt-1 text-[13px] text-ink-3">Waiting for parts, unit in use, no access… You stay assigned. (A wrong checklist: use “Checklist wrong for this unit?” above.)</p>
          <div class="mt-2 space-y-2">
            <div><label class="label" for="hold-t">Reason</label><select id="hold-t" v-model="f.hold_reason" class="input input-lg"><option v-for="h in HOLD_REASONS.filter((x) => x !== 'waiting_client_authorization')" :key="h" :value="h">{{ label(h) }}</option></select></div>
            <div><label class="label" for="hold-note-t">What is happening</label><input id="hold-note-t" v-model="f.note" class="input input-lg" /></div>
            <button class="btn btn-lg" :disabled="!f.note || busy" @click="post('/hold', { reason: f.hold_reason, note: f.note }, 'Put on hold; the office is informed')">Put on hold</button>
          </div>
        </details>
        <details v-if="has('variation') && j.service_type !== 'assessment'" class="rounded-lg border border-line p-3">
          <summary class="cursor-pointer text-[14px] font-medium">Found more work than ordered</summary>
          <div class="mt-2 space-y-2">
            <label class="label" for="var-reason-t">What was found and why more work is needed</label>
            <input id="var-reason-t" v-model="f.var_reason" class="input input-lg" />
            <div v-for="(l, i) in f.var_lines" :key="i" class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_8rem]"><input v-model="l.description" class="input" placeholder="Description" :aria-label="`Line ${i + 1} description`" /><input v-model.number="l.qty" type="number" min="1" class="input" :aria-label="`Line ${i + 1} quantity`" /><input v-model="l.price" class="input" placeholder="Unit ₱" :aria-label="`Line ${i + 1} unit price`" /></div>
            <div class="form-actions"><button class="btn" @click="f.var_lines.push({ description: '', qty: 1, price: '0.00' })">Add line</button><button class="btn btn-primary" :disabled="!f.var_reason || busy" @click="variation">Send to the office for a quotation</button></div>
            <p class="hint">The job waits for the client to authorize the extra work.</p>
          </div>
        </details>
        <div class="rounded-lg border border-line p-3">
          <p class="text-[14px] font-medium">Cannot continue this job yourself?</p>
          <p class="mb-2 text-[13px] text-ink-3">Leave, emergency or another specialist needed. The Service manager decides; you stay assigned until then.</p>
          <TechnicianPanel :job="j" :actions="d.actions" :requests="d.reassignment_requests ?? []" :handovers="[]" :techs="techs" :me-id="s.me?.id" compact @changed="load" />
        </div>
        </div>
      </details>
    </div>

    <!-- ================= Office (and read-only) view ================= -->
    <template v-else>
      <nav class="rtabs" role="tablist" aria-label="Job sections">
        <button v-for="t in TABS.filter((x) => (x !== 'messages' || canMessage) && (x !== 'history' || s.isProvider))" :key="t" type="button" role="tab" class="rtab" :aria-selected="tab === t" :data-tab="t" @click="setTab(t)">
          {{ { overview: 'Overview', results: 'Results', documents: 'Documents & closure', messages: 'Messages', history: 'History' }[t] }}<span v-if="t === 'documents' && d.completion_my_action" class="ml-1 inline-block h-2 w-2 rounded-full bg-warn align-middle" aria-label="(needs you)" /><span v-if="t === 'results' && d.results.length" class="rsection-count">{{ d.results.length }}</span><span v-if="t === 'documents' && d.documents.length && !d.completion_my_action" class="rsection-count">{{ d.documents.length }}</span>
        </button>
      </nav>

      <!-- Overview: what has to happen next on this job -->
      <div v-if="tab === 'overview'" class="record-grid">
        <div class="record-main">
          <!-- The assigned technician after submitting -->
          <RecordSection v-if="mySubmission" id="my-submission" title="Your submitted work">
            <p class="text-[15px] font-semibold" :class="mySubmission.tone" data-submission-state>{{ mySubmission.text }}</p>
            <p class="text-[13.5px] text-ink-2">{{ mySubmission.sub }}</p>
            <div v-if="issuedMain" class="rounded-lg border border-line p-3 text-[13.5px]" data-official-document>
              <p class="font-medium">Official {{ docName }}: {{ issuedMain.number }} Rev {{ issuedMain.revision }}</p>
              <p class="text-ink-3">Issued {{ dateTime(issuedMain.issued_at) }} by {{ issuedMain.issued_by_name }} · read only</p>
              <a class="link" :href="fileUrl(issuedMain.file_id)" target="_blank" rel="noopener">Open the issued PDF</a>
            </div>
          </RecordSection>

          <!-- docs/27: where completion stands, whose move it is; the work itself is on Documents & closure -->
          <RecordSection v-if="showCompletionState" id="completion-summary" title="Closure status" data-completion-summary>
            <template #badges><StatusBadge :label="cs.label" :tone="STAGE_TONE[cs.stage as keyof typeof STAGE_TONE] ?? 'neutral'" /></template>
            <p v-if="cs.owner" class="text-[13.5px]">Next: <span class="font-medium">{{ cs.owner }}</span></p>
            <ul v-if="cs.blockers.length && cs.stage !== 'closed'" class="space-y-0.5 text-[13px] text-ink-3"><li v-for="b in cs.blockers" :key="b">· {{ b }}</li></ul>
            <div class="flex flex-wrap gap-2"><a v-if="sheetPath && cs.form?.status === 'open'" class="btn" :href="fileUrl(cs.form.file_id)" target="_blank" rel="noopener" data-print-sheet>Print sheet {{ cs.form.number }}</a><PdfLink v-else-if="cs.form?.file_id" size="md" :file-id="cs.form.file_id" :label="`View ${cs.form.number}`" /><PdfLink v-if="cs.evidence?.file_id" size="md" :file-id="cs.evidence.file_id" label="Signed copy" doc="(scan)" /><button v-if="d.completion_my_action" class="btn btn-primary" type="button" data-completion-action @click="setTab('documents')">{{ d.completion_my_action }}</button><button v-else type="button" class="link text-[13.5px]" @click="setTab('documents')">Open Documents &amp; closure</button></div>
          </RecordSection>

          <!-- Preparation before execution (docs/25 §2): checklist, technician, visit, arrangements -->
          <RecordSection v-if="s.isProvider && notStarted && (canSetProc || has('assign') || has('schedule'))" id="preparation" title="Preparation" action data-preparation>
            <template #badges><span class="tag" :class="prepGaps.length ? 'text-warn' : 'text-ok'" data-prep-state>{{ prepGaps.length ? `${prepGaps.length} to do before the work starts` : 'Ready for the technician to start' }}</span></template>
            <ul class="prep">
              <li class="prep-row" data-prep="checklist">
                <span class="prep-mark" :class="j.procedure_id && j.procedure_status === 'active' && !openIssues.length ? 'done' : 'todo'" aria-hidden="true">{{ j.procedure_id && !openIssues.length ? '✓' : '!' }}</span>
                <span class="prep-text"><span class="prep-label block">Service checklist</span><span class="prep-value">{{ j.procedure_id ? `${j.procedure_code} v${j.procedure_revision}` : 'Not attached' }}</span><span v-if="j.procedure_title" class="who-line block">{{ j.procedure_title }}</span><span v-if="openIssues.length" class="block text-[12.5px] text-warn">{{ openIssues.length }} open checklist {{ openIssues.length === 1 ? 'issue' : 'issues' }}</span><span v-if="j.procedure_newer" class="block text-[12.5px] text-warn">Version {{ j.procedure_newer.revision }} is published</span></span>
                <button v-if="canSetProc" class="btn btn-sm" :class="j.procedure_id ? '' : 'btn-primary'" type="button" data-open-checklist @click="checklistDialog = true">{{ j.procedure_id ? 'Change…' : 'Attach…' }}</button>
              </li>
              <li class="prep-row" data-prep="technician">
                <span class="prep-mark" :class="j.assignee_user_id ? 'done' : 'todo'" aria-hidden="true">{{ j.assignee_user_id ? '✓' : '!' }}</span>
                <span class="prep-text"><span class="prep-label block">Technician</span><span class="prep-value">{{ j.assignee_name ?? 'Not assigned' }}</span></span>
                <TechnicianPanel :job="j" :actions="d.actions" :requests="d.reassignment_requests ?? []" :handovers="d.handovers ?? []" :techs="techs" :me-id="s.me?.id" @changed="load" />
              </li>
              <li class="prep-row" data-prep="visit">
                <span class="prep-mark" :class="j.visit_id ? 'done' : j.service_location === 'on_site' ? 'todo' : 'na'" aria-hidden="true">{{ j.visit_id ? '✓' : j.service_location === 'on_site' ? '!' : '–' }}</span>
                <span class="prep-text"><span class="prep-label block">{{ j.service_location === 'on_site' ? 'Visit' : 'Unit at the workshop' }}</span>
                  <span v-if="j.service_location === 'on_site'" class="prep-value">{{ d.visit ? `${date(d.visit.planned_date)}${d.visit.planned_time ? ' · ' + d.visit.planned_time : ''}` : 'Date not agreed' }}</span>
                  <span v-else class="prep-value">{{ d.unit_custody?.in_custody ? `Received ${dateTime(d.unit_custody.last.at)}` : 'Expected, not received yet' }}</span>
                  <span v-if="d.visit && d.visit.jobs?.length > 1" class="who-line block">Visit {{ d.visit.number }} · {{ d.visit.jobs.length }} jobs</span>
                  <span v-if="j.preferred_schedule && !j.visit_id" class="who-line block">Client asked for: {{ j.preferred_schedule }}</span></span>
                <button v-if="has('schedule')" class="btn btn-sm" :class="!j.visit_id && j.service_location === 'on_site' ? 'btn-primary' : ''" type="button" data-open-schedule @click="scheduleOpen = true">{{ j.visit_id ? 'Change…' : 'Schedule…' }}</button>
                <RouterLink v-else-if="j.service_location === 'provider_workshop' && canOpen(s, '/intake')" class="btn btn-sm" to="/intake">Equipment intake</RouterLink>
              </li>
              <li class="prep-row" data-prep="arrangements">
                <span class="prep-mark na" aria-hidden="true">i</span>
                <span class="prep-text"><span class="prep-label block">Arrangements for the technician <span class="text-ink-3">(optional)</span></span><span class="block whitespace-pre-line text-[13.5px]">{{ j.arrangements || 'None written' }}</span></span>
                <button v-if="canSetProc" class="btn btn-sm" type="button" @click="editArr = true">Edit…</button>
              </li>
              <li v-if="needsInstruments && canSetProc" class="prep-row" data-prep="instruments">
                <span class="prep-mark na" aria-hidden="true">i</span>
                <span class="prep-text"><span class="prep-label block">Planned reference instruments <span class="text-ink-3">(a plan or reservation is not use: the technician confirms what is actually used)</span></span>
                  <ul v-if="d.planned_instruments.length" class="mt-1 space-y-1.5 text-[13.5px]" data-planned-instruments>
                    <li v-for="p in d.planned_instruments" :key="p.id" class="flex flex-wrap items-center gap-x-2 gap-y-1" :data-planned="p.tag">
                      <RouterLink class="link font-medium" :to="`/instruments/${p.id}`">{{ p.tag }}</RouterLink>
                      <StatusBadge v-if="!p.usable" tone="bad" :label="`Not usable on ${date(p.checked_for)}`" />
                      <StatusBadge v-else-if="p.reservation?.stale" tone="warn" :label="`Reserved for ${date(p.reservation.reserved_for)}: the visit moved`" />
                      <StatusBadge v-else-if="p.reservation" tone="ok" :label="`Reserved ${date(p.reservation.reserved_for)}`" />
                      <StatusBadge v-else tone="neutral" label="Planned only" />
                      <span v-if="!p.usable" class="text-[12.5px] text-bad">{{ p.problems.join('; ') }}</span>
                      <span v-else-if="p.clashes.length && !p.reservation" class="text-[12.5px] text-warn">Also reserved that day for {{ p.clashes.map((x: any) => x.number).join(', ') }}</span>
                      <template v-if="p.usable && p.date_is_visit">
                        <button v-if="!p.reservation || p.reservation.stale" class="btn btn-sm" type="button" :disabled="busy" data-reserve @click="reserve(p)">{{ p.reservation ? 'Move reservation' : 'Reserve' }}</button>
                        <button v-else class="btn btn-sm" type="button" :disabled="busy" @click="release(p)">Release</button>
                      </template>
                      <span v-if="clashFor === p.id" class="flex w-full flex-wrap gap-2"><input v-model="overlap[p.id]" class="input h-8! min-w-48 flex-1" placeholder="Why both jobs can use it that day" :aria-label="`Reason to share ${p.tag}`" /><button class="btn btn-sm" type="button" :disabled="busy || !(overlap[p.id] ?? '').trim()" @click="reserve(p)">Reserve anyway</button></span>
                    </li>
                  </ul>
                  <span v-else class="block text-[13.5px] text-ink-3">None planned.</span>
                  <span v-if="d.planned_instruments.length && !d.planned_instruments[0].date_is_visit" class="hint block">Reserve once the visit date is agreed; availability above is for today.</span>
                  <span v-if="planEdit" class="mt-2 flex flex-wrap gap-x-4 gap-y-1"><label v-for="i in instrumentChoices" :key="i.instrument_id" class="text-[13.5px]" :class="i.usable ? '' : 'text-ink-3'"><input v-model="f.planned" type="checkbox" :value="i.instrument_id" :disabled="!i.usable && !f.planned.includes(i.instrument_id)" /> {{ i.tag }}<template v-if="!i.usable"> (not usable today)</template></label></span></span>
                <button v-if="!planEdit" class="btn btn-sm" type="button" data-edit-plan @click="planEdit = true">Change plan…</button>
                <span v-else class="flex gap-1"><button class="btn btn-sm btn-primary" type="button" :disabled="busy" @click="savePlanned">Save plan</button><button class="btn btn-sm" type="button" @click="planEdit = false">Cancel</button></span>
              </li>
            </ul>
            <ul v-if="prepGaps.length" class="rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn" aria-label="Before the work starts"><li v-for="g in prepGaps" :key="g">{{ g }}</li></ul>
            <p class="hint">Buttons appear only for what your role may do. The technician can start only once a published checklist is attached and no checklist issue is open.</p>
          </RecordSection>

          <!-- Started work: who does it, reassignment and handover -->
          <RecordSection v-if="s.isProvider && !notStarted && hasOffice && (has('handover') || has('request_reassignment') || has('decide_reassignment') || (d.handovers ?? []).length || (d.reassignment_requests ?? []).length)" id="technician" title="Technician and handover" :action="Boolean(openRequest && has('decide_reassignment'))">
            <p class="text-[14px]"><span class="font-medium">{{ j.assignee_name ?? 'No technician' }}</span><span v-if="j.needs_reassignment" class="text-bad"> · needs reassignment (account deactivated)</span></p>
            <TechnicianPanel :job="j" :actions="d.actions" :requests="d.reassignment_requests ?? []" :handovers="d.handovers ?? []" :techs="techs" :me-id="s.me?.id" @changed="load" />
          </RecordSection>

          <!-- Holds and additional work: was "Current step" -->
          <RecordSection v-if="s.isProvider && hasOffice && ['hold', 'resume', 'variation'].some(has)" id="holds" title="Holds and additional work" description="A temporary obstacle (parts, unit in use, no access) is a hold; the technician stays assigned. Extra work found needs a variation the client authorizes.">
            <p v-if="j.status === 'on_hold'" class="text-[14px] text-warn" data-hold-state>On hold: {{ label(j.hold_reason) }}<template v-if="j.hold_note"> — {{ j.hold_note }}</template></p>
            <div v-if="has('hold') || has('resume')" class="flex flex-wrap items-end gap-2">
              <div v-if="has('hold')"><label class="label" for="hold">Hold reason</label><select id="hold" v-model="f.hold_reason" class="input"><option v-for="h in HOLD_REASONS.filter((x) => x !== 'waiting_client_authorization')" :key="h" :value="h">{{ label(h) }}</option></select></div>
              <div class="min-w-56 flex-1"><label class="label" for="hold-note">Note</label><input id="hold-note" v-model="f.note" class="input" /></div>
              <button v-if="has('hold')" class="btn" :disabled="!f.note || busy" @click="post('/hold', { reason: f.hold_reason, note: f.note }, 'Put on hold')">Put on hold</button>
              <button v-if="has('resume')" class="btn btn-primary" :disabled="busy" @click="post('/resume', { note: f.note }, 'Resumed')">Resume</button>
            </div>
            <details v-if="has('variation')" class="rounded-lg border border-line p-3">
              <summary class="cursor-pointer text-[13.5px] font-semibold">Additional work found (variation quotation)</summary>
              <div class="mt-3 space-y-2">
                <label class="label" for="var-reason">What was found and why more work is needed</label>
                <input id="var-reason" v-model="f.var_reason" class="input" />
                <div v-for="(l, i) in f.var_lines" :key="i" class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_8rem]"><input v-model="l.description" class="input" placeholder="Description" :aria-label="`Line ${i + 1} description`" /><input v-model.number="l.qty" type="number" min="1" class="input" :aria-label="`Line ${i + 1} quantity`" /><input v-model="l.price" class="input" placeholder="Unit ₱" :aria-label="`Line ${i + 1} unit price`" /></div>
                <div class="form-actions"><button class="btn" @click="f.var_lines.push({ description: '', qty: 1, price: '0.00' })">Add line</button><button class="btn btn-primary" :disabled="!f.var_reason || busy" @click="variation">Draft variation</button></div>
                <p class="hint">The job is held as “waiting client authorization” until a designated client approver accepts the issued variation.</p>
              </div>
            </details>
          </RecordSection>

          <RecordSection v-if="asm && j.service_type === 'assessment'" id="assessment" title="Diagnosis / assessment" :action="asm.state === 'to_quote' && s.can('quotations.manage')" data-assessment>
            <p class="text-[15px] font-semibold" :class="['repair_declined', 'to_quote', 'awaiting_client', 'revision_requested'].includes(asm.state) ? 'text-warn' : 'text-ink'" data-assessment-state>{{ ASM_STATE[asm.state] ?? asm.state }}</p>
            <FactList stacked :facts="[
              { label: 'Arrangement', value: asm.terms ? ASSESSMENT_ARRANGEMENT_LABEL[asm.terms.arrangement as keyof typeof ASSESSMENT_ARRANGEMENT_LABEL] : 'Not recorded' },
              { label: 'Permission to assess', value: asm.consent ? `${asm.consent.given_by_name} · ${label(asm.consent.channel)} · ${date(asm.consent.consent_date)}${asm.consent.contract_ref ? ' · under ' + asm.consent.contract_ref : ''}` : asm.fee_quotation ? `Diagnostic fee: ${asm.fee_quotation.number} Rev ${asm.fee_quotation.rev_no} accepted${asm.fee_quotation.decided_contact_name ? ' by ' + asm.fee_quotation.decided_contact_name : ''}` : '—' },
              { label: 'Authorized checks', value: asm.terms?.scope_conditions ?? '—' },
              { label: 'Disassembly', value: asm.terms ? (asm.terms.disassembly_allowed ? 'Permitted within the stated checks' : 'Not permitted') : '—' },
            ]" />
            <div v-if="asm.reviewed" class="rounded-lg border border-line p-3 text-[13.5px]">
              <p class="font-medium">Reviewed findings (result v{{ asm.reviewed.version }}): {{ ASSESSMENT_CONCLUSION_LABEL[asm.reviewed.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL] }}</p>
              <p v-if="asm.reviewed.recommended_work"><span class="text-ink-3">Recommended:</span> {{ asm.reviewed.recommended_work }}</p>
              <p v-if="asm.reviewed.parts_needed?.length"><span class="text-ink-3">Parts needed:</span> {{ asm.reviewed.parts_needed.map((p: any) => `${p.qty} × ${p.description}`).join('; ') }}</p>
              <p v-if="asm.reviewed.limitations"><span class="text-ink-3">Limitations:</span> {{ asm.reviewed.limitations }}</p>
            </div>
            <p v-if="asm.follow_up" class="text-[13.5px]">
              <template v-if="asm.follow_up.quotation_id">Repair quotation <RouterLink class="link" :to="`/quotations/${asm.follow_up.quotation_id}`">{{ asm.follow_up.quotation_number }} Rev {{ asm.follow_up.rev_no }}</RouterLink> <Badge :value="asm.follow_up.quote_status" /></template>
              <template v-if="asm.follow_up.repair_job_id"> · repair job <RouterLink class="link font-mono" :to="`/jobs/${asm.follow_up.repair_job_id}`">{{ asm.follow_up.repair_job_number }}</RouterLink> <Badge :value="asm.follow_up.repair_job_status" /></template>
              <span v-if="asm.follow_up.line_status === 'cancelled'" class="block text-warn">{{ asm.follow_up.status_reason }}</span>
            </p>
            <div v-if="asm.state === 'to_quote' && s.can('quotations.manage')" class="form-actions"><button class="btn btn-primary" :disabled="busy" @click="proposeRepair">Prepare the repair quotation from these findings</button></div>
            <p class="hint">Findings are not the client’s approval. Repair, parts and charges start only after the client accepts the repair quotation, as a separate repair job.</p>
          </RecordSection>
          <RecordSection v-if="asm?.origin" id="origin" title="From an assessment">
            <p class="text-[13.5px]">This repair was quoted from the reviewed findings of assessment <RouterLink class="link font-mono" :to="`/jobs/${asm.origin.id}`">{{ asm.origin.number }}</RouterLink>.</p>
          </RecordSection>

          <RecordSection v-if="has('review')" id="review" title="Technical review" action description="Check the result against the assigned checklist, the reference certificates and the decision rule. Approving does not issue the document.">
            <p class="text-[13.5px]"><button type="button" class="link" @click="setTab('results')">Open the submitted result (version {{ lastResult?.version }})</button></p>
            <div><label class="label" for="review-reason">Reason (required when returning)</label><input id="review-reason" v-model="f.review_reason" class="input" /></div>
            <div v-if="lastResult?.performer_user_id === s.me?.id"><label class="label" for="self-review">Same-person review: why the exception applies</label><input id="self-review" v-model="f.self_review_exception" class="input" /></div>
            <div v-if="toConfirm.length" class="rounded-lg border border-warn/40 bg-warn-soft p-3 text-[13.5px]" data-confirm-instruments>
              <p class="font-semibold">Instruments the records could not show as suitable</p>
              <ul class="mt-1 list-disc pl-5"><li v-for="(x, i) in toConfirm" :key="i">{{ x.parameter }} · {{ x.instrument_tag }}: {{ x.suitability.exception ? `used under your exception (${x.suitability.exception})` : x.suitability.reasons.join('; ') }}</li></ul>
              <label class="label mt-2" for="instr-confirm">Your confirmation (required to approve): what you checked</label>
              <textarea id="instr-confirm" v-model="f.instrument_confirmation" class="input" rows="2" placeholder="e.g. Certificate page 2 covers flow 1–1000 mL/h at these settings" />
            </div>
            <div class="form-actions">
              <button class="btn btn-primary" :disabled="busy || (toConfirm.length > 0 && !f.instrument_confirmation.trim())" @click="post('/review', { decision: 'approve', reason: f.review_reason, self_review_exception: f.self_review_exception, instrument_confirmation: f.instrument_confirmation }, 'Approved')">Approve result</button>
              <button class="btn" :disabled="!f.review_reason || busy" @click="post('/review', { decision: 'return', reason: f.review_reason }, 'Returned for correction')">Return for correction</button>
            </div>
          </RecordSection>

          <RecordSection v-if="has('issue_document')" id="issue" :title="`Issue ${docName}`" action description="You issue under your recorded signatory scope, on the provider template printed on the document. You cannot issue for work you performed yourself. The PDF is fixed once issued; corrections are made by an amendment that supersedes it.">
            <p class="hint">Check the draft first: <a class="link" :href="apiUrl(`/jobs/${id}/draft.pdf`)" target="_blank" rel="noopener">Preview report (draft)</a>. Wrong content is corrected by returning the result to the technician, before issue.</p>
            <div v-if="issuedMain"><label class="label" for="amend">Amendment reason (what changed and why)</label><input id="amend" v-model="f.amendment_reason" class="input" /></div>
            <div class="form-actions"><button class="btn btn-primary" :disabled="busy || (issuedMain && !f.amendment_reason)" @click="post('/issue-document', { amendment_reason: issuedMain ? f.amendment_reason : null }, 'Document issued')">{{ issuedMain ? 'Issue amendment' : 'Issue document' }}</button></div>
          </RecordSection>

          <RecordSection v-if="has('reopen')" id="correct-before-issue" title="Correct before issue" description="Found an error in the draft? Send the approved result back to the technician for a corrected version. The approved version and this decision stay in the history; nothing is edited in place. After issue, the only correction is an amendment.">
            <div><label class="label" for="reopen-reason">What must be corrected</label><input id="reopen-reason" v-model="f.reopen_reason" class="input" maxlength="2000" /></div>
            <div class="form-actions"><button class="btn" :disabled="!f.reopen_reason.trim() || busy" @click="post('/reopen-for-correction', { reason: f.reopen_reason }, 'Returned to the technician for correction')">Return for correction before issue</button></div>
          </RecordSection>

          <RecordSection v-if="canException || d.instrument_exceptions?.length" id="instrument-exceptions" title="Instrument exceptions" description="Allow one instrument for one measured quantity on this job when its recorded capability, range or certificate coverage says otherwise and you have checked it is suitable. Never for an invalid certificate or a withdrawn instrument. Shown on the result and confirmed again at review." data-instrument-exceptions>
            <ul v-if="d.instrument_exceptions?.length" class="space-y-1 text-[13.5px]">
              <li v-for="x in d.instrument_exceptions" :key="x.id" :class="x.revoked_at ? 'text-ink-3 line-through' : ''">
                <strong>{{ x.tag }}</strong> for {{ QUANTITIES[x.quantity as keyof typeof QUANTITIES]?.label ?? x.quantity }} · {{ x.reason }} · {{ x.authorized_by_name }}, {{ dateTime(x.authorized_at) }}
                <span v-if="x.revoked_at" class="no-underline"> · withdrawn: {{ x.revoke_reason }}</span>
                <button v-else-if="canException" class="link ml-1 text-[13px]" @click="revokeException(x.id)">Withdraw</button>
              </li>
            </ul>
            <details v-if="canException" class="mt-2" @toggle="loadInstrumentList">
              <summary class="cursor-pointer text-[14px] font-medium">Record an exception</summary>
              <div class="mt-2 grid gap-2 sm:grid-cols-2">
                <div><label class="label" for="ex-inst">Instrument</label><select id="ex-inst" v-model="f.ex_instrument" class="input"><option value="" disabled>Choose…</option><option v-for="i in instrumentList.filter((x) => x.status === 'in_service')" :key="i.id" :value="i.id">{{ i.tag }} — {{ i.description }}</option></select></div>
                <div><label class="label" for="ex-q">Measured quantity</label><select id="ex-q" v-model="f.ex_quantity" class="input"><option value="" disabled>Choose…</option><option v-for="q in QUANTITY_KEYS" :key="q" :value="q">{{ QUANTITIES[q].label }}</option></select></div>
                <div class="sm:col-span-2"><label class="label" for="ex-reason">What you checked and why it is suitable</label><textarea id="ex-reason" v-model="f.ex_reason" class="input" rows="2" /></div>
              </div>
              <div class="form-actions"><button class="btn btn-primary" :disabled="busy || !f.ex_instrument || !f.ex_quantity || !f.ex_reason.trim()" @click="recordException">Record exception</button></div>
            </details>
          </RecordSection>

          <!-- Where the equipment is: on site it stays with the client; workshop work needs intake and return (docs/25 §6) -->
          <RecordSection v-if="s.isProvider && j.procedure_id" id="job-checklist" :title="`Service checklist · ${j.procedure_code} v${j.procedure_revision}`" :description="j.procedure_title" data-job-checklist>
            <template v-if="canOpen(s, '/procedures')" #actions><RouterLink class="link text-[13px]" :to="`/procedures?open=${j.procedure_id}`">Open checklist</RouterLink></template>
            <ol v-if="(j.procedure_checklist ?? []).length" class="jck-list">
              <li v-for="(c, i) in (ckAll ? j.procedure_checklist : j.procedure_checklist.slice(0, 6))" :key="c.key"><span class="jck-n">{{ Number(i) + 1 }}</span><span class="min-w-0 flex-1">{{ c.label }}</span><span v-if="c.required" class="text-[11.5px] text-ink-3">Required</span></li>
            </ol>
            <button v-if="(j.procedure_checklist ?? []).length > 6" type="button" class="link mt-2 text-[13px]" @click="ckAll = !ckAll">{{ ckAll ? 'Show fewer' : `Show all ${j.procedure_checklist.length} items` }}</button>
            <p v-if="(j.procedure_points ?? []).length" class="mt-3 text-[13px] text-ink-2"><span class="font-medium">{{ j.procedure_points.length }} measurement {{ j.procedure_points.length === 1 ? 'point' : 'points' }}:</span> {{ j.procedure_points.map((m: any) => m.label).join(' · ') }}</p>
            <div v-if="!s.can('procedures.manage') && j.procedure_status === 'active'" class="mt-3 border-t border-line pt-3">
              <button v-if="!extraOpen" type="button" class="btn btn-sm" data-ask-extra-item @click="extraOpen = true"><NavIcon name="plus" :size="15" />Ask for an extra item</button>
              <div v-else class="space-y-2">
                <div><label class="label" for="extra-item">Item to add</label><input id="extra-item" v-model="f.extra_item" class="input" placeholder="e.g. Check the door latch and seal" /></div>
                <div><label class="label" for="extra-why">Why it is needed (optional)</label><input id="extra-why" v-model="f.extra_why" class="input" /></div>
                <p class="hint">The Technical reviewer adds it in a new version of {{ j.procedure_code }}. Jobs that have not started then use it; work already started keeps its version.</p>
                <div class="flex flex-wrap gap-2"><button type="button" class="btn btn-ghost" @click="extraOpen = false">Cancel</button><button type="button" class="btn btn-primary" :disabled="busy || f.extra_item.trim().length < 3" @click="askExtraItem">Send to the reviewer</button></div>
              </div>
            </div>
            <p v-else-if="s.can('procedures.manage')" class="mt-3 border-t border-line pt-3 text-[13px] text-ink-3">To add an item, open the checklist and start a new version.</p>
          </RecordSection>

          <RecordSection v-if="s.isProvider && hasOffice" id="equipment" title="Equipment location" data-equipment-location>
            <template v-if="has('arrangement') && !TERMINAL_JOB_STATES.includes(j.status)" #actions><button class="btn btn-sm" type="button" data-arrangement @click="openArrangement">{{ j.service_location === 'on_site' ? 'Pull out to the workshop…' : 'Back to on-site work…' }}</button></template>
            <p v-if="j.service_location === 'on_site'" class="text-[14px]" data-onsite>On site: the unit stays with the client at {{ j.site_name }}. No intake or return is needed; the signed service sheet and delivery of the issued report still apply.</p>
            <template v-else>
              <p class="text-[14px] font-medium" data-workshop-state>{{ d.open_movement?.status === 'collected' ? `On the road: collected ${dateTime(d.open_movement.handover_at)}, not yet received at the workshop` : d.open_movement?.status === 'dispatched' ? 'Out for return delivery' : d.open_movement?.status === 'returning' ? 'Not delivered: with the collector on the way back (not yet confirmed at the workshop)' : d.unit_custody?.in_custody ? `With us since ${dateTime(d.unit_custody.last.at)}${d.unit_custody.last.job_id !== id ? ' (received for ' + d.unit_custody.last.number + ')' : ''}` : d.custody.some((c: any) => c.kind === 'returned_to_client') ? 'Returned to the client' : 'Expected at the workshop: not received yet' }}</p>
              <p v-if="d.unit_custody?.other_open_jobs?.length" class="text-[13px] text-ink-3">Same unit, other open jobs: <template v-for="(x, i) in d.unit_custody.other_open_jobs" :key="x.id"><RouterLink class="link font-mono" :to="`/jobs/${x.id}`">{{ x.number }}</RouterLink><template v-if="Number(i) < d.unit_custody.other_open_jobs.length - 1">, </template></template>. Intake and return are recorded once for the unit.</p>
              <ol v-if="d.custody.length" class="space-y-1 text-[13px]"><li v-for="c in d.custody" :key="c.id"><span class="font-medium">{{ CUSTODY_KIND_LABEL[c.kind] ?? label(c.kind) }}</span> · {{ c.counterparty_name }} · {{ dateTime(c.at) }}<span v-if="c.condition || c.accessories" class="text-ink-3"> · {{ [c.condition, c.accessories].filter(Boolean).join(' · ') }}</span></li></ol>
              <ul v-if="d.movements?.length" class="space-y-1 text-[13px]" data-job-movements>
                <li v-for="m in d.movements" :key="m.id" class="flex flex-wrap items-center gap-2"><RouterLink class="link font-mono" :to="`/movements/${m.id}`">{{ m.number }}</RouterLink><span>{{ m.direction === 'pickup' ? 'Pickup' : 'Return delivery' }} · {{ mvText(m) }}</span><span v-if="m.collector_name" class="text-ink-3">{{ m.collector_name }}</span><span v-if="(m.jobs ?? []).length > 1" class="text-ink-3">· with {{ m.jobs.filter((x: any) => x.id !== id).map((x: any) => x.number).join(', ') }}</span><span v-if="m.discrepancy_status === 'open'" class="text-warn">· discrepancy open</span></li>
              </ul>
              <RouterLink v-if="canOpen(s, '/intake')" class="link text-[13.5px]" to="/intake">{{ d.open_movement ? 'Equipment intake & return' : 'Arrange a pickup or return in Equipment intake & return' }}</RouterLink>
            </template>
            <p v-for="a in d.arrangement_changes ?? []" :key="a.id" class="text-[12.5px] text-ink-3">{{ dateTime(a.created_at) }}: {{ a.from_location === 'on_site' ? 'On site' : 'Workshop' }} → {{ a.to_location === 'on_site' ? 'on site' : 'workshop' }}, authorized by {{ a.authorized_by_name }} ({{ label(a.channel) }}, {{ date(a.decision_date) }}): {{ a.reason }}</p>
          </RecordSection>

          <RecordSection v-if="showClose" id="close" title="End the job early" description="The job is normally closed after the result is reviewed and the document issued, under Documents &amp; closure. Use these only when the work will not be completed.">
            <details v-if="has('close_with_exception')" class="rounded-lg border border-line p-3 text-sm">
              <summary class="cursor-pointer font-medium">Close with an authorized exception (no client signature)…</summary>
              <p class="mt-1 text-[12.5px] text-ink-3">Only when the signed client evidence cannot be obtained. The job is recorded as closed <strong>without</strong> client-signed evidence; it is never shown as signed. Give the full reason and attach supporting evidence (e.g. the e-mail or letter) to this job first.</p>
              <textarea v-model="f.exception_reason" class="input mt-2" rows="2" maxlength="2000" placeholder="Reason (at least 20 characters)" aria-label="Exception reason" />
              <select v-model="f.exception_file_id" class="input mt-2" aria-label="Supporting evidence"><option value="">No supporting file</option><option v-for="x in d.files" :key="x.id" :value="x.id">{{ x.original_name }}</option></select>
              <button class="btn mt-2" :disabled="f.exception_reason.trim().length < 20 || busy" @click="post('/close-with-exception', { reason: f.exception_reason, evidence_file_id: f.exception_file_id || null }, 'Closed with an exception (not client-signed)')">Close with exception</button>
            </details>
            <details v-if="has('cancel')" class="rounded-lg border border-line p-3 text-sm">
              <summary class="cursor-pointer font-medium text-bad">Cancel this job…</summary>
              <div class="mt-2 flex flex-wrap gap-2"><input v-model="f.reason" class="input max-w-md" placeholder="Reason for cancelling" aria-label="Cancellation reason" /><button class="btn btn-danger" :disabled="!f.reason || busy" @click="post('/cancel', { reason: f.reason }, 'Cancelled')">Cancel job</button></div>
            </details>
          </RecordSection>
        </div>

        <aside class="record-aside">
          <RecordSection title="Summary">
            <FactList
              :facts="[
                { label: 'Request', value: j.request_number, to: canOpen(s, '/requests') ? `/requests/${j.request_id}` : null, sub: j.request_status === 'in_delivery' ? 'In delivery: its jobs are at different stages' : label(j.request_status) },
                { label: 'Client', value: j.client_name, to: canOpen(s, '/clients') ? `/clients/${j.client_org_id}` : null },
                { label: 'Site', value: j.site_name, sub: j.department_name },
                { label: 'Unit', value: equipmentName(j), to: canOpen(s, '/equipment') ? `/equipment/${j.equipment_id}` : null, sub: canOpen(s, '/equipment') ? 'Service history on the unit page' : null },
                { label: 'Service', value: SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL], sub: label(j.service_location) },
                { label: 'Authorized by', value: j.authorization_basis === 'assessment_consent' ? `Client’s permission to assess (free)${asm?.consent ? ': ' + asm.consent.given_by_name : ''}` : j.contract_ref ? `Agreement ${j.contract_ref}` : `Quotation ${j.quotation_number} Rev ${j.quotation_rev}` },
                { label: 'Service checklist', value: j.procedure_code ? `${j.procedure_code} v${j.procedure_revision}` : 'Not attached', sub: j.procedure_title, tone: j.procedure_code ? undefined : 'bad' },
                { label: 'Report due', value: j.report_due_at ? date(j.report_due_at) : null, hidden: !j.report_due_at || ['closed', 'cancelled', 'closed_with_exception'].includes(j.status) },
              ]"
            />
            <div v-if="j.scope_text" class="border-t border-line pt-3"><p class="label">Problem / scope</p><p class="text-[13.5px] whitespace-pre-line">{{ j.scope_text }}</p></div>
            <div v-if="j.arrangements && !notStarted" class="border-t border-line pt-3"><p class="label">Arrangements</p><p class="text-[13.5px] whitespace-pre-line">{{ j.arrangements }}</p></div>
          </RecordSection>
          <RecordSection v-if="d.visit && !notStarted" title="Visit">
            <p class="text-[13.5px]">{{ d.visit.number }} · {{ date(d.visit.planned_date) }}<template v-if="d.visit.planned_time"> · {{ d.visit.planned_time }}</template> · {{ label(d.visit.status) }}</p>
            <p v-if="d.visit.jobs?.length > 1" class="text-[12.5px] text-ink-3">With {{ d.visit.jobs.filter((x: any) => x.id !== id).map((x: any) => x.number).join(', ') }}</p>
          </RecordSection>
        </aside>
      </div>

      <!-- Results: the technician's entries, newest first; not the official document -->
      <div v-else-if="tab === 'results'" class="space-y-3">
        <p class="text-[13px] text-ink-3">What was recorded on the job, with its review. The official report or certificate is the issued document.</p>
        <ResultVersion v-for="(r, i) in [...d.results].reverse()" :key="r.id" :r="r" :current="i === 0" :is-test="j.service_type === 'electrical_safety'" :service-type="j.service_type" />
        <p v-if="!d.results.length" class="muted">No result submitted yet.</p>
      </div>

      <!-- Documents & closure (docs/27, docs/28, docs/34): issued documents and how they reached the client, the signed
           Service Sheet and its review, the unit's return (workshop), optional client receipts as history, and closure. -->
      <div v-else-if="tab === 'documents'" class="grid items-start gap-4 lg:grid-cols-2" data-documents-tab>
        <!-- One status line: where closure stands and whose move it is (the details are in the sections below). -->
        <div v-if="showCompletionState" class="cstrip lg:col-span-2" data-completion-state :data-stage="cs.stage">
          <StatusBadge :label="cs.label" :tone="STAGE_TONE[cs.stage as keyof typeof STAGE_TONE] ?? 'neutral'" />
          <span class="text-[13px] text-ink-2">{{ j.service_location === 'on_site' ? 'On-site job · no unit return' : 'Workshop job · return in Equipment intake & return' }}<template v-if="cs.owner && cs.stage !== 'closed'"> · Next: <span class="font-medium text-ink">{{ cs.owner }}</span></template></span>
          <span v-if="d.completion_my_action" class="text-[13px] font-medium text-accent-ink" data-my-action>You: {{ d.completion_my_action }}</span>
          <span v-if="cs.connected" class="basis-full text-[12.5px] text-info">Hospital-connected: the hospital confirms receipt in its own system{{ cs.path === 'none' ? '.' : '; the signed Service Sheet is also required, never instead.' }}</span>
        </div>
        <RecordSection class="lg:col-span-2" title="Official documents (issued)" :count="d.documents.length" description="This job's reports and certificates, each with how it reached the client. Sent or handed over is enough; the client's receipt is not required.">
          <ul v-if="d.documents.length" class="divide-y divide-line text-[13.5px]">
            <li v-for="doc in d.documents" :key="doc.id" class="py-2 first:pt-0 last:pb-0" :data-doc="doc.number">
              <div class="flex flex-wrap items-center justify-between gap-2"><a class="link font-mono text-[13px]" :href="fileUrl(doc.file_id)" target="_blank" rel="noopener">{{ doc.number }}<span v-if="doc.revision"> Rev {{ doc.revision }}</span></a><span class="flex items-center gap-2"><Badge :value="doc.status" /><PdfLink :file-id="doc.file_id" :doc="doc.number" /></span></div>
              <p class="text-ink-2">{{ DOC_KIND_LABEL[doc.kind as keyof typeof DOC_KIND_LABEL] }}<span v-if="doc.shared_with?.length" class="text-[12.5px] text-ink-3" data-shared-doc> · one hand-over slip for this job and {{ doc.shared_with.join(', ') }}</span></p>
              <p class="text-[12px] text-ink-3">{{ dateTime(doc.issued_at) }} · {{ doc.issued_by_name }}</p>
              <p v-if="doc.amendment_reason" class="text-[12px] text-warn">Amendment: {{ doc.amendment_reason }}</p>
              <!-- docs/30: already issued; the coordinator sends it or records how it was delivered (per revision) -->
              <DocumentDelivery v-if="s.isProvider && (d.document_delivery?.[doc.id] || (d.delivery_history ?? []).some((h: any) => h.document_id === doc.id))" :doc="doc" :info="d.document_delivery?.[doc.id] ?? null" :history="d.delivery_history ?? []" :job-id="id" :can-deliver="s.can('custody.manage', 'jobs.close')" :connected="j.request_channel === 'hospital_integration'" @changed="load" @email="emailDocument(doc.id)" />
            </li>
          </ul>
          <p v-else class="muted">None issued yet. The Authorized signatory issues the {{ docName }} after technical review.</p>
          <p v-if="canMessage && issuedMain" class="hint">Send by e-mail from <button type="button" class="link" @click="setTab('messages')">Messages</button>, or record a hand-over, courier or other approved channel. Issuing is not sending; sending is not the client's receipt.</p>
        </RecordSection>
        <div v-if="showCompletion" id="completion-panel" class="scroll-mt-20 lg:col-span-2"><CompletionPanel :job-id="id" :job-status="j.status" :completion="d.completion ?? []" :state="cs" :assignee-id="j.assignee_user_id" :assignee-name="j.assignee_name ?? null" @changed="load" /></div>
        <!-- docs/34: workshop return lives in Equipment intake & return; the client-signed return form is the acknowledgment. -->
        <RecordSection v-if="d.unit_return" id="unit-return" class="lg:col-span-2" title="Unit return" description="Recorded in Equipment intake & return. The client-signed return/hand-over form is the client's acknowledgment of the unit; nothing else is asked." data-unit-return :data-state="d.unit_return.state">
          <template #badges><StatusBadge :label="returnLabel.text" :tone="returnLabel.tone" /></template>
          <p v-if="d.unit_return.state === 'returned'" class="text-[13.5px]">Handed over to <span class="font-medium">{{ d.unit_return.handed_to }}</span> · {{ dateTime(d.unit_return.at) }}<template v-if="d.unit_return.slip"> · slip <PdfLink :file-id="d.documents.find((x: any) => x.id === d.unit_return.slip.id)?.file_id ?? ''" v-if="d.documents.find((x: any) => x.id === d.unit_return.slip.id)" variant="link" :label="d.unit_return.slip.number" /><span v-else class="font-mono">{{ d.unit_return.slip.number }}</span></template></p>
          <p v-if="d.unit_return.signed_form" class="text-[13px] text-ok" data-signed-return>Signed return form on file<template v-if="d.unit_return.signed_form.source === 'delivery' && d.unit_return.movement"> (attached to delivery {{ d.unit_return.movement.number }})</template> · <a class="link" :href="fileUrl(d.unit_return.signed_form.file_id)" target="_blank" rel="noopener">Open scan</a></p>
          <p v-else-if="d.unit_return.earlier_receipt" class="text-[13px] text-ok">Acknowledged under the earlier receipt process (history).</p>
          <p v-else-if="d.unit_return.state === 'returned'" class="text-[13px] text-warn" data-missing-return-form>The signed return form is not attached yet: attach the client-signed hand-over {{ d.unit_return.movement?.status === 'delivered' ? 'to delivery ' + d.unit_return.movement.number : 'to the return' }}.</p>
          <p v-if="d.unit_return.movement?.jobs?.length > 1" class="text-[12.5px] text-ink-3">One hand-over for {{ d.unit_return.movement.jobs.join(', ') }}: the same signed form covers each of these jobs.</p>
          <div class="flex flex-wrap gap-3 text-[13.5px]"><RouterLink v-if="d.unit_return.movement" class="link" :to="`/movements/${d.unit_return.movement.id}`" data-return-movement>Open delivery {{ d.unit_return.movement.number }}</RouterLink><RouterLink v-if="canOpen(s, '/intake')" class="link" to="/intake">Equipment intake &amp; return</RouterLink></div>
        </RecordSection>
        <!-- Optional client receipts: supporting history only (required only for connected cases or a company rule). -->
        <RecordSection v-if="showReceipts" id="receipt-sets" class="lg:col-span-2" :title="cs?.connected ? 'Hospital receipt' : 'Client receipts (optional)'" :count="shownReceipts.length" :description="cs?.connected ? 'Connected case: the hospital confirms receipt in its own system.' : 'Supporting history: a receipt the client chose to confirm or sign. Its absence is not outstanding.'">
          <AcknowledgmentList v-if="s.can('custody.manage', 'jobs.close', 'jobs.assign', 'requests.manage', 'quality.manage')" :job-id="id" compact @changed="load" />
          <ul v-else class="space-y-2 text-[13.5px]">
            <li v-for="rc in shownReceipts" :key="rc.id" class="rounded-md border border-line px-2.5 py-2">
              <div class="flex flex-wrap items-center justify-between gap-1.5"><span class="font-medium">{{ rc.set_kind === 'unit_return' ? 'Returned unit' : rc.set_kind === 'legacy_combined' ? 'Documents and unit (earlier format)' : 'Documents' }}</span><span class="flex gap-1"><Badge :value="rc.status" /><Badge v-if="rc.late" value="late" /></span></div>
              <p class="text-[12px] text-ink-3">{{ (rc.documents ?? []).map((x: any) => x.number + ' Rev ' + x.revision).join(', ') }}<span v-if="rc.acknowledged_by_name"> · {{ rc.status === 'concern_raised' ? 'concern by' : 'by' }} {{ rc.acknowledged_by_name }}</span></p>
            </li>
          </ul>
        </RecordSection>
        <RecordSection v-if="s.isProvider && closing && (has('close') || has('close_with_exception') || s.can('custody.manage', 'jobs.assign'))" id="close" class="lg:col-span-2" title="Closure" :action="has('close')" description="The Service manager checks that every required obligation is met, then closes. Closing is not clinical release." data-closure>
          <ul v-if="d.closure_gaps?.length" class="space-y-0.5 rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn" aria-label="Open closure obligations"><li v-for="g in d.closure_gaps" :key="g">Open: {{ g }}</li></ul>
          <p v-else class="text-[13px] text-ok">Every required obligation is met.</p>
          <p v-if="!has('close')" class="hint">The Service manager closes the job.</p>
          <div v-if="has('close')" class="form-actions"><button class="btn btn-primary" :disabled="busy || (d.closure_gaps?.length ?? 0) > 0" data-close-job @click="post('/close', {}, 'Job closed')">Close job</button></div>
          <details v-if="has('close_with_exception')" class="rounded-lg border border-line p-3 text-sm">
            <summary class="cursor-pointer font-medium">Close with an authorized exception…</summary>
            <p class="mt-1 text-[12.5px] text-ink-3">Only when a required item genuinely cannot be obtained (for example the client representative cannot sign). The job is recorded as closed with an exception and never shown as signed. Give the full reason and attach supporting evidence (e.g. the e-mail or letter) to this job first.</p>
            <textarea v-model="f.exception_reason" class="input mt-2" rows="2" maxlength="2000" placeholder="Reason (at least 20 characters)" aria-label="Exception reason" />
            <select v-model="f.exception_file_id" class="input mt-2" aria-label="Supporting evidence"><option value="">No supporting file</option><option v-for="x in d.files" :key="x.id" :value="x.id">{{ x.original_name }}</option></select>
            <button class="btn mt-2" :disabled="f.exception_reason.trim().length < 20 || busy" @click="post('/close-with-exception', { reason: f.exception_reason, evidence_file_id: f.exception_file_id || null }, 'Closed with an exception (not client-signed)')">Close with exception</button>
          </details>
        </RecordSection>
        <RecordSection class="lg:col-span-2" title="Supporting files" :count="d.files.length" description="Internal evidence. A file goes to the client only when ticked in a message.">
          <FileList :files="d.files" />
          <Uploader v-if="s.isProvider" owner-kind="job" :owner-id="id" kind="supporting" label="Attach a supporting document (internal)" @uploaded="load" />
        </RecordSection>
      </div>

      <MessagesPanel v-else-if="tab === 'messages' && canMessage" ref="messagesPanel" :request-id="j.request_id" :request-number="j.request_number" :job-id="id" :documents="d.documents" :files="d.files" :default-subject="`${j.request_number} · ${j.number}`" />

      <RecordSection v-else-if="tab === 'history'" id="history" title="History" description="Who did what and when, with reasons. Includes this job's documents, receipts, handovers and messages.">
        <RecordHistory kind="job" :id="id" :refresh-key="d" />
      </RecordSection>
    </template>

    <!-- Dialogs -->
    <ScheduleDialog :open="scheduleOpen" :job-id="id" :job="j" :visit="d.visit" @close="scheduleOpen = false" @changed="load" />
    <UiDialog :open="checklistDialog" title="Service checklist" :description="notStarted ? 'The technician follows the attached version. Only published checklists for this unit and service are listed.' : 'Work has started: the job keeps its version unless you move it, with a reason.'" wide @close="checklistDialog = false">
      <p v-if="j.procedure_id" class="text-[14px]"><span class="font-medium">Now: {{ j.procedure_code }} v{{ j.procedure_revision }}</span> — {{ j.procedure_title }}</p>
      <div v-for="r in openIssues" :key="r.id" class="rounded-lg border border-warn p-3 text-[13.5px]" data-checklist-issue>
        <p class="font-medium">{{ r.kind === 'job_issue' ? 'Problem reported' : 'Checklist requested' }} by {{ r.requested_by_name }}</p><p class="whitespace-pre-line">{{ r.reason }}</p>
        <p class="text-ink-3">{{ r.kind === 'job_issue' ? 'Attaching the right checklist answers it, or ask the Technical reviewer for a new version.' : 'Waiting for the Technical reviewer.' }}</p>
      </div>
      <template v-if="d.procedure_options?.length">
        <div><label class="label" for="procedure">{{ d.procedure_best.length > 1 ? `${d.procedure_best.length} checklists apply equally: choose one` : 'Checklist' }}</label><select id="procedure" v-model="f.procedure_id" class="input"><option value="">Choose…</option><option v-for="p in d.procedure_options.filter((x: any) => x.id !== j.procedure_id)" :key="p.id" :value="p.id">{{ p.code }} v{{ p.revision }} — {{ p.title }} (for {{ TIER[p.tier] }})</option></select></div>
        <div v-if="!notStarted && f.procedure_id"><label class="label" for="proc-reason">Why change it now (work has started)</label><input id="proc-reason" v-model="f.proc_reason" class="input" /></div>
        <div v-if="j.service_type === 'calibration'"><label class="label" for="interval">Interval agreed with the client (optional)</label><input id="interval" v-model="f.interval" class="input" placeholder="Leave blank unless agreed" /></div>
      </template>
      <div v-else-if="!openIssues.some((r: any) => r.kind === 'new')" class="space-y-2">
        <p class="text-[13.5px] text-bad">No published checklist applies to this unit and service.</p>
        <div><label class="label" for="ask">Ask the Technical reviewer for one: what is needed</label><input id="ask" v-model="f.ask_reason" class="input" /></div>
      </div>
      <template #footer>
        <button class="btn" type="button" @click="checklistDialog = false">Cancel</button>
        <button v-if="d.procedure_options?.length" class="btn btn-primary" :disabled="!f.procedure_id || busy || (!notStarted && !f.proc_reason)" @click="setChecklist">Attach</button>
        <button v-else class="btn btn-primary" :disabled="!f.ask_reason || busy" @click="askReviewer(); checklistDialog = false">Ask reviewer</button>
      </template>
    </UiDialog>
    <UiDialog :open="editArr" title="Arrangements for the technician" description="Contact, access and where to go. The technician sees this on the job." @close="editArr = false">
      <textarea id="arr" v-model="f.arrangements" class="input" rows="4" aria-label="Arrangements" placeholder="e.g. Ask for the biomedical engineer at the ICU desk; bring the trolley through gate 2" />
      <template #footer><button class="btn" type="button" @click="editArr = false">Cancel</button><button class="btn btn-primary" :disabled="busy || f.arrangements === (j.arrangements ?? '')" @click="saveArrangements">Save</button></template>
    </UiDialog>
    <UiDialog :open="arrDialog" :title="arr.to_location === 'provider_workshop' ? 'Pull the unit out to the workshop' : 'Back to on-site work'" description="Recorded on the job with the client's authorization. Workshop custody applies only after the unit is actually received." @close="arrDialog = false">
      <div v-if="arr.to_location === 'provider_workshop'"><label class="label" for="arr-auth">Authorized by (client approver)</label><select id="arr-auth" v-model="arr.authority_id" class="input"><option value="">Choose…</option><option v-for="a in approvers" :key="a.id" :value="a.id">{{ a.name }}</option></select><p v-if="!approvers.length" class="hint">No designated approver found for this site, or you cannot read the client's contacts.</p></div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="arr-ch">How</label><select id="arr-ch" v-model="arr.channel" class="input"><option value="email">E-mail</option><option value="phone">Phone</option><option value="in_person">In person</option><option value="letter">Letter</option></select></div>
        <div><label class="label" for="arr-date">Decision date</label><input id="arr-date" v-model="arr.decision_date" type="date" class="input" /></div>
      </div>
      <div><label class="label" for="arr-reason">Reason</label><textarea id="arr-reason" v-model="arr.reason" class="input" rows="2" /></div>
      <template #footer><button class="btn" type="button" @click="arrDialog = false">Cancel</button><button class="btn btn-primary" :disabled="busy || !arr.reason.trim() || (arr.to_location === 'provider_workshop' && !arr.authority_id)" @click="saveArrangement">Record change</button></template>
    </UiDialog>
    <UiDialog :open="prevOpen" :title="`${handoverToMe?.from_name ?? 'Previous'} entries (read only)`" description="Saved by the previous technician. Copying them into your work leaves their draft unchanged." wide @close="prevOpen = false">
      <template v-if="prevDraft?.payload?.form">
        <dl class="factlist">
          <div><dt>Saved</dt><dd>{{ dateTime(prevDraft.saved_at) }}</dd></div>
          <div v-if="prevDraft.payload.form.findings"><dt>Findings</dt><dd class="whitespace-pre-line">{{ prevDraft.payload.form.findings }}</dd></div>
          <div v-if="prevDraft.payload.form.work_performed"><dt>Work performed</dt><dd class="whitespace-pre-line">{{ prevDraft.payload.form.work_performed }}</dd></div>
          <div><dt>Checklist answers</dt><dd>{{ Object.keys(prevDraft.payload.form.answers ?? {}).length }}</dd></div>
          <div><dt>Measurements</dt><dd>{{ (prevDraft.payload.form.readings ?? []).filter((x: any) => x.as_found).map((x: any) => `${x.parameter}: ${x.as_found} ${x.unit}`).join('; ') || 'None' }}</dd></div>
        </dl>
      </template>
      <p v-else class="muted">No saved entries.</p>
      <template #footer><button class="btn" type="button" @click="prevOpen = false">Close</button><button v-if="myDraftExists === false && prevDraft" class="btn btn-primary" :disabled="busy" @click="copyPrev">Continue from these entries</button></template>
    </UiDialog>
    <UiDialog :open="scanOpen" title="Confirm the unit" description="Scan the BITS label on the equipment, or type its code or serial. This only checks the unit; it does not start or change the job." @close="scanOpen = false">
      <ScanPanel v-if="!unitCheck || !scanOpen" :job-id="id" auto-start @result="(r) => (unitCheck = r)" />
      <ScanResult v-else :result="unitCheck" in-job @again="unitCheck = null" @pick="() => (unitCheck = null)" />
    </UiDialog>
  </div>
</template>

<style scoped>
.cstrip { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem 0.75rem; border: 1px solid var(--color-line); border-radius: 0.75rem; background: var(--color-surface, #fff); padding: 0.625rem 1rem; }
.jck-list { overflow: hidden; border-radius: 0.5rem; border: 1px solid var(--color-line); }
.jck-list > li { display: flex; align-items: flex-start; gap: 0.625rem; padding: 0.5rem 0.75rem; font-size: 13.5px; }
.jck-list > li + li { border-top: 1px solid var(--color-line); }
.jck-n { display: grid; place-items: center; flex-shrink: 0; width: 1.25rem; height: 1.25rem; margin-top: 1px; border-radius: 9999px; background: var(--color-sunken); font-size: 10.5px; font-weight: 600; color: var(--color-ink-3); }
.scan-hint-wrap { position: relative; display: inline-flex; }
.scan-hint { position: absolute; top: calc(100% + 8px); right: 0; z-index: 20; width: max-content; max-width: 15rem; padding: 6px 10px; border-radius: 8px; background: var(--color-ink); color: #fff; font-size: 12.5px; line-height: 1.35; opacity: 0; pointer-events: none; transform: translateY(-2px); }
.scan-hint::before { content: ''; position: absolute; top: -5px; right: 18px; border: 5px solid transparent; border-top: 0; border-bottom-color: var(--color-ink); }
.scan-hint-wrap:hover .scan-hint, .scan-hint-wrap:focus-within .scan-hint { opacity: 1; transform: none; }
@media (prefers-reduced-motion: no-preference) { .scan-hint { transition: opacity 150ms ease, transform 150ms ease; } }
</style>
