<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { api, fileUrl } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import Uploader from './Uploader.vue';

/*
 * docs/30: delivery of ONE issued revision. The document is already officially issued (by the Authorized signatory);
 * the Service coordinator sends it by company e-mail (Messages) or records how it was delivered otherwise. Dispatch /
 * hand-over is never the client's confirmed receipt. A record made by mistake is voided with a reason (kept).
 */
const props = defineProps<{ doc: any; info: any | null; history: any[]; jobId: string; canDeliver: boolean; connected?: boolean }>();
const emit = defineEmits<{ changed: []; email: [] }>();
const { busy, run } = useAction();

const STATE: Record<string, { label: string; tone: Tone }> = {
  sent: { label: 'E-mailed', tone: 'ok' },
  recorded: { label: 'Delivered', tone: 'ok' },
  received: { label: 'Receipt confirmed', tone: 'ok' },
  queued: { label: 'In the outbox', tone: 'info' },
  failed: { label: 'E-mail failed', tone: 'bad' },
  none: { label: 'To send or hand over', tone: 'warn' },
};
const CHANNELS: [string, string][] = [
  ['hand_delivered', 'Printed copy handed over'],
  ['external_email', 'E-mail outside the system'],
  ['courier', 'Courier (dispatched)'],
  ['other', 'Other approved channel'],
];
const CH_LABEL: Record<string, string> = { company_email: 'Company e-mail', ...Object.fromEntries(CHANNELS) };
const mine = computed(() => props.history.filter((h) => h.document_id === props.doc.id));
const open = ref(false);
const contacts = ref<any[]>([]);
const nowLocal = () => { const d = new Date(); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const f = reactive({ channel: 'hand_delivered', recipient_contact_id: '', recipient_name: '', recipient_detail: '', delivered_at: nowLocal(), reference: '', evidence_file_id: '', note: '' });
const voiding = ref<string | null>(null);
const voidReason = ref('');
const needsDetail = computed(() => f.channel === 'external_email');
const valid = computed(() =>
  f.recipient_name.trim() && f.delivered_at &&
  (f.channel !== 'external_email' || /.+@.+\..+/.test(f.recipient_detail.trim())) &&
  (f.channel !== 'courier' || f.reference.trim()) &&
  (f.channel !== 'other' || f.note.trim().length >= 10),
);

async function start() {
  Object.assign(f, { channel: 'hand_delivered', recipient_contact_id: '', recipient_name: '', recipient_detail: '', delivered_at: nowLocal(), reference: '', evidence_file_id: '', note: '' });
  contacts.value = (await api.get(`/deliveries/document/${props.doc.id}`)).contacts;
  open.value = true;
}
function pickContact() {
  const c = contacts.value.find((x) => x.id === f.recipient_contact_id);
  if (c) { f.recipient_name = c.full_name; if (f.channel === 'external_email' && c.email) f.recipient_detail = c.email; }
}
const save = () => run(async () => {
  await api.post('/deliveries', {
    document_id: props.doc.id, channel: f.channel, recipient_name: f.recipient_name, recipient_contact_id: f.recipient_contact_id || null,
    recipient_detail: f.recipient_detail, delivered_at: new Date(f.delivered_at).toISOString(), reference: f.reference, evidence_file_id: f.evidence_file_id || null, note: f.note,
  });
  open.value = false;
  emit('changed');
}, `Delivery of ${props.doc.number} Rev ${props.doc.revision} recorded. It is dispatch/hand-over, not the client's confirmed receipt.`);
const doVoid = (id: string) => run(async () => {
  await api.post(`/deliveries/${id}/void`, { reason: voidReason.value });
  voiding.value = null;
  voidReason.value = '';
  emit('changed');
}, 'Delivery record voided. It stays in the history; the document needs a valid delivery again.');
</script>

<template>
  <div class="mt-1.5 space-y-1.5" data-document-delivery :data-state="info?.state">
    <template v-if="info && !connected">
      <div class="flex flex-wrap items-center gap-2">
        <StatusBadge :label="STATE[info.state]?.label ?? info.state" :tone="STATE[info.state]?.tone ?? 'neutral'" />
        <span class="min-w-0 text-[12.5px] text-ink-2">{{ info.label }}<template v-if="info.at"> · {{ dateTime(info.at) }}</template></span>
      </div>
      <div v-if="canDeliver && !['sent', 'recorded', 'received'].includes(info.state)" class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-sm btn-primary" data-email-document @click="emit('email')">Send by e-mail</button>
        <button type="button" class="btn btn-sm" :disabled="busy" data-record-delivery @click="run(start)">Record delivery…</button>
      </div>
      <button v-else-if="canDeliver" type="button" class="link text-[12.5px]" @click="run(start)">Record another delivery…</button>
    </template>
    <p v-else-if="connected" class="text-[12.5px] text-info">Connected case: delivered and confirmed through the hospital system.</p>

    <details v-if="mine.length" class="text-[12.5px]">
      <summary class="cursor-pointer text-ink-3">Delivery history · {{ mine.length }}</summary>
      <ul class="mt-1 space-y-1">
        <li v-for="h in mine" :key="h.id" class="rounded border border-line px-2 py-1" :class="h.status === 'voided' ? 'opacity-60' : ''">
          <span class="font-medium">{{ CH_LABEL[h.channel] ?? h.channel }}</span>
          · {{ h.status === 'recorded' ? 'recorded' : h.status }} · {{ (h.recipients ?? []).join(', ') }} · {{ dateTime(h.at) }}<template v-if="h.by_name"> · by {{ h.by_name }}</template>
          <template v-if="h.reference"> · ref. {{ h.reference }}</template>
          <template v-if="h.evidence_file_id"> · <a class="link" :href="fileUrl(h.evidence_file_id)" target="_blank" rel="noopener">evidence</a></template>
          <span v-if="h.note" class="block text-ink-3">{{ h.note }}</span>
          <span v-if="h.void_reason" class="block text-warn">Voided: {{ h.void_reason }}</span>
          <template v-if="canDeliver && h.channel !== 'company_email' && h.status === 'recorded'">
            <button v-if="voiding !== h.id" type="button" class="link text-[12px]" @click="voiding = h.id">Void…</button>
            <span v-else class="mt-1 flex gap-2"><input v-model="voidReason" class="input" maxlength="1000" placeholder="Why this record is wrong" aria-label="Void reason" /><button class="btn btn-sm" :disabled="busy || !voidReason.trim()" @click="doVoid(h.id)">Void</button></span>
          </template>
        </li>
      </ul>
    </details>

    <UiDialog :open="open" :title="`Record delivery · ${doc.number} Rev ${doc.revision}`" description="For a copy that reached the client without the company e-mail. Dispatch or hand-over only: not the client's confirmed receipt." @close="open = false">
      <form class="space-y-3" @submit.prevent="save">
        <label class="block">How it was delivered
          <select v-model="f.channel" class="input" data-delivery-channel><option v-for="[k, l] in CHANNELS" :key="k" :value="k">{{ l }}</option></select>
        </label>
        <label class="block">Recipient (client contact)
          <select v-model="f.recipient_contact_id" class="input" @change="pickContact"><option value="">Someone else (type the name)…</option><option v-for="c in contacts" :key="c.id" :value="c.id">{{ c.full_name }}{{ c.position_title ? ' · ' + c.position_title : '' }}</option></select>
        </label>
        <label class="block">Recipient name <input v-model="f.recipient_name" class="input" required maxlength="200" /></label>
        <label class="block">{{ needsDetail ? 'E-mail address it was sent to' : f.channel === 'courier' ? 'Delivery address / department' : 'Department or place (optional)' }}
          <input v-model="f.recipient_detail" class="input" maxlength="300" :type="needsDetail ? 'email' : 'text'" :required="needsDetail" />
        </label>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="block">Date and time <input v-model="f.delivered_at" class="input" type="datetime-local" required /></label>
          <label class="block">{{ f.channel === 'courier' ? 'Courier and tracking / waybill no.' : 'Reference (optional)' }} <input v-model="f.reference" class="input" maxlength="300" :required="f.channel === 'courier'" /></label>
        </div>
        <label class="block">{{ f.channel === 'other' ? 'Describe the approved channel used' : 'Note (optional)' }} <textarea v-model="f.note" class="input" rows="2" maxlength="2000" /></label>
        <Uploader owner-kind="job" :owner-id="jobId" kind="supporting" label="Evidence (optional): signed transmittal, courier receipt, sent e-mail" accept="image/*,application/pdf" @uploaded="(x) => (f.evidence_file_id = x.id)" />
        <p v-if="f.evidence_file_id" class="text-xs text-ok">Evidence attached.</p>
        <div class="flex justify-end gap-2"><button type="button" class="btn" @click="open = false">Cancel</button><button class="btn btn-primary" :disabled="busy || !valid" data-save-delivery>Record delivery</button></div>
      </form>
    </UiDialog>
  </div>
</template>
