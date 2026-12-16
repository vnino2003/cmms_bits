<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { MESSAGE_TOPICS, MESSAGE_TOPIC_LABEL } from '@bsp/shared';
import { api } from '@bsp/ui/api';
import { date } from '@bsp/ui/format';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import SideSheet from '../SideSheet.vue';

/*
 * docs/34 §5: the ONE composer, used by the Messages center and by every "Message" button on a record.
 * A side sheet (full screen on phones): the record stays in view on a desktop, and the review step is part of
 * the sheet, so there is never a dialog on top of a dialog.
 *  - The record decides the client: recipients are suggested from that client's contacts; an address of another
 *    client is refused by the server, an address in no contact list is allowed and marked.
 *  - Attachments: current issued documents of the same service request (several reports in one e-mail), with
 *    each revision's delivery state; supporting files only when ticked.
 *  - Save draft never sends. Sending queues the message; only an accepted message counts as document delivery.
 */
export type Parent = { request_id?: string; job_id?: string; quotation_id?: string; inquiry_id?: string; training_booking_id?: string };
const props = defineProps<{
  open: boolean;
  parent?: Parent | null;
  /** Open an existing draft (its record is taken from the draft). */
  draftId?: string | null;
  preset?: { topic?: string; subject?: string; body?: string; document_ids?: string[] };
}>();
const emit = defineEmits<{ close: []; done: [kind: 'saved' | 'sent', id: string] }>();

const ctx = ref<any>(null);
const templates = ref<any[]>([]);
const loading = ref(false);
const loadError = ref<string | null>(null);
const step = ref<'edit' | 'review'>('edit');
const confirmClose = ref(false);
const savedAt = ref<string | null>(null);
const id = ref<string | null>(null);
const parentOf = ref<Parent>({});
const undo = ref<{ subject: string; body: string } | null>(null);
const { busy, error, run } = useAction();
const blank = () => ({ to: [] as string[], cc: [] as string[], toInput: '', ccInput: '', topic: 'general', subject: '', body: '', document_ids: [] as string[], file_ids: [] as string[], reply_to_id: '' as string, template_id: '', about: '' });
const f = reactive(blank());
// Reactive, so 'unsaved changes' is recomputed when the saved state changes (a plain variable went stale).
const snapshot = ref('');
const state = () => JSON.stringify([f.to, f.cc, f.topic, f.subject, f.body, f.document_ids, f.file_ids]);
const dirty = computed(() => state() !== snapshot.value);

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;
const contactEmails = computed(() => new Set((ctx.value?.contacts ?? []).map((c: any) => c.email)));
const unknown = (a: string) => ctx.value && !contactEmails.value.has(a) && a !== ctx.value?.suggested_to;

