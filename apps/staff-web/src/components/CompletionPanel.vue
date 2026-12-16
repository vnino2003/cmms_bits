<script setup lang="ts">
import PdfLink from './PdfLink.vue';
import { computed, reactive, ref } from 'vue';
import { SIGNED_COPY_CHANNEL_LABEL } from '@bsp/shared';
import { api, fileUrl } from '@bsp/ui/api';
import { dateTime, date, today } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import Uploader from './Uploader.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Signed client evidence of the work (docs/28; earlier process docs/27):
 *  - Service sheet (default): prepared from the job BEFORE the visit by the coordinator or the assigned technician,
 *    signed on site by the client representative, uploaded to this job (technician first, coordinator as backup) —
 *    also before any report exists — and reviewed by a different person. It acknowledges the visit and the work as
 *    written only: not technical review, not the report, not a safety certification, not receipt of any document.
 *  - docs/34: the generic completion form of the earlier process is retired. Forms already on a job stay in the history
 *    exactly as recorded (an accepted one still counts for that job); nothing new is prepared or asked for.
 * Upload alone is never approval. Signed paper is never edited: a later correction gets a recorded decision.
 */
const props = defineProps<{ jobId: string; jobStatus: string; completion: any[]; state: any; assigneeId: string | null; assigneeName: string | null }>();
const emit = defineEmits<{ changed: [] }>();
const s = useSession();
const { busy, error, ok, run } = useAction();

const noun = 'service sheet';
const forms = computed(() => props.completion.filter((f) => f.kind === 'service_sheet'));
const older = computed(() => props.completion.filter((f) => f.kind !== 'service_sheet'));
const candidates = ref<any[] | null>(null);
const picked = ref<string[]>([]);
const anotherReason = ref('');
const open = computed(() => forms.value.find((f) => f.status === 'open'));
const pending = computed(() => open.value?.evidence.find((e: any) => e.status === 'submitted'));
const lastReturned = computed(() => (open.value?.evidence ?? []).filter((e: any) => e.status === 'returned').at(-1));
const signers = ref<any[]>([]);
const isAssignee = computed(() => props.assigneeId === s.me?.id);
const office = computed(() => s.can('jobs.close', 'custody.manage', 'jobs.assign'));
const ended = computed(() => ['closed', 'closed_with_exception', 'cancelled'].includes(props.jobStatus));
const ev = reactive({ file_id: '', signer_authority_id: '', signer_capacity: '', signed_date: today(), original_custody: '', note: '', received_via: '' });
const rv = reactive({ complete_page: false, matches_form_number: false, signature_and_date_present: false, matches_jobs_and_equipment: false, note: '' });
const cl = reactive({ changes_acknowledged_work: '' as '' | 'yes' | 'no', note: '' });
const voidReason = ref('');
const canGenerate = computed(() => {
  if (ended.value || pending.value || props.state?.stage !== 'form_to_prepare') return false;
  // docs/31: the office prepares and prints the sheet before the visit; the technician only uploads the signed copy.
  return office.value;
});
/** A second sheet for a job already acknowledged (e.g. a return visit) needs a stated reason. */
const canPrepareAnother = computed(() => !ended.value && !open.value && props.state?.stage !== 'form_to_prepare' && forms.value.some((f) => f.status === 'accepted') && office.value);
const canUpload = computed(() => isAssignee.value || s.can('custody.manage', 'jobs.close', 'jobs.assign'));
const canReview = computed(() => s.can('jobs.close') && pending.value && pending.value.uploaded_by_id !== s.me?.id);
const clar = computed(() => props.state?.clarification ?? null);
/* docs/28 §2a: the client representative could not sign. Asked with a reason; decided by a Service manager who did not ask. */
const sx = computed(() => props.state?.signature_exception ?? null);
const preSubmit = computed(() => ['ready_to_schedule', 'scheduled', 'in_progress', 'returned_for_correction', 'on_hold'].includes(props.jobStatus));
const hasSignedUpload = computed(() => forms.value.some((f) => f.status === 'accepted' || f.evidence?.some((e: any) => e.status === 'submitted')));
const canAskException = computed(() => props.state?.sheet_gate && preSubmit.value && !hasSignedUpload.value && !(sx.value && ['requested', 'approved'].includes(sx.value.status)) && (isAssignee.value || office.value));
const canDecideException = computed(() => sx.value?.status === 'requested' && s.can('jobs.close') && sx.value.requested_by_id !== s.me?.id);
const ex = reactive({ reason_kind: 'signer_unavailable', reason: '', contact_name: '', note: '' });
const REASON_KIND: Record<string, string> = { signer_unavailable: 'No authorized signer available', signer_refused: 'The client representative refused to sign', other: 'Other reason' };
const askException = () => run(async () => {
  await api.post(`/completion/jobs/${props.jobId}/signature-exception`, { reason_kind: ex.reason_kind, reason: ex.reason, contact_name: ex.contact_name });
  Object.assign(ex, { reason: '', contact_name: '' });
  emit('changed');
}, 'Exception asked. A Service manager decides; until then the results cannot be submitted without the signed sheet.');
const decideException = (decision: 'approve' | 'decline') => run(async () => {
  await api.post(`/completion/signature-exceptions/${sx.value.id}/decide`, { decision, note: ex.note });
  ex.note = '';
  emit('changed');
}, decision === 'approve' ? 'Approved: the results may be submitted. It is not a client signature.' : 'Declined: the signed Service Sheet is still needed.');
const BACKUP_CHANNELS = ['email', 'office', 'courier', 'other'];
const checksOk = computed(() => rv.complete_page && rv.matches_form_number && rv.signature_and_date_present && rv.matches_jobs_and_equipment);

