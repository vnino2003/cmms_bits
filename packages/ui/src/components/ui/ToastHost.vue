<script setup lang="ts">
import { useToast } from '../../stores/toast';

/*
 * Toasts (docs/29 §15): a white card with a tone icon and a coloured edge, top-right under the top bar
 * (top on phones). Success and info leave after 4 s, errors after 7 s; hovering holds them.
 */
const toast = useToast();
const ICON = {
  ok: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm8.5 12.2 2.4 2.4 4.6-4.9'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v5', 'M12 7.8h.01'],
  bad: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7.8v4.8', 'M12 16.2h.01'],
} as const;
const TONE = { ok: 'text-ok', info: 'text-info', bad: 'text-bad' } as const;
const EDGE = { ok: 'bg-ok', info: 'bg-info', bad: 'bg-bad' } as const;
const TITLE = { ok: 'Done', info: 'Note', bad: 'Something went wrong' } as const;
</script>

<template>
  <div class="toast-host pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center gap-2 px-3 lg:items-end lg:pr-6" aria-live="polite">
    <TransitionGroup name="toast">
      <div
        v-for="t in toast.toasts"
        :key="t.id"
        class="pointer-events-auto relative flex w-full max-w-sm items-start gap-3 overflow-hidden rounded-xl border border-line bg-surface py-3 pr-3 pl-4 text-[13.5px] text-ink shadow-pop"
        :role="t.tone === 'bad' ? 'alert' : 'status'"
        :data-toast="t.tone"
        @mouseenter="toast.hold(t.id)"
        @mouseleave="toast.release(t.id)"
      >
        <span class="absolute inset-y-0 left-0 w-1" :class="EDGE[t.tone]" aria-hidden="true" />
        <svg class="mt-px size-[18px] shrink-0" :class="TONE[t.tone]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path v-for="(d, i) in ICON[t.tone]" :key="i" :d="d" />
        </svg>
        <span class="min-w-0 flex-1">
          <span class="block text-[13px] font-semibold" :class="t.tone === 'bad' ? 'text-bad' : 'text-ink'">{{ t.title ?? TITLE[t.tone] }}</span>
          <span class="mt-0.5 block leading-snug text-ink-2" style="overflow-wrap: anywhere">{{ t.text }}</span>
          <button v-if="t.action" type="button" class="link mt-1 text-[13px] font-medium" data-toast-action @click="t.action.run(); toast.dismiss(t.id)">{{ t.action.label }}</button>
        </span>
        <button class="-mt-0.5 grid size-7 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Dismiss" @click="toast.dismiss(t.id)">
          <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
