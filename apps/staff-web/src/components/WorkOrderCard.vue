<script setup lang="ts">
import { computed } from 'vue';
import { label, today } from '@bsp/ui/format';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { serviceShort, unitName } from '../lib/labels';

/*
 * One work order as a row readable at arm's length on a phone (docs/19 §5, docs/29 §3.7): when (a date
 * tile only when a date is agreed), what and where, and one plain line on what happens next. The whole
 * row opens the job; there is no button per row (the one big action lives in "Next up").
 */
const props = defineProps<{ job: any }>();
const j = computed(() => props.job);
const day = computed(() => {
  const d = String(j.value.planned_date ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const dt = new Date(`${d}T00:00:00+08:00`);
  return {
    today: d === today(),
    wk: new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', weekday: 'short' }).format(dt),
    n: new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', day: 'numeric' }).format(dt),
    mo: new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', month: 'short' }).format(dt),
  };
});
const hint = computed(() => {
  const s = j.value.status;
  if (s === 'returned_for_correction') return { t: 'Returned: correct and resubmit', tone: 'bad', icon: 'alert' };
  if (s === 'in_progress') return { t: 'In progress: continue', tone: 'accent', icon: 'clock' };
  if (s === 'on_hold') return { t: `On hold${j.value.hold_reason ? `: ${label(j.value.hold_reason)}` : ''}`, tone: 'warn', icon: 'hold' };
  if (s === 'scheduled' || s === 'ready_to_schedule') return { t: j.value.planned_date ? 'Ready to start' : 'Date not agreed yet', tone: 'muted', icon: 'calendar' };
  if (s === 'submitted') return { t: 'Submitted: waiting for review', tone: 'muted', icon: 'clock' };
  return { t: label(s), tone: 'muted', icon: 'info' };
});
</script>
<template>
  <RouterLink :to="`/jobs/${j.id}`" class="wo-row" :class="[`tone-${hint.tone}`, { 'is-today': day?.today }]" :data-work-order="j.number">
    <span v-if="day" class="wo-day" aria-hidden="true"><span class="wo-wk">{{ day.today ? 'Today' : day.wk }}</span><span class="wo-n">{{ day.n }}</span><span class="wo-mo">{{ day.mo }}</span></span>
    <span v-else class="wo-state" aria-hidden="true"><NavIcon :name="hint.icon" :size="20" /></span>
    <span class="min-w-0 flex-1">
      <span class="line-clamp-2 block text-[15px] leading-snug font-semibold text-ink">{{ unitName(j) }}</span>
      <span class="block truncate text-[13.5px] text-ink-2">{{ j.site_name }}<template v-if="j.department_name"> · {{ j.department_name }}</template></span>
      <span class="block truncate text-[12.5px] text-ink-3">{{ serviceShort(j.service_type) }}<template v-if="j.service_location === 'provider_workshop'"> · Workshop</template> · SN {{ j.serial_no || '—' }}</span>
      <span class="wo-hint">{{ hint.t }}</span>
      <span class="sr-only">{{ day ? (day.today ? 'Today' : `${day.wk} ${day.n} ${day.mo}`) : 'No date' }}, {{ j.number }}</span>
    </span>
    <NavIcon name="chevron" :size="16" class="shrink-0 text-ink-3" />
  </RouterLink>
</template>
<style scoped>
.wo-row { display: flex; align-items: center; gap: 12px; min-height: 76px; padding: 12px 12px 12px 14px; background: var(--color-surface); transition: background-color var(--dur-1) var(--ease-standard); }
.wo-row:hover { background: var(--color-canvas); }
.wo-row:active { background: var(--color-sunken); }
.wo-row:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.wo-day { display: flex; flex-direction: column; align-items: center; justify-content: center; flex: none; width: 48px; min-height: 54px; border-radius: 8px; background: var(--color-canvas); border: 1px solid var(--color-line); line-height: 1.1; color: var(--color-ink); }
.is-today .wo-day { background: var(--color-accent-soft); border-color: color-mix(in srgb, var(--color-accent) 35%, transparent); color: var(--color-accent-ink); }
.wo-wk { font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
.wo-n { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
.wo-mo { font-size: 10.5px; }
.wo-state { display: grid; place-items: center; flex: none; width: 48px; height: 48px; border-radius: 999px; background: var(--color-sunken); color: var(--color-ink-3); }
.wo-hint { display: inline-flex; align-items: center; gap: 6px; margin-top: 3px; font-size: 12.5px; font-weight: 500; color: var(--color-ink-3); }
.wo-hint::before { content: ''; width: 6px; height: 6px; border-radius: 999px; background: currentColor; }
.tone-accent .wo-hint { color: var(--color-accent-ink); }
.tone-accent .wo-state { background: var(--color-accent-soft); color: var(--color-accent-ink); }
.tone-warn .wo-hint { color: var(--color-warn); }
.tone-warn .wo-state { background: var(--color-warn-soft); color: var(--color-warn); }
.tone-bad .wo-hint { color: var(--color-bad); }
.tone-bad .wo-state { background: var(--color-bad-soft); color: var(--color-bad); }
</style>
