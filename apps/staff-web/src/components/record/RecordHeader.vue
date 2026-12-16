<script setup lang="ts">
import { onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { usePageContext, type PageProgress } from '../../stores/pageContext';

/*
 * Record header (object page title area, docs/17 and docs/29 §14): one compact card with the record
 * type, its number and status chips, one lead line (the unit or client), the facts in one row, the
 * progress as a slim stepper and the next step as one line, so the record's tabs sit above the fold.
 * Header actions (print, preview, secondary links) sit at the right; step actions sit on the next-step line.
 * The number, state and progress are registered with the shell: once this card scrolls away, the top bar
 * names the record and its step, and the record's tabs stay stuck under it.
 */
/** compact: one line (number, status, actions) for focused task screens such as the technician's work page. */
/** sans: the title is a name (client, unit), not a record number. */
const props = defineProps<{ type: string; title: string; subtitle?: string; lead?: string; state?: string | null; compact?: boolean; sans?: boolean }>();
const route = useRoute();
const ctx = usePageContext();
const path = route.path;
watch(() => [props.title, props.state] as const, ([label, state]) => ctx.setRecord(path, { label, state: state ?? null }), { immediate: true });
// Not cleared on unmount: a record page may hide its header (a step screen) and still be that record. The shell clears it on navigation.

/** Children (the stepper, the next step) render in their slim header form and report progress here. */
provide('recordHeader', { slim: true, setProgress: (p: PageProgress | null) => ctx.setProgress(path, p) });

const el = ref<HTMLElement | null>(null);
let io: IntersectionObserver | null = null;
onMounted(() => {
  if (!el.value || typeof IntersectionObserver === 'undefined') return;
  // Hidden once the card's lower edge passes under the 56 px top bar.
  io = new IntersectionObserver(([e]) => ctx.setHeaderHidden(path, !e!.isIntersecting && e!.boundingClientRect.top < 56), { rootMargin: '-56px 0px 0px 0px' });
  io.observe(el.value);
});
onBeforeUnmount(() => {
  io?.disconnect();
  ctx.setHeaderHidden(path, false);
});
</script>

<template>
  <header v-if="compact" class="record-header-compact">
    <h1 class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] font-medium text-ink-2"><span class="font-mono font-semibold text-ink">{{ title }}</span><span class="sr-only">{{ type }}</span><slot name="badges" /></h1>
    <div v-if="$slots.actions" class="record-header-actions no-print"><slot name="actions" /></div>
  </header>
  <header v-else ref="el" class="record-header">
    <div class="record-header-top">
      <div class="min-w-0">
        <p class="record-eyebrow">{{ type }}</p>
        <h1 class="record-header-title"><span :class="sans ? 'break-words' : 'font-mono'">{{ title }}</span><slot name="badges" /></h1>
        <div v-if="$slots.state" class="record-header-state"><slot name="state" /></div>
        <p v-if="lead || $slots.lead" class="record-header-lead">{{ lead }}<slot name="lead" /></p>
      </div>
      <div v-if="$slots.actions" class="record-header-actions no-print"><slot name="actions" /></div>
    </div>
    <div v-if="subtitle || $slots.subtitle" class="record-header-sub">{{ subtitle }}<slot name="subtitle" /></div>
    <div v-if="$slots.progress" class="record-header-progress"><slot name="progress" /></div>
    <!-- The next action: one line under the progress, with its button when the step is the viewer's. -->
    <div v-if="$slots.next" class="record-header-next"><slot name="next" /></div>
  </header>
</template>
