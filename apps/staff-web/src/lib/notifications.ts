import { computed, ref } from 'vue';
import { api } from '@bsp/ui/api';

/*
 * One shared copy of the person's notifications: the top-bar bell, its dropdown and the
 * Notifications page read the same list, so marking all read updates every one of them.
 */
export interface Notice {
  id: string;
  title: string;
  link: string;
  record_kind: string;
  created_at: string;
  read_at: string | null;
}
const items = ref<Notice[]>([]);
const unread = ref(0);
const loaded = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
/* New-arrival detection: ids seen on earlier loads; the first load only remembers (no toasts for the backlog). */
const seen = new Set<string>();
let primed = false;
let onNew: ((fresh: Notice[]) => void) | null = null;

async function load() {
  loading.value = true;
  try {
    const r = await api.get<{ items: Notice[]; unread: number }>('/notifications');
    items.value = r.items ?? [];
    const fresh = items.value.filter((x) => !x.read_at && !seen.has(x.id));
    for (const x of items.value) seen.add(x.id);
    if (primed && fresh.length) onNew?.(fresh);
    primed = true;
    unread.value = r.unread ?? items.value.filter((n) => !n.read_at).length;
    error.value = null;
    loaded.value = true;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
async function readAll() {
  await api.post('/notifications/read-all');
  await load();
}
export function useNotifications() {
  return { items, unread, loaded, loading, error, load, readAll, onArrival: (fn: (fresh: Notice[]) => void) => (onNew = fn), recent: computed(() => items.value.slice(0, 6)) };
}

/** What kind of record a notice is about, with its nav icon. */
export const NOTICE_KIND: Record<string, { label: string; icon: string }> = {
  job: { label: 'Job', icon: 'workorders' },
  request: { label: 'Request', icon: 'requests' },
  document: { label: 'Document', icon: 'documents' },
  unit_movement: { label: 'Equipment', icon: 'equipment' },
  procedure_request: { label: 'Checklist', icon: 'checklists' },
  procedure: { label: 'Checklist', icon: 'checklists' },
  quotation: { label: 'Quotation', icon: 'quotations' },
  inquiry: { label: 'Inquiry', icon: 'inbox' },
  complaint: { label: 'Concern', icon: 'complaints' },
  visit: { label: 'Visit', icon: 'visits' },
  training_booking: { label: 'Training', icon: 'training' },
};
export const noticeKind = (k: string) => NOTICE_KIND[k] ?? { label: 'Update', icon: 'bell' };

/** "2h ago", "Yesterday", "3 Dec". */
export function ago(iso: string, now = Date.now()) {
  const t = new Date(iso).getTime();
  const m = Math.round((now - t) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'Yesterday';
  if (d < 7) return `${d}d ago`;
  return new Date(t).toLocaleDateString('en-PH', { day: 'numeric', month: 'short' });
}
/** Today / Yesterday / This week / Earlier, for grouping the full list. */
export function dayGroup(iso: string, now = new Date()) {
  const d = new Date(iso);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= start) return 'Today';
  if (t >= start - 86400000) return 'Yesterday';
  if (t >= start - 6 * 86400000) return 'This week';
  return 'Earlier';
}
