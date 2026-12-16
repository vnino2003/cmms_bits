/**
 * docs/35 — navigation context for opening jobs from a list (SR workspace, a Jobs queue, the technician's visit list).
 * The list that was on screen (its order and filters) is kept for this browser tab, so the job page can offer
 * previous / next and a way back to exactly that list. Only job ids and an in-app path are stored (sessionStorage);
 * the back path is always an internal route (never a URL from the query).
 */
export interface JobNavContext {
  /** Job ids in the order shown. */
  ids: string[];
  /** Job numbers, for the previous/next labels. */
  numbers: Record<string, string>;
  /** Internal path (with its query) of the list, e.g. /requests/…#planning or /jobs?queue=review&q=… */
  back: string;
  /** What the list is, e.g. "SR-2026-00004" or "Jobs · Awaiting review". */
  label: string;
}

const KEY = 'bsp.jobNav';

export function setJobNav(ctx: JobNavContext) {
  if (!ctx.back.startsWith('/') || ctx.back.startsWith('//')) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...ctx, ids: ctx.ids.slice(0, 500) }));
  } catch {
    /* storage full or blocked: navigation simply has no context */
  }
}

export function jobNavFor(jobId: string): (JobNavContext & { index: number; prev: string | null; next: string | null }) | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const ctx = JSON.parse(raw) as JobNavContext;
    const index = ctx.ids.indexOf(jobId);
    if (index < 0 || typeof ctx.back !== 'string' || !ctx.back.startsWith('/') || ctx.back.startsWith('//')) return null;
    return { ...ctx, index, prev: ctx.ids[index - 1] ?? null, next: ctx.ids[index + 1] ?? null };
  } catch {
    return null;
  }
}

/** The current route as an internal path (for `back`). */
export const herePath = () => `${location.pathname}${location.search}${location.hash}`;
