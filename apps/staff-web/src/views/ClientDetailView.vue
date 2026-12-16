<script setup lang="ts">
/*
 * Client workspace (docs/16 §3). A hospital record is an ORGANIZATION: it has sites, departments,
 * contacts and their designations, registered units and the work done for it. Creating or editing it
 * never creates a login, password, invitation or account approval. Contacts are people we deal with;
 * their designations (requester, approver, receiver) decide whose decision or signature staff may record.
 */
import RecordHistory from '../components/record/RecordHistory.vue';
import { CLIENT_AUTHORITY_KINDS, CLIENT_AUTHORITY_LABEL, DOC_KIND_LABEL, SERVICE_TYPE_LABEL } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import RecordHeader from '../components/record/RecordHeader.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, label, peso, today } from '@bsp/ui/format';
import EquipmentBrowser from '../components/EquipmentBrowser.vue';
import EquipmentRegisterForm from '../components/EquipmentRegisterForm.vue';
import { useSession } from '../stores/session';

const s = useSession();
const route = useRoute();
const router = useRouter();
const id = route.params.id as string;
const d = ref<any>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const { busy, error, ok, run } = useAction();
const site = reactive({ name: '', address: '' });
const dept = reactive({ site_id: '', name: '' });
const nu = reactive({ email: '', full_name: '', position_title: '', phone: '', contact_notes: '', kinds: [] as string[], site_id: '', basis: '', effective_from: today() });
const editing = ref<string | null>(null);
const ce = reactive({ position_title: '', email: '', phone: '', contact_notes: '' });
const auth = reactive({ user_id: '', kind: 'requester', site_id: '', basis: '', effective_from: today(), effective_to: '' });
const ct = reactive({ ref_no: '', title: '', service_types: ['pm'] as string[], site_id: '', start_date: today(), end_date: '', notes: '' });
const revoke = reactive<Record<string, string>>({});
const refreshUnits = ref(0);

