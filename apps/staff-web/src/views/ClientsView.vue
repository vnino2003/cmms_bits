<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { useSession } from '../stores/session';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

const s = useSession();
const router = useRouter();
const route = useRoute();
const qs = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '');
const items = ref<any[]>([]);
const loading = ref(true);
const loadError = ref<string | null>(null);
const view = ref('active');
const kind = ref('');
const { busy, error, run } = useAction();
// Prefilled from a web inquiry or application ("create client from this"); the officer still verifies the legal name.
const f = reactive({ code: '', name: qs('name'), kind: 'hospital', address: qs('address'), contact_phone: qs('phone'), first_site: qs('site') || 'Main' });
async function load() {
  loadError.value = null;
  try {
    items.value = (await api.get('/clients')).items;
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const inView = (c: any, v: string) => (v === 'active' ? c.is_active !== false : v === 'open' ? Number(c.open_jobs) > 0 : v === 'inactive' ? c.is_active === false : true);
const base = computed(() => items.value.filter((c) => inView(c, view.value) && (!kind.value || c.kind === kind.value)));
const { search, page, sort, pageSize, filtered: shown, paged } = useList(base, {
  fields: ['code', 'name', 'kind'],
  sorts: { name: byText((c: any) => c.name), open: (a: any, b: any) => Number(b.open_jobs) - Number(a.open_jobs), recent: byText((c: any) => c.last_job_at ?? '', -1) },
});
syncQuery({ view, kind, q: search, sort, page });
const views = computed(() => [
  { key: 'active', label: 'Active', count: items.value.filter((c) => inView(c, 'active')).length },
  { key: 'open', label: 'With open jobs', count: items.value.filter((c) => inView(c, 'open')).length },
  { key: 'inactive', label: 'Inactive', count: items.value.filter((c) => inView(c, 'inactive')).length, more: true },
  { key: 'all', label: 'All clients', count: items.value.length, more: true },
]);
const chips = computed(() => (kind.value ? [{ key: 'kind', label: `Kind: ${kind.value}` }] : []));
async function create() {
  let id = '';
  if (await run(async () => (id = (await api.post('/clients', f)).id))) await router.push(`/clients/${id}`);
}
</script>
<template>
  <div class="space-y-4">
    <PageHeader title="Clients" class="mb-1!" />
    <ListToolbar v-model:view="view" v-model:search="search" :views="views" placeholder="Code or name…" search-label="Search clients" :total="loading ? null : shown.length" noun="clients" :chips="chips" @remove="kind = ''" @clear="(kind = ''), (search = '')">
      <template #filters>
        <select v-model="kind" class="lt-select capitalize" :class="{ 'is-set': kind }" aria-label="Client kind"><option value="">All kinds</option><option v-for="k in ['hospital', 'clinic', 'laboratory', 'other']" :key="k" :value="k">{{ k }}</option></select>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="name">Sort: name</option><option value="open">Sort: most open jobs</option><option value="recent">Sort: latest job</option></select>
      </template>
    </ListToolbar>
    <StateBlock :loading="loading" :error="loadError" :empty="!shown.length" :empty-title="search ? 'No client matches' : 'No clients yet'" :empty-text="search ? 'Try a different code or name.' : 'Add the first client organization below.'" @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th class="text-right">Sites</th><th class="text-right">Units</th><th class="text-right">Open jobs</th><th>Last job</th></tr></thead>
          <tbody>
            <tr v-for="c in paged" :key="c.id">
              <td class="col-id font-mono text-[12.5px] text-ink-2">{{ c.code }}</td>
              <td class="col-name"><RouterLink class="link" :to="`/clients/${c.id}`">{{ c.name }}</RouterLink><span v-if="c.is_active === false" class="text-xs text-ink-3"> · inactive</span></td>
              <td class="capitalize">{{ c.kind }}</td>
              <td class="col-num">{{ c.site_count }}</td>
              <td class="col-num">{{ c.equipment_count }}</td>
              <td class="col-num">{{ c.open_jobs }}</td>
              <td class="col-date tnum">{{ c.last_job_at ? String(c.last_job_at).slice(0, 10) : 'None yet' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="pageSize" :total="shown.length" />
    </StateBlock>
    <details v-if="s.can('clients.manage')" class="card" :open="Boolean(qs('name'))">
      <summary class="cursor-pointer font-semibold">Add client organization</summary>
      <p class="muted mt-1">Records the organization and its first site. Add contacts, their designations and equipment from the client page.</p>
      <div class="grid gap-3 md:grid-cols-3">
        <div><label class="label" for="cl-code">Code</label><input id="cl-code" v-model="f.code" class="input" placeholder="e.g. HOSP-C" /></div>
        <div class="md:col-span-2"><label class="label" for="cl-name">Registered name</label><input id="cl-name" v-model="f.name" class="input" /></div>
        <div><label class="label" for="cl-kind">Kind</label><select id="cl-kind" v-model="f.kind" class="input"><option v-for="k in ['hospital', 'clinic', 'laboratory', 'other']" :key="k" :value="k">{{ k }}</option></select></div>
        <div class="md:col-span-2"><label class="label" for="cl-addr">Address</label><input id="cl-addr" v-model="f.address" class="input" /></div>
        <div><label class="label" for="cl-phone">Phone</label><input id="cl-phone" v-model="f.contact_phone" class="input" /></div>
        <div><label class="label" for="cl-site">First site name</label><input id="cl-site" v-model="f.first_site" class="input" /></div>
      </div>
      <ErrorBox :error="error" />
      <button class="btn btn-primary mt-3" :disabled="busy || !f.code || !f.name" @click="create">Create client</button>
    </details>
  </div>
</template>
