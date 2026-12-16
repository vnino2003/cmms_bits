<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';

/*
 * "Go to" palette (Ctrl/⌘ K, or the one search control in the top bar). Lists only the pages and
 * actions the person's own navigation already offers; it grants nothing — the router guard and the
 * server still decide access. Combobox pattern: typing filters, ↑/↓ moves, Enter opens, Escape
 * closes and returns focus to where it was.
 */
export interface PaletteItem { to: string; label: string; icon: string; group: string; hint?: string }
const props = defineProps<{ open: boolean; items: PaletteItem[] }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const q = ref('');
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
let previous: Element | null = null;

const results = computed(() => {
  const t = q.value.trim().toLowerCase();
  if (!t) return props.items;
  return props.items.filter((i) => `${i.label} ${i.group} ${i.hint ?? ''}`.toLowerCase().includes(t));
});
watch(results, () => (active.value = 0));
watch(
  () => props.open,
  async (o) => {
    if (o) {
      previous = document.activeElement;
      q.value = '';
      active.value = 0;
      await nextTick();
      input.value?.focus();
    } else (previous as HTMLElement | null)?.focus?.();
  },
);
function go(i: PaletteItem | undefined) {
  if (!i) return;
  emit('close');
  // Land focus on the page content, so keyboard and screen-reader users start from the new page.
  void router.push(i.to).then(() => setTimeout(() => document.getElementById('workspace-main')?.focus({ preventScroll: true }), 50));
}
function onKey(e: KeyboardEvent) {
  const n = results.value.length;
  if (e.key === 'ArrowDown' && n) {
    e.preventDefault();
    active.value = (active.value + 1) % n;
  } else if (e.key === 'ArrowUp' && n) {
    e.preventDefault();
    active.value = (active.value - 1 + n) % n;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    go(results.value[active.value]);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
  } else if (e.key === 'Tab') e.preventDefault(); // one focusable control: keep focus in the dialog
  void nextTick(() => document.getElementById(`cmd-opt-${active.value}`)?.scrollIntoView({ block: 'nearest' }));
}
/** Group headers are shown when the list is not filtered. */
const showGroup = (n: number) => !q.value.trim() && (n === 0 || results.value[n - 1]?.group !== results.value[n]?.group);
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog">
      <div v-if="open" class="fixed inset-0 z-[70] flex items-start justify-center bg-ink/25 px-3 pt-[10vh] sm:px-4" @mousedown.self="emit('close')">
        <div class="dialog-panel w-full max-w-lg overflow-hidden rounded-xl border border-line bg-surface shadow-pop" role="dialog" aria-modal="true" aria-label="Go to a page">
          <div class="flex items-center gap-2.5 border-b border-line px-3.5">
            <span class="text-ink-3"><NavIcon name="search" :size="18" /></span>
            <input
              ref="input"
              v-model="q"
              class="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
              placeholder="Go to a page or action…"
              role="combobox"
              aria-expanded="true"
              aria-controls="cmd-list"
              aria-autocomplete="list"
              :aria-activedescendant="results.length ? `cmd-opt-${active}` : undefined"
              @keydown="onKey"
            />
            <kbd class="hidden rounded border border-line bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink-3 sm:inline">Esc</kbd>
          </div>
          <ul id="cmd-list" role="listbox" aria-label="Pages and actions" class="max-h-[56vh] overflow-y-auto p-1.5">
            <template v-for="(i, n) in results" :key="i.to + i.label">
              <li v-if="showGroup(n)" role="presentation" class="px-2.5 pt-2.5 pb-1 text-[11.5px] font-medium text-ink-3">{{ i.group }}</li>
              <li
                :id="`cmd-opt-${n}`"
                role="option"
                :aria-selected="n === active"
                class="flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-[14px]"
                :class="n === active ? 'bg-accent-soft text-accent-ink' : 'text-ink-2'"
                @mousemove="active = n"
                @click="go(i)"
              >
                <NavIcon :name="i.icon" :size="18" />
                <span class="min-w-0 flex-1 truncate">{{ i.label }}</span>
                <span v-if="q.trim()" class="shrink-0 text-[12px] text-ink-3">{{ i.group }}</span>
              </li>
            </template>
            <li v-if="!results.length" class="px-3 py-6 text-center text-[13.5px] text-ink-3">Nothing matches “{{ q }}”.</li>
          </ul>
          <p class="hidden gap-4 border-t border-line bg-canvas px-3.5 py-2 text-[12px] text-ink-3 sm:flex"><span>↑ ↓ move</span><span>Enter open</span><span class="ml-auto">Only pages your responsibilities include</span></p>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
