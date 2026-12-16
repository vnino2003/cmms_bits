<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';

/*
 * docs/34: choose the service request a message belongs to (new message, or linking an unassigned reply).
 * Lists only requests the person may open (the server applies permissions and client scope).
 */
const props = defineProps<{ label?: string; hint?: string; initial?: string }>();
const emit = defineEmits<{ pick: [r: { id: string; number: string; client_name: string; client_org_id: string }] }>();
const all = ref<any[]>([]);
const q = ref(props.initial ?? '');
const failed = ref<string | null>(null);
onMounted(async () => {
  try {
    all.value = (await api.get('/requests')).items;
  } catch (e) {
    failed.value = (e as Error).message;
  }
});
const shown = computed(() => {
  const s = q.value.trim().toLowerCase();
  const list = s ? all.value.filter((r) => `${r.number} ${r.client_name} ${r.site_name} ${r.requester_name ?? ''} ${r.description ?? ''}`.toLowerCase().includes(s)) : all.value;
  return list.slice(0, 8);
});
</script>

<template>
  <div class="space-y-2" data-record-picker>
    <label class="label" for="rp-q">{{ label ?? 'Service request' }}</label>
    <input id="rp-q" v-model="q" class="input" type="search" autocomplete="off" placeholder="Request number, client or description" />
    <p v-if="hint" class="hint">{{ hint }}</p>
    <p v-if="failed" class="text-[13px] text-bad">{{ failed }}</p>
    <ul class="divide-y divide-line overflow-hidden rounded-lg border border-line" role="listbox" aria-label="Matching requests">
      <li v-for="r in shown" :key="r.id">
        <button type="button" role="option" class="flex w-full items-center gap-3 px-3 py-2 text-left text-[13.5px] hover:bg-sunken/60" @click="emit('pick', r)">
          <span class="font-mono text-[13px]">{{ r.number }}</span>
          <span class="min-w-0 flex-1 truncate">{{ r.client_name }} <span class="text-ink-3">· {{ r.site_name }}</span></span>
          <span class="tag">{{ r.status?.replace(/_/g, ' ') }}</span>
        </button>
      </li>
      <li v-if="!shown.length" class="px-3 py-3 text-[13px] text-ink-3">No matching service request.</li>
    </ul>
  </div>
</template>
