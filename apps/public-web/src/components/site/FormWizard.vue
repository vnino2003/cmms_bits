<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';

/*
 * Step-by-step form with a progress bar. One <form>, one step visible at a time (the others stay
 * mounted, so typed values and chosen files are kept). "Continue" checks only the current step's
 * fields with the browser's own validation and moves focus to the next step's heading; finished
 * steps can be revisited from the step list. The last step submits.
 */
export interface WizardStep {
  key: string;
  label: string;
  title: string;
  hint?: string;
}
const props = defineProps<{
  steps: WizardStep[];
  busy?: boolean;
  submitLabel: string;
  canSubmit?: boolean;
  /** Extra per-step check (e.g. "choose at least one"); return a message to block, or null. */
  validate?: (key: string) => string | null;
}>();
const emit = defineEmits<{ submit: [] }>();
const current = ref(0);
const reached = ref(0);
const stepError = ref<string | null>(null);
const panels = ref<HTMLElement[]>([]);
const headings = ref<HTMLElement[]>([]);
const isLast = computed(() => current.value === props.steps.length - 1);
const pct = computed(() => Math.round(((current.value + 1) / props.steps.length) * 100));

function checkStep(i: number): boolean {
  stepError.value = null;
  const panel = panels.value[i];
  if (panel) {
    const fields = [...panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')].filter((el) => !el.closest('[aria-hidden="true"]'));
    const bad = fields.find((el) => !el.checkValidity());
    if (bad) {
      panel.dataset.checked = '1'; // from now on, show invalid fields of this step in red
      bad.reportValidity();
      bad.focus();
      return false;
    }
  }
  const msg = props.validate?.(props.steps[i]!.key) ?? null;
  if (msg) {
    stepError.value = msg;
    return false;
  }
  return true;
}
async function go(i: number) {
  current.value = i;
  reached.value = Math.max(reached.value, i);
  stepError.value = null;
  await nextTick();
  headings.value[i]?.focus();
  headings.value[i]?.closest('form')?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function next() {
  if (checkStep(current.value)) void go(current.value + 1);
}
function back() {
  if (current.value > 0) void go(current.value - 1);
}
function jump(i: number) {
  if (i <= reached.value && i !== current.value) void go(i);
}
function onSubmit() {
  if (!isLast.value) return next();
  if (!checkStep(current.value)) return;
  emit('submit');
}
defineExpose({ go, current });
</script>

<template>
  <form novalidate class="scroll-mt-24" :aria-busy="busy" @submit.prevent="onSubmit">
    <!-- Progress -->
    <div class="border-b border-[var(--site-line)] px-5 pt-5 pb-4 sm:px-8">
      <div class="flex items-baseline justify-between gap-3 text-[13px]">
        <p class="site-label-caps text-[var(--site-ink)]">Step {{ current + 1 }} of {{ steps.length }} <span class="font-normal text-[var(--site-muted)]">· {{ steps[current]!.label }}</span></p>
        <p class="shrink-0 whitespace-nowrap text-[var(--site-muted)] tnum">{{ pct }}%</p>
      </div>
      <div class="mt-3 h-[3px] overflow-hidden bg-[#e3e6e4]" role="progressbar" :aria-valuenow="current + 1" aria-valuemin="1" :aria-valuemax="steps.length" :aria-valuetext="`Step ${current + 1} of ${steps.length}: ${steps[current]!.label}`">
        <div class="h-full bg-[var(--site-green)] transition-[width] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]" :style="{ width: `${pct}%` }" />
      </div>
      <ol class="mt-4 hidden gap-2 sm:grid" :style="{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }" aria-label="Steps">
        <li v-for="(st, i) in steps" :key="st.key">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 text-left text-[13px] disabled:cursor-default"
            :disabled="i > reached || i === current"
            :aria-current="i === current ? 'step' : undefined"
            @click="jump(i)"
          >
            <span
              class="flex size-7 shrink-0 items-center justify-center rounded-full border-2 text-[12px] font-bold transition-colors"
              :class="i < current || (i <= reached && i !== current) ? 'border-[var(--site-green)] bg-[var(--site-green)] text-white' : i === current ? 'border-[var(--site-green)] bg-white text-[var(--site-green)] ring-4 ring-[var(--site-green-soft)]' : 'border-[#cfd4cf] text-[#5c6862]'"
              aria-hidden="true"
            >
              <svg v-if="i < current || (i <= reached && i !== current)" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>
              <template v-else>{{ i + 1 }}</template>
            </span>
            <span class="min-w-0 truncate" :class="i === current ? 'font-semibold text-[var(--site-dark)]' : i <= reached ? 'text-[var(--site-text)] hover:underline' : 'text-[#5c6862]'">{{ st.label }}</span>
          </button>
        </li>
      </ol>
    </div>

    <!-- Steps -->
    <div v-for="(st, i) in steps" v-show="i === current" :key="st.key" ref="panels" class="px-5 py-7 sm:px-8" :data-step="st.key">
      <h2 ref="headings" tabindex="-1" class="text-[26px] font-light tracking-[-0.02em] text-[var(--site-ink)] outline-none">{{ st.title }}</h2>
      <p v-if="st.hint" class="mt-1.5 max-w-2xl text-[14.5px] leading-relaxed text-[var(--site-muted)]">{{ st.hint }}</p>
      <div class="mt-6"><slot :name="st.key" /></div>
    </div>

    <div class="px-5 sm:px-8">
      <p v-if="stepError" class="border border-[#b42318]/25 bg-[#fdecea] px-3.5 py-2.5 text-[13.5px] text-[#8a1c12]" role="alert">{{ stepError }}</p>
      <slot name="after" />
    </div>

    <!-- Navigation -->
    <div class="mt-2 flex flex-col-reverse gap-3 border-t border-[var(--site-line)] bg-[var(--site-canvas)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
      <button v-if="current > 0" type="button" class="site-btn site-btn-outline" @click="back">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        Back
      </button>
      <span v-else class="hidden sm:block" />
      <button v-if="!isLast" type="submit" class="site-btn site-btn-primary">
        Continue
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      </button>
      <button v-else type="submit" class="site-btn site-btn-primary disabled:cursor-not-allowed disabled:opacity-50" :disabled="busy || canSubmit === false" :aria-busy="busy || undefined">
        {{ busy ? 'Sending…' : submitLabel }}
      </button>
    </div>
  </form>
</template>
