<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { dateTime } from '@bsp/ui/format';
import { ago, dayGroup, noticeKind, useNotifications, type Notice } from '../lib/notifications';

/*
 * Notifications (docs/29 §13): a summary strip, All / Unread / by record type, and the list
 * grouped by day. Each row names the record type, says how long ago, and opens the record.
 */
const { items, unread, loaded, error, load, readAll } = useNotifications();
const loading = computed(() => !loaded.value && !error.value);
onMounted(load);

const view = ref<string>('all');
const kinds = computed(() => {
  const c = new Map<string, number>();
  for (const n of items.value) c.set(n.record_kind, (c.get(n.record_kind) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1]);
});
const shown = computed(() =>
  items.value.filter((n) => (view.value === 'all' ? true : view.value === 'unread' ? !n.read_at : n.record_kind === view.value)),
);
const PAGE = 25;
const limit = ref(PAGE);
watch(view, () => (limit.value = PAGE));
const ORDER = ['Today', 'Yesterday', 'This week', 'Earlier'];
const groups = computed(() => {
  const g = new Map<string, Notice[]>();
  for (const n of shown.value.slice(0, limit.value)) {
    const k = dayGroup(n.created_at);
    if (!g.has(k)) g.set(k, []);
    g.get(k)!.push(n);
  }
  return ORDER.filter((k) => g.has(k)).map((k) => ({ label: k, items: g.get(k)! }));
});
const today = computed(() => items.value.filter((n) => dayGroup(n.created_at) === 'Today').length);
const busy = ref(false);
async function markAll() {
  busy.value = true;
  try {
    await readAll();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-4xl">
    <PageHeader title="Notifications">
      <button v-if="unread" type="button" class="btn" :disabled="busy" @click="markAll"><NavIcon name="check" :size="16" />Mark all read</button>
    </PageHeader>

    <div class="nt-summary">
      <div class="nt-stat"><span class="nt-stat-num" :class="{ 'text-accent-ink': unread }">{{ unread }}</span><span class="nt-stat-label">Unread</span></div>
      <div class="nt-stat"><span class="nt-stat-num">{{ today }}</span><span class="nt-stat-label">Today</span></div>
      <div class="nt-stat"><span class="nt-stat-num">{{ items.length }}</span><span class="nt-stat-label">Last 100 kept</span></div>
    </div>

    <div class="lt-views mb-4">
      <div class="lt-strip" role="group" aria-label="Show">
        <button type="button" class="lt-tab" :aria-pressed="view === 'all'" @click="view = 'all'">All <span class="lt-count-pill">{{ items.length }}</span></button>
        <button type="button" class="lt-tab" :aria-pressed="view === 'unread'" @click="view = 'unread'">Unread <span class="lt-count-pill">{{ unread }}</span></button>
        <button v-for="[k, c] in kinds" :key="k" type="button" class="lt-tab" :aria-pressed="view === k" @click="view = k">{{ noticeKind(k).label }} <span class="lt-count-pill">{{ c }}</span></button>
      </div>
    </div>

    <StateBlock
      :loading="loading"
      :error="loaded ? null : error"
      :empty="!shown.length"
      :empty-title="view === 'unread' ? 'You are all caught up' : 'No notifications'"
      :empty-text="view === 'unread' ? 'Nothing unread. New assignments and reviews will appear here.' : 'Assignments, reviews and other steps that need you are listed here.'"
      @retry="load"
    >
      <div class="space-y-5">
        <section v-for="g in groups" :key="g.label" :aria-labelledby="`nt-${g.label}`">
          <h2 :id="`nt-${g.label}`" class="nt-group">{{ g.label }} <span class="font-normal text-ink-3">· {{ g.items.length }}</span></h2>
          <ul class="nt-card">
            <li v-for="n in g.items" :key="n.id">
              <RouterLink :to="n.link || '/app'" class="nt-row" :data-unread="!n.read_at || undefined">
                <span class="nt-icon"><NavIcon :name="noticeKind(n.record_kind).icon" :size="17" /></span>
                <span class="min-w-0 flex-1">
                  <span class="block text-[14px] leading-snug" :class="n.read_at ? 'text-ink-2' : 'font-medium text-ink'"><span v-if="!n.read_at" class="sr-only">Unread: </span>{{ n.title }}</span>
                  <span class="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
                    <span class="nt-kind">{{ noticeKind(n.record_kind).label }}</span>
                    <time :datetime="n.created_at" :title="dateTime(n.created_at)">{{ ago(n.created_at) }}</time>
                  </span>
                </span>
                <span class="hidden shrink-0 text-[12px] text-ink-3 tnum sm:block">{{ dateTime(n.created_at) }}</span>
                <span class="nt-dot" :class="{ 'opacity-0': n.read_at }" aria-hidden="true" />
                <NavIcon name="chevron" :size="16" class="shrink-0 text-ink-3" />
              </RouterLink>
            </li>
          </ul>
        </section>
        <div v-if="shown.length > limit" class="flex flex-col items-center gap-1 pt-1">
          <button type="button" class="btn" @click="limit += PAGE">Show more</button>
          <p class="text-[12px] text-ink-3">Showing {{ limit }} of {{ shown.length }}</p>
        </div>
      </div>
    </StateBlock>
  </div>
</template>

<style scoped>
.nt-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-bottom: 1.25rem;
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}
.nt-stat { display: flex; flex-direction: column; gap: 0.125rem; padding: 0.875rem 1.25rem; }
.nt-stat + .nt-stat { border-left: 1px solid var(--color-line); }
.nt-stat-num { font-size: 1.5rem; line-height: 1.2; font-weight: 600; color: var(--color-ink); font-variant-numeric: tabular-nums; }
.nt-stat-label { font-size: 12.5px; color: var(--color-ink-3); }
.nt-group { margin: 0 0 0.5rem 0.25rem; font-size: 12.5px; font-weight: 600; color: var(--color-ink-2); }
.nt-card {
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}
.nt-card > li + li { border-top: 1px solid var(--color-line); }
.nt-row { display: flex; align-items: center; gap: 0.875rem; padding: 0.875rem 1.125rem; transition: background-color 120ms; }
.nt-row:hover { background: var(--color-canvas); }
.nt-row[data-unread] { background: color-mix(in srgb, var(--color-accent-soft) 40%, transparent); }
.nt-row[data-unread]:hover { background: var(--color-accent-soft); }
.nt-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  align-self: flex-start;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 0.625rem;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-ink-2);
}
.nt-row[data-unread] .nt-icon { border-color: color-mix(in srgb, var(--color-accent) 30%, transparent); color: var(--color-accent-ink); }
.nt-kind { border-radius: 5px; border: 1px solid var(--color-line-strong); padding: 0 0.375rem; font-size: 11px; line-height: 16px; font-weight: 500; color: var(--color-ink-2); }
.nt-dot { width: 0.5rem; height: 0.5rem; flex-shrink: 0; border-radius: 9999px; background: var(--color-accent); }
@media (max-width: 639px) {
  .nt-stat { padding: 0.75rem 0.875rem; }
  .nt-stat-num { font-size: 1.25rem; }
  .nt-row { padding: 0.75rem 0.875rem; gap: 0.75rem; }
}
</style>
