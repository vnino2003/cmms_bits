<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { date, label } from '@bsp/ui/format';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

/* Lab board (docs/14-INVENTORY-AND-LAB.md): client units in provider custody. Nothing is stored for
 * the board; the server derives the stage from the job status and the custody events. */
const STAGE_LABEL: Record<string, string> = {
  received: 'Received',
  waiting_approval: 'Diagnosis / waiting approval',
  waiting_parts: 'Waiting for parts',
  on_hold: 'On hold',
  in_work: 'In work',
  in_review: 'In review',
  ready_for_return: 'Work reviewed, still in custody',
  returned: 'Returned (last 30 days)',
};
const items = ref<any[]>([]);
const stages = ref<string[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const filter = ref('');
const load = async () => {
  error.value = null;
  try {
    const r = await api.get('/lab');
    items.value = r.items;
    stages.value = r.stages;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
};
onMounted(load);
const inLab = computed(() => items.value.filter((i) => i.in_lab));
const counts = computed(() => Object.fromEntries(stages.value.map((s) => [s, items.value.filter((i) => i.stage === s).length])));
syncQuery({ stage: filter });
const shown = computed(() => (filter.value ? items.value.filter((i) => i.stage === filter.value) : inLab.value));
const groups = computed(() => stages.value.filter((s) => shown.value.some((i) => i.stage === s)).map((s) => ({ stage: s, items: shown.value.filter((i) => i.stage === s) })));
const ageTone = (d: number) => (d >= 14 ? 'text-bad' : d >= 7 ? 'text-warn' : 'text-ink-2');
</script>
<template>
  <div class="space-y-4">
    <PageHeader title="Lab board" description="Client units in our custody, by stage. Return is checked on the job (issuance, receipts, closure)." class="mb-1!" />

    <ListToolbar v-model:view="filter" :views="[{ key: '', label: 'In the lab', count: inLab.length }, ...stages.map((x, i) => ({ key: x, label: STAGE_LABEL[x] ?? label(x), count: counts[x] ?? 0, more: i >= 5 }))]" />

    <StateBlock :loading="loading" :error="error" :empty="!shown.length" empty-title="No client units in the lab" empty-text="Units appear here when a receipt from the client is recorded on a job." @retry="load">
      <div class="space-y-5">
        <section v-for="g in groups" :key="g.stage" :aria-labelledby="`stage-${g.stage}`">
          <h2 :id="`stage-${g.stage}`" class="mb-2 text-[13px] font-semibold uppercase tracking-wide text-ink-3">{{ STAGE_LABEL[g.stage] ?? label(g.stage) }} · {{ g.items.length }}</h2>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            <RouterLink v-for="i in g.items" :key="i.job_id" :to="`/jobs/${i.job_id}`" class="card block min-w-0 space-y-2 hover:border-line-strong focus-visible:outline-2" :data-lab-job="i.job_number">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <p class="truncate font-semibold">{{ i.unit }}</p>
                  <p class="text-[12.5px] text-ink-3">SN {{ i.serial_no || '—' }}<template v-if="i.asset_tag"> · Asset {{ i.asset_tag }}</template></p>
                </div>
                <span class="whitespace-nowrap text-right text-[12.5px] font-semibold tnum" :class="ageTone(i.days_in_lab)">{{ i.days_in_lab }} {{ i.days_in_lab === 1 ? 'day' : 'days' }}</span>
              </div>
              <p class="text-[13px]">{{ i.client_name }} <span class="text-ink-3">· {{ i.site_name }}</span></p>
              <div class="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span class="font-mono text-ink-2">{{ i.job_number }}</span><span class="text-ink-3">{{ label(i.service_type) }}</span><Badge :value="i.status" />
              </div>
              <p class="text-[12.5px] text-ink-2"><span class="text-ink-3">Next:</span> {{ i.next_owner }}</p>
              <p v-if="i.stage === 'ready_for_return'" class="text-[12.5px]" :class="i.document_issued ? 'text-ink-2' : 'text-warn'">{{ i.document_issued ? 'Report / certificate issued' : 'Report / certificate NOT yet issued' }}<template v-if="i.standing_outcome"> · reviewed outcome: {{ label(i.standing_outcome) }}</template></p>
              <p class="text-[12px] text-ink-3">Received {{ date(i.received_at) }}<template v-if="!i.in_lab"> · returned {{ date(i.last_at) }}</template><template v-if="i.accessories"> · with {{ i.accessories }}</template></p>
            </RouterLink>
          </div>
        </section>
      </div>
    </StateBlock>
  </div>
</template>
