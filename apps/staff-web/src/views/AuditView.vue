<script setup lang="ts">
/*
 * Audit log as an investigation tool (docs/17 §5). Server-side filters (person, action, record type,
 * record number/ID, date range, free text) and pagination, all kept in the URL. Each entry links to its
 * record and expands to the data recorded with it (before/after where the event stored both).
 * Read-only: the log is append-only on the server; nothing here edits or deletes it. CSV export is
 * for audit readers and is itself recorded in the log.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { api, apiUrl } from '@bsp/ui/api';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { label } from '@bsp/ui/format';
import ListToolbar from '../components/list/ListToolbar.vue';
import { actionLabel, kindLabel, recordLink } from '../lib/history';
import { syncQuery } from '../lib/urlState';
import { useSession } from '../stores/session';

const s = useSession();
const q = ref('');
const actor = ref('');
const action = ref('');
const kind = ref('');
const record = ref('');
const from = ref('');
const to = ref('');
const page = ref(1);
const PAGE = 50;
syncQuery({ q, actor, action, record_kind: kind, record, from, to, page });

const items = ref<any[]>([]);
const total = ref(0);
const loading = ref(true);
const error = ref<string | null>(null);
const facets = ref<{ kinds: string[]; actions: string[]; actors: { id: string; full_name: string }[] }>({ kinds: [], actions: [], actors: [] });
const open = ref<Set<number>>(new Set());

const params = computed(() => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ q: q.value, actor: actor.value, action: action.value, record_kind: kind.value, record: record.value, from: from.value, to: to.value })) if (v.trim()) p.set(k, v.trim());
  return p;
});
let seq = 0;
async function load() {
  const my = ++seq;
  error.value = null;
  try {
    const p = new URLSearchParams(params.value);
    p.set('page', String(page.value));
    p.set('page_size', String(PAGE));
    const r = await api.get<any>(`/admin/audit?${p}`);
    if (my !== seq) return;
    items.value = r.items;
    total.value = r.total;
  } catch (e) {
    if (my === seq) error.value = (e as Error).message;
  } finally {
    if (my === seq) loading.value = false;
  }
}
onMounted(async () => {
  void load();
  facets.value = await api.get('/admin/audit/facets').catch(() => facets.value);
});
let typing: ReturnType<typeof setTimeout> | null = null;
watch([q, record], () => {
  if (typing) clearTimeout(typing);
  typing = setTimeout(() => ((page.value = 1), void load()), 300);
});
watch([actor, action, kind, from, to], () => {
  page.value = 1;
  void load();
});
watch(page, () => void load());

const actorName = (id: string) => facets.value.actors.find((a) => a.id === id)?.full_name ?? 'Selected person';
const chips = computed(() =>
  [
    actor.value && { key: 'actor', label: `Person: ${actorName(actor.value)}` },
    action.value && { key: 'action', label: `Action: ${action.value.endsWith('.') ? `${action.value}*` : actionLabel(action.value)}` },
    kind.value && { key: 'kind', label: `Record type: ${kindLabel(kind.value)}` },
    record.value && { key: 'record', label: `Record: ${record.value}` },
    from.value && { key: 'from', label: `From ${from.value}` },
    to.value && { key: 'to', label: `To ${to.value}` },
  ].filter(Boolean) as { key: string; label: string }[],
);
const refs: Record<string, typeof q> = { actor, action, kind, record, from, to };
const remove = (k: string) => (refs[k]!.value = '');
const clear = () => {
  for (const r of Object.values(refs)) r.value = '';
  q.value = '';
};
const groups = computed(() => [...new Set(facets.value.actions.map((a) => a.split('.')[0]!))]);
const exportHref = computed(() => apiUrl(`/admin/audit/export.csv?${params.value}`));

const when = (v: string) => new Date(v).toLocaleString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: '2-digit' });
const time = (v: string) => new Date(v).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const toggle = (id: number) => {
  const n = new Set(open.value);
  n.has(id) ? n.delete(id) : n.add(id);
  open.value = n;
};
const show = (v: unknown) => (v == null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v));
const beforeAfter = (d: any) => (d && ('before' in d || 'after' in d) ? { before: d.before, after: d.after } : null);
const rest = (d: any) => Object.entries(d ?? {}).filter(([k]) => !['before', 'after'].includes(k));
</script>

<template>
  <div class="mx-auto max-w-6xl">
    <PageHeader title="Audit log" description="Append-only: entries cannot be edited or deleted. Times are Manila time.">
      <a v-if="s.can('audit.read')" class="btn" :href="exportHref" download>Export CSV</a>
    </PageHeader>

    <ListToolbar
      v-model:search="q"
      popover
      placeholder="Search the log…"
      search-label="Search the audit log"
      :total="loading ? null : total"
      noun="entries"
      :chips="chips"
      @remove="remove"
      @clear="clear"
    >
      <template #filters>
        <label class="lt-field">Person
          <select v-model="actor" class="lt-select"><option value="">Anyone</option><option v-for="a in facets.actors" :key="a.id" :value="a.id">{{ a.full_name }}</option></select>
        </label>
        <label class="lt-field">Action
          <select v-model="action" class="lt-select">
            <option value="">Any action</option>
            <optgroup v-for="g in groups" :key="g" :label="label(g)">
              <option :value="`${g}.`">All {{ label(g).toLowerCase() }} actions</option>
              <option v-for="a in facets.actions.filter((x) => x.startsWith(`${g}.`))" :key="a" :value="a">{{ actionLabel(a) }}</option>
            </optgroup>
          </select>
        </label>
        <label class="lt-field">Record type
          <select v-model="kind" class="lt-select"><option value="">Any type</option><option v-for="k in facets.kinds" :key="k" :value="k">{{ kindLabel(k) }}</option></select>
        </label>
        <label class="lt-field">Record number or ID
          <input v-model="record" class="lt-select bg-none! pr-2.5!" placeholder="e.g. JOB-2026-00019" />
        </label>
        <label class="lt-field">From
          <input v-model="from" type="date" class="lt-select bg-none! pr-2!" />
        </label>
        <label class="lt-field">To
          <input v-model="to" type="date" class="lt-select bg-none! pr-2!" />
        </label>
      </template>
    </ListToolbar>

    <StateBlock :loading="loading" :error="error" :empty="!items.length" empty-title="No audit entries" :empty-text="chips.length || q ? 'Nothing matches these filters.' : undefined" @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Record</th><th>Change / reason</th><th aria-label="Details"></th></tr></thead>
          <tbody>
            <template v-for="a in items" :key="a.id">
              <tr>
                <td class="col-date tnum">{{ when(a.at) }}<span class="sub">{{ time(a.at) }}</span></td>
                <td class="col-name">{{ a.actor ?? 'System' }}<span v-if="a.actor_roles?.length" class="sub">{{ a.actor_roles.map((r: string) => label(r)).join(', ') }}</span></td>
                <td class="col-text">{{ actionLabel(a.action) }}<span class="sub font-mono">{{ a.action }}</span></td>
                <td class="col-name">
                  <span class="text-ink-3">{{ kindLabel(a.record_kind) }}</span>
                  <RouterLink v-if="recordLink(a.link_kind, a.link_id, a.record_ref)" class="link block font-mono text-[12.5px]" :to="recordLink(a.link_kind, a.link_id, a.record_ref)!">{{ a.record_ref ?? 'Open record' }}</RouterLink>
                  <span v-else-if="a.record_ref" class="block font-mono text-[12.5px]">{{ a.record_ref }}</span>
                </td>
                <td class="col-text text-[13px]">
                  <span v-if="a.from || a.to" class="rhist-change"><template v-if="a.from">{{ label(a.from) }} → </template>{{ a.to ? label(a.to) : '' }}</span>
                  <span v-if="a.reason" class="clamp-2 text-ink-2" :title="a.reason">“{{ a.reason }}”</span>
                  <span v-if="!a.from && !a.to && !a.reason" class="text-ink-3">—</span>
                </td>
                <td class="col-actions" data-label=""><button type="button" class="btn h-8! px-2.5! text-[13px]!" :aria-expanded="open.has(a.id)" @click="toggle(a.id)">{{ open.has(a.id) ? 'Hide' : 'Details' }}</button></td>
              </tr>
              <tr v-if="open.has(a.id)" class="audit-detail">
                <td colspan="6" data-label="">
                  <div v-if="beforeAfter(a.data)" class="mb-2 grid gap-2 sm:grid-cols-2">
                    <div><p class="text-[12px] font-medium text-ink-3">Before</p><pre class="audit-pre">{{ show(beforeAfter(a.data)!.before) }}</pre></div>
                    <div><p class="text-[12px] font-medium text-ink-3">After</p><pre class="audit-pre">{{ show(beforeAfter(a.data)!.after) }}</pre></div>
                  </div>
                  <div v-if="rest(a.data).length" class="rhist-details"><dl class="mt-0!">
                    <template v-for="[k, v] in rest(a.data)" :key="k"><dt>{{ String(k).replace(/_/g, ' ') }}</dt><dd>{{ show(v) }}</dd></template>
                  </dl></div>
                  <p v-else-if="!beforeAfter(a.data)" class="text-[12.5px] text-ink-3">No further data was recorded with this entry.</p>
                  <p class="mt-1 text-[12px] text-ink-3">Entry #{{ a.id }} · record ID <span class="font-mono">{{ a.record_id ?? '—' }}</span></p>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="PAGE" :total="total" />
    </StateBlock>
  </div>
</template>

<style scoped>
.audit-detail td { background: var(--color-canvas, #f6f7f6); }
.audit-pre { margin: 0; max-height: 16rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; border-radius: 0.375rem; background: var(--color-sunken, #f1f3f1); padding: 0.5rem; font-size: 12px; }
</style>
