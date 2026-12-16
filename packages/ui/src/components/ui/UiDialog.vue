<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{ open: boolean; title: string; description?: string; wide?: boolean }>();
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
      const body = panel.value?.querySelector<HTMLElement>('.dialog-body');
      (body?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]):not([type=file]), textarea, select') ?? panel.value)?.focus({ preventScroll: true });
    } else {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      (previous as HTMLElement | null)?.focus?.();
    }
  },
);
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
  document.body.style.overflow = '';
});
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog">
      <div v-if="open" class="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-6" @mousedown.self="emit('close')">
        <div
          ref="panel"
          role="dialog"
          tabindex="-1"
          aria-modal="true"
          :aria-label="title"
          class="dialog-panel flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-pop sm:rounded-xl"
          :class="wide ? 'sm:max-w-2xl' : 'sm:max-w-md'"
        >
          <div class="flex justify-center pt-2 sm:hidden" aria-hidden="true"><span class="h-1 w-9 rounded-full bg-line-strong" /></div>
          <div class="flex shrink-0 items-start gap-3 border-b border-line px-5 pt-3 pb-4 sm:pt-4">
            <div class="min-w-0 flex-1">
              <h2 class="text-[16px] font-semibold tracking-[-0.01em]">{{ title }}</h2>
              <p v-if="description" class="mt-1 text-[13.5px] text-ink-3">{{ description }}</p>
            </div>
            <button type="button" class="-mt-1 -mr-2 grid size-8 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close" @click="emit('close')">
              <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
            </button>
          </div>
          <!-- docs/34 §7: header and actions stay in view; only the content scrolls. -->
          <div v-if="$slots.default" class="dialog-body min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"><slot /></div>
          <div v-if="$slots.footer" class="dialog-footer flex shrink-0 flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-3 sm:rounded-b-xl sm:flex-row sm:justify-end">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
