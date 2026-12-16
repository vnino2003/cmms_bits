<script setup lang="ts">
import { jobLifecycle } from '@bsp/shared';
import { computed } from 'vue';
import { today } from '@bsp/ui/format';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { serviceShort, unitName } from '../lib/labels';
import WorkOrderCard from './WorkOrderCard.vue';
import { herePath, setJobNav } from '../lib/jobNav';

/*
 * A technician's own jobs, in the order the day is worked (docs/19 §5, docs/29 §3.7): what must be
 * fixed first, the one job to do now ("Next up", one large button), what is on today, what comes next,
 * what is stopped, and — folded, because the coordinator still has to agree a date — what has no date.
 * Submitted work is listed apart: the technician's part is done; the office closes the job later.
 */
const props = withDefaults(defineProps<{ jobs: any[]; movements?: any[]; nextUp?: boolean; showDone?: boolean }>(), { nextUp: true, showDone: true, movements: () => [] });
/*
 * docs/33: jobs stay individual (each unit/service has its own checklist, results and progress), grouped by the VISIT
 * they are done on: "Fri 12 Dec · St. Clare · Main Campus · 09:00". Jobs with no visit yet are grouped by client and site.
 */
const dayLabel = (d: string) => (d ? new Intl.DateTimeFormat('en-PH', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)) : '');
function byVisit(items: any[]) {
  const out = new Map<string, { key: string; label: string; sub: string; tentative: boolean; items: any[] }>();
  for (const j of items) {
    const key = j.visit_number ? `v:${j.visit_number}` : `n:${j.client_name}|${j.site_name}`;
    if (!out.has(key)) out.set(key, {
      key,
      label: [j.visit_number ? (day(j) === t ? 'Today' : dayLabel(day(j))) : 'No visit date yet', j.client_name, j.site_name, j.planned_time ?? ''].filter(Boolean).join(' · '),
      sub: j.visit_number ? `${j.visit_number}${j.request_number ? ' · ' + j.request_number : ''}` : j.request_number ?? '',
      tentative: Boolean(j.visit_number && !j.visit_confirmed_at && j.service_location === 'on_site'),
      items: [],
    });
    out.get(key)!.items.push(j);
  }
  return [...out.values()];
}
const MV_LABEL: Record<string, string> = { to_schedule: 'To schedule', scheduled: 'Scheduled', collected: 'Collected · in transit', dispatched: 'Out for delivery', returning: 'Coming back' };
const day = (j: any) => String(j.planned_date ?? '').slice(0, 10);
/** Earliest first: by visit day, then by visit time (no time sorts after a set time). */
const byDate = (a: any, b: any) => `${day(a) || '9999'} ${a.planned_time ?? '99:99'}`.localeCompare(`${day(b) || '9999'} ${b.planned_time ?? '99:99'}`);
const t = today();
const groups = computed(() => {
  const js = props.jobs;
  const g = [
    { key: 'returned', title: 'Needs correction', help: 'The reviewer sent these back. Fix and resubmit first.', fold: false, items: js.filter((j) => j.status === 'returned_for_correction') },
    { key: 'today', title: 'Today', help: '', fold: false, items: js.filter((j) => j.status === 'in_progress' || (['scheduled', 'ready_to_schedule'].includes(j.status) && day(j) && day(j) <= t)) },
    { key: 'upcoming', title: 'Coming up', help: '', fold: false, items: js.filter((j) => ['scheduled', 'ready_to_schedule'].includes(j.status) && day(j) > t) },
    { key: 'hold', title: 'On hold', help: '', fold: false, items: js.filter((j) => j.status === 'on_hold') },
    { key: 'nodate', title: 'Date not agreed yet', help: 'The coordinator agrees the visit date with the hospital. You can open these to prepare.', fold: true, items: js.filter((j) => ['scheduled', 'ready_to_schedule'].includes(j.status) && !day(j)) },
  ];
  for (const x of g) x.items.sort(byDate);
  return g.filter((x) => x.items.length);
});
/** docs/28: submitted work leaves the active list. The technician's part is done; the job is closed later by the Service manager. */
const done = computed(() => props.jobs.filter((j) => !['returned_for_correction', 'in_progress', 'scheduled', 'ready_to_schedule', 'on_hold'].includes(j.status)).map((j) => ({ ...j, life: jobLifecycle(j.status, { issued: j.issued, outcome: j.latest_outcome }) })));
const next = computed(() => {
  const g = groups.value.find((x) => ['returned', 'today'].includes(x.key));
  if (!g) return null;
  return [...g.items].sort((a, b) => Number(b.status === 'in_progress') - Number(a.status === 'in_progress'))[0] ?? null;
});
const nextAction = computed(() => (!next.value ? '' : next.value.status === 'returned_for_correction' ? 'Correct and resubmit' : next.value.status === 'in_progress' ? 'Continue work' : 'Open and start'));
/** docs/35: opening a job keeps this list for previous / next and the way back. */
function remember() {
  const list = [...(next.value ? [next.value] : []), ...groups.value.flatMap((g) => listed(g.items))];
  setJobNav({ ids: list.map((j) => j.id), numbers: Object.fromEntries(list.map((j) => [j.id, j.number])), back: herePath(), label: 'My work' });
}
const onListClick = (e: MouseEvent) => {
  if ((e.target as HTMLElement | null)?.closest('a[href*="/jobs/"]')) remember();
};
/** The next-up job is not listed a second time. */
const listed = (items: any[]) => items.filter((j) => j.id !== next.value?.id);
</script>
<template>
  <div class="space-y-6" @click.capture="onListClick">
    <!-- Next up: one compact row (unit, what, where) with its action; the rest of the day follows right under it -->
    <section v-if="nextUp && next" aria-labelledby="next-up-h" class="next-up" :data-next-up="next.number">
      <div class="min-w-0 flex-1">
        <p id="next-up-h" class="next-up-label"><span class="next-up-dot" aria-hidden="true" />Next up<template v-if="next.status === 'returned_for_correction'"> · returned</template></p>
        <p class="truncate text-[15px] leading-snug font-semibold text-ink">{{ unitName(next) }}</p>
        <p class="truncate text-[12.5px] text-ink-3">{{ serviceShort(next.service_type) }} · SN {{ next.serial_no || '—' }} · {{ next.site_name }}<template v-if="next.department_name"> · {{ next.department_name }}</template></p>
      </div>
      <RouterLink :to="`/jobs/${next.id}`" class="btn btn-primary shrink-0" :aria-label="`${nextAction}: ${next.number}`">{{ next.status === 'in_progress' ? 'Continue' : next.status === 'returned_for_correction' ? 'Correct' : 'Open' }}<NavIcon name="arrow" :size="16" /></RouterLink>
    </section>

    <slot name="after-next" />

    <!-- Logistics tasks: separate from technical jobs (no checklist or readings), linked to the same unit -->
    <section v-if="movements.length" aria-labelledby="g-moves" data-group="moves">
      <div class="mb-2 flex items-baseline justify-between gap-2">
        <h2 id="g-moves" class="text-[15px] font-semibold">Pickups &amp; deliveries</h2>
        <span class="text-[12.5px] text-ink-3 tnum">{{ movements.length }}</span>
      </div>
      <ul class="wo-list">
        <li v-for="m in movements" :key="m.id">
          <RouterLink :to="`/movements/${m.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-canvas" :data-movement="m.number">
            <span class="mv-tag" :data-dir="m.direction">{{ m.direction === 'pickup' ? 'Pickup' : 'Delivery' }}</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[14.5px] font-medium">{{ m.unit }} · SN {{ m.serial_no }}</span>
              <span class="block truncate text-[12.5px] text-ink-3">{{ m.client_name }} · {{ m.site_name }} · {{ m.planned_date ? dayLabel(m.planned_date) : 'no date' }}<template v-if="m.planned_time"> · {{ m.planned_time }}</template> · {{ MV_LABEL[m.status] ?? m.status }}</span>
            </span>
            <NavIcon name="chevron" :size="16" class="shrink-0 text-ink-3" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <template v-for="g in groups" :key="g.key">
      <section v-if="!g.fold && listed(g.items).length" :aria-labelledby="`g-${g.key}`" :data-group="g.key">
        <div class="mb-2 flex items-baseline justify-between gap-2">
          <h2 :id="`g-${g.key}`" class="text-[15px] font-semibold" :class="{ 'text-bad': g.key === 'returned' }">{{ g.title }}</h2>
          <span class="text-[12.5px] text-ink-3 tnum">{{ g.items.length }}</span>
        </div>
        <p v-if="g.help" class="-mt-1 mb-2 text-[12.5px] text-ink-3">{{ g.help }}</p>
        <template v-if="g.key === 'today' || g.key === 'upcoming'">
          <div v-for="v in byVisit(listed(g.items))" :key="v.key" class="mb-3 last:mb-0" data-visit-group>
            <p class="mb-1 flex flex-wrap items-baseline gap-x-2 text-[13px]"><span class="font-semibold text-ink">{{ v.label }}</span><span class="font-mono text-[12px] text-ink-3">{{ v.sub }}</span><span v-if="v.tentative" class="text-[12px] font-medium text-warn" data-visit-tentative>Tentative: the office confirms the visit before you start</span></p>
            <ul class="wo-list"><li v-for="j in v.items" :key="j.id"><WorkOrderCard :job="j" /></li></ul>
          </div>
        </template>
        <ul v-else class="wo-list"><li v-for="j in listed(g.items)" :key="j.id"><WorkOrderCard :job="j" /></li></ul>
      </section>
      <details v-else-if="g.fold" class="wo-fold disclose" :data-group="g.key">
        <summary><span class="flex-1 text-[15px] font-semibold">{{ g.title }}</span><span class="text-[12.5px] text-ink-3 tnum">{{ g.items.length }}</span><NavIcon name="chevron" :size="16" class="wo-fold-chev" /></summary>
        <p class="mb-2 text-[12.5px] text-ink-3">{{ g.help }}</p>
        <ul class="wo-list"><li v-for="j in g.items" :key="j.id"><WorkOrderCard :job="j" /></li></ul>
      </details>
    </template>

    <p v-if="!groups.length && !movements.length" class="empty bg-surface text-[14px] text-ink-2">No open work assigned to you. New jobs appear here when the coordinator assigns them.</p>

    <details v-if="showDone && done.length" class="panel disclose">
      <summary class="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[14px] font-medium"><span class="flex-1">Submitted · your part done <span class="text-ink-3">· {{ done.length }}</span></span><NavIcon name="chevron" :size="16" class="wo-fold-chev" /></summary>
      <p class="border-t border-line px-4 py-2 text-[12.5px] text-ink-3">These jobs are with the office now. A job is closed only by the Service manager, once review, documents and the signed sheet are complete.</p>
      <ul class="border-t border-line">
        <li v-for="j in done" :key="j.id" class="border-b border-line last:border-b-0">
          <RouterLink :to="`/jobs/${j.id}`" class="flex flex-col gap-1 px-4 py-2.5 hover:bg-canvas sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span class="min-w-0"><span class="block truncate text-[14px] font-medium">{{ unitName(j) }}</span><span class="block truncate text-[12.5px] text-ink-3">{{ j.site_name }} · <span class="font-mono">{{ j.number }}</span></span></span>
            <span class="text-[12.5px] text-ink-2 sm:max-w-[55%] sm:shrink-0 sm:text-right" :data-life="j.life.key"><span class="block">{{ j.life.label }}</span><span v-if="j.life.owner" class="block text-ink-3">Next: {{ j.life.owner }}</span></span>
          </RouterLink>
        </li>
      </ul>
    </details>
  </div>
