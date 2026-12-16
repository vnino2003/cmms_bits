<script setup lang="ts">
/*
 * Client equipment register browser (docs/16 §4). Filtering, sorting and pagination happen on the
 * server (/equipment), so large registers are never loaded whole. With `syncUrl` the filter state lives
 * in the address bar (shareable, survives reload and back/forward). With `clientId` the browser is
 * fixed to one hospital (client workspace).
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { date, label } from '@bsp/ui/format';
import ListToolbar from './list/ListToolbar.vue';

const props = defineProps<{ clientId?: string; syncUrl?: boolean; refreshKey?: number; selectable?: boolean }>();
/** docs/31: units picked for batch label printing (only while `selectable`). */
const selected = defineModel<string[]>('selected', { default: () => [] });
const toggle = (id: string) => (selected.value = selected.value.includes(id) ? selected.value.filter((x) => x !== id) : [...selected.value, id]);
const route = useRoute();
const router = useRouter();

const KEYS = ['q', 'client_org_id', 'site_id', 'department_id', 'category', 'manufacturer_id', 'model_id', 'status', 'view', 'sort', 'page'] as const;
type Key = (typeof KEYS)[number];
const SORTS = [
  { v: 'client', t: 'Client, site' },
  { v: 'model', t: 'Manufacturer / model' },
  { v: 'serial', t: 'Serial number' },
  { v: 'asset_tag', t: 'Asset tag' },
  { v: 'last_service', t: 'Last service (newest)' },
  { v: 'recent', t: 'Recently registered' },
];
const STATUS_LABEL: Record<string, string> = { active: 'Active', inactive: 'Inactive' };

const blank = (): Record<Key, string> => ({ q: '', client_org_id: props.clientId ?? '', site_id: '', department_id: '', category: '', manufacturer_id: '', model_id: '', status: '', view: '', sort: props.clientId ? 'model' : 'client', page: '1' });
const f = reactive(blank());
const search = ref('');
const items = ref<any[]>([]);
const total = ref(0);
const PAGE = 25;
const loading = ref(true);
const error = ref<string | null>(null);
const facets = ref<any>({ clients: [], sites: [], departments: [], categories: [], manufacturers: [], models: [] });

function fromUrl() {
  const b = blank();
  for (const k of KEYS) {
    const v = route.query[k];
    (f as Record<Key, string>)[k] = typeof v === 'string' ? v : b[k];
  }
  if (props.clientId) f.client_org_id = props.clientId;
  search.value = f.q;
}
const query = () => {
  const out: Record<string, string> = {};
  for (const k of KEYS) if (f[k] && f[k] !== blank()[k]) out[k] = f[k];
  return out;
};

async function loadFacets() {
  const org = f.client_org_id ? `?client_org_id=${f.client_org_id}` : '';
  facets.value = await api.get(`/equipment/facets${org}`);
}
const counts = ref<Record<string, number> | null>(null);
let seq = 0;
async function load() {
  const my = ++seq;
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams({ ...query(), page_size: String(PAGE) });
    if (props.clientId) params.set('client_org_id', props.clientId);
    if (!params.has('sort')) params.set('sort', f.sort);
    const r = await api.get(`/equipment?${params}`);
    if (my !== seq) return;
    items.value = r.items;
    total.value = r.total;
    counts.value = r.view_counts ?? null;
  } catch (e) {
    if (my === seq) error.value = (e as Error).message;
  } finally {
    if (my === seq) loading.value = false;
  }
}

/** Apply a change: reset dependent filters, go to page 1, write the URL (if synced), reload. */
async function apply(changes: Partial<Record<Key, string>>) {
  Object.assign(f, changes);
  if ('client_org_id' in changes) Object.assign(f, { site_id: '', department_id: '' });
  if ('site_id' in changes) f.department_id = '';
  if ('manufacturer_id' in changes) f.model_id = '';
  if (!('page' in changes)) f.page = '1';
  if (props.syncUrl) await router.replace({ query: { ...route.query, ...Object.fromEntries(KEYS.map((k) => [k, undefined])), ...query() } });
  if ('client_org_id' in changes) await loadFacets();
  await load();
}
const reset = () => apply({ ...blank() });

onMounted(async () => {
  if (props.syncUrl) fromUrl();
  await Promise.all([loadFacets().catch(() => undefined), load()]);
});
// Back/forward in the browser restores the filters.
watch(
  () => route.query,
  () => {
    if (!props.syncUrl) return;
    const before = JSON.stringify(query());
    fromUrl();
    if (JSON.stringify(query()) !== before) load();
  },
);
watch(() => props.refreshKey, load);

