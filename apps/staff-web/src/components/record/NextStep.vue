<script setup lang="ts">
import { inject } from 'vue';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import type { NextStepInfo } from '../../lib/nextStep';

/*
 * "Next step" (lib/nextStep.ts decides the text; docs/29 §11, §14). Inside a record header it is one slim
 * line: "Next: <action> · <note> — <owner>", whose step it is, and the one button when the server allows
 * it (`actions` slot). Elsewhere it is the slim bar. Green marks the viewer's own step, red only a blocked
 * or overdue one; the words always say it, the colour only repeats it.
 */
/** `mine`: the viewer can do this step now (otherwise the step is shown as someone else's). */
defineProps<{ step: NextStepInfo | null; mine?: boolean }>();
const inHeader = inject<{ slim: boolean } | null>('recordHeader', null)?.slim ?? false;
</script>

<template>
  <section
    v-if="step && inHeader"
    :class="['next-line', `next-line-${step.tone}`]"
    :data-mine="step.tone !== 'done' && mine ? 'true' : 'false'"
    aria-label="Next step"
    data-next-step
  >
    <span class="next-line-icon" aria-hidden="true"><NavIcon :name="step.tone === 'done' ? 'check' : 'arrow'" :size="13" /></span>
    <p class="next-line-text">
      <span class="next-line-k">{{ step.tone === 'done' ? 'Status' : 'Next' }}</span>
      <span class="next-line-action">{{ step.action }}</span><span v-if="step.note" class="text-ink-3"> · {{ step.note }}</span>
      <span v-if="step.owner" class="next-line-owner"><span class="sr-only">Responsible: </span>{{ step.owner }}</span>
    </p>
    <span v-if="step.tone !== 'done'" class="step-tag" :data-step-owner="mine ? 'you' : 'other'">{{ mine ? 'Your step' : 'With someone else' }}</span>
    <div v-if="$slots.actions" class="no-print flex shrink-0 flex-wrap gap-2"><slot name="actions" /></div>
  </section>
  <section v-else-if="step" :class="['next-step', `next-step-${step.tone}`]" :data-mine="step.tone !== 'done' && mine ? 'true' : 'false'" aria-label="Next step" data-next-step>
    <span class="next-step-icon" aria-hidden="true"><NavIcon :name="step.tone === 'done' ? 'check' : 'arrow'" :size="16" /></span>
    <div class="min-w-0">
      <p class="next-step-label">{{ step.tone === 'done' ? 'Status' : 'Next step' }}<span v-if="step.tone !== 'done'" class="step-tag" :data-step-owner="mine ? 'you' : 'other'">{{ mine ? 'Your step' : 'With someone else' }}</span></p>
      <p class="next-step-action">{{ step.action }}<span v-if="step.note" class="next-step-note"> · {{ step.note }}</span></p>
    </div>
    <div v-if="step.owner || $slots.actions" class="next-step-side">
      <p v-if="step.owner" class="next-step-owner"><span class="next-step-avatar" aria-hidden="true"><NavIcon name="person" :size="13" /></span><span><span class="sr-only">Responsible: </span>{{ step.owner }}</span></p>
      <div v-if="$slots.actions" class="no-print flex flex-wrap gap-2"><slot name="actions" /></div>
    </div>
  </section>
</template>
