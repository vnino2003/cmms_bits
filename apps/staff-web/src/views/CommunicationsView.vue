<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { MESSAGE_TOPICS, MESSAGE_TOPIC_LABEL } from '@bsp/shared';
import { api, apiUrl } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import ComposerSheet, { type Parent } from '../components/comms/ComposerSheet.vue';
import RecordPicker from '../components/comms/RecordPicker.vue';
import SideSheet from '../components/SideSheet.vue';

/*
 * docs/34: Messages — the communication center. Folders on the left, the list in the middle, the message and its
 * conversation on the right (one column at a time on phones). Every message belongs to a record; the record's own
 * "Message" button opens the same composer, so a conversation is never split in two.
 */
type Folder = 'inbox' | 'unassigned' | 'drafts' | 'sent' | 'failed' | 'all' | 'templates';
const route = useRoute();
const router = useRouter();
const folder = computed<Folder>(() => ((route.query.folder as Folder) || 'inbox'));
const selected = computed(() => (route.query.id as string) || null);
const q = ref((route.query.q as string) || '');
const summary = ref<any>(null);
const items = ref<any[]>([]);
const more = ref(false);
const listLoading = ref(false);
const detail = ref<any>(null);
const thread = ref<any[]>([]);
const { busy, error, run } = useAction();

const composer = reactive<{ open: boolean; parent: Parent | null; draftId: string | null }>({ open: false, parent: null, draftId: null });
const picking = ref(false);
const linking = reactive({ open: false, record: null as any, reason: '', needsReason: false });
const dismissing = reactive({ open: false, reason: '' });
const demoReply = reactive({ open: false, from: '', body: 'Thank you, received. (demo reply)', attach: false });
const demoNew = reactive({ open: false, from: 'new.contact@hospital-a.test', subject: '', body: '' });
const showQuoted = ref(false);

const FOLDERS: { key: Folder; label: string; icon: string; count?: (c: any) => number }[] = [
  { key: 'inbox', label: 'Inbox', icon: 'inbox', count: (c) => c.inbox_unread },
  { key: 'unassigned', label: 'Unassigned', icon: 'alert', count: (c) => c.unassigned },
  { key: 'drafts', label: 'Drafts', icon: 'note', count: (c) => c.drafts },
  { key: 'sent', label: 'Sent', icon: 'outbox', count: (c) => c.queued },
  { key: 'failed', label: 'Failed', icon: 'alert', count: (c) => c.failed },
  { key: 'all', label: 'All messages', icon: 'mail' },
];
const folders = computed(() => FOLDERS.filter((f) => f.key !== 'unassigned' || summary.value?.can_triage));

const MAILBOX: Record<string, { label: string; tone: Tone; text: string }> = {
  demo: { label: 'Demo mode', tone: 'violet', text: 'Nothing leaves this computer: sent mail is captured by the test sink, and client replies are simulated. Connect Gmail in Settings › Company e-mail for real e-mail.' },
  synchronized: { label: 'Gmail connected · sending and receiving', tone: 'ok', text: 'Client replies arrive here automatically (checked every minute).' },
  sending_only: { label: 'Gmail connected · sending only', tone: 'info', text: 'Replies are not read from the mailbox. Record replies by hand, or ask an administrator to reconnect with reading allowed.' },
  sync_error: { label: 'Gmail connected · receiving has a problem', tone: 'warn', text: 'Sending works, but the last check for replies failed.' },
  disconnected: { label: 'Gmail disconnected', tone: 'bad', text: 'Google refused the stored authorization. Messages wait in the outbox until an administrator reconnects the account.' },
  configured: { label: 'Gmail not authorized yet', tone: 'warn', text: 'An administrator must finish connecting the Google account. Messages wait in the outbox.' },
  not_configured: { label: 'Gmail not configured', tone: 'warn', text: 'An administrator must enter the Google OAuth client in Settings › Company e-mail.' },
  off: { label: 'Company e-mail is off', tone: 'bad', text: 'Messages cannot be sent until an administrator switches company e-mail on.' },
};
const mailbox = computed(() => (summary.value ? MAILBOX[summary.value.mailbox.state] : null));

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  queued: { label: 'In outbox', tone: 'info' },
  sending: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Not sent', tone: 'bad' },
  cancelled: { label: 'Discarded', tone: 'neutral' },
  recorded: { label: 'Received', tone: 'accent' },
};
const SOURCE: Record<string, string> = { gmail: 'From Gmail', demo: 'Simulated (demo)', recorded: 'Recorded by staff', gmail_direct: 'Sent from Gmail directly', staff: '' };