const sites = computed(() => facets.value.sites.filter((x: any) => !f.client_org_id || x.client_org_id === f.client_org_id));
const departments = computed(() => facets.value.departments.filter((x: any) => !f.site_id || x.site_id === f.site_id));
const models = computed(() => facets.value.models.filter((x: any) => !f.manufacturer_id || x.manufacturer_id === f.manufacturer_id));
const nameOf = (list: any[], id: string) => list.find((x) => x.id === id)?.name ?? '…';
const chips = computed(() => {
  const c: { key: Key; text: string }[] = [];
  if (!props.clientId && f.client_org_id) c.push({ key: 'client_org_id', text: nameOf(facets.value.clients, f.client_org_id) });
  if (f.site_id) c.push({ key: 'site_id', text: `Site: ${nameOf(facets.value.sites, f.site_id)}` });
  if (f.department_id) c.push({ key: 'department_id', text: `Dept: ${nameOf(facets.value.departments, f.department_id)}` });
  if (f.status) c.push({ key: 'status', text: STATUS_LABEL[f.status] ?? f.status });
  if (f.category) c.push({ key: 'category', text: f.category });
  if (f.manufacturer_id) c.push({ key: 'manufacturer_id', text: nameOf(facets.value.manufacturers, f.manufacturer_id) });
  if (f.model_id) c.push({ key: 'model_id', text: nameOf(facets.value.models, f.model_id) });
  return c;
});
// Service views (what someone looks for); record status is a filter in the popover.
const views = computed(() => [
  { key: '', label: 'All', count: counts.value?.all },
  { key: 'open_job', label: 'Open job', count: counts.value?.open_job },
  { key: 'in_lab', label: 'In our lab', count: counts.value?.in_lab },
  { key: 'no_service', label: 'No service yet', count: counts.value?.no_service },
]);
let typing: ReturnType<typeof setTimeout> | null = null;
function onSearch(v: string) {
  search.value = v;
  if (typing) clearTimeout(typing);
  typing = setTimeout(() => void apply({ q: v.trim() }), 300);
}
const page = computed({ get: () => Number(f.page) || 1, set: (p: number) => void apply({ page: String(p) }) });
</script>

