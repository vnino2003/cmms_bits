<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { MESSAGE_TOPICS, MESSAGE_TOPIC_LABEL } from '@bsp/shared';
import { api, apiUrl } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import ComposerSheet from './comms/ComposerSheet.vue';

/*
 * Messages with the client for one service request (docs/25 §5, docs/34). The request is the conversation; a
 * message may point at one of its jobs or quotations. This panel is an ENTRY POINT into the communication center:
 * the same composer, the same messages (also listed in Messages), never a separate conversation.
 *  - Save draft never sends. Sending is checked on a review step, then queued in the company outbox.
 *  - Client replies arrive by themselves when Gmail is connected; "Record a reply" remains for replies received
 *    elsewhere (phone dictation, another mailbox).
 */
const props = defineProps<{
  requestId: string;
  requestNumber?: string;
  jobId?: string;
  jobs?: { id: string; number: string }[];
  quotations?: { id: string; number: string }[];
  documents?: { id: string; number: string; revision: number; status: string; kind?: string }[];
  files?: { id: string; original_name: string; kind?: string }[];
  defaultTo?: string;
  defaultSubject?: string;
  defaultTopic?: string;
  /** Hide the "whole conversation" link (on the request page itself). */
  onRequest?: boolean;
}>();

const all = ref<any[]>([]);
const loaded = ref(false);
const { busy, error, ok, run } = useAction();
const recording = ref(false);
const expanded = ref<string | null>(null);
const composer = reactive({ open: false, draftId: null as string | null, preset: {} as { topic?: string; subject?: string; document_ids?: string[] } });
const inc = reactive({ from_address: props.defaultTo ?? '', subject: '', body: '', received_at: '', topic: 'general', job_id: props.jobId ?? '' });
const items = computed(() => (props.jobId ? all.value.filter((x) => x.job_id === props.jobId) : all.value));
const others = computed(() => all.value.length - items.value.length);
const unread = computed(() => items.value.filter((x) => x.direction === 'incoming' && !x.read_at).length);

async function load() {
  all.value = (await api.get(`/correspondence?request_id=${props.requestId}`)).items;
  loaded.value = true;
}
onMounted(load);
watch(() => props.requestId, load);

/** Open the shared composer: a new message on this record (optionally with documents), or an existing draft. */
function compose(x?: any | { document_ids?: string[]; topic?: string; subject?: string }) {
  if (x?.id && x.status === 'draft') Object.assign(composer, { open: true, draftId: x.id, preset: {} });
  else Object.assign(composer, { open: true, draftId: null, preset: { topic: x?.topic ?? props.defaultTopic ?? 'general', subject: x?.subject ?? props.defaultSubject, document_ids: x?.document_ids ?? [] } });
}
const reply = (x: any) =>
  run(async () => {
    const r = await api.post(`/communications/${x.id}/reply`);
    Object.assign(composer, { open: true, draftId: r.id, preset: {} });
  });
const discard = (id: string) =>
  run(async () => {
    await api.post(`/correspondence/${id}/discard`);
    await load();
  }, 'Draft discarded');
const record = () =>
  run(async () => {
    await api.post('/correspondence/incoming', { request_id: props.requestId, ...(inc.job_id ? { job_id: inc.job_id } : {}), from_address: inc.from_address, subject: inc.subject, body: inc.body, topic: inc.topic, received_at: new Date(inc.received_at || Date.now()).toISOString() });
    Object.assign(inc, { subject: '', body: '', received_at: '' });
    recording.value = false;
    await load();
  }, 'Reply recorded');
function toggle(x: any) {
  expanded.value = expanded.value === x.id ? null : x.id;
  if (expanded.value && x.direction === 'incoming' && !x.read_at) {
    x.read_at = new Date().toISOString();
    void api.post(`/communications/${x.id}/read`).catch(() => undefined);
  }
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft · not sent', tone: 'neutral' },
  queued: { label: 'In outbox', tone: 'info' },
  sending: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Not sent', tone: 'bad' },
  cancelled: { label: 'Discarded', tone: 'neutral' },
  recorded: { label: 'Received', tone: 'accent' },
};
const SOURCE: Record<string, string> = { gmail: 'received in Gmail', demo: 'simulated reply (demo)', recorded: 'recorded by staff', gmail_direct: 'sent from Gmail directly' };
defineExpose({ compose });
</script>