function go(patch: Record<string, string | null>) {
  const next = { ...route.query, ...patch } as Record<string, string | null>;
  for (const k of Object.keys(next)) if (!next[k]) delete next[k];
  void router.replace({ query: next as Record<string, string> });
}

async function loadSummary() {
  summary.value = await api.get('/communications/summary');
}
async function loadList() {
  if (folder.value === 'templates') return;
  listLoading.value = true;
  try {
    const r = await api.get(`/communications?folder=${folder.value}${q.value.trim() ? `&q=${encodeURIComponent(q.value.trim())}` : ''}`);
    items.value = r.items;
    more.value = r.more;
  } finally {
    listLoading.value = false;
  }
}
const recordQuery = (m: any) => (m.request_id ? `request_id=${m.request_id}` : m.inquiry_id ? `inquiry_id=${m.inquiry_id}` : m.training_booking_id ? `training_booking_id=${m.training_booking_id}` : m.job_id ? `job_id=${m.job_id}` : '');
async function loadDetail() {
  detail.value = null;
  thread.value = [];
  showQuoted.value = false;
  Object.assign(linking, { open: false, record: null, reason: '', needsReason: false });
  Object.assign(dismissing, { open: false, reason: '' });
  demoReply.open = false;
  if (!selected.value) return;
  try {
    const d = await api.get(`/communications/${selected.value}`);
    detail.value = d;
    if (d.direction === 'incoming' && !d.read_at && d.triage === 'linked') {
      await api.post(`/communications/${d.id}/read`);
      void loadSummary();
      const row = items.value.find((x) => x.id === d.id);
      if (row) row.read_at = new Date().toISOString();
    }
    if (d.triage === 'linked' && recordQuery(d)) thread.value = (await api.get(`/correspondence?${recordQuery(d)}`)).items;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(async () => {
  await Promise.all([loadSummary(), loadList()]);
  await loadDetail();
});
watch(folder, () => {
  items.value = [];
  void loadList();
});
watch(selected, loadDetail);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    go({ q: q.value.trim() || null });
    void loadList();
  }, 250);
});
const refreshAll = async () => {
  await Promise.all([loadSummary(), loadList()]);
  await loadDetail();
};

/* ---------------- message body: the new text first, earlier quoted text folded */
const body = computed(() => {
  const t: string = detail.value?.body ?? '';
  const lines = t.split('\n');
  const i = lines.findIndex((l, n) => /^On .+wrote:\s*$/.test(l.trim()) || (l.startsWith('>') && lines.slice(n).every((x) => x.startsWith('>') || !x.trim())));
  return i > 0 ? { fresh: lines.slice(0, i).join('\n').trimEnd(), quoted: lines.slice(i).join('\n') } : { fresh: t, quoted: '' };
});
const recordLinks = (m: any) =>
  [
    m.request_id && { to: `/requests/${m.request_id}`, label: m.request_number },
    m.job_id && { to: `/jobs/${m.job_id}`, label: m.job_number },
    m.quotation_id && { to: `/quotations/${m.quotation_id}`, label: m.quotation_number },
    m.inquiry_id && { to: `/inquiries/${m.inquiry_id}`, label: m.inquiry_reference },
    m.training_booking_id && { to: '/training-desk', label: m.training_reference },
  ].filter(Boolean) as { to: string; label: string }[];
const who = (m: any) => (m.direction === 'incoming' ? m.from_address : `To ${(m.to_addresses ?? []).join(', ') || '(no recipient yet)'}`);

/* ---------------- actions */
function openComposer(p: { parent?: Parent | null; draftId?: string | null }) {
  Object.assign(composer, { open: true, parent: p.parent ?? null, draftId: p.draftId ?? null });
}
const reply = () =>
  run(async () => {
    const r = await api.post(`/communications/${detail.value.id}/reply`);
    openComposer({ draftId: r.id });
  });
const retry = () =>
  run(async () => {
    await api.post(`/communications/${detail.value.id}/retry`);
    await refreshAll();
  }, 'Queued again. Earlier attempts stay in the history.');
