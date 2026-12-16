<script setup lang="ts">
/*
 * Equipment catalog maintenance (docs/18 §6). No approval queue: entries are added where equipment is
 * registered. Here the coordinator corrects names and categories and merges duplicates, each with a
 * reason; merged entries are kept so older records still resolve.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { useList } from '@bsp/ui/components/useList';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

const d = ref<any>({ manufacturers: [], models: [], categories: [], suspects: [] });
const loaded = ref(false);
const { busy, error, ok, run } = useAction();
const load = async () => {
  d.value = await api.get('/catalog');
  loaded.value = true;
};
onMounted(load);

const view = ref('models');
const manufacturer = ref('');
const category = ref('');
const source = computed<any[]>(() =>
  view.value === 'models'
    ? d.value.models.filter((m: any) => (!manufacturer.value || m.manufacturer_id === manufacturer.value) && (!category.value || m.category === category.value))
    : view.value === 'manufacturers'
      ? d.value.manufacturers
      : view.value === 'categories'
        ? d.value.categories
        : d.value.suspects,
);
const { search, page, filtered, paged } = useList(source, { pageSize: 25, fields: ['name', 'manufacturer', 'category', (x: any) => (x.a ? `${x.a.name} ${x.b.name}` : '')] });
syncQuery({ view, manufacturer, category, q: search, page });
const views = computed(() => [
  { key: 'models', label: 'Models', count: d.value.models.length },
  { key: 'manufacturers', label: 'Manufacturers', count: d.value.manufacturers.length },
  { key: 'categories', label: 'Categories', count: d.value.categories.length },
  { key: 'suspects', label: 'Possible duplicates', count: d.value.suspects.length },
]);
const chips = computed(() => [
  manufacturer.value && { key: 'm', label: `Manufacturer: ${d.value.manufacturers.find((x: any) => x.id === manufacturer.value)?.name ?? '…'}` },
  category.value && { key: 'c', label: `Category: ${category.value}` },
].filter(Boolean) as { key: string; label: string }[]);

/* ---- correct / merge dialog */
type Kind = 'model' | 'manufacturer' | 'category';
const editing = ref<{ kind: Kind; row: any } | null>(null);
const f = reactive({ name: '', category: '', reason: '', into: '', mode: 'rename' as 'rename' | 'merge' });
function open(kind: Kind, row: any, mode: 'rename' | 'merge' = 'rename', into = '') {
  editing.value = { kind, row };
  Object.assign(f, { name: row.name, category: row.category ?? '', reason: '', into, mode });
}
const targets = computed(() => {
  const e = editing.value;
  if (!e) return [];
  if (e.kind === 'model') return d.value.models.filter((m: any) => m.id !== e.row.id).map((m: any) => ({ id: m.id, name: `${m.manufacturer} ${m.name}` }));
  return (e.kind === 'manufacturer' ? d.value.manufacturers : d.value.categories).filter((x: any) => x.id !== e.row.id);
});
const PATH: Record<Kind, string> = { model: 'models', manufacturer: 'manufacturers', category: 'categories' };
async function save() {
  const e = editing.value!;
  const base = `/catalog/${PATH[e.kind]}/${e.row.id}`;
  const done = await run(async () => {
    if (f.mode === 'merge') await api.post(`${base}/merge`, { into_id: f.into, reason: f.reason });
    else await api.put(base, e.kind === 'model' ? { name: f.name, category: f.category, reason: f.reason, confirm_new: true } : { name: f.name, reason: f.reason });
    await load();
  }, f.mode === 'merge' ? 'Merged. Units now use the kept entry.' : 'Corrected');
  if (done) editing.value = null;
}
const suspectKind = (k: string) => (k === 'model' ? 'model' : k === 'manufacturer' ? 'manufacturer' : 'category') as Kind;
const rowOf = (kind: Kind, id: string) => (kind === 'model' ? d.value.models : kind === 'manufacturer' ? d.value.manufacturers : d.value.categories).find((x: any) => x.id === id);
</script>