const F_TONE: Record<string, Tone> = { open: 'warn', accepted: 'ok', void: 'neutral' };
const F_LABEL: Record<string, string> = { open: 'Waiting for signed copy', accepted: 'Signed · reviewed', void: 'Void' };
const E_TONE: Record<string, Tone> = { submitted: 'info', accepted: 'ok', returned: 'bad' };
const E_LABEL: Record<string, string> = { submitted: 'Awaiting Signed Service Sheet review', accepted: 'Reviewed · accepted', returned: 'Returned' };
const KIND_LABEL: Record<string, string> = { service_sheet: 'Service Sheet', completion: 'Earlier form (history)' };

async function loadCandidates() {
  const r = await api.get(`/completion/service-sheets/candidates/${props.jobId}`);
  candidates.value = r.items;
  // docs/31: the jobs done together on this visit that still need a sheet are picked; others are shown, not picked.
  picked.value = r.items.filter((x: any) => x.suggested).map((x: any) => x.id);
}
async function loadSigners() {
  if (open.value) signers.value = (await api.get(`/completion/forms/${open.value.id}`)).signers;
}
const generate = (reason = '') => run(async () => {
  await api.post('/completion/service-sheets', { job_ids: picked.value.length ? picked.value : [props.jobId], reason });
  candidates.value = null;
  anotherReason.value = '';
  emit('changed');
}, `Service sheet prepared. Print it for the visit${props.assigneeName && !isAssignee.value ? `; ${props.assigneeName} (assigned technician) is told` : ''}.`);
const submitEvidence = () => run(async () => {
  await api.post(`/completion/forms/${open.value.id}/evidence`, { ...ev, received_via: ev.received_via || undefined });
  Object.assign(ev, { file_id: '', signer_authority_id: '', signer_capacity: '', signed_date: today(), original_custody: '', note: '', received_via: '' });
  emit('changed');
}, 'Signed scan submitted. A different authorized person must review it.');
const review = (decision: 'accept' | 'return') => run(async () => {
  const checks = decision === 'accept' ? { complete_page: rv.complete_page, matches_form_number: rv.matches_form_number, signature_and_date_present: rv.signature_and_date_present, matches_jobs_and_equipment: rv.matches_jobs_and_equipment } : undefined;
  const r = await api.post(`/completion/forms/${open.value.id}/evidence/${pending.value.id}/review`, { decision, note: rv.note, checks });
  Object.assign(rv, { complete_page: false, matches_form_number: false, signature_and_date_present: false, matches_jobs_and_equipment: false, note: '' });
  emit('changed');
  return r;
}, decision === 'accept' ? 'Signed Service Sheet review done: accepted.' : 'Returned to the uploader with your note.');
const decide = () => run(async () => {
  await api.post(`/completion/forms/${clar.value.form_id}/clarification`, { job_id: props.jobId, changes_acknowledged_work: cl.changes_acknowledged_work === 'yes', note: cl.note });
  Object.assign(cl, { changes_acknowledged_work: '', note: '' });
  emit('changed');
}, cl.changes_acknowledged_work === 'yes' ? 'Recorded: a new signed service sheet is needed. The earlier one stays as signed.' : 'Recorded: the signed sheet still covers the work. It is not approval of the correction.');
const voidForm = () => run(async () => {
  await api.post(`/completion/forms/${open.value.id}/void`, { reason: voidReason.value });
  voidReason.value = '';
  emit('changed');
}, 'Sheet voided. Prepare a new one.');
</script>