const duplicate = () =>
  run(async () => {
    const r = await api.post(`/communications/${detail.value.id}/duplicate`);
    openComposer({ draftId: r.id });
  });
const discard = () =>
  run(async () => {
    await api.post(`/correspondence/${detail.value.id}/discard`);
    go({ id: null });
    await refreshAll();
  }, 'Draft discarded');
const link = () =>
  run(async () => {
    try {
      await api.post(`/communications/${detail.value.id}/link`, { request_id: linking.record.id, ...(linking.reason.trim() ? { override_reason: linking.reason.trim() } : {}) });
    } catch (e: any) {
      if (e?.details?.override_reason) linking.needsReason = true;
      throw e;
    }
    linking.open = false;
    await refreshAll();
  }, 'Linked. The message is now part of that conversation.');
const dismiss = () =>
  run(async () => {
    await api.post(`/communications/${detail.value.id}/dismiss`, { reason: dismissing.reason });
    go({ id: null });
    await refreshAll();
  }, 'Set aside (kept, not deleted)');
const syncNow = () =>
  run(async () => {
    const r = await api.post('/communications/sync');
    await refreshAll();
    if (!r.ran) throw new Error(r.reason ?? 'Nothing to synchronise');
    if (r.error) throw new Error(r.error);
  }, 'Mailbox checked');
const simulateReply = () =>
  run(async () => {
    const r = await api.post('/communications/demo/inbound', { reply_to_id: detail.value.id, from_address: demoReply.from, subject: /^re:/i.test(detail.value.subject) ? detail.value.subject : `Re: ${detail.value.subject}`, body: demoReply.body, with_attachment: demoReply.attach });
    demoReply.open = false;
    await refreshAll();
    go({ folder: r.outcome === 'unassigned' ? 'unassigned' : 'inbox', id: r.id });
  }, 'Simulated reply received (demo)');
const simulateNew = () =>
  run(async () => {
    const r = await api.post('/communications/demo/inbound', { from_address: demoNew.from, subject: demoNew.subject, body: demoNew.body });
    demoNew.open = false;
    await refreshAll();
    go({ folder: r.outcome === 'unassigned' ? 'unassigned' : 'inbox', id: r.id });
  }, 'Simulated e-mail received (demo)');
async function onComposerDone() {
  await refreshAll();
}

/* ---------------- templates */
const templates = ref<any[]>([]);
const vars = ref<string[]>([]);
const tpl = reactive({ open: false, id: '', name: '', topic: 'general', subject: '', body: '', is_active: true });
async function loadTemplates() {
  const r = await api.get('/communications/templates');
  templates.value = r.items;
  vars.value = r.vars;
}
watch(folder, (f) => f === 'templates' && loadTemplates(), { immediate: true });
const editTemplate = (t?: any) => Object.assign(tpl, t ? { open: true, ...t } : { open: true, id: '', name: '', topic: 'general', subject: '', body: '', is_active: true });
const saveTemplate = () =>
  run(async () => {
    const data = { name: tpl.name, topic: tpl.topic, subject: tpl.subject, body: tpl.body, is_active: tpl.is_active };
    if (tpl.id) await api.put(`/communications/templates/${tpl.id}`, data);
    else await api.post('/communications/templates', data);
    tpl.open = false;
    await loadTemplates();
  }, 'Template saved');
</script>

