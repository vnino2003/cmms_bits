<script setup lang="ts">
/*
 * Equipment model picker (docs/18 §6). Type to find "manufacturer model" in the catalog; if it is not
 * there, add it on the spot (manufacturer, model, category). The server reuses an entry written
 * differently ("IP-100" = "ip 100") and asks before creating one that only looks similar; the person then
 * picks the existing entry or confirms that theirs is different (`confirm_new`).
 */
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';

export interface ModelChoice { model_id: string; manufacturer_name: string; model_name: string; category: string; confirm_new: boolean }
const props = defineProps<{ id: string; modelValue: ModelChoice; initialManufacturer?: string; initialModel?: string; duplicate?: { what: string; names: string[] } | null }>();
const emit = defineEmits<{ 'update:modelValue': [v: ModelChoice] }>();

const q = ref('');
const items = ref<any[]>([]);
const manufacturers = ref<{ id: string; name: string }[]>([]);
const categories = ref<string[]>([]);
const open = ref(false);
const active = ref(-1);
const adding = ref(false);
const chosen = ref<any | null>(null);
const v = computed(() => props.modelValue);
const set = (patch: Partial<ModelChoice>) => emit('update:modelValue', { ...v.value, ...patch });

let t: ReturnType<typeof setTimeout> | null = null;
async function search() {
  const r = await api.get(`/catalog/models?q=${encodeURIComponent(q.value.trim())}`);
  items.value = r.items;
  manufacturers.value = r.manufacturers;
  categories.value = r.categories;
  active.value = items.value.length ? 0 : -1;
}
watch(q, () => {
  if (t) clearTimeout(t);
  t = setTimeout(search, 200);
});
onMounted(async () => {
  q.value = [props.initialManufacturer, props.initialModel].filter(Boolean).join(' ');
  await search();
  if (props.initialManufacturer || props.initialModel) {
    if (!items.value.length) startAdd();
  }
});
function pick(m: any) {
  chosen.value = m;
  adding.value = false;
  open.value = false;
  set({ model_id: m.id, manufacturer_name: '', model_name: '', category: '', confirm_new: false });
}
function clear() {
  chosen.value = null;
  set({ model_id: '', confirm_new: false });
}
function startAdd() {
  adding.value = true;
  open.value = false;
  chosen.value = null;
  set({ model_id: '', manufacturer_name: v.value.manufacturer_name || props.initialManufacturer || '', model_name: v.value.model_name || props.initialModel || '', confirm_new: false });
}
const closeSoon = () => setTimeout(() => (open.value = false), 150);
function key(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') (open.value = true), (active.value = Math.min(items.value.length - 1, active.value + 1)), e.preventDefault();
  else if (e.key === 'ArrowUp') (active.value = Math.max(0, active.value - 1)), e.preventDefault();
  else if (e.key === 'Enter' && open.value && items.value[active.value]) (pick(items.value[active.value]), e.preventDefault());
  else if (e.key === 'Escape') open.value = false;
}
// A possible duplicate reported by the server: offer the similar entries to choose instead.
const similar = computed(() => (props.duplicate ? items.value.filter((m) => props.duplicate!.names.some((n) => n === m.name || n === m.manufacturer)) : []));
watch(
  () => props.duplicate,
  async (d) => {
    if (d) {
      q.value = d.names[0] ?? '';
      await search();
    }
  },
);
</script>

