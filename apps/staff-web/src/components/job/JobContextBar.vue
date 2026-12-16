<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import { date } from '@bsp/ui/format';
import { canOpen } from '../../nav';
import { jobNavFor } from '../../lib/jobNav';
import { useSession } from '../../stores/session';

/*
 * docs/35 — where this job sits: its parent Service Request and its visit, shown first; plus the list it was opened
 * from (back to it with its filters, previous / next accessible job). Alt+← / Alt+→ also move between jobs.
 */
const props = defineProps<{ job: any }>();
const s = useSession();
const route = useRoute();
const router = useRouter();
const nav = computed(() => jobNavFor(props.job.id));
const keepTab = (id: string) => ({ path: `/jobs/${id}`, query: route.query.tab ? { tab: route.query.tab } : {} });
const visitState = computed(() => {
  const j = props.job;
  if (!j.visit_number) return null;
  if (j.visit_status === 'cancelled') return { label: 'Cancelled', tone: 'bad' as const };
  if (j.visit_status === 'done') return { label: 'Done', tone: 'neutral' as const };
  return j.visit_confirmed_at ? { label: 'Confirmed', tone: 'ok' as const } : { label: 'Tentative', tone: 'warn' as const };
});
function onKey(e: KeyboardEvent) {
  if (!e.altKey || !nav.value) return;
  const t = e.target as HTMLElement | null;
  if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
  if (e.key === 'ArrowLeft' && nav.value.prev) void router.push(keepTab(nav.value.prev));
  if (e.key === 'ArrowRight' && nav.value.next) void router.push(keepTab(nav.value.next));
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <nav class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]" aria-label="Job context" data-job-context>
    <RouterLink v-if="nav" :to="nav.back" class="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink hover:underline" data-job-back>← {{ nav.label }}</RouterLink>
    <span class="flex flex-wrap items-center gap-2 text-ink-3">
      <span>Request
        <RouterLink v-if="canOpen(s, '/requests')" class="link font-mono" :to="`/requests/${job.request_id}`" data-parent-request>{{ job.request_number }}</RouterLink>
        <span v-else class="font-mono text-ink-2">{{ job.request_number }}</span>
      </span>
      <span v-if="job.visit_number" class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1" data-job-visit><span class="whitespace-nowrap">· Visit <span class="font-mono text-ink-2">{{ job.visit_number }}</span></span><span v-if="job.planned_date" class="whitespace-nowrap">{{ date(job.planned_date) }}<template v-if="job.planned_time"> · {{ job.planned_time }}</template></span>
        <StatusBadge v-if="visitState" :label="visitState.label" :tone="visitState.tone" />
      </span>
      <span v-else-if="job.service_location === 'on_site'">· No visit yet</span>
    </span>
    <span v-if="nav && nav.ids.length > 1" class="ml-auto inline-flex items-center gap-1" data-job-pager>
      <span class="mr-1 tabular-nums text-ink-3">{{ nav.index + 1 }} of {{ nav.ids.length }}</span>
      <RouterLink v-if="nav.prev" :to="keepTab(nav.prev)" class="btn btn-sm" :aria-label="`Previous job ${nav.numbers[nav.prev] ?? ''}`" data-job-prev>‹ {{ nav.numbers[nav.prev] ?? 'Previous' }}</RouterLink>
      <span v-else class="btn btn-sm opacity-40" aria-disabled="true">‹ Previous</span>
      <RouterLink v-if="nav.next" :to="keepTab(nav.next)" class="btn btn-sm" :aria-label="`Next job ${nav.numbers[nav.next] ?? ''}`" data-job-next>{{ nav.numbers[nav.next] ?? 'Next' }} ›</RouterLink>
      <span v-else class="btn btn-sm opacity-40" aria-disabled="true">Next ›</span>
    </span>
  </nav>
</template>