<template>
  <section class="card space-y-3" aria-labelledby="cf-h" data-completion-panel :data-path="state?.path">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="cf-h" class="h2">Signed Service Sheet</h2>
      <a v-if="open" class="btn btn-sm" :href="fileUrl(open.file_id)" target="_blank" rel="noopener" data-print-form>{{ office ? 'Print' : 'View' }} sheet {{ open.number }} (PDF)</a>
    </div>
    <!-- What the sheet does and does not mean: kept verbatim, one tap away (docs/29 §3.7) -->
    <details class="about">
      <summary>What the signed sheet means</summary>
      <p>Prepared before the visit and signed by the client representative on site. It acknowledges the visit and the work as written on it only: not technical review, not the report or certificate, not a safety certification, not receipt of any document. It can be uploaded before the report is issued. A second person checks the scan (Signed Service Sheet review); no other completion form or signature is needed.</p>
    </details>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <!-- 1. Prepare (the office, before the visit) -->
    <div v-if="canGenerate" class="rounded-lg border border-line bg-canvas p-3 text-sm" data-prepare-block>
      <p v-if="clar?.changes_acknowledged_work" class="mb-2 text-warn">The correction changes the work the client acknowledged on {{ clar.form_number }}: prepare a new sheet for the client representative to sign. {{ clar.form_number }} stays as signed.</p>
      <p v-else class="mb-2 text-[13px] text-ink-2">Print it before the visit; printing on site is not required. It lists the request, client, site, equipment and requested service, with space for the work actually done and the signatures.</p>
      <button v-if="!candidates" class="btn btn-primary" :disabled="busy" data-prepare-sheet @click="run(loadCandidates)">Prepare service sheet…</button>
      <template v-else>
        <p class="font-medium">Jobs on this {{ noun }} <span class="font-normal text-ink-3">(one request, one site, one visit: work done together)</span></p>
        <p class="text-[12.5px] text-ink-3">One paper may list several jobs. The client signs only for the jobs listed; each job keeps its own results, review, report and closure.</p>
        <ul class="mt-1 space-y-1.5" data-sheet-candidates>
          <li v-for="c in candidates" :key="c.id">
            <label class="flex items-start gap-2" :data-candidate="c.number"><input v-model="picked" type="checkbox" class="mt-1 size-4 shrink-0" :value="c.id" :disabled="c.gaps?.length > 0" />
              <span class="min-w-0"><span class="font-mono">{{ c.number }}</span> · <span class="break-words">{{ c.unit }}</span>
                <span class="block text-xs text-ink-3">{{ c.technician || 'No technician yet' }} · {{ c.visit_number ? `visit ${c.visit_number}${c.planned_date ? ' · ' + c.planned_date : ''}` : 'no visit yet' }}<template v-if="c.has_sheet"> · <span class="text-info">already on {{ c.sheet_number }}</span></template></span>
                <span v-if="c.gaps?.length" class="block text-xs text-warn">Cannot be added: {{ c.gaps.join('; ') }}</span></span></label>
          </li>
        </ul>
        <div class="mt-2 flex gap-2"><button class="btn btn-primary" :disabled="busy || !picked.length" data-generate @click="generate()">Prepare sheet for {{ picked.length }} job(s)</button><button class="btn" @click="candidates = null">Cancel</button></div>
      </template>
    </div>
    <div v-else-if="state?.stage === 'form_to_prepare' && !ended" class="rounded-lg border border-warn/40 bg-warn-soft/60 p-3 text-sm" role="status" data-no-sheet>
      <p class="font-semibold">No service sheet prepared yet</p>
      <p class="mt-0.5 text-ink-2">The office (Service coordinator) prepares and prints it before the visit. Call the coordinator to prepare it; there is nothing to upload until then. Your work entries are saved as a draft.</p>
    </div>

    <!-- 2. Upload the signed scan (assigned technician first; office as backup) -->
    <div v-if="open" class="space-y-2 rounded-lg border border-warn/30 bg-warn-soft/40 p-3 text-sm" data-upload-block>
      <p><span v-if="isAssignee" class="font-medium">Your sheet </span><span class="font-mono font-medium" data-sheet-number>{{ open.number }}</span> · prepared {{ dateTime(open.generated_at) }} by {{ open.generated_by_name }}<template v-if="open.visit_number"> · visit {{ open.visit_number }}</template><template v-if="open.jobs.length > 1"> · covers {{ open.jobs.map((x: any) => x.number).join(', ') }}</template></p>
      <p v-if="lastReturned && !pending" class="rounded-md border border-bad/30 bg-bad-soft px-2.5 py-1.5 text-bad" data-returned-note>Returned by {{ lastReturned.reviewed_by }}: {{ lastReturned.review_note }} — upload a corrected signed copy.</p>
      <template v-if="!pending && canUpload">
        <p v-if="isAssignee" class="text-[13px] text-ink-2">You are the primary uploader: have the client representative sign the {{ noun }}, then upload the complete scan. You do not need to wait for the review or the report.</p>
        <p v-else class="text-[13px] text-ink-2" data-backup-note>{{ assigneeName ? `${assigneeName} (assigned technician) normally uploads the signed copy.` : 'No technician is assigned.' }} Upload here only a signed copy that reached the office, and say how.</p>
        <form class="space-y-2" @submit.prevent="submitEvidence">
          <Uploader owner-kind="completion_form" :owner-id="open.id" kind="signed_completion" :label="`Upload the complete signed scan of this ${noun}`" accept="image/*,application/pdf" @uploaded="(f) => { ev.file_id = f.id; loadSigners(); }" />
          <p v-if="ev.file_id" class="text-xs text-ok">Scan uploaded. Now record who signed.</p>
          <div v-if="ev.file_id" class="grid gap-2 md:grid-cols-3">
            <label>Signed by <select v-model="ev.signer_authority_id" class="input" required><option value="">Client representative…</option><option v-for="x in signers" :key="x.authority_id" :value="x.authority_id">{{ x.full_name }}{{ x.position_title ? ' · ' + x.position_title : '' }}</option></select></label>
            <label>Capacity as written <input v-model="ev.signer_capacity" class="input" required maxlength="200" placeholder="e.g. Biomedical Engineering Head" /></label>
            <label>Date signed <input v-model="ev.signed_date" class="input" type="date" :max="today()" required /></label>
            <label v-if="!isAssignee">How the signed copy arrived <select v-model="ev.received_via" class="input" required><option value="">Choose…</option><option v-for="c in BACKUP_CHANNELS" :key="c" :value="c">{{ SIGNED_COPY_CHANNEL_LABEL[c] }}</option></select></label>
            <label :class="isAssignee ? 'md:col-span-2' : ''">Where the paper original is kept <input v-model="ev.original_custody" class="input" maxlength="500" placeholder="e.g. Filed in job folder, office cabinet B" /></label>
            <label>Note <input v-model="ev.note" class="input" maxlength="1000" /></label>
          </div>
          <p v-if="ev.file_id && !signers.length" class="text-xs text-warn" data-no-signer>No client contact is designated to receive for this site today, so the signer cannot be recorded. {{ office ? 'Add the designation under Clients & contacts.' : 'Ask the coordinator to record the client representative’s designation; keep the paper meanwhile.' }}</p>
          <button v-if="ev.file_id" class="btn btn-primary" :disabled="busy || !ev.signer_authority_id || !ev.signer_capacity || (!isAssignee && !ev.received_via)">Submit for review</button>
        </form>
      </template>
      <p v-else-if="!pending" class="text-[13px] text-ink-3">Waiting for {{ assigneeName ? `${assigneeName} (assigned technician)` : 'the office' }} to upload the signed copy.</p>
      <details v-if="!pending && s.can('jobs.close')" class="text-sm">
        <summary class="cursor-pointer text-ink-2">Void this {{ noun }}…</summary>
        <div class="mt-2 flex gap-2"><input v-model="voidReason" class="input" maxlength="1000" placeholder="Why it is void (e.g. printed with an error)" aria-label="Void reason" /><button class="btn" :disabled="busy || !voidReason.trim()" @click="voidForm">Void</button></div>
      </details>
    </div>

    <!-- 3. Signed Service Sheet review by a different person (independent of the technical review) -->
    <div v-if="pending" class="space-y-2 rounded-lg border border-info/30 bg-info-soft/40 p-3 text-sm" data-review-block>
      <p>Signed scan by <strong>{{ pending.signer_name }}</strong> ({{ pending.signer_capacity }}), dated {{ date(pending.signed_date) }} · uploaded by {{ pending.uploaded_by }} {{ dateTime(pending.uploaded_at) }}<template v-if="pending.received_via"> · {{ SIGNED_COPY_CHANNEL_LABEL[pending.received_via] }}</template> · <a class="link" :href="fileUrl(pending.file_id)" target="_blank">Open scan</a> · <a class="link" :href="fileUrl(open.file_id)" target="_blank">Open printed sheet</a></p>
      <template v-if="canReview">
        <fieldset class="space-y-1">
          <legend class="font-medium">Signed Service Sheet review: compare the scan with the printed sheet</legend>
          <label class="flex items-center gap-2"><input v-model="rv.complete_page" type="checkbox" /> The scan shows the complete page (nothing cut off)</label>
          <label class="flex items-center gap-2"><input v-model="rv.matches_form_number" type="checkbox" /> The number on the scan is {{ open.number }}</label>
          <label class="flex items-center gap-2"><input v-model="rv.matches_jobs_and_equipment" type="checkbox" /> The jobs and equipment are the ones listed ({{ open.jobs.map((x: any) => x.number).join(', ') }})</label>
          <label class="flex items-center gap-2"><input v-model="rv.signature_and_date_present" type="checkbox" /> A signature, printed name and date are present</label>
        </fieldset>
        <input v-model="rv.note" class="input" maxlength="1000" placeholder="Note (required to return)" aria-label="Review note" />
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-primary" :disabled="busy || !checksOk" @click="review('accept')">Accept signed sheet</button>
          <button class="btn" :disabled="busy || !rv.note.trim()" @click="review('return')">Return for correction</button>
        </div>
      </template>
      <p v-else-if="pending.uploaded_by_id === s.me?.id" class="text-xs text-ink-3">You uploaded this scan, so a different person with closure authority must review it.</p>
      <p v-else class="text-xs text-ink-3">Waiting for the Service manager (not the uploader) to review it. It does not need uploading again.</p>
    </div>

    <!-- 3b. Signature exception: asked with a reason, decided by another person; never counted as a client signature -->
    <div v-if="sx || canAskException" class="space-y-2 rounded-lg border border-line bg-canvas p-3 text-sm" data-signature-exception>
      <template v-if="sx">
        <p><span class="font-medium">Signature exception · {{ sx.status === 'requested' ? 'waiting for the Service manager' : sx.status }}</span> — {{ REASON_KIND[sx.reason_kind] ?? sx.reason_kind }}<template v-if="sx.contact_name"> ({{ sx.contact_name }})</template>: {{ sx.reason }}</p>
        <p class="text-xs text-ink-3">Asked by {{ sx.requested_by }} {{ dateTime(sx.requested_at) }}<template v-if="sx.decided_by"> · {{ sx.status }} by {{ sx.decided_by }} {{ dateTime(sx.decided_at) }}: {{ sx.decision_note }}</template></p>
        <p v-if="sx.status === 'approved'" class="text-xs text-warn">The results may be submitted without the signed sheet. This is not a client signature: upload the signed sheet if it is obtained later, or the job is closed with a recorded exception.</p>
        <div v-if="canDecideException" class="space-y-2">
          <input v-model="ex.note" class="input" maxlength="2000" placeholder="Your decision note (required)" aria-label="Decision note" />
          <div class="flex flex-wrap gap-2"><button class="btn btn-primary" :disabled="busy || !ex.note.trim()" @click="decideException('approve')">Approve exception</button><button class="btn" :disabled="busy || !ex.note.trim()" @click="decideException('decline')">Decline</button></div>
        </div>
      </template>
      <details v-if="canAskException">
        <summary class="cursor-pointer text-ink-2">The client representative cannot sign…</summary>
        <form class="mt-2 space-y-2" @submit.prevent="askException">
          <label class="block">What happened <select v-model="ex.reason_kind" class="input"><option v-for="(l, k) in REASON_KIND" :key="k" :value="k">{{ l }}</option></select></label>
          <label class="block">Who was asked (optional) <input v-model="ex.contact_name" class="input" maxlength="200" /></label>
          <label class="block">Reason (at least 20 characters) <textarea v-model="ex.reason" class="input" rows="2" maxlength="2000" /></label>
          <p class="text-xs text-ink-3">A Service manager decides. It only lets the results be submitted; it is never counted as a client signature.</p>
          <button class="btn" :disabled="busy || ex.reason.trim().length < 20">Ask for a signature exception</button>
        </form>
      </details>
    </div>

    <!-- 4. Results corrected after the client signed: a recorded decision, never an edit of the signed paper -->
    <div v-if="clar" class="space-y-2 rounded-lg border p-3 text-sm" :class="clar.decided ? 'border-line bg-canvas' : 'border-warn/30 bg-warn-soft/40'" data-clarification>
      <p>Result version {{ clar.result_version }} was submitted {{ dateTime(clar.corrected_at) }}, after the client signed {{ clar.form_number }}. The signature covers the work as written on the sheet, not the correction.</p>
      <p v-if="clar.decided" class="text-ink-2">Decision: {{ clar.changes_acknowledged_work ? 'the correction changes the acknowledged work — a new signed sheet is needed' : 'the correction does not change the acknowledged work' }}. {{ clar.note }}</p>
      <form v-else-if="s.can('jobs.close')" class="space-y-2" @submit.prevent="decide">
        <fieldset class="space-y-1">
          <legend class="font-medium">Does the correction change the work the client acknowledged?</legend>
          <label class="flex items-center gap-2"><input v-model="cl.changes_acknowledged_work" type="radio" value="no" /> No — e.g. a data-entry or calculation fix; the work done on site is the same</label>
          <label class="flex items-center gap-2"><input v-model="cl.changes_acknowledged_work" type="radio" value="yes" /> Yes — the work done differs (added, removed or not done): a new signed sheet is needed</label>
        </fieldset>
        <input v-model="cl.note" class="input" maxlength="2000" required placeholder="What changed and why this decision" aria-label="Clarification note" />
        <button class="btn btn-primary" :disabled="busy || !cl.changes_acknowledged_work || !cl.note.trim()">Record decision</button>
      </form>
      <p v-else class="text-xs text-ink-3">The Service manager records the decision.</p>
    </div>

    <!-- A further sheet for a job already acknowledged (return visit), with a stated reason -->
    <details v-if="canPrepareAnother" class="text-sm" data-another-sheet>
      <summary class="cursor-pointer text-ink-2">Prepare another service sheet (e.g. a return visit)…</summary>
      <div class="mt-2 flex gap-2"><input v-model="anotherReason" class="input" maxlength="1000" placeholder="Why another sheet is needed" aria-label="Reason for another sheet" /><button class="btn" :disabled="busy || !anotherReason.trim()" @click="picked = [jobId]; generate(anotherReason)">Prepare</button></div>
    </details>

    <!-- History of sheets and evidence (kept as recorded; forms of the earlier process stay as they were) -->
    <ul v-if="completion.length" class="space-y-1.5 text-sm" data-form-history>
      <li v-for="cf in completion" :key="cf.id" class="rounded-md border border-line px-2.5 py-1.5">
        <div class="flex flex-wrap items-center gap-1.5"><span class="text-xs text-ink-3">{{ KIND_LABEL[cf.kind ?? 'completion'] }}</span><a class="link font-mono" :href="fileUrl(cf.file_id)" target="_blank" rel="noopener">{{ cf.number }}</a><PdfLink :file-id="cf.file_id" :doc="cf.number" variant="link" /> <StatusBadge :label="cf.kind !== 'service_sheet' && cf.status === 'open' ? 'Earlier process · not needed' : cf.status === 'open' && cf.evidence.some((e: any) => e.status === 'submitted') ? 'Signed copy under review' : F_LABEL[cf.status] ?? cf.status" :tone="cf.kind !== 'service_sheet' && cf.status === 'open' ? 'neutral' : F_TONE[cf.status]" /><span class="text-xs text-ink-3">{{ cf.jobs.map((x: any) => x.number).join(', ') }}<template v-if="cf.visit_number"> · visit {{ cf.visit_number }}</template></span></div>
        <p v-if="cf.void_reason" class="text-xs text-ink-3">Void: {{ cf.void_reason }}</p>
        <p v-for="e in cf.evidence" :key="e.id" class="text-xs text-ink-2">
          <StatusBadge :label="E_LABEL[e.status] ?? e.status" :tone="E_TONE[e.status]" /> <PdfLink v-if="e.file_id" :file-id="e.file_id" variant="link" label="Signed scan" /> signed by {{ e.signer_name }} ({{ e.signer_capacity }}) on {{ date(e.signed_date) }} · uploaded by {{ e.uploaded_by }}<span v-if="e.received_via"> · {{ SIGNED_COPY_CHANNEL_LABEL[e.received_via] }}</span><span v-if="e.reviewed_by"> · reviewed by {{ e.reviewed_by }} {{ dateTime(e.reviewed_at) }}</span><span v-if="e.review_note"> — {{ e.review_note }}</span>
        </p>
      </li>
    </ul>
    <p v-if="older.length" class="text-xs text-ink-3">Forms of the earlier process stay in the history exactly as recorded; they are no longer required and nothing more is asked for them.</p>
    <p v-else-if="!completion.length && !canGenerate && state?.stage !== 'form_to_prepare'" class="text-sm text-ink-3">{{ state?.signed_form_required === false ? 'No signed Service Sheet is required for this job.' : 'No service sheet yet.' }}</p>
  </section>
</template>