<template>
  <div class="space-y-2">
    <div v-if="chosen" class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 py-2">
      <span class="min-w-0"><span class="font-medium">{{ chosen.manufacturer }} {{ chosen.name }}</span><span v-if="chosen.category" class="block text-[12.5px] text-ink-3">{{ chosen.category }}</span></span>
      <button type="button" class="link text-[13px]" @click="clear">Change</button>
    </div>
    <div v-else-if="!adding" class="relative">
      <label class="label" :for="id">Model</label>
      <input
        :id="id"
        v-model="q"
        class="input"
        role="combobox"
        autocomplete="off"
        :aria-expanded="open"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="active >= 0 && open ? `${id}-opt-${active}` : undefined"
        placeholder="Type brand or model, e.g. Acme IP-100"
        @focus="open = true"
        @input="open = true"
        @keydown="key"
        @blur="closeSoon"
      />
      <ul v-if="open" :id="`${id}-list`" role="listbox" class="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border border-line bg-surface py-1 shadow-lg">
        <li v-for="(m, i) in items.slice(0, 30)" :id="`${id}-opt-${i}`" :key="m.id" role="option" :aria-selected="i === active" class="cursor-pointer px-3 py-2 text-[13.5px]" :class="i === active ? 'bg-canvas' : ''" @mousedown.prevent="pick(m)">
          <span class="font-medium">{{ m.manufacturer }} {{ m.name }}</span><span v-if="m.category" class="text-ink-3"> · {{ m.category }}</span>
        </li>
        <li v-if="!items.length" class="px-3 py-2 text-[13px] text-ink-3">No model matches “{{ q }}”.</li>
        <li class="border-t border-line px-3 py-2"><button type="button" class="link text-[13px]" @mousedown.prevent="startAdd">Not listed? Add a new model…</button></li>
      </ul>
      <p class="mt-1 text-[12px] text-ink-3">Not in the list? <button type="button" class="link" @click="startAdd">Add a new model</button></p>
    </div>
    <fieldset v-else class="space-y-2 rounded-md border border-line p-3">
      <legend class="px-1 text-[13px] font-medium">New catalog model</legend>
      <div class="grid gap-2 sm:grid-cols-3">
        <div><label class="label" :for="`${id}-mfr`">Manufacturer *</label><input :id="`${id}-mfr`" :value="v.manufacturer_name" :list="`${id}-mfrs`" class="input" maxlength="200" @input="set({ manufacturer_name: ($event.target as HTMLInputElement).value, confirm_new: false })" /></div>
        <div><label class="label" :for="`${id}-mdl`">Model *</label><input :id="`${id}-mdl`" :value="v.model_name" class="input" maxlength="200" @input="set({ model_name: ($event.target as HTMLInputElement).value, confirm_new: false })" /></div>
        <div><label class="label" :for="`${id}-cat`">Category</label><input :id="`${id}-cat`" :value="v.category" :list="`${id}-cats`" class="input" maxlength="100" placeholder="e.g. Infusion pump" @input="set({ category: ($event.target as HTMLInputElement).value, confirm_new: false })" /></div>
      </div>
      <datalist :id="`${id}-mfrs`"><option v-for="m in manufacturers" :key="m.id" :value="m.name" /></datalist>
      <datalist :id="`${id}-cats`"><option v-for="c in categories" :key="c" :value="c" /></datalist>
      <p class="text-[12px] text-ink-3">The same name written differently is matched to the existing entry. Similar names are checked before anything new is added.</p>
      <div v-if="duplicate" class="rounded-md border border-warn/40 bg-warn-soft p-2.5 text-[13px]" role="alert">
        <p>This {{ duplicate.what }} looks like an existing one: {{ duplicate.names.map((n) => `“${n}”`).join(', ') }}.</p>
        <div v-if="similar.length" class="mt-1.5 flex flex-wrap gap-1.5"><button v-for="m in similar" :key="m.id" type="button" class="btn h-8! text-[13px]!" @click="pick(m)">Use {{ m.manufacturer }} {{ m.name }}</button></div>
        <label class="mt-2 flex items-start gap-2"><input type="checkbox" class="mt-0.5" :checked="v.confirm_new" @change="set({ confirm_new: ($event.target as HTMLInputElement).checked })" /> It is a different {{ duplicate.what }}: add it as new</label>
      </div>
      <button type="button" class="link text-[13px]" @click="adding = false">Back to the catalog list</button>
    </fieldset>
  </div>
</template>