<template>
  <section class="rsection" aria-labelledby="msg-title" data-messages>
    <header class="rsection-head flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="msg-title" class="rsection-title">Messages with the client <span class="rsection-count">{{ items.length }}</span><span v-if="unread" class="rounded-full bg-accent px-1.5 text-[11.5px] text-white">{{ unread }} new</span></h2>
        <p class="rsection-desc">Also in <RouterLink class="link" :to="`/messages?folder=all&q=${encodeURIComponent(requestNumber ?? '')}`">Messages</RouterLink>. Client replies to these e-mails appear here by themselves when Gmail is connected.</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-sm" type="button" :disabled="busy" @click="recording = true">Record a reply</button>
        <button class="btn btn-sm btn-primary" type="button" :disabled="busy" data-message-client @click="compose()">Message client</button>
      </div>
    </header>
    <div class="rsection-body space-y-2">
      <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
      <p v-if="loaded && !items.length" class="muted">No messages{{ jobId ? ' about this job' : '' }} yet. Use <strong>Message client</strong> for clarification, scheduling, access, quotations or released results.</p>
      <ol v-if="items.length" class="divide-y divide-line rounded-lg border border-line">
        <li v-for="x in [...items].reverse()" :key="x.id" class="px-3 py-2 text-[13.5px]" :class="x.direction === 'incoming' ? 'bg-accent-soft/30' : ''" :data-message="x.subject">
          <button type="button" class="flex w-full items-start gap-2 text-left" :aria-expanded="expanded === x.id" @click="toggle(x)">
            <span class="mt-1.5 size-2 shrink-0 rounded-full" :class="x.direction === 'incoming' && !x.read_at ? 'bg-accent' : 'bg-transparent'" />
            <span class="min-w-0 flex-1">
              <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
                <span>{{ x.direction === 'incoming' ? `From ${x.from_address}` : `To ${(x.to_addresses ?? []).join(', ') || '(no recipient yet)'}` }}</span>
                <span class="tag">{{ MESSAGE_TOPIC_LABEL[x.topic as keyof typeof MESSAGE_TOPIC_LABEL] ?? 'General' }}</span>
                <span v-if="x.job_number && !jobId" class="tag font-mono" data-message-job>{{ x.job_number }}</span>
                <span v-if="x.quotation_number" class="tag font-mono">{{ x.quotation_number }}</span>
              </span>
              <span class="mt-0.5 block font-medium text-ink">{{ x.subject }}</span>
              <span v-if="expanded !== x.id" class="block truncate text-ink-3">{{ x.body }}</span>
            </span>
            <span class="flex shrink-0 flex-col items-end gap-1"><StatusBadge :label="STATUS[x.status]?.label ?? x.status" :tone="STATUS[x.status]?.tone" /><span class="text-[11.5px] text-ink-3 tnum">{{ dateTime(x.received_at ?? x.sent_at ?? x.updated_at ?? x.created_at) }}</span></span>
          </button>
          <div v-if="expanded === x.id" class="mt-2 space-y-1.5 pl-4">
            <p class="whitespace-pre-line text-ink-2">{{ x.body }}</p>
            <p v-if="x.documents?.length" class="text-[12.5px] text-ink-3">Attached: {{ x.documents.map((d: any) => `${d.number} Rev ${d.revision}`).join(', ') }}</p>
            <p v-if="x.files?.length" class="text-[12.5px] text-ink-3">Supporting files sent: {{ x.files.map((f: any) => f.original_name).join(', ') }}</p>
            <p v-if="x.received_files?.length" class="text-[12.5px]">Files received: <a v-for="a in x.received_files" :key="a.id" class="link mr-2" :href="apiUrl(`/communications/attachments/${a.id}`)" download>{{ a.name }}</a></p>
            <p class="text-[12px] text-ink-3">{{ x.direction === 'incoming' ? (x.author_name ? `Recorded by ${x.author_name}` : SOURCE[x.source] ?? 'Received') : x.sent_by_name ? `Sent by ${x.sent_by_name}${x.sent_at ? ' · accepted by the mail service ' + dateTime(x.sent_at) : ''}` : x.source === 'gmail_direct' ? SOURCE.gmail_direct : `Draft by ${x.author_name}` }}<span v-if="x.last_error" class="text-bad"> · {{ x.last_error }}</span></p>
            <div class="flex flex-wrap gap-2">
              <template v-if="x.status === 'draft'"><button class="btn btn-sm" type="button" @click="compose(x)">Edit draft</button><button class="btn btn-sm" type="button" @click="discard(x.id)">Discard</button></template>
              <button v-if="x.status !== 'draft'" class="btn btn-sm" type="button" :disabled="busy" @click="reply(x)">Reply</button>
              <RouterLink class="btn btn-sm btn-ghost" :to="`/messages?folder=all&id=${x.id}`">Open in Messages</RouterLink>
            </div>
          </div>
        </li>
      </ol>
      <p v-if="jobId && !onRequest" class="text-[12.5px] text-ink-3">
        <RouterLink class="link" :to="`/requests/${requestId}?tab=messages`">Whole conversation for {{ requestNumber ?? 'the request' }}</RouterLink><template v-if="others"> · {{ others }} more about the request or its other jobs</template>
      </p>
    </div>

    <ComposerSheet :open="composer.open" :parent="{ request_id: requestId, ...(jobId ? { job_id: jobId } : {}) }" :draft-id="composer.draftId" :preset="composer.preset" @close="composer.open = false" @done="load" />

    <UiDialog :open="recording" title="Record a reply received" description="For a reply received outside the connected mailbox (another address, phone dictation). Replies to e-mails sent from here arrive by themselves when Gmail is connected." wide @close="recording = false">
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="r-from">From</label><input id="r-from" v-model="inc.from_address" class="input" /></div>
        <div><label class="label" for="r-at">Received</label><input id="r-at" v-model="inc.received_at" type="datetime-local" class="input" /></div>
        <div><label class="label" for="r-topic">Topic</label><select id="r-topic" v-model="inc.topic" class="input"><option v-for="t in MESSAGE_TOPICS" :key="t" :value="t">{{ MESSAGE_TOPIC_LABEL[t] }}</option></select></div>
        <div v-if="jobs?.length"><label class="label" for="r-job">Regarding</label><select id="r-job" v-model="inc.job_id" class="input"><option value="">The whole request</option><option v-for="j in jobs" :key="j.id" :value="j.id">Job {{ j.number }}</option></select></div>
        <div class="sm:col-span-2"><label class="label" for="r-subject">Subject</label><input id="r-subject" v-model="inc.subject" class="input" /></div>
        <div class="sm:col-span-2"><label class="label" for="r-body">Message</label><textarea id="r-body" v-model="inc.body" class="input" rows="5" /></div>
      </div>
      <template #footer>
        <button class="btn" type="button" @click="recording = false">Cancel</button>
        <button class="btn btn-primary" type="button" :disabled="busy || !inc.from_address || !inc.subject || !inc.body" @click="record">Record reply</button>
      </template>
    </UiDialog>
  </section>
</template>
