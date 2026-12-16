<script setup lang="ts">
import { DECISION_CHANNELS, DOC_KIND_LABEL } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, apiUrl, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import UiButton from '@bsp/ui/components/ui/UiButton.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import UiField from '@bsp/ui/components/ui/UiField.vue';
import { date, dateTime, equipmentName, label, today } from '@bsp/ui/format';
import { useToast } from '@bsp/ui/stores/toast';
import HistoryButton from '../record/HistoryButton.vue';
import Uploader from '../Uploader.vue';
import { useSession } from '../../stores/session';

/*
 * docs/35 — Client acknowledgments (the records the server calls receipt sets), shown where the work happens:
 *   - on the job (Documents & completion), every set of that job;
 *   - on Equipment intake & return (Return acknowledgment), returned units still to acknowledge.
 * There is no standalone page any more. Same server rules as before: the paper path is attach → reviewed by another
 * person; a concern is recorded on the client's behalf; closing without receipt is an audited exception; connected
 * hospital cases are read-only here (the hospital confirms in its own system, contract integration-v1).
 * Acknowledging receipt is never acceptance of the work, review, closure or clinical release.
 */
const props = defineProps<{ jobId?: string; setKind?: string; status?: string; search?: string; compact?: boolean; emptyText?: string }>();
const emit = defineEmits<{ changed: []; loaded: [count: number] }>();
const s = useSession();
const toast = useToast();
const items = ref<any[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

async function load() {
  error.value = null;
  try {
    const qs = new URLSearchParams({ status: props.status ?? '', set_kind: props.setKind ?? '', q: (props.search ?? '').trim(), job_id: props.jobId ?? '' });
    const d = await api.get<any>(`/receipts?${qs}`);
    items.value = d.items;
    emit('loaded', d.items.length);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
let debounce: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [props.jobId, props.setKind, props.status, props.search],
  () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void load(), 250);
  },
);
defineExpose({ reload: load });

const KIND: Record<string, string> = { unit_return: 'Returned unit', documents: 'Receipt of documents', legacy_combined: 'Documents and unit (earlier format)' };
const decidable = (r: any) => ['pending', 'closed_without_receipt'].includes(r.status) && !r.connected_case;
const canConcern = computed(() => s.can('jobs.close', 'quality.manage', 'requests.manage'));
const concernBy = reactive({ contact_name: '', channel: 'phone' });
const receivers = ref<Record<string, { id: string; name: string }[]>>({});

