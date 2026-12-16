<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Queue, WorkspaceSummary } from './types';
import { readableTitle } from '../../lib/labels';

/*
 * "My queue" (docs/29 §10): the records whose next step is this person's, across all their queues,
 * most urgent first (blocked, then needs action, then new), oldest first within each. Each queue is
 * also listed under the table with its full count, because the server sends only its first records.
 */
const props = defineProps<{ queues: Queue[]; quiet?: number; summary?: WorkspaceSummary }>();
/*
 * docs/35: three views — "Needs my action" (the next step is this person's, from their permissions), "Waiting for …"
 * (they follow it; another role or the client acts) and everything. A record listed by several queues shows once.
 */
const view = ref<'action' | 'waiting' | 'all'>('action');
const modeOf = (q: Queue) => q.mode ?? 'action';
const hasWaiting = computed(() => props.queues.some((q) => modeOf(q) === 'waiting'));
const inView = computed(() => props.queues.filter((q) => view.value === 'all' || modeOf(q) === view.value));
const RANK = { bad: 0, warn: 1, info: 2, neutral: 3 } as const;
const TONE_WORD = { bad: 'Overdue or blocked', warn: 'Needs action', info: 'New', neutral: 'Waiting' } as const;

const rows = computed(() => {
  const seen = new Set<string>();
  return inView.value
    .flatMap((q) => q.items.map((i) => {
      const [num, ...rest] = i.title.split(' · ');
      return { q, i, num: /^[A-Z]{2,}-/.test(num ?? '') ? num! : '', what: readableTitle(/^[A-Z]{2,}-/.test(num ?? '') ? rest.join(' · ') : i.title) };
    }))
    .sort((a, b) => Number(modeOf(a.q) === 'waiting') - Number(modeOf(b.q) === 'waiting') || RANK[a.q.tone] - RANK[b.q.tone] || (a.i.at ?? '9').localeCompare(b.i.at ?? '9'))
    .filter((r) => (seen.has(r.i.to) ? false : (seen.add(r.i.to), true)));
});
const all = ref(false);
const shown = computed(() => (all.value ? rows.value : rows.value.slice(0, 8)));
const sumOf = (m: 'action' | 'waiting') => props.summary?.[m] ?? props.queues.filter((q) => modeOf(q) === m).reduce((n, q) => n + q.total, 0);
const total = computed(() => (view.value === 'all' ? sumOf('action') + sumOf('waiting') : sumOf(view.value)));

function age(at: string | null) {
  if (!at) return '';
  const h = Math.max(0, (Date.now() - new Date(at).getTime()) / 36e5);
  return h < 1 ? 'now' : h < 24 ? `${Math.floor(h)}h` : `${Math.floor(h / 24)}d`;
}
</script>

<template>
  <section class="panel overflow-hidden" aria-labelledby="myq-h" data-needs-you>
    <div class="panel-head">
      <div>
        <h2 id="myq-h" class="panel-title">My queue</h2>
        <p class="panel-desc">{{ total }} record{{ total === 1 ? '' : 's' }}{{ view === 'action' ? ' need your action' : view === 'waiting' ? ' you are following' : ' in your queues' }}, most urgent first.</p>
      </div>
      <div v-if="hasWaiting" class="inline-flex rounded-md border border-line p-0.5 text-[12.5px]" role="group" aria-label="Queue view" data-queue-view>
        <button type="button" class="rounded px-2 py-1" :class="view === 'action' ? 'bg-sunken font-medium text-ink' : 'text-ink-2'" :aria-pressed="view === 'action'" data-view="action" @click="view = 'action'">Needs my action <span class="tnum">{{ sumOf('action') }}</span></button>
        <button type="button" class="rounded px-2 py-1" :class="view === 'waiting' ? 'bg-sunken font-medium text-ink' : 'text-ink-2'" :aria-pressed="view === 'waiting'" data-view="waiting" @click="view = 'waiting'">Waiting for others <span class="tnum">{{ sumOf('waiting') }}</span></button>
        <button type="button" class="rounded px-2 py-1" :class="view === 'all' ? 'bg-sunken font-medium text-ink' : 'text-ink-2'" :aria-pressed="view === 'all'" data-view="all" @click="view = 'all'">All</button>
      </div>
    </div>
    <div class="mq-head" aria-hidden="true"><span>Record</span><span>Unit or client</span><span>What to do</span><span class="text-right">Age</span></div>
    <ul class="rows">
      <li v-for="r in shown" :key="r.q.key + r.i.id">
        <RouterLink :to="r.i.to" class="mq-row" :data-queue="r.q.key">
          <span class="mq-num"><span class="mq-dot" :data-tone="r.q.tone" :title="TONE_WORD[r.q.tone]" aria-hidden="true" /><span class="font-mono">{{ r.num || '—' }}</span></span>
          <span class="mq-what min-w-0"><span class="block truncate text-ink first-letter:uppercase">{{ r.what }}</span><span class="block truncate text-[12.5px] text-ink-3">{{ r.i.sub }}</span></span>
          <span class="mq-todo min-w-0"><span class="block text-ink-2">{{ r.q.title }}</span><span class="block truncate text-[12px] text-ink-3">{{ modeOf(r.q) === 'waiting' ? `Waiting for ${r.q.waiting_for ?? r.q.owner}` : r.q.owner }}</span></span>
          <span class="mq-age tnum" :title="r.i.at ?? undefined">{{ age(r.i.at) }}</span>
          <span class="sr-only">{{ TONE_WORD[r.q.tone] }}</span>
        </RouterLink>
      </li>
    </ul>
    <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
      <button v-if="rows.length > 8" type="button" class="link text-[13px]" @click="all = !all">{{ all ? 'Show fewer' : `Show all ${rows.length} listed` }}</button>
      <span v-else />
    </div>
    <div class="border-t border-line bg-canvas/50 px-5 py-3.5">
      <p class="mb-2 text-[12px] font-medium text-ink-3">Open a full queue</p>
      <ul class="flex flex-wrap gap-1.5">
        <li v-for="q in inView" :key="q.key">
          <RouterLink :to="q.to" class="chip bg-surface hover:border-line-strong"><span class="mq-dot" :data-tone="q.tone" aria-hidden="true" />{{ q.title }} <strong class="tnum font-semibold text-ink">{{ q.total }}</strong></RouterLink>
        </li>
      </ul>
      <p v-if="quiet" class="mt-2 text-[12px] text-ink-3">{{ quiet }} other queue{{ quiet === 1 ? ' is' : 's are' }} clear.</p>
    </div>
  </section>
</template>
