<script setup lang="ts">
import type { Tone } from './tone';

/*
 * A status is a small square chip: a tone icon and a text label (docs/29 §12). The label always
 * says it; the icon shape repeats it without colour (check = done, alert = needs action, ban = stopped,
 * dot = in progress, dashed = not started or archived), and the colour only reinforces both.
 */
/** wrap: long labels may break onto a second line (narrow screens) instead of overflowing. */
defineProps<{ tone?: Tone; label: string; title?: string; wrap?: boolean }>();

const styles: Record<Tone, string> = {
  neutral: 'border-line-strong bg-surface text-ink-2',
  ok: 'border-ok/25 bg-ok-soft/70 text-ok',
  warn: 'border-warn/30 bg-warn-soft/70 text-warn',
  'warn-strong': 'border-warn bg-warn text-white',
  bad: 'border-bad/25 bg-bad-soft/70 text-bad',
  info: 'border-info/25 bg-info-soft/70 text-info',
  violet: 'border-violet/25 bg-violet-soft/70 text-violet',
  accent: 'border-accent/30 bg-accent-soft text-accent-ink',
};
/** Icon per tone (paths on a 24px grid, drawn as strokes). */
const ICON: Record<Tone, string[]> = {
  ok: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm8.5 12.2 2.4 2.4 4.6-4.9'],
  warn: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7.8v4.8', 'M12 16.2h.01'],
  'warn-strong': ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7.8v4.8', 'M12 16.2h.01'],
  bad: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm5.7 5.7 12.6 12.6'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z'],
  violet: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z'],
  accent: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z'],
  neutral: ['M12 3a9 9 0 0 1 0 18a9 9 0 0 1 0-18', ''],
};
</script>

<template>
  <span
    class="status-chip inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-[3px] text-[11.5px] leading-[14px] font-medium tracking-[0.005em] align-middle"
    :class="[styles[tone ?? 'neutral'], wrap ? 'max-w-full min-w-0 whitespace-normal' : 'shrink-0 whitespace-nowrap']"
    :title="title"
    data-status-chip
  >
    <svg class="size-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" :stroke-dasharray="(tone ?? 'neutral') === 'neutral' ? '3.2 3.2' : undefined">
      <path v-for="(d, i) in ICON[tone ?? 'neutral'].filter(Boolean)" :key="i" :d="d" />
    </svg>
    {{ label }}
  </span>
</template>
