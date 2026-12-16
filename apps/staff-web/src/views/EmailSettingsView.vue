<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@bsp/ui/api';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime, label } from '@bsp/ui/format';

/*
 * Company e-mail and outbox (docs/09 §4). Administrators only (settings.manage, enforced server-side).
 *  - Transport: off, test sink (development: messages are stored locally and never leave the machine)
 *    or Gmail API with OAuth 2.0: gmail.send, plus gmail.readonly when client replies are read (docs/34). Real sending needs explicit server
 *    authorization; this page cannot turn it on.
 *  - Secrets are write-only: the page shows "set · ends …xy" and never the value.
 *  - Every credential or transport change asks for the administrator's current password again.
 *  - The outbox shows queued, failed and sent messages, with retry and cancel. "Sent" means the mail
 *    service accepted it.
 *  - docs/34: one honest connection state — demo, configured, sending only, synchronized, disconnected.
 */
const route = useRoute();
const d = ref<any | null>(null);
const { busy, error, ok, run } = useAction();
const f = reactive({ transport: 'test_sink', sender_address: '', sender_name: '', reply_to: '', company_recipients: '', send_acknowledgments: true, send_internal_alerts: true, send_training: true, send_correspondence: true, gmail_client_id: '', gmail_sync: true, gmail_client_secret: '', test_fail_next: 0, current_password: '' });
const pw = ref('');
const testTo = ref('');
const outStatus = ref('');
const outbox = ref<any[]>([]);
const sink = ref<any | null>(null);

const load = async () => {
  d.value = await api.get('/email/config');
  const c = d.value.config;
  Object.assign(f, { ...c, company_recipients: c.company_recipients.join(', '), gmail_client_secret: '', current_password: '' });
  await loadOutbox();
};
const loadOutbox = async () => (outbox.value = (await api.get(`/email/outbox?status=${outStatus.value}`)).items);
onMounted(load);
watch(outStatus, loadOutbox);

const googleResult = computed(() => {
  const g = String(route.query.google ?? '');
  return ({ connected: 'Google account connected. Send a test message to confirm.', failed: 'Google did not return a usable authorization. Nothing was stored.', invalid: 'The authorization link was invalid or expired. Start again.', disabled: 'Connecting a real mailbox is disabled on this server.' } as Record<string, string>)[g] ?? '';
});
const TRANSPORT: Record<string, string> = { off: 'Off · nothing is sent', test_sink: 'Test sink · stored locally, never leaves this computer', gmail_api: 'Gmail API (Google Workspace) · OAuth 2.0' };
const CONN: Record<string, { label: string; tone: Tone; text: string }> = {
  off: { label: 'Off', tone: 'neutral', text: 'Company e-mail is switched off: nothing is sent and no replies are read.' },
  demo: { label: 'Demo (test sink)', tone: 'violet', text: 'Messages are captured on this computer and never sent. Client replies can only be simulated from Messages. This is not a live connection.' },
  not_configured: { label: 'Not configured', tone: 'warn', text: 'Enter the Google OAuth client ID and secret, then connect the company account.' },
  configured: { label: 'Configured · not authorized', tone: 'warn', text: 'The OAuth client is saved but the company Google account has not been authorized yet. Messages wait in the outbox.' },
  disconnected: { label: 'Disconnected · reconnect needed', tone: 'bad', text: 'Google refused the stored authorization (revoked, expired or password changed). Queued messages wait; reconnect to resume. Nothing is lost and replies already imported stay.' },
  sending_only: { label: 'Sending only', tone: 'info', text: 'Messages are sent from the company Gmail account. Client replies are not read: staff record them by hand. Reconnect with \'Read client replies\' on to synchronise.' },
  sync_error: { label: 'Sending · reading failed', tone: 'warn', text: 'Sending works, but the last check for client replies failed. It is retried every minute.' },
  synchronized: { label: 'Fully synchronized', tone: 'ok', text: 'Messages are sent from the company Gmail account and client replies are imported every minute, matched to their conversation by e-mail identifiers.' },
};
const conn = computed(() => d.value?.connection ?? { state: 'off' });
const READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const mismatch = computed(() => conn.value.account_email && f.sender_address && conn.value.account_email !== f.sender_address.toLowerCase());
const O_TONE: Record<string, Tone> = { queued: 'info', sending: 'info', sent: 'ok', failed: 'bad', cancelled: 'neutral' };