async function load() {
  loading.value = true;
  loadError.value = null;
  step.value = 'edit';
  confirmClose.value = false;
  savedAt.value = null;
  undo.value = null;
  Object.assign(f, blank());
  id.value = props.draftId ?? null;
  try {
    let p: Parent = { ...(props.parent ?? {}) };
    if (props.draftId) {
      const d = await api.get(`/communications/${props.draftId}`);
      p = d.request_id ? { request_id: d.request_id, ...(d.job_id ? { job_id: d.job_id } : {}), ...(d.quotation_id ? { quotation_id: d.quotation_id } : {}) } : d.inquiry_id ? { inquiry_id: d.inquiry_id } : d.training_booking_id ? { training_booking_id: d.training_booking_id } : { job_id: d.job_id };
      Object.assign(f, { to: [...(d.to_addresses ?? [])], cc: [...(d.cc_addresses ?? [])], topic: d.topic ?? 'general', subject: d.subject ?? '', body: d.body ?? '', document_ids: [...(d.document_ids ?? [])], file_ids: [...(d.file_ids ?? [])], reply_to_id: d.reply_to_id ?? '' });
    }
    parentOf.value = p;
    const qs = Object.entries(p).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`).join('&');
    const [c, t] = await Promise.all([api.get(`/communications/context?${qs}`), api.get('/communications/templates')]);
    ctx.value = c;
    templates.value = t.items.filter((x: any) => x.is_active);
    if (!props.draftId) {
      if (c.suggested_to) f.to = [c.suggested_to];
      Object.assign(f, { topic: props.preset?.topic ?? 'general', subject: props.preset?.subject ?? `${c.label}`, body: props.preset?.body ?? '', document_ids: (props.preset?.document_ids ?? []).filter((x) => c.documents.some((d: any) => d.id === x)) });
    }
    snapshot.value = state();
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
watch(() => props.open, (o) => o && load(), { immediate: true });

function addAddress(list: 'to' | 'cc', raw?: string) {
  const input = list === 'to' ? 'toInput' : 'ccInput';
  const parts = (raw ?? f[input]).split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const bad = parts.filter((x) => !EMAIL.test(x));
  for (const a of parts.filter((x) => EMAIL.test(x))) if (!f.to.includes(a) && !f.cc.includes(a)) f[list].push(a);
  f[input] = bad.join(', ');
}
const removeAddress = (list: 'to' | 'cc', a: string) => (f[list] = f[list].filter((x) => x !== a));
const onKey = (list: 'to' | 'cc', e: KeyboardEvent) => {
  if (['Enter', ',', ';'].includes(e.key)) {
    e.preventDefault();
    addAddress(list);
  } else if (e.key === 'Backspace' && !f[list === 'to' ? 'toInput' : 'ccInput'] && f[list].length) f[list].pop();
};

const docs = computed<any[]>(() => ctx.value?.documents ?? []);
const docGroups = computed(() => {
  const g = new Map<string, any[]>();
  for (const d of docs.value) g.set(d.job_number ? `Job ${d.job_number}` : 'Quotations', [...(g.get(d.job_number ? `Job ${d.job_number}` : 'Quotations') ?? []), d]);
  return [...g.entries()];
});
const chosenDocs = computed(() => docs.value.filter((d) => f.document_ids.includes(d.id)));
const chosenFiles = computed(() => (ctx.value?.files ?? []).filter((x: any) => f.file_ids.includes(x.id)));
const undelivered = computed(() => docs.value.filter((d) => !['sent', 'recorded', 'received'].includes(d.delivery?.state)));
const DELIVERY: Record<string, { label: string; tone: any }> = {
  sent: { label: 'E-mailed', tone: 'ok' },
  recorded: { label: 'Handed over', tone: 'ok' },
  received: { label: 'Received by the client', tone: 'ok' },
  queued: { label: 'In the outbox', tone: 'info' },
  failed: { label: 'E-mail failed', tone: 'bad' },
  none: { label: 'Not delivered yet', tone: 'warn' },
};

function render(s: string) {
  const vars: Record<string, string> = { ...(ctx.value?.vars ?? {}), documents: chosenDocs.value.length ? chosenDocs.value.map((d) => `- ${d.number} Rev ${d.revision}${d.job_number ? ` (job ${d.job_number})` : ''}`).join('\n') : '[select the documents to attach]' };
  return s.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars && vars[k] !== '' ? vars[k]! : k === 'job_number_suffix' ? '' : m));
}
function applyTemplate() {
  const t = templates.value.find((x) => x.id === f.template_id);
  if (!t) return;
  undo.value = { subject: f.subject, body: f.body };
  f.subject = render(t.subject);
  f.body = render(t.body);
  f.topic = t.topic;
  f.template_id = '';
}

const problems = computed(() => {
  const p: string[] = [];
  if (f.toInput.trim() || f.ccInput.trim()) p.push('An address is not complete or not valid — fix it or remove it');
  if (!f.to.length) p.push('Add at least one recipient');
  if (!f.subject.trim()) p.push('Write a subject');
  if (!f.body.trim()) p.push('Write the message');
  if (/\{\{\s*[a-z_]+\s*\}\}/.test(f.subject + f.body)) p.push('Fill in the template fields shown as {{…}}');
  return p;
});
const placeholders = computed(() => /\[[^\]\n]{3,60}\]/.test(f.body));

const payload = () => ({ to: f.to, cc: f.cc, topic: f.topic, subject: f.subject, body: f.body, document_ids: f.document_ids, file_ids: f.file_ids });
async function persist(): Promise<string> {
  if (id.value) await api.put(`/correspondence/${id.value}`, payload());
  else {
    const about = f.about.startsWith('job:') ? { job_id: f.about.slice(4) } : f.about.startsWith('quote:') ? { quotation_id: f.about.slice(6) } : {};
    const r = await api.post('/correspondence', { ...parentOf.value, ...about, ...(f.reply_to_id ? { reply_to_id: f.reply_to_id } : {}), ...payload() });
    id.value = r.id;
  }
  snapshot.value = state();
  savedAt.value = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return id.value!;
}
const save = (closeAfter = false) =>
  run(async () => {
    const x = await persist();
    emit('done', 'saved', x);
    if (closeAfter) emit('close');
  }, 'Draft saved. Nothing was sent.');
const send = () =>
  run(async () => {
    const x = await persist();
    await api.post(`/correspondence/${x}/send`);
    emit('done', 'sent', x);
    emit('close');
  }, 'Queued in the company outbox. “Sent” appears once the mail service accepts it.');
function requestClose() {
  if (dirty.value && !busy.value) confirmClose.value = true;
  else emit('close');
}
/** On a request (new message): it may be about one job or one quotation of that request (docs/25). */
const canChooseAbout = computed(() => !id.value && !f.reply_to_id && parentOf.value.request_id && !parentOf.value.job_id && !parentOf.value.quotation_id && ((ctx.value?.jobs?.length ?? 0) + (ctx.value?.quotations?.length ?? 0)) > 0);
const title = computed(() => (step.value === 'review' ? 'Check and send' : f.reply_to_id ? 'Reply' : id.value ? 'Edit draft' : 'New message'));
</script>

<template>
  <SideSheet :open="open" :title="title" :eyebrow="ctx ? `${ctx.client?.name ?? 'No verified client yet'} · ${ctx.label}` : 'Message'" wide @close="requestClose">
    <template #meta>
      <p v-if="ctx" class="mt-1 text-[12.5px] text-ink-3" data-composer-context>
        From <span class="font-medium text-ink-2">{{ ctx.sender.name || 'Company' }} &lt;{{ ctx.sender.address || 'sender not configured' }}&gt;</span> · kept with
        <RouterLink class="link" :to="ctx.record.href" @click="emit('close')">{{ ctx.record.number }}</RouterLink>
      </p>
    </template>

    <div v-if="loading" class="space-y-3" aria-busy="true"><div v-for="i in 5" :key="i" class="h-10 animate-pulse rounded-md bg-sunken" /></div>
    <p v-else-if="loadError" class="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-[13.5px]" role="alert">{{ loadError }}</p>

    <!-- 1. Write -->
    <form v-else-if="ctx && step === 'edit'" class="space-y-5" data-composer @submit.prevent>
      <section class="space-y-3" aria-label="Recipients">
        <div>
          <label class="label" for="c-to">To</label>
          <div class="input flex h-auto min-h-10 flex-wrap items-center gap-1.5 py-1.5" @click="($refs.toEl as HTMLInputElement)?.focus()">
            <span v-for="a in f.to" :key="a" class="chip gap-1" :class="unknown(a) ? 'border-warn/40 bg-warn-soft' : ''" :title="unknown(a) ? 'Not in this client\'s contact list' : ''" data-recipient>
              {{ a }}<button type="button" class="-mr-1 px-1 text-ink-3 hover:text-ink" :aria-label="`Remove ${a}`" @click.stop="removeAddress('to', a)">×</button>
            </span>
            <input id="c-to" ref="toEl" v-model="f.toInput" class="min-w-[12rem] flex-1 border-0 bg-transparent p-0 text-[14px] outline-none" autocomplete="off" placeholder="name@hospital.example" @keydown="onKey('to', $event)" @blur="addAddress('to')" />
          </div>
          <div v-if="ctx.contacts.length" class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span class="text-ink-3">{{ ctx.client?.name }} contacts:</span>
            <button v-for="ct in ctx.contacts.filter((x: any) => !f.to.includes(x.email) && !f.cc.includes(x.email))" :key="ct.email" type="button" class="chip hover:border-accent/50" :title="ct.email" @click="f.to.push(ct.email)">+ {{ ct.name }}<span v-if="ct.position" class="text-ink-3">· {{ ct.position }}</span></button>
          </div>
          <p v-if="f.to.some(unknown)" class="hint mt-1">Marked addresses are not in {{ ctx.client?.name ?? 'the client' }}'s contact list. Check them before sending.</p>
        </div>
        <details :open="f.cc.length > 0">
          <summary class="cursor-pointer text-[13px] font-medium text-ink-2">Cc <span class="font-normal text-ink-3">(optional)</span></summary>
          <div class="input mt-1.5 flex h-auto min-h-10 flex-wrap items-center gap-1.5 py-1.5">
            <span v-for="a in f.cc" :key="a" class="chip gap-1" :class="unknown(a) ? 'border-warn/40 bg-warn-soft' : ''">{{ a }}<button type="button" class="-mr-1 px-1 text-ink-3" :aria-label="`Remove ${a}`" @click="removeAddress('cc', a)">×</button></span>
            <input id="c-cc" v-model="f.ccInput" aria-label="Cc" class="min-w-[12rem] flex-1 border-0 bg-transparent p-0 text-[14px] outline-none" autocomplete="off" @keydown="onKey('cc', $event)" @blur="addAddress('cc')" />
          </div>
        </details>
      </section>

      <div v-if="canChooseAbout">
        <label class="label" for="c-about">Regarding</label>
        <select id="c-about" v-model="f.about" class="input">
          <option value="">The whole request {{ ctx.record.number }}</option>
          <option v-for="j in ctx.jobs" :key="j.id" :value="'job:' + j.id">Job {{ j.number }}</option>
          <option v-for="x in ctx.quotations" :key="x.id" :value="'quote:' + x.id">Quotation {{ x.number }}</option>
        </select>
      </div>

      <section class="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <div>
          <label class="label" for="c-tpl">Template</label>
          <div class="flex gap-2">
            <select id="c-tpl" v-model="f.template_id" class="input" @change="applyTemplate">
              <option value="">Choose a template…</option>
              <option v-for="t in templates" :key="t.id" :value="t.id">{{ t.name }}</option>
            </select>
            <button v-if="undo" type="button" class="btn btn-sm h-10 shrink-0" @click="Object.assign(f, undo); undo = null">Undo</button>
          </div>
        </div>
        <div>
          <label class="label" for="c-topic">Topic</label>
          <select id="c-topic" v-model="f.topic" class="input"><option v-for="t in MESSAGE_TOPICS" :key="t" :value="t">{{ MESSAGE_TOPIC_LABEL[t] }}</option></select>
        </div>
      </section>

      <section class="space-y-3">
        <div><label class="label" for="c-subject">Subject</label><input id="c-subject" v-model="f.subject" class="input" maxlength="250" /></div>
        <div>
          <label class="label" for="c-body">Message</label>
          <textarea id="c-body" v-model="f.body" class="input min-h-[14rem] leading-relaxed" rows="10" />
          <p v-if="placeholders" class="hint mt-1 text-warn">The message still has [bracketed] text from the template. Replace it before sending.</p>
        </div>
      </section>

      <section v-if="docs.length" class="space-y-2" aria-labelledby="c-docs">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="c-docs" class="text-[13.5px] font-semibold text-ink">Issued documents of {{ ctx.record.number }}</h3>
          <button v-if="undelivered.length > 1" type="button" class="link text-[12.5px]" @click="f.document_ids = [...new Set([...f.document_ids, ...undelivered.map((d) => d.id)])]">Select all not yet delivered ({{ undelivered.length }})</button>
        </div>
        <div v-for="[g, list] in docGroups" :key="g" class="rounded-lg border border-line">
          <p class="border-b border-line bg-canvas px-3 py-1.5 text-[12px] font-medium text-ink-3">{{ g }}</p>
          <label v-for="d in list" :key="d.id" class="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13.5px] hover:bg-sunken/50" data-attach-doc>
            <input v-model="f.document_ids" type="checkbox" :value="d.id" />
            <span class="min-w-0 flex-1"><span class="font-mono text-[13px]">{{ d.number }}</span> <span class="text-ink-3">Rev {{ d.revision }} · {{ d.kind?.replace(/_/g, ' ') }}</span></span>
            <StatusBadge :label="DELIVERY[d.delivery?.state ?? 'none']?.label ?? d.delivery?.state" :tone="DELIVERY[d.delivery?.state ?? 'none']?.tone" />
          </label>
        </div>
        <p class="hint">Only current issued revisions are listed. An amended document needs its own delivery. Sending a copy is not issuing it.</p>
      </section>

      <details v-if="ctx.files.length" class="rounded-lg border border-line px-3 py-2">
        <summary class="cursor-pointer text-[13.5px] font-medium text-ink">Supporting files <span class="font-normal text-ink-3">(internal unless ticked · {{ f.file_ids.length }} selected)</span></summary>
        <div class="mt-2 space-y-1">
          <label v-for="x in ctx.files" :key="x.id" class="flex items-center gap-2 text-[13.5px]"><input v-model="f.file_ids" type="checkbox" :value="x.id" /> {{ x.original_name }}</label>
        </div>
      </details>
    </form>

    <!-- 2. Check and send (same sheet, no nested dialog) -->
    <div v-else-if="ctx && step === 'review'" class="space-y-4" data-send-summary>
      <dl class="divide-y divide-line rounded-lg border border-line text-[13.5px]">
        <div class="grid gap-1 px-3 py-2 sm:grid-cols-[7rem_1fr]"><dt class="text-ink-3">From</dt><dd>{{ ctx.sender.name }} &lt;{{ ctx.sender.address }}&gt;</dd></div>
        <div class="grid gap-1 px-3 py-2 sm:grid-cols-[7rem_1fr]"><dt class="text-ink-3">To</dt><dd>{{ f.to.join(', ') }}<span v-if="f.cc.length" class="text-ink-3"> · Cc {{ f.cc.join(', ') }}</span></dd></div>
        <div class="grid gap-1 px-3 py-2 sm:grid-cols-[7rem_1fr]"><dt class="text-ink-3">Client</dt><dd>{{ ctx.client?.name ?? '—' }} · {{ ctx.label }}</dd></div>
        <div class="grid gap-1 px-3 py-2 sm:grid-cols-[7rem_1fr]"><dt class="text-ink-3">Subject</dt><dd class="font-medium">{{ f.subject }}</dd></div>
        <div class="grid gap-1 px-3 py-2 sm:grid-cols-[7rem_1fr]">
          <dt class="text-ink-3">Attachments</dt>
          <dd>
            <ul v-if="chosenDocs.length || chosenFiles.length" class="space-y-1">
              <li v-for="d in chosenDocs" :key="d.id"><span class="font-mono">{{ d.number }} Rev {{ d.revision }}</span> <span class="text-ink-3">— counts as delivery of this revision once the mail service accepts the e-mail<template v-if="['sent', 'recorded'].includes(d.delivery?.state)"> (already delivered {{ date(d.delivery.at) }})</template></span></li>
              <li v-for="x in chosenFiles" :key="x.id">{{ x.original_name }} <span class="text-ink-3">— supporting file</span></li>
            </ul>
            <span v-else class="text-ink-3">None</span>
          </dd>
        </div>
      </dl>
      <div class="max-h-64 overflow-y-auto whitespace-pre-line rounded-lg border border-line bg-canvas px-3 py-2 text-[13.5px] text-ink-2">{{ f.body }}</div>
      <p class="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[13px]" role="note">It cannot be unsent. “Sent” will mean the mail service accepted it — not that the client received or read it. A client's reply never approves a quotation, accepts results or closes a job by itself.</p>
    </div>

    <template #footer>
      <p v-if="error" class="mr-auto max-w-[28rem] text-[13px] text-bad" role="alert">{{ error }}</p>
      <template v-if="confirmClose">
        <span class="mr-auto text-[13px] text-ink-2">You have unsaved changes.</span>
        <button class="btn" type="button" @click="confirmClose = false">Keep editing</button>
        <button class="btn" type="button" @click="emit('close')">Discard changes</button>
        <button class="btn btn-primary" type="button" :disabled="busy || !f.subject.trim() || !f.body.trim()" @click="save(true)">Save draft</button>
      </template>
      <template v-else-if="step === 'edit'">
        <span v-if="!error" class="mr-auto text-[12.5px] text-ink-3">{{ savedAt ? `Draft saved ${savedAt}` : dirty ? 'Not saved yet' : '' }}<template v-if="problems.length && dirty"> · {{ problems[0] }}</template></span>
        <button class="btn" type="button" @click="requestClose">Close</button>
        <button class="btn" type="button" :disabled="busy || !ctx || !f.subject.trim() || !f.body.trim()" @click="save()">Save draft</button>
        <button class="btn btn-primary" type="button" :disabled="busy || !ctx || problems.length > 0" :title="problems[0]" data-review-send @click="step = 'review'">Review and send…</button>
      </template>
      <template v-else>
        <button class="btn mr-auto" type="button" @click="step = 'edit'">Back to editing</button>
        <button class="btn btn-primary" type="button" :disabled="busy" data-confirm-send @click="send">Send now</button>
      </template>
    </template>
  </SideSheet>
</template>
