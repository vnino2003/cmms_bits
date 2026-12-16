import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface Toast {
  id: number;
  tone: 'ok' | 'bad' | 'info';
  text: string;
  /** Optional heading instead of the tone's default (e.g. "New notification"). */
  title?: string;
  /** Optional action, e.g. open the record a notification is about. */
  action?: { label: string; run: () => void };
}

export const useToast = defineStore('toast', () => {
  const toasts = ref<Toast[]>([]);
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let n = 0;

  function schedule(id: number, ms: number) {
    timers.set(id, setTimeout(() => dismiss(id), ms));
  }
  function push(text: string, tone: Toast['tone'] = 'ok', extra: Pick<Toast, 'title' | 'action'> = {}) {
    if (toasts.value.at(-1)?.text === text) return;
    const id = ++n;
    toasts.value.push({ id, tone, text, ...extra });
    if (toasts.value.length > 3) dismiss(toasts.value[0]!.id);
    schedule(id, tone === 'bad' ? 7000 : extra.action ? 6500 : 4000);
  }
  function dismiss(id: number) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }
  function hold(id: number) {
    clearTimeout(timers.get(id));
  }
  function release(id: number) {
    if (toasts.value.some((t) => t.id === id)) schedule(id, 2000);
  }
  return { toasts, push, dismiss, hold, release, ok: (t: string) => push(t, 'ok'), error: (t: string) => push(t, 'bad'), info: (t: string) => push(t, 'info') };
});
