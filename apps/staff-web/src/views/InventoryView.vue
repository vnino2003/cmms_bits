<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { date, label } from '@bsp/ui/format';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';
import AssetRegisterDialog from '../components/assets/AssetRegisterDialog.vue';
import LocationsDialog from '../components/assets/LocationsDialog.vue';

/* Company inventory (docs/14, docs/26): every provider-owned asset, reference/test instruments included. An
 * instrument is one record: its asset row (location, custodian) and its technical record (certificates) open on the
 * instrument page. Client units held for service are not listed here. */
const router = useRouter();
const route = useRoute();
const canInstrument = ref(false);
const locOpen = ref(false);
const items = ref<any[]>([]);
const categories = ref<string[]>([]);
const statuses = ref<string[]>([]);
const canEdit = ref(false);
const loading = ref(true);
const loadError = ref<string | null>(null);
const cat = ref('');
const status = ref('');
const adding = ref(route.query.register === '1');

const load = async () => {
  loadError.value = null;
  try {
    const r = await api.get('/inventory');
    items.value = r.items;
    categories.value = r.categories;
    statuses.value = r.statuses;
    canEdit.value = r.can_edit;
    canInstrument.value = r.can_register_instrument;
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
};
onMounted(load);

// View '' = everything still in service (retired items have their own view).
const base = computed(() => items.value.filter((i) => (status.value ? i.status === status.value : i.status !== 'retired') && (!cat.value || i.category === cat.value)));
const { search: q, page, sort, pageSize, filtered: shown, paged } = useList(base, {
  fields: ['asset_tag', 'name', 'manufacturer', 'model', 'serial_no', 'location_name', 'location', 'custodian_name', 'holder_name'],
  sorts: { tag: byText((i: any) => i.asset_tag), updated: byText((i: any) => i.updated_at ?? '', -1), name: byText((i: any) => i.name) },
});
syncQuery({ status, category: cat, q, sort, page });
const counts = computed(() => Object.fromEntries(statuses.value.map((s) => [s, items.value.filter((i) => i.status === s).length])));
const views = computed(() => [
  { key: '', label: 'In service', count: items.value.filter((i) => i.status !== 'retired').length },
  ...statuses.value.filter((x) => x !== 'retired').map((x, ix) => ({ key: x, label: label(x), count: counts.value[x] ?? 0, more: ix >= 4 })),
  { key: 'retired', label: 'Retired', count: counts.value.retired ?? 0, more: true },
]);
const chips = computed(() => (cat.value ? [{ key: 'cat', label: `Category: ${label(cat.value)}` }] : []));

const linkOf = (i: any) => (i.instrument_id ? `/instruments/${i.instrument_id}` : `/inventory/${i.id}`);
const open = (i: any) => router.push(linkOf(i));
const unlinked = computed(() => items.value.filter((i) => i.needs_link).length);
</script>
<template>
  <div class="space-y-4">
    <PageHeader title="Company inventory" description="Everything the company owns, reference and test instruments included. Items are retired with a reason, never deleted." class="mb-1!">
      <button class="btn" type="button" data-open-locations @click="locOpen = true">Locations</button>
      <button v-if="canEdit" class="btn btn-primary" type="button" data-register-asset @click="adding = true">Register asset</button>
    </PageHeader>

    <ListToolbar v-model:view="status" v-model:search="q" :views="views" placeholder="Tag, name, serial, location…" search-label="Search the inventory" :total="loading ? null : shown.length" noun="items" :chips="chips" @remove="cat = ''" @clear="(cat = ''), (q = '')">
      <template #filters>
        <select v-model="cat" class="lt-select" :class="{ 'is-set': cat }" aria-label="Category">
          <option value="">All categories</option>
          <option v-for="c in [...categories, 'reference_instrument']" :key="c" :value="c">{{ label(c) }}</option>
        </select>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="tag">Sort: asset tag</option><option value="updated">Sort: recently updated</option><option value="name">Sort: name</option></select>
      </template>
    </ListToolbar>

    <p v-if="unlinked" class="callout callout-warn text-[13.5px]" data-unlinked>{{ unlinked }} reference instrument{{ unlinked === 1 ? '' : 's' }} could not be matched to an asset automatically (the tag is used by another asset). Open {{ unlinked === 1 ? 'it' : 'each' }} to decide.</p>
    <StateBlock :loading="loading" :error="loadError" :empty="!shown.length" empty-title="Nothing matches" :empty-text="items.length ? 'Change the search or filters.' : 'No company equipment is registered yet.'" @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead><tr><th>Asset tag</th><th>Item</th><th>Category</th><th>Status</th><th>Location / custodian</th><th>Updated</th></tr></thead>
          <tbody>
            <tr v-for="i in paged" :key="i.source + i.id" class="cursor-pointer hover:bg-canvas" @click="open(i)">
              <td class="col-id font-mono text-[13px]"><RouterLink class="link" :to="linkOf(i)" @click.stop>{{ i.asset_tag }}</RouterLink><span v-if="i.needs_link" class="sub text-warn">not yet an asset</span></td>
              <td class="col-text">{{ i.name }}<span class="sub">{{ [i.manufacturer, i.model].filter(Boolean).join(' ') }}<template v-if="i.serial_no"> · SN {{ i.serial_no }}</template></span></td>
              <td class="nowrap text-[13px]">{{ label(i.category) }}<span v-if="i.calibration_due" class="sub">cal. due {{ date(i.calibration_due) }}</span></td>
              <td class="col-status"><Badge :value="i.status" /><span v-if="i.status_job_number" class="sub">on {{ i.status_job_number }}</span></td>
              <td class="col-name text-[13px]">{{ i.location_name ?? (i.location || '—') }}<span class="sub">{{ i.custodian_name ?? 'No custodian' }}<template v-if="i.holder_name"> · now with {{ i.holder_name }}</template></span></td>
              <td class="col-date text-[13px] tnum text-ink-3">{{ date(i.updated_at) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="pageSize" :total="shown.length" />
    </StateBlock>

    <AssetRegisterDialog :open="adding" :categories="categories" :can-instrument="canInstrument" @close="adding = false" />
    <LocationsDialog :open="locOpen" @close="locOpen = false" @changed="load" />
  </div>
</template>
