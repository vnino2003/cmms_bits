<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { COMPLETION_STAGES, SERVICE_TYPE_LABEL, type CompletionStage } from '@bsp/shared';
import { api } from '@bsp/ui/api';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import { date } from '@bsp/ui/format';
import { syncQuery } from '../../lib/urlState';
import { LIFECYCLE_TONE, SHEET_STAGE_HELP, STAGE_HELP, STAGE_TONE, stageLabel } from '../../lib/completion';
import { useSession } from '../../stores/session';

/*
 * docs/35 — Sign-off & closure: a queue on Jobs (it replaced the standalone Service completion page). Shows which
 * reviewed jobs still need the signed Service Sheet, its review, document follow-up or closure, and whose move it is.
 * Every stage is derived on the server from the job's own records; the work itself is done on the job's
 * "Documents & completion" tab, so nothing is recorded twice and no extra form is asked for.
 */
const props = defineProps<{ search: string }>();
const emit = defineEmits<{ count: [n: number] }>();
const s = useSession();
const items = ref<any[]>([]);
const counts = ref<Record<string, number>>({});
const loading = ref(true);
const error = ref<string | null>(null);
const stage = ref('mine');
syncQuery({ stage });
async function load() {
  error.value = null;
  try {
    const r = await api.get<any>('/completion/workspace');
    items.value = r.items;
    counts.value = r.counts;
    emit('count', r.items.filter((i: any) => i.my_action).length);
    // Nothing for me: open on all open work rather than an empty screen.
    if (stage.value === 'mine' && !r.mine) stage.value = 'open';
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const OPEN: CompletionStage[] = ['form_to_prepare', 'awaiting_signed_copy', 'returned', 'for_review', 'follow_up', 'ready_to_close', 'not_ready'];
const PRIMARY = new Set(['mine', 'for_review', 'follow_up', 'ready_to_close', 'open']);
const stages = computed(() => [
  { key: 'mine', label: s.can('jobs.close') ? 'Needs me' : 'My part', count: items.value.filter((i) => i.my_action).length },
  ...COMPLETION_STAGES.filter((x) => x !== 'closed').map((x) => ({ key: x as string, label: stageLabel(x), count: counts.value[x] ?? 0 })),
  { key: 'open', label: 'All open', count: items.value.filter((i) => OPEN.includes(i.completion.stage)).length },
  { key: 'closed', label: 'Closed (30 days)', count: counts.value.closed ?? 0 },
]);
/** Main stages always; the rarer ones only when they hold something (or are chosen). */
const chips = computed(() => stages.value.filter((x) => PRIMARY.has(x.key) || x.count || x.key === stage.value));
const shown = computed(() => {
  const t = props.search.trim().toLowerCase();
  return items.value
    .filter((i) => (stage.value === 'mine' ? i.my_action : stage.value === 'open' ? OPEN.includes(i.completion.stage) : i.completion.stage === stage.value))
    .filter((i) => !t || [i.number, i.client_name, i.site_name, i.unit, i.serial_no, i.request_number, i.assignee_name, i.documents].join(' ').toLowerCase().includes(t))
    .sort((a, b) => Number(Boolean(b.my_action)) - Number(Boolean(a.my_action)) || OPEN.indexOf(a.completion.stage) - OPEN.indexOf(b.completion.stage));
});
const help = computed(() => ((COMPLETION_STAGES as readonly string[]).includes(stage.value) ? SHEET_STAGE_HELP[stage.value as CompletionStage] ?? STAGE_HELP[stage.value as CompletionStage] : null));
</script>

<template>
  <section data-completion-queue>
    <nav class="mb-2 flex gap-1.5 overflow-x-auto pb-1" aria-label="Sign-off stage">
      <button v-for="x in chips" :key="x.key" type="button" class="chip shrink-0" :aria-pressed="stage === x.key" :data-stage-chip="x.key" @click="stage = x.key">
        {{ x.label }}<span v-if="x.count" class="ml-1 tabular-nums opacity-70">{{ x.count }}</span>
      </button>
    </nav>
    <p class="mb-3 text-[13px] text-ink-3" data-stage-help>{{ help ?? 'The signed Service Sheet, its review, sending the issued documents and closure. The work itself is done on each job’s Documents & completion tab.' }}</p>
    <StateBlock :loading="loading" :error="error" :lines="4" :empty="!shown.length" :empty-title="stage === 'mine' ? 'Nothing waiting for you' : 'No jobs here'" empty-text="Jobs appear here once a service sheet is prepared or their work is submitted." @retry="load">
      <ul class="card divide-y divide-line p-0" data-completion-list>
        <li v-for="i in shown" :key="i.id" class="grid gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center" :data-job="i.number" :data-stage="i.completion.stage">
          <div class="min-w-0 text-[13.5px]">
            <p class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <RouterLink class="link font-mono font-medium" :to="`/jobs/${i.id}?tab=documents`">{{ i.number }}</RouterLink>
              <StatusBadge :label="i.completion.label" :tone="STAGE_TONE[i.completion.stage as CompletionStage] ?? 'neutral'" />
              <StatusBadge v-if="i.completion.lifecycle && i.completion.lifecycle.label !== i.completion.label" wrap :label="i.completion.lifecycle.label" :tone="LIFECYCLE_TONE[i.completion.lifecycle.key as keyof typeof LIFECYCLE_TONE] ?? 'neutral'" data-life />
              <span class="text-[12.5px] text-ink-3">{{ SERVICE_TYPE_LABEL[i.service_type as keyof typeof SERVICE_TYPE_LABEL] }} · {{ i.service_location === 'on_site' ? 'On site' : 'Workshop' }}</span>
            </p>
            <p class="mt-0.5">{{ i.unit }} <span class="text-ink-3">SN {{ i.serial_no }}</span></p>
            <p class="text-ink-3">{{ i.client_name }} · {{ i.site_name }} · {{ i.request_number }}<template v-if="i.documents"> · {{ i.documents }}</template></p>
            <p v-if="i.completion.form" class="text-ink-3">{{ i.completion.path === 'service_sheet' ? 'Sheet' : 'Form' }} <span class="font-mono">{{ i.completion.form.number }}</span><template v-if="i.completion.evidence"> · uploaded by {{ i.completion.evidence.uploaded_by }}</template><template v-if="i.completion.form.jobs.length > 1"> · covers {{ i.completion.form.jobs.join(', ') }}</template></p>
            <p v-if="i.completion.stage === 'closed' && i.closed_at" class="text-ink-3">Closed {{ date(i.closed_at) }}</p>
            <p v-else-if="i.completion.owner" class="text-ink-2">Next: <span class="font-medium">{{ i.completion.owner }}</span></p>
            <ul v-if="i.completion.blockers.length && i.completion.stage !== 'closed'" class="mt-0.5 space-y-0.5 text-[12.5px] text-ink-3"><li v-for="b in i.completion.blockers.slice(0, 2)" :key="b">· {{ b }}</li></ul>
            <p v-if="i.completion.connected" class="text-[12.5px] text-info">Hospital-connected case: receipt is confirmed in the hospital system.</p>
          </div>
          <RouterLink v-if="i.my_action" class="btn btn-primary btn-sm justify-self-start md:justify-self-end" :to="`/jobs/${i.id}?tab=documents`" data-my-action>{{ i.my_action }}</RouterLink>
        </li>
      </ul>
    </StateBlock>
  </section>
</template>
