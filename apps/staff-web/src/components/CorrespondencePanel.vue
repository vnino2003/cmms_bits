<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import ComposerSheet from './comms/ComposerSheet.vue';
import { api } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Client-facing conversation for one business record (inquiry, request, job or training registration),
 * docs/09 §3. Rules shown in the UI and enforced by the server:
 *  - Saving a draft never sends anything; only the explicit Send button queues the message.
 *  - Attachments are ISSUED documents of the same client only (no drafts, no internal files).
 *  - Internal notes live elsewhere and are never e-mailed.
 *  - "Sent" means the company mail service accepted it, not that it was delivered or read.
 *  - docs/34: replies to e-mails sent from here arrive by themselves when Gmail is connected; "Record a reply"
 *    is for replies received elsewhere. Composing uses the shared composer (one system, not a second conversation).
 */
type Parent = { inquiry_id?: string; request_id?: string; job_id?: string; training_booking_id?: string };
const props = defineProps<{ parent: Parent; defaultTo?: string; defaultSubject?: string; documents?: { id: string; number: string; revision: number; status: string; kind?: string }[]; files?: { id: string; original_name: string; kind: string }[] }>();

const items = ref<any[]>([]);
const loaded = ref(false);
const { busy, error, ok, run } = useAction();
const recording = ref(false);
const inc = reactive({ from_address: props.defaultTo ?? '', subject: '', body: '', received_at: '' });
const query = computed(() => Object.entries(props.parent).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`).join('&'));

async function load() {
  items.value = (await api.get(`/correspondence?${query.value}`)).items;
  loaded.value = true;
}
onMounted(load);
watch(query, load);

/** docs/34: the shared composer (also used by Messages and every Message button). */
const composer = reactive({ open: false, draftId: null as string | null });
const startNew = () => Object.assign(composer, { open: true, draftId: null });
const edit = (x: any) => Object.assign(composer, { open: true, draftId: x.id });
const reply = (x: any) =>
  run(async () => {
    const r = await api.post(`/communications/${x.id}/reply`);
    Object.assign(composer, { open: true, draftId: r.id });
  });
const discard = (id: string) => run(async () => {
  await api.post(`/correspondence/${id}/discard`);
  await load();
}, 'Draft discarded');
const record = () => run(async () => {
  await api.post('/correspondence/incoming', { ...props.parent, ...inc, received_at: new Date(inc.received_at || Date.now()).toISOString() });
  Object.assign(inc, { subject: '', body: '', received_at: '' });
  recording.value = false;
  await load();
}, 'Reply recorded');

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft · not sent', tone: 'neutral' },
  queued: { label: 'In outbox', tone: 'info' },
  sending: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Not sent', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  recorded: { label: 'Received', tone: 'accent' },
};
</script>

<template>
  <section class="card space-y-3" aria-labelledby="corr-title">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="corr-title" class="h2 flex items-center gap-2"><NavIcon name="mail" /> Conversation with the client</h2>
      <div class="flex min-w-0 flex-wrap gap-2">
        <button class="btn" type="button" :disabled="busy" @click="recording = !recording">Record a reply received</button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="startNew">New message</button>
      </div>
    </div>
    <p class="text-[13px] text-ink-3">Drafts are never sent. Only <strong>Send</strong> queues a message from the company address. Internal notes are never e-mailed. “Sent” means the mail service accepted it, not that it was read.</p>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <ol v-if="items.length" class="space-y-2">
      <li v-for="x in items" :key="x.id" class="rounded-lg border p-3 text-sm" :class="x.direction === 'incoming' ? 'border-accent/25 bg-accent-soft/40' : 'border-line bg-surface'">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="font-medium text-ink">{{ x.direction === 'incoming' ? `From ${x.from_address}` : `To ${(x.to_addresses ?? []).join(', ') || '(no recipient yet)'}` }}</p>
          <StatusBadge :label="STATUS[x.status]?.label ?? x.status" :tone="STATUS[x.status]?.tone" />
        </div>
        <p class="mt-1 font-semibold">{{ x.subject }}</p>
        <p class="mt-1 line-clamp-4 whitespace-pre-line text-ink-2">{{ x.body }}</p>
        <p v-if="x.documents?.length" class="mt-1 text-[12.5px] text-ink-3">Attached: {{ x.documents.map((d: any) => `${d.number} Rev ${d.revision}`).join(', ') }}</p>
        <p v-if="x.files?.length" class="mt-1 text-[12.5px] text-ink-3">Supporting files: {{ x.files.map((f: any) => f.original_name).join(', ') }}</p>
        <p class="mt-1 text-[12px] text-ink-3">
          {{ x.direction === 'incoming' ? `Received ${dateTime(x.received_at)} · ${x.author_name ? 'recorded by ' + x.author_name : x.source === 'demo' ? 'simulated reply (demo)' : 'received in Gmail'}` : x.status === 'draft' ? `Draft by ${x.author_name} · ${dateTime(x.updated_at)}` : `Sent by ${x.sent_by_name ?? x.author_name}` }}
          <span v-if="x.sent_at"> · accepted by the mail service {{ dateTime(x.sent_at) }}</span>
          <span v-if="x.status === 'queued' && x.attempts"> · attempt {{ x.attempts }}, next try {{ dateTime(x.next_attempt_at) }}</span>
        </p>
        <p v-if="x.last_error && x.status !== 'sent'" class="mt-1 text-[12.5px] text-bad">Last error: {{ x.last_error }}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <template v-if="x.status === 'draft'"><button class="btn btn-sm" type="button" @click="edit(x)">Edit draft</button><button class="btn btn-sm" type="button" :disabled="busy" @click="discard(x.id)">Discard</button></template>
          <button v-else class="btn btn-sm" type="button" :disabled="busy" @click="reply(x)">Reply</button>
          <RouterLink class="btn btn-sm btn-ghost" :to="`/messages?folder=all&id=${x.id}`">Open in Messages</RouterLink>
        </div>
      </li>
    </ol>
    <p v-else-if="loaded" class="text-sm text-ink-3">No messages yet.</p>

    <ComposerSheet :open="composer.open" :parent="parent" :draft-id="composer.draftId" :preset="{ subject: defaultSubject }" @close="composer.open = false" @done="load" />

    <form v-if="recording" class="space-y-2 rounded-lg border border-accent/25 bg-accent-soft/30 p-3" @submit.prevent="record">
      <p class="text-[13px] text-ink-2">Copy a reply that arrived by e-mail (or note a phone call). It is recorded, not sent.</p>
      <div class="grid gap-2 md:grid-cols-2">
        <label class="text-sm">From <input v-model="inc.from_address" class="input" required maxlength="200" /></label>
        <label class="text-sm">Received <input v-model="inc.received_at" class="input" type="datetime-local" /></label>
      </div>
      <label class="block text-sm">Subject <input v-model="inc.subject" class="input" required maxlength="250" /></label>
      <label class="block text-sm">Message <textarea v-model="inc.body" class="input" rows="4" required /></label>
      <div class="flex gap-2"><button class="btn btn-primary" type="submit" :disabled="busy">Record reply</button><button class="btn" type="button" @click="recording = false">Cancel</button></div>
    </form>
  </section>
</template>