const save = () => run(async () => {
  const { gmail_client_secret, company_recipients, ...rest } = f;
  const r = await api.put('/email/config', { ...rest, test_fail_next: Number(f.test_fail_next), company_recipients: company_recipients.split(/[,;\s]+/).filter(Boolean), ...(gmail_client_secret ? { gmail_client_secret } : {}) });
  await load();
  ok.value = r.changed.length || gmail_client_secret ? `Saved (${[...r.changed, ...(gmail_client_secret ? ['client secret replaced'] : [])].map(label).join(', ')}).` : 'No changes.';
});
const connect = () => run(async () => {
  const r = await api.post('/email/oauth/start', { current_password: pw.value });
  pw.value = '';
  window.location.assign(r.url);
});
const disconnect = () => run(async () => {
  await api.post('/email/disconnect', { current_password: pw.value });
  pw.value = '';
  await load();
}, 'Google account disconnected; the stored authorization was deleted.');
const test = () => run(async () => {
  await api.post('/email/test', { to: testTo.value });
  await loadOutbox();
}, 'Test message queued. Check the outbox below.');
const retry = (id: string) => run(async () => {
  await api.post(`/email/outbox/${id}/retry`);
  await loadOutbox();
}, 'Queued for another attempt');
const cancel = (id: string) => run(async () => {
  await api.post(`/email/outbox/${id}/cancel`);
  await loadOutbox();
}, 'Message cancelled; it will not be sent');
const view = (id: string) => run(async () => {
  sink.value = { id, ...(await api.get(`/email/outbox/${id}/sink`)) };
});
</script>