<template>
  <div class="space-y-3">
    <ListToolbar
      popover
      :view="f.view"
      :search="search"
      :views="views"
      placeholder="Serial no., asset tag, brand, model, category"
      search-label="Search equipment"
      :total="loading ? null : total"
      :noun="total === 1 ? 'unit' : 'units'"
      :chips="chips.map((c) => ({ key: c.key, label: c.text }))"
      @update:view="(v) => apply({ view: v })"
      @update:search="onSearch"
      @remove="(k) => apply({ [k]: '' })"
      @clear="(search = ''), reset()"
    >
      <template #filters>
        <label class="lt-field">Record status<select class="lt-select" :class="{ 'is-set': f.status }" :value="f.status" @change="apply({ status: ($event.target as HTMLSelectElement).value })"><option value="">Active and inactive</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
        <label v-if="!clientId" class="lt-field">Client
          <select id="eq-client" class="lt-select" :value="f.client_org_id" @change="apply({ client_org_id: ($event.target as HTMLSelectElement).value })"><option value="">All clients</option><option v-for="c in facets.clients" :key="c.id" :value="c.id">{{ c.name }}</option></select>
        </label>
        <label class="lt-field">Site
          <select id="eq-site" class="lt-select" :value="f.site_id" :disabled="!clientId && !f.client_org_id" @change="apply({ site_id: ($event.target as HTMLSelectElement).value })">
            <option value="">{{ !clientId && !f.client_org_id ? 'Choose a client first' : 'All sites' }}</option><option v-for="x in sites" :key="x.id" :value="x.id">{{ x.name }}</option>
          </select>
        </label>
        <label class="lt-field">Department
          <select id="eq-dept" class="lt-select" :value="f.department_id" :disabled="!f.site_id" @change="apply({ department_id: ($event.target as HTMLSelectElement).value })"><option value="">{{ f.site_id ? 'All departments' : 'Choose a site first' }}</option><option v-for="x in departments" :key="x.id" :value="x.id">{{ x.name }}</option></select>
        </label>
        <label class="lt-field">Category
          <select id="eq-cat" class="lt-select" :value="f.category" @change="apply({ category: ($event.target as HTMLSelectElement).value })"><option value="">All categories</option><option v-for="c in facets.categories" :key="c" :value="c">{{ c }}</option></select>
        </label>
        <label class="lt-field">Manufacturer
          <select id="eq-mfr" class="lt-select" :value="f.manufacturer_id" @change="apply({ manufacturer_id: ($event.target as HTMLSelectElement).value })"><option value="">All manufacturers</option><option v-for="x in facets.manufacturers" :key="x.id" :value="x.id">{{ x.name }}</option></select>
        </label>
        <label class="lt-field">Model
          <select id="eq-model" class="lt-select" :value="f.model_id" @change="apply({ model_id: ($event.target as HTMLSelectElement).value })"><option value="">All models</option><option v-for="x in models" :key="x.id" :value="x.id">{{ x.name }}</option></select>
        </label>
        <label class="lt-field">Sort by
          <select id="eq-sort" class="lt-select" :value="f.sort" @change="apply({ sort: ($event.target as HTMLSelectElement).value })"><option v-for="o in SORTS" :key="o.v" :value="o.v">{{ o.t }}</option></select>
        </label>
      </template>
    </ListToolbar>

    <StateBlock :loading="loading && !items.length" :error="error" :empty="!items.length" :empty-title="chips.length ? 'No unit matches these filters' : 'No equipment registered yet'" :empty-text="chips.length ? 'Remove a filter or search for a serial number.' : 'Units are registered when a request needs them, or from a client record.'" @retry="load">
      <!-- Desktop: table -->
      <div class="card table-region hidden p-0 md:block" :class="loading ? 'opacity-60' : ''">
        <table v-stack class="tbl">
          <thead>
            <tr><th v-if="selectable" class="w-10"><span class="sr-only">Select</span></th><th>Unit</th><th>Serial / asset tag</th><th v-if="!clientId">Client</th><th>Site / department</th><th>Last service</th><th class="text-right">Jobs</th><th>Record</th></tr>
          </thead>
          <tbody>
            <tr v-for="e in items" :key="e.id" :data-unit="e.serial_no">
              <td v-if="selectable"><input type="checkbox" class="size-4" :checked="selected.includes(e.id)" :disabled="e.status === 'inactive'" :aria-label="`Select ${e.serial_no}`" @change="toggle(e.id)" /></td>
              <td class="col-text">
                <RouterLink class="link font-medium" :to="`/equipment/${e.id}`">{{ e.manufacturer }} {{ e.model }}</RouterLink>
                <span class="sub clamp-2" :title="[e.category || 'No category', e.description].filter(Boolean).join(' · ')">{{ e.category || 'No category' }}<template v-if="e.description"> · {{ e.description }}</template></span>
              </td>
              <td class="nowrap"><span class="font-mono text-[12.5px]">{{ e.serial_no }}</span><span class="sub">{{ e.asset_tag ? `Asset ${e.asset_tag}` : 'No asset tag' }}</span></td>
              <td v-if="!clientId" class="col-name">{{ e.client_name }}</td>
              <td class="col-name">{{ e.site_name }}<span class="sub">{{ e.department_name || 'No department' }}</span></td>
              <td class="col-date tnum">{{ e.last_service_date ? date(e.last_service_date) : 'None recorded' }}</td>
              <td class="col-num">{{ e.job_count }}<span v-if="e.open_jobs" class="sub text-accent-ink">{{ e.open_jobs }} open</span></td>
              <td class="col-status"><Badge v-if="e.status === 'inactive'" :value="e.status" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- Phone: cards -->
      <ul class="space-y-2 md:hidden" :class="loading ? 'opacity-60' : ''">
        <li v-for="e in items" :key="e.id" :class="selectable ? 'flex items-stretch gap-2' : ''">
          <label v-if="selectable" class="grid w-11 shrink-0 place-items-center rounded-lg border border-line bg-surface"><input type="checkbox" class="size-5" :checked="selected.includes(e.id)" :disabled="e.status === 'inactive'" :aria-label="`Select ${e.serial_no}`" @change="toggle(e.id)" /></label>
          <RouterLink :to="`/equipment/${e.id}`" class="card block space-y-1 focus-visible:outline-2" :data-unit="e.serial_no">
            <div class="flex items-start justify-between gap-2">
              <p class="min-w-0 font-semibold break-words">{{ e.manufacturer }} {{ e.model }}</p>
              <Badge v-if="e.status === 'inactive'" :value="e.status" />
            </div>
            <p class="text-[13px]"><span class="font-mono">SN {{ e.serial_no }}</span><template v-if="e.asset_tag"> · Asset {{ e.asset_tag }}</template></p>
            <p class="text-[12.5px] text-ink-3 break-words"><template v-if="!clientId">{{ e.client_name }} · </template>{{ e.site_name }}<template v-if="e.department_name"> · {{ e.department_name }}</template></p>
            <p class="text-[12.5px] text-ink-3">Last service: {{ e.last_service_date ? date(e.last_service_date) : 'none recorded' }} · {{ e.job_count }} {{ e.job_count === 1 ? 'job' : 'jobs' }}<template v-if="e.open_jobs"> ({{ e.open_jobs }} open)</template></p>
          </RouterLink>
        </li>
      </ul>
      <Pager v-model:page="page" :page-size="PAGE" :total="total" />
    </StateBlock>
    <p class="text-[12px] text-ink-3">“Last service” is the latest recorded work on the unit, not a due date. Record status is about the register entry, not the unit’s condition.</p>
  </div>
</template>
