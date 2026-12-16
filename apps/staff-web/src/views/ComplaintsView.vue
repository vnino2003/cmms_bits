<script setup lang="ts">
import HistoryButton from '../components/record/HistoryButton.vue';
import { SERVICE_TYPES } from '@bsp/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import { useList } from '@bsp/ui/components/useList';

const s = useSession();
const items = ref<any[]>([]);
const clients = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
const nf = reactive({ description: '', client_org_id: '' });
const ed = reactive<Record<string, any>>({});
async function load() {
  items.value = (await api.get('/complaints')).items;
  for (const c of items.value) ed[c.id] = { status: c.status, containment: c.containment, investigation: c.investigation ?? '', resolution: c.resolution, fu_type: 'repair', fu_problem: '' };
}
onMounted(async () => {
  await load();
  if (s.isProvider) clients.value = (await api.get('/clients')).items;
});
const view = ref('active');
const byView = computed(() => items.value.filter((c) => (view.value === 'active' ? c.status !== 'resolved' : view.value ? c.status === view.value : true)));
const { search, page, pageSize, filtered, paged } = useList(byView, { pageSize: 10, fields: ['number', 'client_name', 'job_number', 'raised_by_name', 'description'] });
syncQuery({ view, q: search, page });
const n = (st: string) => items.value.filter((c) => c.status === st).length;
const views = computed(() => [
  { key: 'active', label: 'Active', count: items.value.length - n('resolved') },
  { key: 'open', label: 'Open', count: n('open') },
  { key: 'investigating', label: 'Investigating', count: n('investigating') },
  { key: 'resolved', label: 'Resolved', count: n('resolved') },
  { key: '', label: 'All', count: items.value.length },
]);
const act = (fn: () => Promise<unknown>, msg: string) =>
  run(async () => {
    await fn();
    await load();
  }, msg);
</script>
<template>
  <div class="space-y-3">
    <div class="page-title"><p class="record-eyebrow">Quality & service</p><h1 class="h1">Concerns and complaints</h1></div>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <div class="card space-y-2">
      <h2 class="h2">Raise a concern</h2>
      <select v-if="s.isProvider" v-model="nf.client_org_id" class="input w-64"><option value="">Client…</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }}</option></select>
      <textarea v-model="nf.description" class="input" rows="2" placeholder="Describe the problem (service, document, behaviour of staff…)" />
      <button class="btn btn-primary" :disabled="!nf.description || busy || (s.isProvider && !nf.client_org_id)" @click="act(() => api.post('/complaints', { description: nf.description, client_org_id: nf.client_org_id || undefined }), 'Recorded')">Submit</button>
    </div>
    <ListToolbar v-model:view="view" v-model:search="search" :views="views" placeholder="Number, client, job, text…" search-label="Search concerns" :total="filtered.length" noun="records" />
    <p v-if="!filtered.length" class="muted">Nothing here.</p>
    <div v-for="c in paged" :key="c.id" class="card space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div><strong>{{ c.number }}</strong> · {{ c.client_name }}<span v-if="c.job_number"> · job {{ c.job_number }}</span> · raised by {{ c.raised_by_name }} {{ dateTime(c.created_at) }}</div>
        <span class="flex items-center gap-2"><Badge :value="c.status" /><HistoryButton kind="complaint" :id="c.id" :title="c.number" /></span>
      </div>
      <p class="whitespace-pre-line text-sm">{{ c.description }}</p>
      <p v-if="c.resolution" class="text-sm"><strong>Resolution:</strong> {{ c.resolution }}</p>
      <p v-if="c.follow_up_job_number" class="text-sm">Follow-up job: {{ c.follow_up_job_number }}</p>
      <div v-if="s.can('quality.manage')" class="space-y-2 rounded bg-canvas p-2">
        <div class="grid gap-2 md:grid-cols-2">
          <select v-model="ed[c.id].status" class="input"><option v-for="x in ['open', 'investigating', 'resolved']" :key="x" :value="x">{{ label(x) }}</option></select>
          <input v-model="ed[c.id].containment" class="input" placeholder="Immediate containment" />
          <textarea v-model="ed[c.id].investigation" class="input" rows="2" placeholder="Investigation / root cause (internal)" />
          <textarea v-model="ed[c.id].resolution" class="input" rows="2" placeholder="Resolution communicated to client" />
        </div>
        <button class="btn" :disabled="busy" @click="act(() => api.patch(`/complaints/${c.id}`, { status: ed[c.id].status, containment: ed[c.id].containment, investigation: ed[c.id].investigation, resolution: ed[c.id].resolution }), 'Updated')">Save</button>
        <div v-if="c.job_id" class="flex flex-wrap gap-2">
          <select v-model="ed[c.id].fu_type" class="input w-40"><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ label(t) }}</option></select>
          <input v-model="ed[c.id].fu_problem" class="input w-80" placeholder="Follow-up work needed" />
          <button class="btn" :disabled="!ed[c.id].fu_problem || busy" @click="act(() => api.post(`/complaints/${c.id}/follow-up`, { service_type: ed[c.id].fu_type, problem: ed[c.id].fu_problem }), 'Follow-up request line created (needs authorization)')">Create follow-up line</button>
        </div>
      </div>
    </div>
    <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
  </div>
</template>
