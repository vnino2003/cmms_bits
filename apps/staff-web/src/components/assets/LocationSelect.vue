<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '@bsp/ui/api';

/*
 * A managed company location (Main Office, Calibration Lab…), never a client site. Searchable by typing; a missing
 * place can be added inline by staff who maintain the inventory (the server answers with the existing one if the
 * name is already there).
 */
const props = defineProps<{ modelValue: string | null; locations: { id: string; name: string; kind: string }[]; canAdd?: boolean; id?: string }>();
const emit = defineEmits<{ 'update:modelValue': [string | null]; added: [{ id: string; name: string; kind: string }] }>();
const adding = ref(false);
const name = ref('');
const kind = ref('other');
const error = ref<string | null>(null);
const value = computed({ get: () => props.modelValue ?? '', set: (v: string) => (v === '__add' ? (adding.value = true) : emit('update:modelValue', v || null)) });
async function add() {
  error.value = null;
  try {
    const r = await api.post('/inventory/locations', { name: name.value, kind: kind.value });
    const loc = { id: r.id, name: name.value.trim(), kind: kind.value };
    emit('added', loc);
    emit('update:modelValue', r.id);
    adding.value = false;
    name.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <div>
    <select v-if="!adding" :id="id" v-model="value" class="input">
      <option value="">Not recorded</option>
      <option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option>
      <option v-if="canAdd" value="__add">+ Add a location…</option>
    </select>
    <div v-else class="flex flex-wrap gap-2" data-add-location>
      <input v-model="name" class="input min-w-40 flex-1" placeholder="e.g. Calibration Lab" aria-label="New location name" maxlength="120" @keydown.enter.prevent="name.trim() && add()" />
      <select v-model="kind" class="input w-32" aria-label="Kind of place"><option v-for="k in ['office', 'lab', 'workshop', 'storage', 'vehicle', 'other']" :key="k" :value="k">{{ k }}</option></select>
      <button type="button" class="btn btn-sm btn-primary" :disabled="!name.trim()" @click="add">Add</button>
      <button type="button" class="btn btn-sm" @click="adding = false">Cancel</button>
      <p v-if="error" class="w-full text-[12.5px] text-bad" role="alert">{{ error }}</p>
    </div>
  </div>
</template>
