import { ref, watch } from 'vue';

/**
 * App-wide feedback for actions (docs/29 §15): an app may register one handler, e.g. the staff workspace shows a
 * toast for every success message and every error. Apps that register nothing (the public site) are unchanged.
 */
type Feedback = (tone: 'ok' | 'bad', text: string) => void;
let feedback: Feedback | null = null;
export function onActionFeedback(fn: Feedback) {
  feedback = fn;
}

/** Small helper: loading/error state around one async action; returns true on success. */
export function useAction() {
  const busy = ref(false);
  const error = ref<string | null>(null);
  const ok = ref<string | null>(null);
  // Success messages may also be set by the page after run() (e.g. one that depends on the response).
  watch(ok, (t) => t && feedback?.('ok', t));
  watch(error, (t) => t && feedback?.('bad', t));
  async function run(fn: () => Promise<unknown>, success?: string): Promise<boolean> {
    busy.value = true;
    error.value = null;
    ok.value = null;
    try {
      await fn();
      // A message set inside fn (e.g. one that depends on the response) is kept unless one is passed here.
      if (success !== undefined) ok.value = success;
      return true;
    } catch (e) {
      error.value = (e as Error).message;
      return false;
    } finally {
      busy.value = false;
    }
  }
  return { busy, error, ok, run };
}