async function load() {
  loadError.value = null;
  try {
    d.value = await api.get(`/clients/${id}`);
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const siteName = (sid: string | null) => (sid ? (d.value.sites.find((x: any) => x.id === sid)?.name ?? '?') : 'All sites');
const act = (fn: () => Promise<any>, msg: string) =>
  run(async () => {
    await fn();
    await load();
  }, msg);

/* ---- Tabs (state in the URL, so a tab can be linked and restored) ---- */
const TABS = computed(() =>
  [
    { k: 'overview', t: 'Overview' },
    { k: 'sites', t: 'Sites & departments', n: d.value?.sites.length },
    { k: 'contacts', t: 'Contacts & authorizations', n: d.value?.contacts.filter((c: any) => c.is_active).length },
    { k: 'equipment', t: 'Equipment', n: d.value?.equipment_count },
    { k: 'work', t: 'Requests & jobs', n: d.value?.counts?.open_jobs },
    { k: 'history', t: 'Service history', n: d.value?.counts?.closed_jobs },
    { k: 'agreements', t: 'Agreements & quotations' },
    { k: 'documents', t: 'Documents', n: d.value?.counts?.documents },
    { k: 'record', t: 'Record history' },
  ].filter((t) => t.k !== 'agreements' || d.value?.may.quotations || d.value?.may.contracts),
);
const tab = computed(() => (TABS.value.some((t) => t.k === route.query.tab) ? (route.query.tab as string) : 'overview'));
const setTab = (k: string) => router.replace({ query: { tab: k === 'overview' ? undefined : k } });
function tabKey(e: KeyboardEvent, i: number) {
  const n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!n) return;
  const next = TABS.value[(i + n + TABS.value.length) % TABS.value.length]!;
  setTab(next.k);
  requestAnimationFrame(() => document.getElementById(`cltab-${next.k}`)?.focus());
}

/* ---- Lazy tab data ---- */
const jobs = ref<any[] | null>(null);
const requests = ref<any[] | null>(null);
const quotations = ref<any[] | null>(null);
const documents = ref<any[] | null>(null);
const tabError = ref<string | null>(null);
async function loadTab(k: string) {
  tabError.value = null;
  try {
    if ((k === 'work' || k === 'history') && !jobs.value) jobs.value = (await api.get(`/jobs?client_org_id=${id}`)).items;
    if (k === 'work' && d.value?.may.requests && !requests.value) requests.value = (await api.get(`/requests?client_org_id=${id}`)).items;
    if (k === 'agreements' && d.value?.may.quotations && !quotations.value) quotations.value = (await api.get(`/quotations?client_org_id=${id}`)).items;
    if (k === 'documents' && !documents.value) documents.value = (await api.get(`/documents?client_org_id=${id}`)).items;
  } catch (e) {
    tabError.value = (e as Error).message;
  }
}
watch([tab, () => d.value], () => d.value && loadTab(tab.value), { immediate: true });
const CLOSED = ['closed', 'closed_with_exception', 'cancelled'];
const openJobs = computed(() => (jobs.value ?? []).filter((j) => !CLOSED.includes(j.status)));
const pastJobs = computed(() => (jobs.value ?? []).filter((j) => CLOSED.includes(j.status)));

/* ---- Contacts ---- */
const authState = (a: any) => (a.revoked_at ? 'revoked' : a.effective_to && a.effective_to < today() ? 'expired' : a.effective_from > today() ? 'not yet in force' : 'in force');
const activeContacts = computed(() => (d.value?.contacts ?? []).filter((c: any) => c.is_active));
const inactiveContacts = computed(() => (d.value?.contacts ?? []).filter((c: any) => !c.is_active));
async function addContact() {
  const designations = nu.kinds.map((k) => ({ kind: k, site_id: nu.site_id || null, basis: nu.basis, effective_from: nu.effective_from, effective_to: null }));
  const done = await act(() => api.post(`/clients/${id}/contacts`, { full_name: nu.full_name, position_title: nu.position_title, email: nu.email, phone: nu.phone, contact_notes: nu.contact_notes, designations }), 'Contact recorded (a contact has no login).');
  if (done) Object.assign(nu, { email: '', full_name: '', position_title: '', phone: '', contact_notes: '', kinds: [], basis: '' });
}
function startEdit(u: any) {
  editing.value = u.id;
  Object.assign(ce, { position_title: u.position_title ?? '', email: u.email ?? '', phone: u.phone ?? '', contact_notes: u.contact_notes ?? '' });
}
const saveEdit = (cid: string) => act(() => api.patch(`/clients/${id}/contacts/${cid}`, { ...ce }).then(() => (editing.value = null)), 'Contact updated');
const newRequest = computed(() => `/requests/new?client_org_id=${id}`);
const registering = ref(false);
</script>

<template>
  <StateBlock :loading="loading" :error="loadError" @retry="load">
    <div v-if="d" class="space-y-4">
      <RecordHeader type="Client organization" :title="d.org.name" sans>
        <template v-if="!d.org.is_active" #badges><Badge value="inactive" /></template>
        <template #subtitle>
          <dl class="hfacts mt-3!">
            <div><dt>Code</dt><dd class="font-mono">{{ d.org.code }}</dd></div>
            <div><dt>Kind</dt><dd>{{ label(d.org.kind) }}</dd></div>
            <div v-if="d.org.address" class="hfacts-wide"><dt>Address</dt><dd>{{ d.org.address }}</dd></div>
            <div><dt>Phone</dt><dd>{{ d.org.contact_phone || '—' }}</dd></div>
          </dl>
        </template>
        <template v-if="s.can('requests.manage')" #actions><RouterLink class="btn btn-primary" :to="newRequest">New service request</RouterLink></template>
      </RecordHeader>
      <ErrorBox :error="error" />
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

      <div class="tabs-sticky flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Client workspace">
        <button
          v-for="(t, i) in TABS"
          :id="`cltab-${t.k}`"
          :key="t.k"
          role="tab"
          class="-mb-px shrink-0 border-b-2 px-3 py-2 text-[13.5px] font-medium whitespace-nowrap"
          :class="tab === t.k ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink'"
          :aria-selected="tab === t.k"
          :tabindex="tab === t.k ? 0 : -1"
          :aria-controls="`clpanel-${t.k}`"
          @click="setTab(t.k)"
          @keydown="tabKey($event, i)"
        >
          {{ t.t }}<span v-if="t.n != null" class="tnum text-ink-3"> ({{ t.n }})</span>
        </button>
      </div>
      <ErrorBox :error="tabError" />

      <!-- Overview -->
      <section v-if="tab === 'overview'" id="clpanel-overview" role="tabpanel" aria-labelledby="cltab-overview" class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button class="card text-left hover:border-line-strong" @click="setTab('equipment')"><p class="text-[12.5px] text-ink-3">Registered units</p><p class="text-2xl font-semibold tnum">{{ d.equipment_count }}</p><p class="text-[12.5px] text-ink-3">{{ d.counts.active_equipment }} active</p></button>
          <button class="card text-left hover:border-line-strong" @click="setTab('work')"><p class="text-[12.5px] text-ink-3">Open jobs</p><p class="text-2xl font-semibold tnum">{{ d.counts.open_jobs }}</p><p class="text-[12.5px] text-ink-3">{{ d.counts.jobs }} jobs in total</p></button>
          <button v-if="d.counts.open_requests != null" class="card text-left hover:border-line-strong" @click="setTab('work')"><p class="text-[12.5px] text-ink-3">Open requests</p><p class="text-2xl font-semibold tnum">{{ d.counts.open_requests }}</p><p class="text-[12.5px] text-ink-3">{{ d.counts.requests }} in total</p></button>
          <button class="card text-left hover:border-line-strong" @click="setTab('documents')"><p class="text-[12.5px] text-ink-3">Issued reports / certificates</p><p class="text-2xl font-semibold tnum">{{ d.counts.documents }}</p><p class="text-[12.5px] text-ink-3">incl. revisions</p></button>
        </div>
        <p v-if="!d.counts.jobs && !d.equipment_count" class="card muted">A new client: no units or work recorded yet. Record its contacts and their designations, then a service request; units are registered as they are serviced.</p>
        <div class="grid gap-3 md:grid-cols-2">
          <dl class="card kv">
            <dt>Code</dt><dd class="font-mono">{{ d.org.code }}</dd>
            <dt>Kind</dt><dd>{{ label(d.org.kind) }}</dd>
            <dt>Address</dt><dd class="break-words">{{ d.org.address || '—' }}</dd>
            <dt>Phone</dt><dd>{{ d.org.contact_phone || '—' }}</dd>
            <dt>Sites</dt><dd>{{ d.sites.map((x: any) => x.name).join(', ') }}</dd>
            <dt>Online access</dt><dd>None. Hospital people are contacts without a login. A hospital system connects only through Hospital connections (integration).</dd>
          </dl>
          <div class="card space-y-2">
            <h2 class="h2">Who may decide and sign</h2>
            <template v-for="k in ['requester', 'approver', 'receiver'] as const" :key="k">
              <p class="text-[13.5px]"><span class="text-ink-3">{{ CLIENT_AUTHORITY_LABEL[k] }}:</span>
                {{ activeContacts.filter((c: any) => c.authorities.some((a: any) => a.kind === k && authState(a) === 'in force')).map((c: any) => c.full_name).join(', ') || 'none in force' }}</p>
            </template>
            <button class="link text-[13px]" @click="setTab('contacts')">Open contacts and authorizations</button>
          </div>
        </div>
      </section>

      <!-- Sites & departments -->
      <section v-if="tab === 'sites'" id="clpanel-sites" role="tabpanel" aria-labelledby="cltab-sites" class="space-y-3">
        <div class="grid gap-3 md:grid-cols-2">
          <div v-for="x in d.sites" :key="x.id" class="card space-y-1">
            <p class="font-semibold">{{ x.name }} <Badge v-if="x.is_active === false" value="inactive" /></p>
            <p class="text-[13px] text-ink-3 break-words">{{ x.address || 'No address recorded' }}</p>
            <p class="text-[13px]"><span class="text-ink-3">Departments:</span> {{ d.departments.filter((dp: any) => dp.site_id === x.id).map((dp: any) => dp.name).join(', ') || 'none recorded' }}</p>
          </div>
        </div>
        <div v-if="s.can('clients.manage')" class="card grid gap-3 md:grid-cols-2">
          <form class="space-y-2" @submit.prevent="act(() => api.post(`/clients/${id}/sites`, { ...site }), 'Site added').then((x) => x && Object.assign(site, { name: '', address: '' }))">
            <h2 class="h2">Add a site</h2>
            <input v-model="site.name" class="input" placeholder="Site name" aria-label="Site name" maxlength="200" />
            <input v-model="site.address" class="input" placeholder="Address" aria-label="Site address" maxlength="500" />
            <button class="btn" :disabled="!site.name || busy">Add site</button>
          </form>
          <form class="space-y-2" @submit.prevent="act(() => api.post(`/clients/${id}/departments`, { ...dept }), 'Department added').then((x) => x && (dept.name = ''))">
            <h2 class="h2">Add a department</h2>
            <select v-model="dept.site_id" class="input" aria-label="Site of the department"><option value="">Site…</option><option v-for="x in d.sites" :key="x.id" :value="x.id">{{ x.name }}</option></select>
            <input v-model="dept.name" class="input" placeholder="Department name" aria-label="Department name" maxlength="200" />
            <button class="btn" :disabled="!dept.site_id || !dept.name || busy">Add department</button>
          </form>
        </div>
      </section>

      <!-- Contacts & authorizations -->
      <section v-if="tab === 'contacts'" id="clpanel-contacts" role="tabpanel" aria-labelledby="cltab-contacts" class="space-y-3">
        <p class="muted max-w-3xl">People at this client we deal with. A contact is a record, <strong>not an account</strong>: no password, login or invitation. Designations come from the client’s own memo or letter, with dates and, if limited, a site. They decide whose decision staff may record on a quotation and who may sign a completion form.</p>
        <div class="grid gap-3 lg:grid-cols-2">
          <article v-for="u in activeContacts" :key="u.id" class="card space-y-2" :data-contact="u.full_name">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="font-semibold break-words">{{ u.full_name }}</p>
                <p class="text-[13px] text-ink-3 break-words">{{ u.position_title || 'No position recorded' }}</p>
              </div>
              <div v-if="s.can('clients.manage')" class="flex gap-1">
                <button v-if="editing !== u.id" class="btn" :disabled="busy" @click="startEdit(u)">Edit</button>
                <button class="btn" :disabled="busy" @click="act(() => api.patch(`/clients/${id}/contacts/${u.id}`, { is_active: false }), 'Contact marked inactive')">Mark inactive</button>
              </div>
            </div>
            <template v-if="editing !== u.id">
              <p class="text-[13.5px] break-words">{{ [u.email, u.phone].filter(Boolean).join(' · ') || 'No e-mail or phone recorded' }}</p>
              <p v-if="u.contact_notes" class="text-[13px] text-ink-3 break-words">{{ u.contact_notes }}</p>
            </template>
            <form v-else class="grid gap-1.5" @submit.prevent="saveEdit(u.id)">
              <input v-model="ce.position_title" class="input" placeholder="Position" maxlength="200" aria-label="Position" />
              <input v-model="ce.email" class="input" type="email" placeholder="E-mail" maxlength="200" aria-label="E-mail" />
              <input v-model="ce.phone" class="input" placeholder="Phone" maxlength="50" aria-label="Phone" />
              <input v-model="ce.contact_notes" class="input" placeholder="Notes" maxlength="1000" aria-label="Notes" />
              <div class="flex gap-1"><button class="btn btn-primary" :disabled="busy">Save</button><button class="btn" type="button" @click="editing = null">Cancel</button></div>
            </form>
            <ul class="space-y-1">
              <li v-for="a in u.authorities" :key="a.id" class="rounded border border-line p-2 text-[13px]" :class="authState(a) === 'in force' ? '' : 'opacity-70'">
                <p class="font-medium">{{ CLIENT_AUTHORITY_LABEL[a.kind as keyof typeof CLIENT_AUTHORITY_LABEL] }} <span class="chip">{{ authState(a) }}</span></p>
                <p class="text-ink-3 break-words">{{ siteName(a.site_id) }} · basis: {{ a.basis }} · from {{ date(a.effective_from) }}{{ a.effective_to ? ` to ${date(a.effective_to)}` : '' }}</p>
                <span v-if="!a.revoked_at && s.can('clients.manage')" class="mt-1 flex gap-1"><input v-model="revoke[a.id]" class="input" placeholder="Reason for revoking" aria-label="Reason for revoking" /><button class="btn btn-danger" :disabled="!revoke[a.id] || busy" @click="act(() => api.post(`/clients/${id}/authorities/${a.id}/revoke`, { reason: revoke[a.id] }), 'Designation revoked')">Revoke</button></span>
              </li>
              <li v-if="!u.authorities.length" class="text-[13px] text-ink-3">No designation: a contact only.</li>
            </ul>
          </article>
          <p v-if="!activeContacts.length" class="card muted">No contacts yet.</p>
        </div>
        <details v-if="inactiveContacts.length" class="card">
          <summary class="cursor-pointer text-sm font-semibold">Inactive contacts and history ({{ inactiveContacts.length }})</summary>
          <ul class="mt-2 space-y-1 text-[13px]">
            <li v-for="u in inactiveContacts" :key="u.id">
              {{ u.full_name }} · {{ u.position_title || '—' }}<template v-if="u.had_login"> · earlier sign-in disabled{{ u.login_disabled_at ? ` ${date(u.login_disabled_at)}` : '' }}, history kept</template>
              <button v-if="s.can('clients.manage')" class="link ml-2" :disabled="busy" @click="act(() => api.patch(`/clients/${id}/contacts/${u.id}`, { is_active: true }), 'Contact reactivated (no login)')">Reactivate</button>
            </li>
          </ul>
        </details>
        <form v-if="s.can('clients.manage') && activeContacts.length" class="card flex flex-wrap items-end gap-2" @submit.prevent="act(() => api.post(`/clients/${id}/authorities`, { ...auth, site_id: auth.site_id || null, effective_to: auth.effective_to || null }), 'Designation recorded')">
          <h2 class="h2 w-full">Add a designation</h2>
          <select v-model="auth.user_id" class="input w-48" aria-label="Contact"><option value="">Contact…</option><option v-for="u in activeContacts" :key="u.id" :value="u.id">{{ u.full_name }}</option></select>
          <select v-model="auth.kind" class="input w-52" aria-label="Designation"><option v-for="k in CLIENT_AUTHORITY_KINDS" :key="k" :value="k">{{ CLIENT_AUTHORITY_LABEL[k] }}</option></select>
          <select v-model="auth.site_id" class="input w-40" aria-label="Applies to site"><option value="">All sites</option><option v-for="x in d.sites" :key="x.id" :value="x.id">{{ x.name }}</option></select>
          <input v-model="auth.basis" class="input w-52" placeholder="Basis (memo / letter no.)" aria-label="Basis" />
          <label class="text-[12.5px]">From <input v-model="auth.effective_from" type="date" class="input w-40" /></label>
          <label class="text-[12.5px]">To <input v-model="auth.effective_to" type="date" class="input w-40" /></label>
          <button class="btn" :disabled="!auth.user_id || !auth.basis || busy">Add designation</button>
        </form>
        <details v-if="s.can('clients.manage')" class="card">
          <summary class="cursor-pointer text-sm font-semibold">Add a contact</summary>
          <form class="mt-2 grid gap-2 md:grid-cols-3" @submit.prevent="addContact">
            <input v-model="nu.full_name" class="input" placeholder="Full name *" required maxlength="200" aria-label="Full name" /><input v-model="nu.position_title" class="input" placeholder="Position" maxlength="200" aria-label="Position" /><input v-model="nu.email" class="input" type="email" placeholder="Work e-mail" maxlength="200" aria-label="Work e-mail" />
            <input v-model="nu.phone" class="input" placeholder="Phone" maxlength="50" aria-label="Phone" /><input v-model="nu.contact_notes" class="input md:col-span-2" placeholder="Notes" maxlength="1000" aria-label="Notes" />
            <fieldset class="flex flex-wrap gap-3 text-xs md:col-span-3"><legend class="sr-only">Designations</legend><span class="text-ink-3">Designations (optional):</span><label v-for="k in CLIENT_AUTHORITY_KINDS" :key="k" class="inline-flex items-center gap-1"><input v-model="nu.kinds" type="checkbox" :value="k" /> {{ CLIENT_AUTHORITY_LABEL[k] }}</label></fieldset>
            <template v-if="nu.kinds.length">
              <select v-model="nu.site_id" class="input" aria-label="Applies to site"><option value="">All sites</option><option v-for="x in d.sites" :key="x.id" :value="x.id">{{ x.name }}</option></select>
              <input v-model="nu.basis" class="input" placeholder="Basis (memo / office order no.) *" required aria-label="Basis" /><input v-model="nu.effective_from" type="date" class="input" aria-label="Effective from" />
            </template>
            <div class="md:col-span-3"><button class="btn btn-primary" :disabled="busy || !nu.full_name || (nu.kinds.length > 0 && !nu.basis)">Add contact</button></div>
          </form>
        </details>
      </section>

      <!-- Equipment (this client only) -->
      <section v-if="tab === 'equipment'" id="clpanel-equipment" role="tabpanel" aria-labelledby="cltab-equipment" class="space-y-3">
        <div v-if="s.can('equipment.manage')" class="card">
          <button class="font-semibold" :aria-expanded="registering" @click="registering = !registering">{{ registering ? '▾' : '▸' }} Register a unit for {{ d.org.name }}</button>
          <div v-if="registering" class="mt-3"><EquipmentRegisterForm :client-id="id" @registered="refreshUnits++; load()" /></div>
        </div>
        <EquipmentBrowser :client-id="id" sync-url :refresh-key="refreshUnits" />
      </section>

      <!-- Requests & open jobs -->
      <section v-if="tab === 'work'" id="clpanel-work" role="tabpanel" aria-labelledby="cltab-work" class="space-y-3">
        <div v-if="d.may.requests" class="card table-region p-0">
          <table v-stack class="tbl">
            <caption class="px-3 pt-3 text-left font-semibold">Service requests</caption>
            <thead><tr><th>Request</th><th>Site</th><th>Requester</th><th>Lines</th><th>Status</th><th>Received</th></tr></thead>
            <tbody>
              <tr v-for="r in requests ?? []" :key="r.id"><td><RouterLink class="link font-mono" :to="`/requests/${r.id}`">{{ r.number }}</RouterLink><span class="sub clamp-2" :title="r.description">{{ r.description }}</span></td><td>{{ r.site_name }}</td><td>{{ r.requester_name || '—' }}</td><td class="tnum">{{ r.line_count }}</td><td><Badge :value="r.status" /></td><td>{{ date(r.created_at) }}</td></tr>
              <tr v-if="requests && !requests.length"><td colspan="6" class="muted">No requests yet.</td></tr>
              <tr v-if="!requests"><td colspan="6" class="muted">Loading…</td></tr>
            </tbody>
          </table>
        </div>
        <div class="card table-region p-0">
          <table v-stack class="tbl">
            <caption class="px-3 pt-3 text-left font-semibold">Open jobs</caption>
            <thead><tr><th>Job</th><th>Unit</th><th>Service</th><th>Assigned</th><th>Status</th></tr></thead>
            <tbody>
              <tr v-for="j in openJobs" :key="j.id"><td><RouterLink class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink></td><td><RouterLink class="link" :to="`/equipment/${j.equipment_id}`">{{ j.manufacturer }} {{ j.model }}</RouterLink><div class="text-xs text-ink-3">SN {{ j.serial_no }}</div></td><td>{{ SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL] }}</td><td>{{ j.assignee_name || 'Not assigned' }}</td><td><Badge :value="j.status" /></td></tr>
              <tr v-if="jobs && !openJobs.length"><td colspan="5" class="muted">No open jobs.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Service history (closed work) -->
      <section v-if="tab === 'history'" id="clpanel-history" role="tabpanel" aria-labelledby="cltab-history">
        <div class="card table-region p-0">
          <table v-stack class="tbl">
            <thead><tr><th>Service date</th><th>Job</th><th>Unit</th><th>Service</th><th>Reviewed outcome</th><th>Closure</th></tr></thead>
            <tbody>
              <tr v-for="j in pastJobs" :key="j.id">
                <td class="tnum">{{ j.service_date ? date(j.service_date) : '—' }}</td>
                <td><RouterLink class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink></td>
                <td><RouterLink class="link" :to="`/equipment/${j.equipment_id}`">{{ j.manufacturer }} {{ j.model }}</RouterLink><div class="text-xs text-ink-3">SN {{ j.serial_no }}</div></td>
                <td>{{ SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL] }}</td>
                <td>{{ j.standing_outcome ? label(j.standing_outcome) : '—' }}</td>
                <td><Badge :value="j.status" /><div class="text-xs text-ink-3">{{ date(j.closed_at) }}</div></td>
              </tr>
              <tr v-if="jobs && !pastJobs.length"><td colspan="6" class="muted">No completed work yet.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Agreements & quotations -->
      <section v-if="tab === 'agreements'" id="clpanel-agreements" role="tabpanel" aria-labelledby="cltab-agreements" class="space-y-3">
        <div class="card space-y-2">
          <h2 class="h2">Service agreements</h2>
          <div v-for="c in d.contracts" :key="c.id" class="text-[13.5px]"><strong>{{ c.ref_no }}</strong> {{ c.title }} · {{ c.service_types.map((t: string) => label(t)).join(', ') }} · {{ siteName(c.site_id) }} · {{ date(c.start_date) }} to {{ date(c.end_date) }}<span v-if="c.end_date < today()" class="text-ink-3"> (ended)</span></div>
          <p v-if="!d.contracts.length" class="muted">No agreement recorded. Work is authorized per quotation.</p>
          <details v-if="s.can('contracts.manage')">
            <summary class="cursor-pointer text-sm font-semibold">Record an agreement</summary>
            <div class="mt-2 grid gap-2 md:grid-cols-2">
              <input v-model="ct.ref_no" class="input" placeholder="Agreement / PO ref" aria-label="Agreement reference" /><input v-model="ct.title" class="input" placeholder="Title" aria-label="Title" />
              <div class="flex flex-wrap gap-2 text-xs md:col-span-2"><label v-for="t in ['repair', 'pm', 'inspection', 'calibration', 'other']" :key="t"><input v-model="ct.service_types" type="checkbox" :value="t" /> {{ label(t) }}</label></div>
              <select v-model="ct.site_id" class="input" aria-label="Site"><option value="">All sites</option><option v-for="x in d.sites" :key="x.id" :value="x.id">{{ x.name }}</option></select>
              <input v-model="ct.notes" class="input" placeholder="Notes" aria-label="Notes" />
              <label class="text-xs">Start<input v-model="ct.start_date" type="date" class="input" /></label><label class="text-xs">End<input v-model="ct.end_date" type="date" class="input" /></label>
            </div>
            <button class="btn btn-primary mt-2" :disabled="busy || !ct.ref_no || !ct.end_date" @click="act(() => api.post(`/clients/${id}/contracts`, { ...ct, site_id: ct.site_id || null }), 'Agreement recorded')">Save agreement</button>
          </details>
        </div>
        <div v-if="d.may.quotations" class="card table-region p-0">
          <table v-stack class="tbl">
            <caption class="px-3 pt-3 text-left font-semibold">Quotations</caption>
            <thead><tr><th>Quotation</th><th>Request</th><th>Status</th><th class="text-right">Total</th><th>Valid until</th></tr></thead>
            <tbody>
              <tr v-for="q in quotations ?? []" :key="q.id"><td><RouterLink class="link font-mono" :to="`/quotations/${q.id}`">{{ q.number }}</RouterLink> Rev {{ q.rev_no }}<span v-if="q.is_variation" class="text-xs text-ink-3"> · variation</span></td><td class="font-mono text-[12.5px]">{{ q.request_number }}</td><td><Badge :value="q.status" /></td><td class="text-right tnum">{{ peso(q.total_cents) }}</td><td>{{ date(q.valid_until) }}</td></tr>
              <tr v-if="quotations && !quotations.length"><td colspan="5" class="muted">No quotations yet.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Documents -->
      <section v-if="tab === 'documents'" id="clpanel-documents" role="tabpanel" aria-labelledby="cltab-documents">
        <div class="card table-region p-0">
          <table v-stack class="tbl">
            <thead><tr><th>Document</th><th>Job</th><th>Issued</th><th>Status</th></tr></thead>
            <tbody>
              <tr v-for="x in documents ?? []" :key="x.id">
                <td><a class="link" :href="fileUrl(x.file_id)" target="_blank" rel="noopener">{{ DOC_KIND_LABEL[x.kind as keyof typeof DOC_KIND_LABEL] ?? label(x.kind) }} {{ x.number }} Rev {{ x.revision }}</a></td>
                <td><RouterLink v-if="x.job_id" class="link font-mono" :to="`/jobs/${x.job_id}`">{{ x.job_number }}</RouterLink><span v-else>—</span></td>
                <td>{{ date(x.issued_at) }}<div class="text-xs text-ink-3">{{ x.issued_by_name }}</div></td>
                <td><Badge :value="x.status" /><div v-if="x.status_reason" class="max-w-64 text-xs text-ink-3">{{ x.status_reason }}</div></td>
              </tr>
              <tr v-if="documents && !documents.length"><td colspan="4" class="muted">No documents issued for this client yet.</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <section v-if="tab === 'record'" id="clpanel-record" role="tabpanel" aria-labelledby="cltab-record" class="card">
        <p class="mb-3 text-[13px] text-ink-3">Changes to this client's details, sites, departments, agreements and contacts. Work on requests and jobs is in their own history.</p>
        <RecordHistory kind="client" :id="id" :limit="20" />
      </section>
    </div>
  </StateBlock>
</template>