<template>
  <div class="space-y-4" data-communications>
    <PageHeader title="Messages" description="Client e-mail for every request, job, quotation and inquiry, in one place. Clients reply from their own e-mail — no account needed.">
      <button class="btn btn-primary" type="button" data-new-message @click="picking = true"><NavIcon name="plus" :size="15" />New message</button>
    </PageHeader>

    <!-- Mailbox state: always honest about demo vs a live Gmail connection -->
    <div v-if="mailbox" class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface px-4 py-2.5" data-mailbox-state :data-state="summary.mailbox.state">
      <StatusBadge :label="mailbox.label" :tone="mailbox.tone" />
      <p class="min-w-0 flex-1 text-[13px] text-ink-2">{{ mailbox.text }}<span v-if="summary.mailbox.last_sync_at" class="text-ink-3"> Last checked {{ dateTime(summary.mailbox.last_sync_at) }}.</span></p>
      <button v-if="['synchronized', 'sync_error'].includes(summary.mailbox.state) && summary.can_triage" class="btn btn-sm" type="button" :disabled="busy" @click="syncNow">Check for replies</button>
    </div>

    <div class="grid gap-4 lg:grid-cols-[13rem_minmax(18rem,24rem)_minmax(0,1fr)]">
      <!-- Folders: a rail on desktop, a scrolling strip on phones -->
      <nav aria-label="Folders" class="-mx-1 flex gap-1 overflow-x-auto px-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0" :class="selected ? 'max-lg:hidden' : ''">
        <button v-for="f in folders" :key="f.key" type="button" class="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium" :class="folder === f.key ? 'bg-accent-soft text-accent-ink' : 'text-ink-2 hover:bg-sunken'" :aria-current="folder === f.key ? 'page' : undefined" :data-folder="f.key" @click="go({ folder: f.key, id: null })">
          <NavIcon :name="f.icon" :size="16" /><span class="flex-1">{{ f.label }}</span>
          <span v-if="summary && f.count && f.count(summary.counts)" class="rounded-full px-1.5 text-[11.5px] tabular-nums" :class="f.key === 'failed' || f.key === 'unassigned' ? 'bg-bad-soft text-bad' : 'bg-sunken text-ink-2'">{{ f.count(summary.counts) }}</span>
        </button>
        <hr class="my-1 hidden border-line lg:block" />
        <button type="button" class="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium" :class="folder === 'templates' ? 'bg-accent-soft text-accent-ink' : 'text-ink-2 hover:bg-sunken'" data-folder="templates" @click="go({ folder: 'templates', id: null })"><NavIcon name="sheet" :size="16" />Templates</button>
      </nav>

      <!-- Templates -->
      <section v-if="folder === 'templates'" class="panel lg:col-span-2" aria-labelledby="tpl-title">
        <header class="panel-head">
          <div><h2 id="tpl-title" class="panel-title">E-mail templates</h2><p class="panel-desc">Starting points for quotations, scheduling, report delivery and follow-ups. Staff can still edit every message before sending.</p></div>
          <button v-if="summary?.can_manage_templates" class="btn btn-sm" type="button" @click="editTemplate()"><NavIcon name="plus" :size="14" />New template</button>
        </header>
        <ul class="divide-y divide-line">
          <li v-for="t in templates" :key="t.id" class="flex flex-wrap items-start gap-3 px-5 py-3">
            <div class="min-w-0 flex-1">
              <p class="font-medium text-ink">{{ t.name }} <span class="tag ml-1">{{ MESSAGE_TOPIC_LABEL[t.topic as keyof typeof MESSAGE_TOPIC_LABEL] ?? t.topic }}</span><span v-if="!t.is_active" class="tag ml-1">Inactive</span></p>
              <p class="truncate text-[13px] text-ink-3">{{ t.subject }}</p>
            </div>
            <button v-if="summary?.can_manage_templates" class="btn btn-sm" type="button" @click="editTemplate(t)">Edit</button>
          </li>
        </ul>
      </section>

      <!-- List -->
      <section v-if="folder !== 'templates'" class="panel flex min-h-[24rem] flex-col overflow-hidden lg:max-h-[calc(100vh-13rem)]" :class="selected ? 'max-lg:hidden' : ''" aria-label="Messages">
        <div class="space-y-2 border-b border-line p-3">
          <input v-model="q" type="search" class="input" placeholder="Search client, request, job, quotation, subject…" aria-label="Search messages" data-message-search />
          <div v-if="folder === 'unassigned' && summary?.mailbox.demo_tools" class="flex justify-end"><button type="button" class="link text-[12.5px]" @click="demoNew.open = !demoNew.open">Simulate a new client e-mail (demo)</button></div>
          <form v-if="demoNew.open" class="space-y-2 rounded-lg border border-dashed border-violet/40 p-2" @submit.prevent="simulateNew">
            <input v-model="demoNew.from" class="input" aria-label="From" placeholder="From" />
            <input v-model="demoNew.subject" class="input" aria-label="Subject" placeholder="Subject (a request number here is only a suggestion)" />
            <textarea v-model="demoNew.body" class="input" rows="3" aria-label="Message" placeholder="Message" />
            <div class="flex justify-end gap-2"><button class="btn btn-sm" type="button" @click="demoNew.open = false">Cancel</button><button class="btn btn-sm btn-primary" :disabled="busy || !demoNew.subject || !demoNew.body">Receive</button></div>
          </form>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <div v-if="listLoading && !items.length" class="space-y-2 p-3"><div v-for="i in 6" :key="i" class="h-14 animate-pulse rounded-md bg-sunken" /></div>
          <div v-else-if="!items.length" class="px-5 py-10 text-center text-[13.5px] text-ink-3">
            <p class="font-medium text-ink-2">{{ q ? 'No messages match your search.' : { inbox: 'No client replies yet.', unassigned: 'Nothing waiting to be linked.', drafts: 'No drafts.', sent: 'Nothing sent yet.', failed: 'No failed messages.', all: 'No messages yet.' }[folder as Exclude<Folder, 'templates'>] }}</p>
            <p v-if="!q && folder === 'inbox'" class="mt-1">Replies to messages sent from here appear automatically when Gmail is connected.</p>
          </div>
          <ul v-else class="divide-y divide-line">
            <li v-for="m in items" :key="m.id">
              <button type="button" class="flex w-full gap-2 px-3 py-2.5 text-left hover:bg-sunken/60" :class="selected === m.id ? 'bg-accent-soft/50' : ''" :aria-current="selected === m.id ? 'true' : undefined" :data-message-row="m.subject" @click="go({ id: m.id })">
                <span class="mt-1.5 size-2 shrink-0 rounded-full" :class="m.direction === 'incoming' && !m.read_at && m.triage === 'linked' ? 'bg-accent' : 'bg-transparent'" :aria-label="m.direction === 'incoming' && !m.read_at ? 'Unread' : undefined" />
                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline gap-2">
                    <span class="min-w-0 flex-1 truncate text-[13px]" :class="m.direction === 'incoming' && !m.read_at ? 'font-semibold text-ink' : 'text-ink-2'">{{ who(m) }}</span>
                    <span class="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{{ dateTime(m.received_at ?? m.sent_at ?? m.updated_at) }}</span>
                  </span>
                  <span class="block truncate text-[13.5px] font-medium text-ink">{{ m.subject }}</span>
                  <span class="block truncate text-[12.5px] text-ink-3">{{ m.preview }}</span>
                  <span class="mt-1 flex flex-wrap items-center gap-1">
                    <span v-if="m.client_name" class="tag">{{ m.client_name }}</span>
                    <span v-for="r in recordLinks(m)" :key="r.to" class="tag font-mono">{{ r.label }}</span>
                    <StatusBadge v-if="m.direction === 'outgoing'" :label="STATUS[m.status]?.label ?? m.status" :tone="STATUS[m.status]?.tone" />
                    <span v-if="m.sent_attachment_count || m.received_attachment_count" class="text-[11.5px] text-ink-3">📎 {{ m.sent_attachment_count + m.received_attachment_count }}</span>
                  </span>
                </span>
              </button>
            </li>
          </ul>
          <p v-if="more" class="px-3 py-2 text-center text-[12.5px] text-ink-3">Showing the latest 50. Search to narrow down.</p>
        </div>
      </section>

      <!-- Message -->
      <section v-if="folder !== 'templates'" class="panel min-h-[24rem] min-w-0 overflow-hidden" :class="selected ? '' : 'max-lg:hidden'" aria-label="Message">
        <div v-if="!selected" class="grid h-full min-h-[24rem] place-items-center px-6 text-center text-[13.5px] text-ink-3"><p>Select a message to read it, reply, or see its whole conversation.</p></div>
        <div v-else-if="!detail" class="space-y-3 p-5"><div v-for="i in 4" :key="i" class="h-6 animate-pulse rounded bg-sunken" /></div>
        <article v-else class="flex h-full flex-col" data-message-detail>
          <header class="space-y-2 border-b border-line px-5 py-4">
            <button type="button" class="link -ml-0.5 inline-flex items-center gap-1 text-[13px] lg:hidden" @click="go({ id: null })"><NavIcon name="back" :size="14" />Back to {{ folders.find((f) => f.key === folder)?.label ?? 'list' }}</button>
            <div class="flex flex-wrap items-start gap-2">
              <h2 class="min-w-0 flex-1 text-[17px] leading-snug font-semibold text-ink">{{ detail.subject }}</h2>
              <StatusBadge :label="STATUS[detail.status]?.label ?? detail.status" :tone="STATUS[detail.status]?.tone" />
            </div>
            <p class="text-[13px] text-ink-2">
              <template v-if="detail.direction === 'incoming'">From <strong>{{ detail.from_address }}</strong></template>
              <template v-else>To <strong>{{ (detail.to_addresses ?? []).join(', ') || '—' }}</strong><span v-if="detail.cc_addresses?.length"> · Cc {{ detail.cc_addresses.join(', ') }}</span></template>
              <span class="text-ink-3"> · {{ dateTime(detail.received_at ?? detail.sent_at ?? detail.updated_at) }}<template v-if="SOURCE[detail.source]"> · {{ SOURCE[detail.source] }}</template><template v-if="detail.author_name && detail.direction === 'outgoing'"> · by {{ detail.author_name }}</template></span>
            </p>
            <div class="flex flex-wrap items-center gap-1.5">
              <span v-if="detail.client_name" class="tag">{{ detail.client_name }}</span>
              <RouterLink v-for="r in recordLinks(detail)" :key="r.to" :to="r.to" class="tag font-mono hover:border-accent/50">{{ r.label }} ↗</RouterLink>
              <span v-if="detail.triage === 'unassigned'" class="tag border-bad/30 bg-bad-soft text-bad">Not linked to a record</span>
            </div>
            <p v-if="detail.match_note" class="rounded-md bg-sunken px-2.5 py-1.5 text-[12.5px] text-ink-2" data-match-note>{{ detail.match_note }}</p>
          </header>

          <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <!-- Actions first, in one place -->
            <div class="flex flex-wrap gap-2">
              <button v-if="detail.triage === 'linked' && detail.status !== 'draft'" class="btn btn-sm btn-primary" type="button" :disabled="busy" data-reply @click="reply">Reply</button>
              <template v-if="detail.status === 'draft' && detail.can_edit">
                <button class="btn btn-sm btn-primary" type="button" @click="openComposer({ draftId: detail.id })">Continue draft</button>
                <button class="btn btn-sm" type="button" :disabled="busy" @click="discard">Discard draft</button>
              </template>
              <button v-if="detail.status === 'failed' && detail.can_edit" class="btn btn-sm btn-primary" type="button" :disabled="busy" data-retry @click="retry">Send again</button>
              <button v-if="detail.direction === 'outgoing' && ['failed', 'sent'].includes(detail.status) && detail.can_edit" class="btn btn-sm" type="button" :disabled="busy" @click="duplicate">Copy to a new draft</button>
              <template v-if="detail.triage === 'unassigned' && detail.can_triage">
                <button class="btn btn-sm btn-primary" type="button" data-link @click="linking.open = !linking.open">Link to a record…</button>
                <button class="btn btn-sm" type="button" @click="dismissing.open = !dismissing.open">Set aside</button>
              </template>
              <button v-if="summary?.mailbox.demo_tools && detail.direction === 'outgoing' && detail.status === 'sent'" class="btn btn-sm border-dashed" type="button" data-simulate-reply @click="Object.assign(demoReply, { open: !demoReply.open, from: detail.to_addresses?.[0] ?? '' })">Simulate client reply (demo)</button>
            </div>
            <p v-if="error" class="text-[13px] text-bad" role="alert">{{ error }}</p>

            <form v-if="linking.open" class="space-y-3 rounded-lg border border-line p-3" @submit.prevent="link">
              <RecordPicker v-if="!linking.record" label="Link to service request" hint="Choose the request this e-mail is about. The sender's client is checked." @pick="(r) => (linking.record = r)" />
              <template v-else>
                <p class="text-[13.5px]">Link to <strong class="font-mono">{{ linking.record.number }}</strong> · {{ linking.record.client_name }} <button type="button" class="link ml-2 text-[12.5px]" @click="linking.record = null">Change</button></p>
                <div v-if="linking.needsReason"><label class="label" for="lk-reason">Reason (the sender is a contact of another client)</label><input id="lk-reason" v-model="linking.reason" class="input" /></div>
                <div class="flex justify-end gap-2"><button class="btn btn-sm" type="button" @click="linking.open = false">Cancel</button><button class="btn btn-sm btn-primary" :disabled="busy || (linking.needsReason && !linking.reason.trim())">Link message</button></div>
              </template>
            </form>
            <form v-if="dismissing.open" class="space-y-2 rounded-lg border border-line p-3" @submit.prevent="dismiss">
              <label class="label" for="ds-reason">Why is this not for the CMMS?</label>
              <input id="ds-reason" v-model="dismissing.reason" class="input" placeholder="e.g. newsletter, unrelated supplier" />
              <p class="hint">It is kept (not deleted) and leaves the Unassigned list.</p>
              <div class="flex justify-end gap-2"><button class="btn btn-sm" type="button" @click="dismissing.open = false">Cancel</button><button class="btn btn-sm btn-primary" :disabled="busy || !dismissing.reason.trim()">Set aside</button></div>
            </form>
            <form v-if="demoReply.open" class="space-y-2 rounded-lg border border-dashed border-violet/40 p-3" @submit.prevent="simulateReply">
              <p class="text-[12.5px] text-ink-3">Demo only: creates the client's reply as Gmail would deliver it, with In-Reply-To pointing at this message. Nothing is sent or received for real.</p>
              <input v-model="demoReply.from" class="input" aria-label="Reply from" />
              <textarea v-model="demoReply.body" class="input" rows="3" aria-label="Reply text" />
              <label class="flex items-center gap-2 text-[13px]"><input v-model="demoReply.attach" type="checkbox" /> Include a PDF attachment</label>
              <div class="flex justify-end gap-2"><button class="btn btn-sm" type="button" @click="demoReply.open = false">Cancel</button><button class="btn btn-sm btn-primary" :disabled="busy || !demoReply.from || !demoReply.body">Receive reply</button></div>
            </form>

            <div class="whitespace-pre-line text-[14px] leading-relaxed text-ink" data-message-body>{{ body.fresh || '(no text)' }}</div>
            <div v-if="body.quoted">
              <button type="button" class="link text-[12.5px]" @click="showQuoted = !showQuoted">{{ showQuoted ? 'Hide' : 'Show' }} earlier quoted text</button>
              <pre v-if="showQuoted" class="mt-2 whitespace-pre-wrap border-l-2 border-line pl-3 font-sans text-[13px] text-ink-3">{{ body.quoted }}</pre>
            </div>

            <section v-if="detail.received_files?.length" aria-labelledby="rf">
              <h3 id="rf" class="mb-1 text-[13px] font-semibold text-ink">Files the client sent</h3>
              <ul class="space-y-1 text-[13.5px]">
                <li v-for="a in detail.received_files" :key="a.id"><a class="link" :href="apiUrl(`/communications/attachments/${a.id}`)" download>{{ a.name }}</a> <span class="text-ink-3">· {{ Math.ceil(a.size_bytes / 1024) }} KB · download only, not yet a record file</span></li>
              </ul>
            </section>

            <section v-if="detail.documents?.length" aria-labelledby="dd">
              <h3 id="dd" class="mb-1 text-[13px] font-semibold text-ink">Documents in this e-mail</h3>
              <ul class="divide-y divide-line rounded-lg border border-line text-[13.5px]">
                <li v-for="d in detail.documents" :key="d.id" class="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span class="font-mono">{{ d.number }} Rev {{ d.revision }}</span>
                  <span class="min-w-0 flex-1 text-[12.5px] text-ink-3">{{ d.this_message }}</span>
                  <StatusBadge :label="d.status === 'issued' ? (['sent', 'recorded', 'received'].includes(d.delivery.state) ? 'Delivered' : 'Not delivered') : `${d.status} revision`" :tone="d.status !== 'issued' ? 'neutral' : ['sent', 'recorded', 'received'].includes(d.delivery.state) ? 'ok' : 'warn'" />
                </li>
              </ul>
            </section>
            <p v-if="detail.files?.length" class="text-[12.5px] text-ink-3">Supporting files: {{ detail.files.map((f: any) => f.original_name).join(', ') }}</p>

            <section v-if="detail.attempts?.length" aria-labelledby="at">
              <h3 id="at" class="mb-1 text-[13px] font-semibold text-ink">Sending history</h3>
              <ol class="space-y-1 text-[12.5px]">
                <li v-for="a in detail.attempts" :key="a.attempt" class="flex gap-2"><span class="tabular-nums text-ink-3">#{{ a.attempt }} · {{ dateTime(a.at) }}</span><span :class="a.ok ? 'text-ok' : 'text-bad'">{{ a.ok ? 'Accepted by the mail service' : a.error }}</span></li>
              </ol>
              <p v-if="detail.status === 'queued' && detail.next_attempt_at" class="hint mt-1">Next try {{ dateTime(detail.next_attempt_at) }}.</p>
            </section>

            <section v-if="thread.length > 1" aria-labelledby="cv">
              <h3 id="cv" class="mb-1 text-[13px] font-semibold text-ink">Whole conversation <span class="font-normal text-ink-3">({{ thread.length }})</span></h3>
              <ol class="relative space-y-1 border-l border-line pl-3">
                <li v-for="t in [...thread].reverse()" :key="t.id">
                  <button type="button" class="w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-sunken/60" :class="t.id === detail.id ? 'bg-accent-soft/50' : ''" @click="go({ id: t.id, folder: 'all' })">
                    <span class="flex items-baseline gap-2"><span class="min-w-0 flex-1 truncate" :class="t.direction === 'incoming' ? 'font-medium text-ink' : 'text-ink-2'">{{ t.direction === 'incoming' ? `↙ ${t.from_address}` : `↗ ${(t.to_addresses ?? []).join(', ')}` }}</span><span class="shrink-0 text-[11.5px] text-ink-3">{{ dateTime(t.received_at ?? t.sent_at ?? t.updated_at) }}</span></span>
                    <span class="block truncate text-ink-3">{{ t.subject }}</span>
                  </button>
                </li>
              </ol>
            </section>
            <p class="border-t border-line pt-3 text-[12px] text-ink-3">“Sent” means the mail service accepted the message — not that it was received or read. A reply never approves a quotation, accepts results or closes a job by itself: record those decisions on the record.</p>
          </div>
        </article>
      </section>
    </div>

    <!-- Choose the record for a new message -->
    <SideSheet :open="picking" title="New message" eyebrow="Step 1 of 2 · choose the record" @close="picking = false">
      <RecordPicker hint="Messages are kept with their service request. For an inquiry or a training registration, use Message on that page." @pick="(r) => { picking = false; openComposer({ parent: { request_id: r.id } }); }" />
    </SideSheet>

    <ComposerSheet :open="composer.open" :parent="composer.parent" :draft-id="composer.draftId" @close="composer.open = false" @done="onComposerDone" />

    <SideSheet :open="tpl.open" :title="tpl.id ? 'Edit template' : 'New template'" eyebrow="E-mail templates" wide @close="tpl.open = false">
      <form id="tpl-form" class="space-y-4" @submit.prevent="saveTemplate">
        <div class="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <div><label class="label" for="t-name">Name</label><input id="t-name" v-model="tpl.name" class="input" required /></div>
          <div><label class="label" for="t-topic">Topic</label><select id="t-topic" v-model="tpl.topic" class="input"><option v-for="t in MESSAGE_TOPICS" :key="t" :value="t">{{ MESSAGE_TOPIC_LABEL[t] }}</option></select></div>
        </div>
        <div><label class="label" for="t-subject">Subject</label><input id="t-subject" v-model="tpl.subject" class="input" required /></div>
        <div><label class="label" for="t-body">Message</label><textarea id="t-body" v-model="tpl.body" class="input min-h-[16rem] font-mono text-[13px]" required /></div>
        <p class="hint">Fields filled in from the record: <code v-for="v in vars" :key="v" class="mr-1.5 rounded bg-sunken px-1" v-text="'{' + '{' + v + '}' + '}'" />. Text in [brackets] is a reminder for the sender to replace.</p>
        <label class="flex items-center gap-2 text-[13.5px]"><input v-model="tpl.is_active" type="checkbox" /> Offer this template in the composer</label>
      </form>
      <template #footer>
        <p v-if="error" class="mr-auto text-[13px] text-bad">{{ error }}</p>
        <button class="btn" type="button" @click="tpl.open = false">Cancel</button>
        <button class="btn btn-primary" type="submit" form="tpl-form" :disabled="busy">Save template</button>
      </template>
    </SideSheet>
  </div>
</template>
