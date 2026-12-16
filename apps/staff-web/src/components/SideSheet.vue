<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

/*
 * Side sheet (docs/29 §15): a panel from the right for reading or editing one item without leaving the list
 * (full screen on phones). Escape or the backdrop closes it; focus stays inside while open and returns after.
 */
const props = defineProps<{ open: boolean; title: string; eyebrow?: string; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
let previous: Element | null = null;

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
  if (e.key === 'Tab' && panel.value) {
    const list = [...panel.value.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
    if (!list.length) return;
    const first = list[0]!;
    const last = list[list.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      last.focus();
      e.preventDefault();
    } else if (!e.shiftKey && document.activeElement === last) {
      first.focus();
      e.preventDefault();
    }
  }
}
watch(
  () => props.open,
  async (open) => {
    if (open) {
      previous = document.activeElement;
      document.addEventListener('keydown', onKey);
      document.body.style.overflow = 'hidden';
      await nextTick();
      panel.value?.focus({ preventScroll: true });
    } else {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      (previous as HTMLElement | null)?.focus?.();
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
  document.body.style.overflow = '';
});
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet">
      <div v-if="open" class="fixed inset-0 z-50 flex justify-end bg-ink/30" @mousedown.self="emit('close')">
        <section
          ref="panel"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          tabindex="-1"
          data-side="right"
          class="sheet-panel flex h-full w-full flex-col bg-surface shadow-pop outline-none"
          :class="wide ? 'sm:max-w-[52rem]' : 'sm:max-w-[36rem]'"
        >
          <header class="flex items-start gap-3 border-b border-line px-5 py-4 sm:px-6">
            <div class="min-w-0 flex-1">
              <p v-if="eyebrow" class="text-[12.5px] text-ink-3">{{ eyebrow }}</p>
              <h2 class="text-[17px] leading-snug font-semibold tracking-[-0.01em] text-ink">{{ title }}</h2>
              <slot name="meta" />
            </div>
            <button type="button" class="-mr-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close" @click="emit('close')">
              <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
            </button>
          </header>
          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6"><slot /></div>
          <footer v-if="$slots.footer" class="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas px-5 py-3 sm:px-6"><slot name="footer" /></footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
