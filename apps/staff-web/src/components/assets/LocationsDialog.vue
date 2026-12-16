<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Company locations (docs/26 §2): the provider's own places, not client sites. Places created from the former
 * free-text entries keep their exact wording; two names for one place are merged deliberately (each asset records the move).
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const { busy, error, ok, run } = useAction();
const data = ref<{ items: any[]; kinds: string[]; can_edit: boolean } | null>(null);
const n = reactive({ name: '', kind: 'other' });
const merge = reactive({ from: '', into: '', reason: '' });
const load = async () => (data.value = await api.get('/inventory/locations'));
watch(() => props.open, (o) => o && load(), { immediate: true });
const add = () =>
  run(async () => {
    await api.post('/inventory/locations', { ...n });
    n.name = '';
    await load();
    emit('changed');
  }, 'Location added');
const toggle = (l: any) =>
  run(async () => {
    await api.patch(`/inventory/locations/${l.id}`, { is_active: !l.is_active });
    await load();
    emit('changed');
  }, l.is_active ? 'Location switched off' : 'Location active again');
const doMerge = () =>
  run(async () => {
    const r = await api.post(`/inventory/locations/${merge.from}/merge`, { into_id: merge.into, reason: merge.reason });
    Object.assign(merge, { from: '', into: '', reason: '' });
    await load();
    emit('changed');
    ok.value = `Merged; ${r.moved} asset(s) moved`;
  });
</script>

<template>
  <UiDialog :open="open" title="Company locations" description="Where company assets are kept. Client hospitals and departments are not listed here." wide @close="emit('close')">
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <ul class="divide-y divide-line rounded-md border border-line text-[13.5px]" data-locations>
      <li v-for="l in data?.items ?? []" :key="l.id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2" :class="l.merged_into_id || !l.is_active ? 'text-ink-3' : ''">
        <span><span class="font-medium">{{ l.name }}</span> · {{ l.kind }} · {{ l.items }} asset{{ l.items === 1 ? '' : 's' }}<template v-if="l.merged_into_name"> · merged into {{ l.merged_into_name }}</template><template v-else-if="!l.is_active"> · switched off</template><span v-if="l.notes" class="block text-[12px] text-ink-3">{{ l.notes }}</span></span>
        <button v-if="data?.can_edit && !l.merged_into_id" type="button" class="btn btn-sm" :disabled="busy || (l.is_active && l.items > 0)" :title="l.is_active && l.items > 0 ? 'Move or merge its assets first' : ''" @click="toggle(l)">{{ l.is_active ? 'Switch off' : 'Reactivate' }}</button>
      </li>
    </ul>
    <template v-if="data?.can_edit">
      <div class="flex flex-wrap items-end gap-2">
        <div class="min-w-48 flex-1"><label class="label" for="nl-name">New location</label><input id="nl-name" v-model="n.name" class="input" placeholder="e.g. Workshop" /></div>
        <div><label class="label" for="nl-kind">Kind</label><select id="nl-kind" v-model="n.kind" class="input"><option v-for="k in data.kinds" :key="k" :value="k">{{ k }}</option></select></div>
        <button class="btn" type="button" :disabled="busy || !n.name.trim()" @click="add">Add</button>
      </div>
      <details class="rounded-lg border border-line p-3">
        <summary class="cursor-pointer text-[13.5px] font-medium">Merge two names for the same place…</summary>
        <div class="mt-2 grid gap-2 sm:grid-cols-2">
          <div><label class="label" for="mg-from">Merge</label><select id="mg-from" v-model="merge.from" class="input"><option value="" disabled>Choose…</option><option v-for="l in data.items.filter((x: any) => !x.merged_into_id)" :key="l.id" :value="l.id">{{ l.name }}</option></select></div>
          <div><label class="label" for="mg-into">into</label><select id="mg-into" v-model="merge.into" class="input"><option value="" disabled>Choose…</option><option v-for="l in data.items.filter((x: any) => !x.merged_into_id && x.is_active && x.id !== merge.from)" :key="l.id" :value="l.id">{{ l.name }}</option></select></div>
          <div class="sm:col-span-2"><label class="label" for="mg-why">Reason</label><input id="mg-why" v-model="merge.reason" class="input" /></div>
        </div>
        <button class="btn mt-2" type="button" :disabled="busy || !merge.from || !merge.into || !merge.reason.trim()" @click="doMerge">Merge</button>
      </details>
    </template>
    <template #footer><button class="btn" type="button" @click="emit('close')">Close</button></template>
  </UiDialog>
</template>