/* ---------------- dialogs (one at a time, never stacked) */
const busy = ref(false);
const dlgError = ref<string | null>(null);
const concernFor = ref<any>(null);
const concernText = ref('');
const paperFor = ref<any>(null);
const paper = reactive({ file_id: '', authority_id: '', signer_name: '', signed_date: today(), note: '' });
const reviewFor = ref<any>(null);
const reviewNote = ref('');
const exceptionFor = ref<any>(null);
const exceptionReason = ref('');
async function act(fn: () => Promise<unknown>, msg: string, close: () => void) {
  busy.value = true;
  dlgError.value = null;
  try {
    await fn();
    toast.push(msg);
    close();
    await load();
    emit('changed');
  } catch (e) {
    dlgError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
function openConcern(r: any) {
  dlgError.value = null;
  concernText.value = '';
  Object.assign(concernBy, { contact_name: '', channel: 'phone' });
  concernFor.value = r;
}
function openReview(r: any) {
  dlgError.value = null;
  reviewNote.value = '';
  reviewFor.value = r;
}
function openException(r: any) {
  dlgError.value = null;
  exceptionReason.value = '';
  exceptionFor.value = r;
}
async function openPaper(r: any) {
  dlgError.value = null;
  Object.assign(paper, { file_id: '', authority_id: '', signer_name: '', signed_date: today(), note: '' });
  paperFor.value = r;
  if (receivers.value[r.id]) return;
  const job = await api.get<any>(`/jobs/${r.job_id}`);
  const c = await api.get<any>(`/clients/${job.job.client_org_id}`);
  receivers.value[r.id] = c.contacts.flatMap((u: any) =>
    u.authorities.filter((a: any) => a.kind === 'receiver' && !a.revoked_at && (!a.site_id || a.site_id === job.job.site_id)).map((a: any) => ({ id: a.id, name: u.full_name })),
  );
}
</script>

<template>
  <StateBlock :loading="loading" :error="error" :lines="2" :empty="!items.length" empty-title="Nothing to acknowledge" :empty-text="emptyText ?? 'A returned unit or an issued document shows here.'" @retry="load">
    <ul class="space-y-3" data-acknowledgments>
      <li v-for="r in items" :key="r.id" class="rounded-lg border border-line bg-surface" :data-set-kind="r.set_kind" :data-set-status="r.status">
        <header class="flex flex-wrap items-start justify-between gap-2 px-3.5 pt-3">
          <div class="min-w-0">
            <p class="text-[13.5px] font-medium">
              {{ KIND[r.set_kind] ?? label(r.set_kind) }}
              <template v-if="!jobId"> · <RouterLink class="link font-mono" :to="`/jobs/${r.job_id}?tab=documents#receipt-sets`">{{ r.job_number }}</RouterLink> · {{ equipmentName(r) }}</template>
            </p>
            <p class="text-[12.5px] text-ink-3"><template v-if="!jobId">{{ r.client_name }} · {{ r.site_name }} · </template>since {{ dateTime(r.requested_at) }}<span v-if="r.reminder_count"> · {{ r.reminder_count }} reminder(s)</span></p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <Badge v-if="r.late" value="late" />
            <Badge :value="r.status" />
            <HistoryButton kind="receipt" :id="r.id" :title="`Acknowledgment · ${r.job_number}`" />
          </div>
        </header>

        <div class="grid gap-x-4 gap-y-1 px-3.5 py-2 text-[13px]" :class="compact ? '' : 'md:grid-cols-2'">
          <dl v-if="r.set_kind === 'unit_return'" class="kv">
            <dt>Returned</dt>
            <dd>{{ dateTime(r.returned_at) }} · handed to {{ r.handed_to || '—' }}</dd>
            <dt>Accessories</dt>
            <dd>{{ r.accessories || 'None recorded' }}</dd>
            <dt>Condition</dt>
            <dd>{{ r.condition || 'Not recorded' }}</dd>
          </dl>
          <p>
            <span class="text-ink-3">{{ r.set_kind === 'unit_return' ? 'Return slip: ' : '' }}</span>
            <template v-for="(doc, i) in r.documents ?? []" :key="doc.id"><template v-if="i">, </template><a class="link" :href="fileUrl(doc.file_id)" target="_blank" rel="noopener">{{ doc.number }} Rev {{ doc.revision }}</a><span v-if="r.set_kind !== 'unit_return'" class="text-ink-3"> ({{ DOC_KIND_LABEL[doc.kind as keyof typeof DOC_KIND_LABEL] }})</span><Badge v-if="doc.status !== 'issued'" class="ml-1" :value="doc.status" /></template>
          </p>
        </div>

        <div class="space-y-1 px-3.5 pb-2 text-[12.5px]">
          <p v-if="r.connected_case" class="text-info">Hospital-connected case: the client confirms receipt in the hospital system, so this is read-only here.</p>
          <p v-else-if="r.set_kind !== 'unit_return' && r.status === 'pending'" class="text-ink-3">Sending the documents is normally enough. Record a signed receipt only if the client sent one, or if your company requires it before closure.</p>
          <p v-if="r.exception_reason" class="text-warn">Closed without receipt on {{ date(r.exception_at) }}<span v-if="r.exception_by_name"> by {{ r.exception_by_name }}</span>: {{ r.exception_reason }}<span v-if="r.status === 'closed_without_receipt'"> · a late signed copy can still be recorded</span></p>
          <p v-if="r.acknowledged_by_name && r.status === 'acknowledged'" class="text-ink-2">Confirmed by {{ r.acknowledged_by_name }} on {{ dateTime(r.decided_at) }} ({{ r.method === 'paper' ? 'signed copy, reviewed' : 'earlier online record' }})<span v-if="r.late"> · late</span></p>
          <p v-if="r.concern_text" class="text-bad">Concern: {{ r.concern_text }}</p>
          <p v-if="r.status_reason" class="text-ink-3">{{ r.status_reason }}</p>
          <p v-if="r.evidence" class="text-ink-2">
            Signed copy: <Badge :value="r.evidence.status" /> {{ r.evidence.signer_name }}, signed {{ date(r.evidence.signed_date) }}, uploaded by {{ r.evidence.submitted_by }}<span v-if="r.evidence.review_note"> · review: {{ r.evidence.review_note }}</span>
          </p>
        </div>

        <footer v-if="decidable(r)" class="flex flex-wrap items-center gap-2 border-t border-line px-3.5 py-2.5" data-ack-actions>
          <UiButton v-if="r.evidence?.status === 'submitted' && s.can('jobs.close') && r.evidence.submitted_by_id !== s.me?.id" variant="primary" size="sm" data-ack-review @click="openReview(r)">Review signed copy</UiButton>
          <span v-else-if="r.evidence?.status === 'submitted'" class="text-[12.5px] text-ink-3">Signed copy waiting for review by another person.</span>
          <template v-else-if="s.can('custody.manage', 'jobs.close')">
            <UiButton size="sm" :variant="r.set_kind === 'unit_return' ? 'primary' : 'secondary'" data-ack-attach @click="openPaper(r)">{{ r.set_kind === 'unit_return' ? 'Attach signed return slip' : 'Record a signed receipt' }}</UiButton>
            <UiButton :href="apiUrl(`/receipts/${r.id}/form.pdf`)" size="sm" variant="ghost">Print form</UiButton>
          </template>
          <UiButton v-if="canConcern" size="sm" variant="ghost" @click="openConcern(r)">Client concern…</UiButton>
          <UiButton v-if="s.can('jobs.close') && r.status === 'pending'" size="sm" variant="ghost" @click="openException(r)">Close without receipt…</UiButton>
        </footer>
      </li>
    </ul>
  </StateBlock>

  <UiDialog :open="Boolean(concernFor)" :title="concernFor?.set_kind === 'unit_return' ? 'Client concern about the returned unit' : 'Client concern about the documents'" description="Record what the client told you, on their behalf. It goes to the quality team; this stays unconfirmed and nothing else is affected." @close="concernFor = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <UiField v-slot="{ id }" label="Raised by (client contact)"><input :id="id" v-model="concernBy.contact_name" class="field-input" maxlength="200" /></UiField>
      <UiField v-slot="{ id }" label="Received by"><select :id="id" v-model="concernBy.channel" class="field-input"><option v-for="c in DECISION_CHANNELS" :key="c" :value="c">{{ label(c) }}</option></select></UiField>
    </div>
    <UiField v-slot="{ id }" :label="concernFor?.set_kind === 'unit_return' ? 'What the client reported (e.g. missing accessory, damage, still not working)' : 'What the client reported about the documents'">
      <textarea :id="id" v-model="concernText" class="field-input" rows="4" maxlength="4000" />
    </UiField>
    <p v-if="dlgError" class="text-[13px] text-bad" role="alert">{{ dlgError }}</p>
    <template #footer>
      <UiButton @click="concernFor = null">Cancel</UiButton>
      <UiButton variant="danger" :loading="busy" :disabled="concernText.trim().length < 4 || !concernBy.contact_name.trim()" @click="act(() => api.post(`/receipts/${concernFor.id}/concern`, { concern: concernText.trim(), ...concernBy }), 'Concern recorded for the quality team', () => (concernFor = null))">Record concern</UiButton>
    </template>
  </UiDialog>

  <!-- Paper path, step 1: attach the complete signed scan. Another authorized person reviews it. -->
  <UiDialog :open="Boolean(paperFor)" :title="paperFor?.set_kind === 'unit_return' ? 'Attach the signed return slip' : 'Record a signed receipt'" :description="`${paperFor?.job_number ?? ''}. This records evidence only: another authorized person reviews it before it counts.`" wide @close="paperFor = null">
    <div class="space-y-4">
      <Uploader v-if="paperFor" owner-kind="receipt" :owner-id="paperFor.id" kind="signed_receipt" label="Complete signed scan (PDF/JPEG/PNG)" @uploaded="(f) => (paper.file_id = f.id)" />
      <p v-if="paper.file_id" class="text-[13px] text-ok">Scan attached.</p>
      <div class="grid gap-3 sm:grid-cols-3">
        <UiField v-slot="{ id }" label="Designated receiver who signed">
          <select :id="id" v-model="paper.authority_id" class="field-input">
            <option value="">Choose…</option>
            <option v-for="a in receivers[paperFor?.id] ?? []" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select>
        </UiField>
        <UiField v-slot="{ id }" label="Name as signed"><input :id="id" v-model="paper.signer_name" class="field-input" maxlength="200" /></UiField>
        <UiField v-slot="{ id }" label="Date signed"><input :id="id" v-model="paper.signed_date" type="date" class="field-input" /></UiField>
      </div>
      <UiField v-slot="{ id }" label="Note" optional><input :id="id" v-model="paper.note" class="field-input" maxlength="1000" /></UiField>
    </div>
    <p v-if="dlgError" class="mt-2 text-[13px] text-bad" role="alert">{{ dlgError }}</p>
    <template #footer>
      <span v-if="!paper.file_id || !paper.authority_id || !paper.signer_name.trim()" class="mr-auto text-[12.5px] text-ink-3">Needs the scan, the receiver and the name as signed.</span>
      <UiButton @click="paperFor = null">Cancel</UiButton>
      <UiButton variant="primary" :loading="busy" :disabled="!paper.file_id || !paper.authority_id || !paper.signer_name.trim()" @click="act(() => api.post(`/receipts/${paperFor.id}/record-paper`, { ...paper }), 'Signed copy submitted for review', () => (paperFor = null))">Submit for review</UiButton>
    </template>
  </UiDialog>

  <!-- Paper path, step 2: a different person reviews -->
  <UiDialog :open="Boolean(reviewFor)" title="Review the signed copy" :description="reviewFor?.job_number ?? ''" @close="reviewFor = null">
    <div v-if="reviewFor?.evidence" class="space-y-3 text-[14px]">
      <p><a class="link" :href="fileUrl(reviewFor.evidence.file_id)" target="_blank" rel="noopener">Open the uploaded scan</a></p>
      <p class="text-ink-2">Signed by {{ reviewFor.evidence.signer_name }} on {{ date(reviewFor.evidence.signed_date) }}. Check: the whole page is present, it is this form, the listed items match, and the signature is the named designated receiver’s.</p>
      <UiField v-slot="{ id }" label="Review note" hint="Required when returning for correction."><textarea :id="id" v-model="reviewNote" class="field-input" rows="2" maxlength="1000" /></UiField>
    </div>
    <p v-if="dlgError" class="mt-2 text-[13px] text-bad" role="alert">{{ dlgError }}</p>
    <template #footer>
      <UiButton @click="reviewFor = null">Cancel</UiButton>
      <UiButton variant="danger" :loading="busy" :disabled="reviewNote.trim().length < 3" @click="act(() => api.post(`/receipts/${reviewFor.id}/evidence/${reviewFor.evidence.id}/review`, { decision: 'return', note: reviewNote.trim() }), 'Returned for correction', () => (reviewFor = null))">Return for correction</UiButton>
      <UiButton variant="primary" :loading="busy" @click="act(() => api.post(`/receipts/${reviewFor.id}/evidence/${reviewFor.evidence.id}/review`, { decision: 'accept', note: reviewNote.trim() }), 'Signed copy accepted', () => (reviewFor = null))">Accept</UiButton>
    </template>
  </UiDialog>

  <UiDialog :open="Boolean(exceptionFor)" title="Close without receipt" description="Allowed only after reminders and the waiting period. The client can still confirm later; this exception stays in the history." @close="exceptionFor = null">
    <UiField v-slot="{ id }" label="Why receipt could not be obtained"><textarea :id="id" v-model="exceptionReason" class="field-input" rows="3" maxlength="2000" /></UiField>
    <p v-if="dlgError" class="mt-2 text-[13px] text-bad" role="alert">{{ dlgError }}</p>
    <template #footer>
      <UiButton @click="exceptionFor = null">Cancel</UiButton>
      <UiButton variant="danger" :loading="busy" :disabled="exceptionReason.trim().length < 3" @click="act(() => api.post(`/receipts/${exceptionFor.id}/close-without-receipt`, { reason: exceptionReason.trim() }), 'Recorded as closed without receipt', () => (exceptionFor = null))">Record exception</UiButton>
    </template>
  </UiDialog>
</template>