</template>
<style scoped>
.wo-list { border: 1px solid var(--color-line); border-radius: 8px; overflow: hidden; background: var(--color-surface); }
.wo-list li + li { border-top: 1px solid var(--color-line); }
.mv-tag { flex: none; border-radius: 6px; padding: 2px 8px; font-size: 12px; font-weight: 600; background: var(--color-info-soft); color: var(--color-info); }
.mv-tag[data-dir='delivery'] { background: var(--color-violet-soft); color: var(--color-violet); }
.next-up { position: relative; overflow: hidden; display: flex; align-items: center; gap: 12px; border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); padding: 10px 12px 10px 16px; }
.next-up::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--color-accent); }
.next-up-label { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--color-accent-ink); }
.next-up-dot { width: 7px; height: 7px; border-radius: 999px; background: var(--color-accent); }
.wo-fold > summary { display: flex; align-items: center; gap: 8px; list-style: none; cursor: pointer; padding: 4px 0; margin-bottom: 6px; }
.wo-fold > summary::-webkit-details-marker, .panel > summary::-webkit-details-marker { display: none; }
.wo-fold-chev { color: var(--color-ink-3); transition: transform var(--dur-2) var(--ease-standard); }
details[open] > summary .wo-fold-chev { transform: rotate(90deg); }
</style>
