<script setup lang="ts">
import { computed } from 'vue';

/*
 * The service pipeline (docs/29 §10): every open record at its step, in lifecycle order, from the
 * server's counts. The bar shows the same numbers as proportions; side states (on hold, returned,
 * complaints) sit under it because they are detours, not steps.
 */
export interface PipeStage { key: string; label: string; owner: string; value: number; to: string; phase: 1 | 2 | 3 | 4 }
export interface PipeAside { key: string; label: string; value: number; to: string; tone: 'warn' | 'bad' }
const props = defineProps<{ stages: PipeStage[]; asides: PipeAside[] }>();
const total = computed(() => props.stages.reduce((n, s) => n + s.value, 0));
const PHASE = ['', 'Request and quotation', 'Delivery', 'Review and release', 'After service'];
const fmt = (n: number) => new Intl.NumberFormat('en-PH').format(n);
</script>

<template>
  <section class="panel overflow-hidden" aria-labelledby="pipe-h" data-flow>
    <div class="panel-head">
      <div>
        <h2 id="pipe-h" class="panel-title">Pipeline</h2>
        <p class="panel-desc">{{ fmt(total) }} open records, by step.</p>
      </div>
      <ul class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3" aria-label="Phases">
        <li v-for="p in [1, 2, 3, 4]" :key="p" class="flex items-center gap-1.5"><span class="pipe-key" :data-phase="p" aria-hidden="true" />{{ PHASE[p] }}</li>
      </ul>
    </div>
    <div class="px-5 pt-4">
      <div class="pipe-bar" role="img" :aria-label="stages.map((s) => `${s.label} ${s.value}`).join(', ')">
        <span v-for="s in stages" v-show="s.value > 0" :key="s.key" class="pipe-seg" :data-phase="s.phase" :style="{ flexGrow: s.value }" :title="`${s.label}: ${s.value}`" />
      </div>
    </div>
    <ol class="pipe-steps">
      <li v-for="s in stages" :key="s.key">
        <RouterLink :to="s.to" class="pipe-step" :class="{ 'is-zero': !s.value }" :data-stage="s.key">
          <span class="pipe-step-label"><span class="pipe-key" :data-phase="s.phase" aria-hidden="true" />{{ s.label }}</span>
          <span class="pipe-step-value">{{ fmt(s.value) }}</span>
          <span class="pipe-step-owner">{{ s.owner }}</span>
        </RouterLink>
      </li>
    </ol>
    <div v-if="asides.some((a) => a.value)" class="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3 text-[13px]">
      <span class="text-ink-3">Off the main path:</span>
      <template v-for="a in asides" :key="a.key">
        <RouterLink v-if="a.value" :to="a.to" class="chip hover:border-line-strong" :class="a.tone === 'bad' ? 'text-bad' : 'text-warn'">{{ a.label }} <strong class="tnum font-semibold">{{ a.value }}</strong></RouterLink>
      </template>
    </div>
  </section>
</template>
