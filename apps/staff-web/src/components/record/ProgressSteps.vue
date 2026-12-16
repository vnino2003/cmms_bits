<script setup lang="ts">
import { computed, inject, onBeforeUnmount, watch } from 'vue';
import { STEP_WORD, type JobStep } from '../../lib/jobProgress';
import type { PageProgress } from '../../stores/pageContext';

/*
 * A record's progress as steps (docs/29 §11, §14): done, current, waiting or needing correction. Display only.
 * Inside a record header it is a slim stepper: small dots with one-line labels in one row, the count at the
 * right, and on narrow cards "Step 3 of 7 · <label>" with a segment bar and the full list on demand.
 * Elsewhere it is the progress card.
 */
const props = defineProps<{ steps: JobStep[] }>();
const header = inject<{ slim: boolean; setProgress: (p: PageProgress | null) => void } | null>('recordHeader', null);
const slim = header?.slim ?? false;
const doneCount = computed(() => props.steps.filter((s) => s.state === 'done').length);
const currentIdx = computed(() => {
  const i = props.steps.findIndex((s) => s.state === 'current' || s.state === 'blocked');
  return i >= 0 ? i : Math.min(doneCount.value, props.steps.length - 1);
});
const current = computed(() => props.steps[currentIdx.value]);
watch(
  () => [doneCount.value, props.steps.length, current.value?.label] as const,
  ([done, total, label]) => header?.setProgress({ done, total, current: doneCount.value === total ? 'Complete' : (label ?? null) }),
  { immediate: true },
);
onBeforeUnmount(() => header?.setProgress(null));
</script>

<template>
  <section v-if="slim" class="sp" aria-labelledby="sp-h" data-progress>
    <h2 id="sp-h" class="sr-only">Progress</h2>
    <!-- Wide: every step in one row -->
    <ol class="sp-row">
      <li v-for="(s, i) in steps" :key="s.key" class="sp-step" :data-state="s.state" :data-progress-step="s.key" :title="s.note ? `${s.label}: ${s.note}` : s.title">
        <span class="sp-dot" aria-hidden="true">
          <svg v-if="s.state === 'done'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
          <svg v-else-if="s.state === 'blocked'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M12 7v6M12 17h.01" /></svg>
          <span v-else>{{ i + 1 }}</span>
        </span>
        <span class="sp-label">{{ s.label }}<span class="sr-only">: {{ STEP_WORD[s.state] }}<template v-if="s.note"> ({{ s.note }})</template></span></span>
      </li>
    </ol>
    <!-- Narrow: the current step in words, a segment bar, and the full list on demand -->
    <details class="sp-narrow">
      <summary>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[13px] font-medium text-ink">Step {{ currentIdx + 1 }} of {{ steps.length }} · {{ current?.label }}</span>
          <span v-if="current?.note" class="block truncate text-[12px] text-ink-3">{{ current.note }}</span>
        </span>
        <span class="sp-more">All steps</span>
      </summary>
      <ol class="mt-2 space-y-1.5">
        <li v-for="(s, i) in steps" :key="s.key" class="sp-step" :data-state="s.state">
          <span class="sp-dot" aria-hidden="true">
            <svg v-if="s.state === 'done'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
            <span v-else>{{ i + 1 }}</span>
          </span>
          <span class="min-w-0 text-[13px]"><span class="sp-label">{{ s.label }}</span><span v-if="s.note" class="text-ink-3"> · {{ s.note }}</span></span>
        </li>
      </ol>
    </details>
    <div class="sp-bar" aria-hidden="true"><span v-for="s in steps" :key="s.key" :data-state="s.state" /></div>
    <p class="sp-count tnum">{{ doneCount }} of {{ steps.length }} done</p>
  </section>

  <section v-else class="progress-card" aria-labelledby="jp-h" data-progress>
    <div class="flex items-baseline justify-between gap-3">
      <h2 id="jp-h" class="text-[13px] font-medium text-ink-2">Progress</h2>
      <p class="text-[12.5px] text-ink-3 tnum">{{ doneCount }} of {{ steps.length }} done</p>
    </div>
    <ol class="jp">
      <li v-for="(s, i) in steps" :key="s.key" class="jp-step" :data-state="s.state" :data-progress-step="s.key" :title="s.title">
        <span class="jp-mark" aria-hidden="true">
          <svg v-if="s.state === 'done'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
          <svg v-else-if="s.state === 'blocked'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 7v6M12 17h.01" /></svg>
          <span v-else>{{ i + 1 }}</span>
        </span>
        <span class="min-w-0">
          <span class="jp-label">{{ s.label }}<span class="sr-only">: {{ STEP_WORD[s.state] }}</span></span>
          <span v-if="s.note" class="jp-note">{{ s.note }}</span>
        </span>
      </li>
    </ol>
  </section>
</template>
