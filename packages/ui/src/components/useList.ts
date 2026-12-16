import { computed, ref, watch, type Ref } from 'vue';

/**
 * Search, sort and pagination over a loaded list (the API already returns the caller's scoped
 * rows, newest first, capped at a few hundred). Pure presentation: it never widens what the
 * server returned.
 */
export function useList<T extends Record<string, any>>(items: Ref<T[]>, opts: { fields: (keyof T | ((r: T) => string))[]; pageSize?: number; sorts?: Record<string, (a: T, b: T) => number> }) {
  const search = ref('');
  const page = ref(1);
  const sort = ref(Object.keys(opts.sorts ?? {})[0] ?? '');
  const pageSize = opts.pageSize ?? 25;
  const filtered = computed(() => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let rows = items.value;
    if (words.length)
      rows = rows.filter((r) => {
        const hay = opts.fields.map((f) => (typeof f === 'function' ? f(r) : String(r[f] ?? ''))).join(' ').toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    const cmp = opts.sorts?.[sort.value];
    return cmp ? [...rows].sort(cmp) : rows;
  });
  const paged = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize));
  watch([search, sort], () => (page.value = 1));
  // A changed result set starts again at page 1; the first load keeps a page restored from the URL (if it exists).
  watch(
    () => items.value,
    (now, before) => {
      if (before?.length) page.value = 1;
      else if ((page.value - 1) * pageSize >= now.length) page.value = 1;
    },
  );
  return { search, page, sort, pageSize, filtered, paged };
}

export const byText = <T>(f: (r: T) => string | null | undefined, dir = 1) => (a: T, b: T) => dir * String(f(a) ?? '').localeCompare(String(f(b) ?? ''));