<template>
  <div class="mx-auto max-w-5xl">
    <PageHeader title="Equipment catalog" />
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <ListToolbar v-model:view="view" v-model:search="search" :views="views" placeholder="Search the catalog…" search-label="Search the catalog" :total="loaded ? filtered.length : null" noun="entries" :chips="chips" @remove="(k) => (k === 'm' ? (manufacturer = '') : (category = ''))" @clear="(manufacturer = ''), (category = ''), (search = '')">
      <template v-if="view === 'models'" #filters>
        <select v-model="manufacturer" class="lt-select" :class="{ 'is-set': manufacturer }" aria-label="Manufacturer"><option value="">All manufacturers</option><option v-for="m in d.manufacturers" :key="m.id" :value="m.id">{{ m.name }}</option></select>
        <select v-model="category" class="lt-select" :class="{ 'is-set': category }" aria-label="Category"><option value="">All categories</option><option v-for="c in d.categories" :key="c.id" :value="c.name">{{ c.name }}</option></select>
      </template>
    </ListToolbar>

    <div class="card table-region p-0">
      <table v-if="view === 'models'" v-stack class="tbl">
        <thead><tr><th>Model</th><th>Category</th><th class="text-right">Units</th><th>Added</th><th aria-label="Actions"></th></tr></thead>
        <tbody>
          <tr v-for="m in paged" :key="m.id">
            <td class="col-name"><span class="font-medium">{{ m.manufacturer }} {{ m.name }}</span></td>
            <td class="col-text">{{ m.category || '—' }}</td>
            <td class="col-num tnum">{{ m.units }}</td>
            <td class="col-text text-[13px] text-ink-3">{{ m.created_by_name ?? 'Initial catalog' }}</td>
            <td class="col-actions" data-label=""><span class="flex justify-end gap-1.5"><button class="btn h-8! text-[13px]!" @click="open('model', m)">Correct</button><button class="btn h-8! text-[13px]!" @click="open('model', m, 'merge')">Merge…</button></span></td>
          </tr>
          <tr v-if="!paged.length"><td colspan="5" class="muted">No models match.</td></tr>
        </tbody>
      </table>
      <table v-else-if="view === 'manufacturers' || view === 'categories'" v-stack class="tbl">
        <thead><tr><th>{{ view === 'manufacturers' ? 'Manufacturer' : 'Category' }}</th><th class="text-right">Models</th><th aria-label="Actions"></th></tr></thead>
        <tbody>
          <tr v-for="x in paged" :key="x.id">
            <td class="col-name font-medium">{{ x.name }}</td>
            <td class="col-num tnum">{{ x.models }}</td>
            <td class="col-actions" data-label=""><span class="flex justify-end gap-1.5"><button class="btn h-8! text-[13px]!" @click="open(view === 'manufacturers' ? 'manufacturer' : 'category', x)">Rename</button><button class="btn h-8! text-[13px]!" @click="open(view === 'manufacturers' ? 'manufacturer' : 'category', x, 'merge')">Merge…</button></span></td>
          </tr>
          <tr v-if="!paged.length"><td colspan="3" class="muted">Nothing here.</td></tr>
        </tbody>
      </table>
      <table v-else v-stack class="tbl">
        <thead><tr><th>Type</th><th>Entry</th><th>Looks like</th><th aria-label="Actions"></th></tr></thead>
        <tbody>
          <tr v-for="(x, i) in paged" :key="i">
            <td class="col-text capitalize">{{ x.kind }}</td>
            <td class="col-name">{{ x.a.name }}</td>
            <td class="col-name">{{ x.b.name }}</td>
            <td class="col-actions" data-label=""><button class="btn h-8! text-[13px]!" @click="open(suspectKind(x.kind), rowOf(suspectKind(x.kind), x.a.id) ?? x.a, 'merge', x.b.id)">Review…</button></td>
          </tr>
          <tr v-if="!paged.length"><td colspan="4" class="muted">No likely duplicates found.</td></tr>
        </tbody>
      </table>
    </div>
    <Pager v-model:page="page" :page-size="25" :total="filtered.length" />

    <UiDialog :open="Boolean(editing)" :title="editing ? `${f.mode === 'merge' ? 'Merge' : 'Correct'} ${editing.kind}` : ''" @close="editing = null">
      <form v-if="editing" class="space-y-3" @submit.prevent="save">
        <div class="flex gap-4 text-[13.5px]" role="radiogroup" aria-label="Action">
          <label class="flex items-center gap-1.5"><input v-model="f.mode" type="radio" value="rename" /> Correct the name</label>
          <label class="flex items-center gap-1.5"><input v-model="f.mode" type="radio" value="merge" /> Merge into another entry</label>
        </div>
        <template v-if="f.mode === 'rename'">
          <div><label class="label" for="ct-name">Name</label><input id="ct-name" v-model="f.name" class="input" required /></div>
          <div v-if="editing.kind === 'model'"><label class="label" for="ct-cat">Category</label><input id="ct-cat" v-model="f.category" class="input" list="ct-cats" /><datalist id="ct-cats"><option v-for="c in d.categories" :key="c.id" :value="c.name" /></datalist></div>
        </template>
        <template v-else>
          <p class="text-[13px] text-ink-2">“{{ editing.row.manufacturer ? `${editing.row.manufacturer} ` : '' }}{{ editing.row.name }}” will be merged into the entry you keep. {{ editing.kind === 'model' ? `Its ${editing.row.units} unit(s) move to it.` : 'Its models move to it.' }} The merged entry is kept in the history.</p>
          <div><label class="label" for="ct-into">Keep this entry</label><select id="ct-into" v-model="f.into" class="input" required><option value="" disabled>Choose…</option><option v-for="t in targets" :key="t.id" :value="t.id">{{ t.name }}</option></select></div>
        </template>
        <div><label class="label" for="ct-reason">Reason</label><input id="ct-reason" v-model="f.reason" class="input" required placeholder="e.g. same model entered twice with a different spelling" /></div>
        <ErrorBox :error="error" />
        <button class="btn btn-primary" :disabled="busy || !f.reason.trim() || (f.mode === 'merge' ? !f.into : !f.name.trim())">{{ f.mode === 'merge' ? 'Merge' : 'Save correction' }}</button>
      </form>
    </UiDialog>
  </div>
</template>
