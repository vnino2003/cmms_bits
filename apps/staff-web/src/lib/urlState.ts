import { nextTick, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

/**
 * Keeps list state (view, search, filters, sort, page) in the URL so a list can be shared,
 * reloaded and navigated back to as it was. A value equal to its default is left out of the URL.
 * Only the given keys are written; other query keys are kept. Values are plain strings/numbers
 * shown in the page itself, never used to build a redirect.
 */
export function syncQuery(refs: Record<string, Ref<string> | Ref<number>>) {
  const route = useRoute();
  const router = useRouter();
  const defaults = Object.fromEntries(Object.entries(refs).map(([k, r]) => [k, r.value]));
  const read = (k: string) => {
    const v = route.query[k];
    return typeof v === 'string' ? v : undefined;
  };
  for (const [k, r] of Object.entries(refs)) {
    const v = read(k);
    if (v === undefined || k === 'page') continue;
    (r as Ref<string | number>).value = typeof defaults[k] === 'number' ? Number(v) || (defaults[k] as number) : v;
  }
  // The page is restored after the other values: changing the search or sort resets it to 1.
  const page = read('page');
  if (refs.page && page) void nextTick(() => ((refs.page as Ref<number>).value = Math.max(1, Number(page) || 1)));
  watch(
    () => Object.values(refs).map((r) => r.value),
    () => {
      const query: Record<string, string | undefined> = { ...(route.query as Record<string, string>) };
      for (const [k, r] of Object.entries(refs)) query[k] = r.value === defaults[k] || r.value === '' ? undefined : String(r.value);
      void router.replace({ query });
    },
  );
}