<template>
  <div v-if="d" class="space-y-4">
    <div>
      <div class="page-title"><p class="record-eyebrow">Settings</p><h1 class="h1">Company e-mail &amp; outbox</h1></div>
      <p class="muted">How the workspace sends acknowledgments, alerts, training notices and client messages. Every message goes through the outbox; nothing is sent from a personal mailbox.</p>
    </div>
    <p v-if="googleResult" class="rounded-lg border border-line bg-surface p-3 text-sm" role="status">{{ googleResult }}</p>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div class="grid gap-3 sm:grid-cols-4">
      <div class="card"><p class="text-xs text-ink-3">Queued</p><p class="text-2xl font-semibold">{{ d.counts.queued }}</p></div>
      <div class="card" :class="Number(d.counts.failed) ? 'border-bad/40' : ''"><p class="text-xs text-ink-3">Failed</p><p class="text-2xl font-semibold" :class="Number(d.counts.failed) ? 'text-bad' : ''">{{ d.counts.failed }}</p></div>
      <div class="card"><p class="text-xs text-ink-3">Accepted by mail service</p><p class="text-2xl font-semibold">{{ d.counts.sent }}</p></div>
      <div class="card"><p class="text-xs text-ink-3">Real sending on this server</p><p class="mt-1"><StatusBadge :label="d.real_sending_allowed ? 'Authorized' : 'Not authorized'" :tone="d.real_sending_allowed ? 'warn' : 'neutral'" /></p></div>
    </div>

    <section class="card space-y-2" aria-labelledby="conn-h" data-connection-state :data-state="conn.state">
      <div class="flex flex-wrap items-center gap-2"><h2 id="conn-h" class="h2 mr-1">Connection</h2><StatusBadge :label="CONN[conn.state]?.label ?? conn.state" :tone="CONN[conn.state]?.tone" /></div>
      <p class="text-[13.5px] text-ink-2">{{ CONN[conn.state]?.text }}</p>
      <dl v-if="f.transport === 'gmail_api'" class="grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
        <div><dt class="inline text-ink-3">Permissions granted: </dt><dd class="inline">{{ conn.scopes?.length ? conn.scopes.map((x: string) => x.split('/').pop()).join(', ') : '—' }}</dd></div>
        <div><dt class="inline text-ink-3">Mailbox: </dt><dd class="inline">{{ conn.account_email ?? 'known after the first synchronisation' }}</dd></div>
        <div><dt class="inline text-ink-3">Connected: </dt><dd class="inline">{{ conn.connected_at ? dateTime(conn.connected_at) : '—' }}</dd></div>
        <div><dt class="inline text-ink-3">Last check for replies: </dt><dd class="inline">{{ conn.last_sync_at ? dateTime(conn.last_sync_at) : '—' }}<template v-if="conn.last_sync_imported"> · {{ conn.last_sync_imported }} imported</template></dd></div>
      </dl>
      <p v-if="mismatch" class="rounded-md bg-warn-soft px-2.5 py-1.5 text-[13px]">The connected mailbox ({{ conn.account_email }}) is not the sender address ({{ f.sender_address }}). Replies are read from the connected mailbox.</p>
      <p v-if="conn.auth_error" class="text-[13px] text-bad">{{ conn.auth_error }}</p>
      <p v-if="conn.last_sync_error" class="text-[13px] text-bad">Last reading error: {{ conn.last_sync_error }}</p>
    </section>

    <form class="card space-y-3" @submit.prevent="save">
      <h2 class="h2">Sending</h2>
      <fieldset class="space-y-1.5 text-sm">
        <legend class="font-medium">Transport</legend>
        <label v-for="(l, k) in TRANSPORT" :key="k" class="flex items-center gap-2"><input v-model="f.transport" type="radio" :value="k" :disabled="k === 'gmail_api' && !d.real_sending_allowed && f.transport !== 'gmail_api'" /> {{ l }}</label>
        <p v-if="!d.real_sending_allowed" class="text-[12.5px] text-ink-3">Gmail sending is blocked on this server ({{ d.profile }} profile). Messages queued for Gmail fail visibly instead of leaving the machine.</p>
      </fieldset>
      <div class="grid gap-2 md:grid-cols-3">
        <label class="text-sm">Company sender address <input v-model="f.sender_address" class="input" type="email" maxlength="200" placeholder="service@company.example" /></label>
        <label class="text-sm">Sender name <input v-model="f.sender_name" class="input" maxlength="120" /></label>
        <label class="text-sm">Reply-to <span class="text-ink-3">(optional)</span><input v-model="f.reply_to" class="input" type="email" maxlength="200" /></label>
        <label class="text-sm md:col-span-3">Internal alert recipients <span class="text-ink-3">(comma-separated, company addresses)</span><input v-model="f.company_recipients" class="input" /></label>
      </div>
      <fieldset class="grid gap-1.5 text-sm sm:grid-cols-2">
        <legend class="font-medium">Categories</legend>
        <label class="inline-flex items-center gap-2"><input v-model="f.send_acknowledgments" type="checkbox" /> Acknowledgments to people who submit public forms</label>
        <label class="inline-flex items-center gap-2"><input v-model="f.send_internal_alerts" type="checkbox" /> Internal alerts to the team</label>
        <label class="inline-flex items-center gap-2"><input v-model="f.send_training" type="checkbox" /> Training confirmations and reminders</label>
        <label class="inline-flex items-center gap-2"><input v-model="f.send_correspondence" type="checkbox" /> Client messages sent from a record</label>
      </fieldset>
      <div v-if="f.transport === 'gmail_api'" class="grid gap-2 rounded-lg border border-line bg-canvas p-3 md:grid-cols-2">
        <p class="text-[13px] text-ink-2 md:col-span-2">Create an OAuth client in the company's Google Cloud project, add the redirect URI below, and enable the Gmail API. The connection asks for <span class="font-mono text-[12px]">{{ d.oauth_scope }}</span>. A company administrator signs in to Google; no personal password is stored here.</p>
        <label class="text-sm">OAuth client ID <input v-model="f.gmail_client_id" class="input font-mono text-[13px]" maxlength="300" autocomplete="off" /></label>
        <label class="text-sm">OAuth client secret <span class="text-ink-3">({{ d.secrets.gmail_client_secret?.set ? d.secrets.gmail_client_secret.hint : 'not set' }})</span><input v-model="f.gmail_client_secret" class="input" type="password" maxlength="500" autocomplete="new-password" placeholder="Leave blank to keep the stored secret" /></label>
        <label class="flex items-start gap-2 text-sm md:col-span-2"><input v-model="f.gmail_sync" type="checkbox" class="mt-1" /> <span>Read client replies into Messages <span class="text-ink-3">(adds the gmail.readonly permission; only mail related to clients is imported). Off = sending only. Changing it needs a reconnect.</span></span></label>
        <p class="text-[12.5px] text-ink-3 md:col-span-2">Redirect URI: <span class="font-mono">{{ d.oauth_redirect_uri }}</span></p>
      </div>
      <label v-if="f.transport === 'test_sink'" class="block text-sm">Simulate failures (test sink only) <input v-model.number="f.test_fail_next" class="input w-24" type="number" min="0" max="10" /> <span class="text-[12.5px] text-ink-3">The next N attempts fail, to check retry and failure display.</span></label>
      <div class="flex flex-wrap items-end gap-2 border-t border-line pt-3">
        <label class="text-sm">Your current password (to confirm) <input v-model="f.current_password" class="input w-64" type="password" required autocomplete="current-password" /></label>
        <button class="btn btn-primary" :disabled="busy || !f.current_password">Save e-mail settings</button>
      </div>
    </form>

    <section v-if="f.transport === 'gmail_api'" class="card space-y-2">
      <h2 class="h2">Google authorization</h2>
      <p class="text-sm">Status: <StatusBadge :label="CONN[conn.state]?.label ?? conn.state" :tone="CONN[conn.state]?.tone" /> <span v-if="d.secrets.gmail_refresh_token?.set" class="text-ink-3">authorized {{ dateTime(d.secrets.gmail_refresh_token.updated_at) }}</span></p>
      <p v-if="f.gmail_sync && conn.scopes?.length && !conn.scopes.includes(READ_SCOPE)" class="text-[13px] text-ink-2">Reading replies is on, but the current authorization only allows sending. Reconnect to grant it.</p>
      <div class="flex flex-wrap items-end gap-2">
        <label class="text-sm">Your current password <input v-model="pw" class="input w-64" type="password" autocomplete="current-password" /></label>
        <button class="btn btn-primary" :disabled="busy || !pw || !d.real_sending_allowed" @click="connect">{{ d.secrets.gmail_refresh_token?.set ? 'Reconnect Google account…' : 'Connect Google account…' }}</button>
        <button v-if="d.secrets.gmail_refresh_token?.set" class="btn" :disabled="busy || !pw" @click="disconnect">Disconnect</button>
      </div>
      <p v-if="!d.real_sending_allowed" class="text-[12.5px] text-ink-3">Connecting is disabled until real sending is authorized for this server.</p>
    </section>

    <form class="card flex flex-wrap items-end gap-2" @submit.prevent="test">
      <label class="text-sm">Send a test message to <input v-model="testTo" class="input w-72" type="email" required maxlength="200" /></label>
      <button class="btn" :disabled="busy">Queue test message</button>
      <p class="w-full text-[12.5px] text-ink-3">With the test sink, the message is stored here and can be viewed below; it does not leave this computer.</p>
    </form>

    <section class="card overflow-x-auto p-0" aria-labelledby="ob-h">
      <div class="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
        <h2 id="ob-h" class="h2">Outbox</h2>
        <select v-model="outStatus" class="lt-select" aria-label="Outbox status"><option value="">All messages</option><option v-for="x in ['queued', 'failed', 'sent', 'cancelled']" :key="x" :value="x">{{ label(x) }}</option></select>
      </div>
      <table v-stack class="tbl mt-2" data-testid="outbox">
        <thead><tr><th>Message</th><th>To</th><th>Status</th><th>Attempts</th><th>Created</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          <tr v-for="m in outbox" :key="m.id">
            <td class="col-text"><p class="clamp-2 font-medium" :title="m.subject">{{ m.subject }}</p><p class="text-xs text-ink-3">{{ label(m.category) }} · {{ m.transport }}<span v-if="m.attachment_count"> · {{ m.attachment_count }} attachment(s)</span></p></td>
            <td class="col-name">{{ (m.to_addresses ?? []).join(', ') }}</td>
            <td><StatusBadge :label="m.status === 'sent' ? 'Accepted' : label(m.status)" :tone="O_TONE[m.status]" /><p v-if="m.last_error && m.status !== 'sent'" class="max-w-56 truncate text-xs text-bad" :title="m.last_error">{{ m.last_error }}</p></td>
            <td>{{ m.attempts }} / {{ m.max_attempts }}<p v-if="m.status === 'queued' && m.attempts" class="text-xs text-ink-3">next {{ dateTime(m.next_attempt_at) }}</p></td>
            <td class="col-date">{{ dateTime(m.created_at) }}<p v-if="m.sent_at" class="text-xs text-ink-3">accepted {{ dateTime(m.sent_at) }}</p></td>
            <td class="col-actions" data-label="">
              <button v-if="m.status === 'failed'" class="btn" :disabled="busy" @click="retry(m.id)">Retry</button>
              <button v-if="m.status === 'queued' || m.status === 'failed'" class="btn" :disabled="busy" @click="cancel(m.id)">Cancel</button>
              <button v-if="m.transport === 'test_sink' && m.status === 'sent'" class="btn" :disabled="busy" @click="view(m.id)">View</button>
            </td>
          </tr>
          <tr v-if="!outbox.length"><td colspan="6" class="muted">No messages.</td></tr>
        </tbody>
      </table>
    </section>

    <section v-if="sink" class="card space-y-2" aria-label="Captured test message">
      <div class="flex items-center justify-between"><h2 class="h2">Captured by the test sink</h2><button class="btn" @click="sink = null">Close</button></div>
      <p class="text-xs text-ink-3">Captured {{ dateTime(sink.captured_at) }}. This is exactly what would have been sent; it did not leave this computer.</p>
      <pre class="max-h-96 overflow-auto rounded-lg bg-sunken p-3 text-[12px] whitespace-pre-wrap">{{ sink.raw }}</pre>
    </section>
  </div>
  <p v-else class="muted">Loading…</p>
</template>
