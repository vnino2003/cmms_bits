<script setup lang="ts">
/*
 * One toolbar for every list page (docs/17 §2.1):
 *   views  — a single underline tab strip with live counts; rarer views sit under "More"
 *   bar    — search, compact filter dropdowns and sort (slot "filters"), result count
 *   chips  — active filters, each removable, plus "Clear all"
 * On phones the strip scrolls sideways and the filters move into a bottom sheet behind one
 * "Filters" button. The filter controls are rendered once (no duplicate labels for tests or
 * screen readers); CSS only changes where they are shown.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

export interface ListView { key: string; label: string; count?: number | null; /** Rarely used: listed under More. */ more?: boolean }
export interface ListChip { key: string; label: string }

const props = withDefaults(
  defineProps<{
    views?: ListView[];
    view?: string;
    /** How many views stay in the strip; the rest go under "More" (the active one is always shown). */
    primary?: number;
    search?: string;
    placeholder?: string;
    searchLabel?: string;
    total?: number | null;
    noun?: string;
    chips?: ListChip[];
    /** Many filters: show them in a Filters popover on desktop too (always a sheet on phones). */
    popover?: boolean;
  }>(),
  { views: () => [], primary: 5, placeholder: 'Search…', total: null, noun: 'results', chips: () => [] },
);
const emit = defineEmits<{ 'update:view': [string]; 'update:search': [string]; remove: [string]; clear: [] }>();

const flagged = computed(() => props.views.some((v) => v.more));
const shown = computed(() => (flagged.value ? props.views.filter((v) => !v.more) : props.views.slice(0, props.primary)));
const more = computed(() => (flagged.value ? props.views.filter((v) => v.more) : props.views.slice(props.primary)));
const activeInMore = computed(() => more.value.find((v) => v.key === props.view));
const moreOpen = ref(false);
const sheet = ref(false);
const pick = (k: string) => {
  moreOpen.value = false;
  emit('update:view', k);
};
const close = (e: Event) => {
  if (!(e.target as HTMLElement).closest?.('.lt-more')) moreOpen.value = false;
};
watch(moreOpen, (o) => (o ? document.addEventListener('click', close) : document.removeEventListener('click', close)));
onBeforeUnmount(() => document.removeEventListener('click', close));
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    moreOpen.value = false;
    sheet.value = false;
  }
};
// Keep the active view visible when the strip scrolls sideways (phones).
const strip = ref<HTMLElement | null>(null);
const reveal = () => void nextTick(() => strip.value?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
onMounted(reveal);
watch(() => [props.view, props.views.map((v) => `${v.key}:${v.count ?? ''}`).join()], reveal);
const fmt = (n?: number | null) => (n == null ? '' : n > 999 ? '999+' : String(n));
</script>

<template>
  <div class="lt no-print" :class="{ 'lt--popover': popover }" @keydown="onKey">
    <div v-if="views.length" class="lt-views">
      <nav ref="strip" class="lt-strip" aria-label="Views">
        <button v-for="v in shown" :key="v.key" type="button" class="lt-tab" :aria-pressed="view === v.key" @click="pick(v.key)">
          {{ v.label }}<span v-if="v.count != null" class="lt-count-pill" :aria-label="`${v.count} records`">{{ fmt(v.count) }}</span>
        </button>
        <button v-if="activeInMore" type="button" class="lt-tab" aria-pressed="true">
          {{ activeInMore.label }}<span v-if="activeInMore.count != null" class="lt-count-pill">{{ fmt(activeInMore.count) }}</span>
        </button>
      </nav>
      <div v-if="more.length" class="lt-more">
        <button type="button" class="lt-tab" :aria-expanded="moreOpen" aria-haspopup="true" @click="moreOpen = !moreOpen">
          More <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
        </button>
        <div v-if="moreOpen" class="lt-menu" role="menu">
          <button v-for="v in more" :key="v.key" type="button" role="menuitemradio" :aria-checked="view === v.key" class="lt-menu-item" @click="pick(v.key)">
            <span>{{ v.label }}</span><span v-if="v.count != null" class="lt-count-pill">{{ fmt(v.count) }}</span>
          </button>
        </div>
      </div>
    </div>

    <div class="lt-bar">
      <input v-if="search !== undefined" :value="search" type="search" class="lt-search" :placeholder="placeholder" :aria-label="searchLabel ?? placeholder" @input="emit('update:search', ($event.target as HTMLInputElement).value)" />
      <button v-if="$slots.filters" type="button" class="lt-filters-btn" :aria-expanded="sheet" @click="sheet = true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
        Filters<span v-if="chips.length" class="lt-count-pill">{{ chips.length }}</span>
      </button>
      <div v-if="$slots.filters" class="lt-filters" :class="{ open: sheet }" :role="sheet ? 'dialog' : undefined" :aria-label="sheet ? 'Filters' : undefined">
        <div class="lt-sheet-head"><strong>{{ popover ? 'Filters' : 'Filters and sort' }}</strong><button type="button" class="btn btn-primary h-8!" @click="sheet = false">Done</button></div>
        <slot name="filters" />
      </div>
      <span v-if="total != null" class="lt-total" aria-live="polite">{{ total }} {{ noun }}</span>
      <slot name="actions" />
    </div>
    <div v-if="sheet" class="lt-backdrop" aria-hidden="true" @click="sheet = false" />

    <div v-if="chips.length" class="lt-chips" aria-label="Active filters">
      <button v-for="c in chips" :key="c.key" type="button" class="lt-chip" :aria-label="`Remove filter ${c.label}`" @click="emit('remove', c.key)">
        {{ c.label }}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
      <button type="button" class="lt-clear" @click="emit('clear')">Clear all</button>
    </div>
  </div>
</template>
