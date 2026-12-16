<script setup lang="ts">
import { QUOTE_REV_STATUSES } from '@bsp/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import { date, label, peso, today } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

const s = useSession();
const status = ref('');
const all = ref<any[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
async function load() {
  error.value = null;
  try {
    all.value = (await api.get<any>('/quotations')).items;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const items = computed(() => (status.value ? all.value.filter((q) => q.status === status.value) : all.value));
const { search, page, sort, pageSize, filtered, paged } = useList(items, {
  fields: ['number', 'client_name', 'request_number', 'status'],
  sorts: { newest: byText((q: any) => q.issued_at ?? '', -1), validity: byText((q: any) => q.valid_until ?? '9999'), client: byText((q: any) => q.client_name) },
});
syncQuery({ status, q: search, sort, page });
// Views by status of the latest revision; counts come from the loaded (already scoped) list.
const PRIMARY = new Set(['draft', 'pending_internal_approval', 'issued', 'accepted']);
const views = computed(() => {
  const n = (st: string) => all.value.filter((q) => q.status === st).length;
  return [
    { key: '', label: 'All', count: all.value.length },
    ...QUOTE_REV_STATUSES.filter((x) => s.isProvider || !['draft', 'pending_internal_approval'].includes(x)).map((st) => ({
      key: st,
      label: st === 'issued' ? 'Awaiting client' : st === 'pending_internal_approval' ? 'Pending approval' : label(st),
      count: n(st),
      more: !PRIMARY.has(st),
    })),
  ];
});
const t = today();
const soon = (q: any) => q.status === 'issued' && q.valid_until && q.valid_until <= new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10) && q.valid_until >= t;
const NEXT: Record<string, string> = {
  draft: 'Coordinator: complete and submit/issue',
  pending_internal_approval: 'Approver: internal approval',
  issued: 'Client approver: decide',
  revision_requested: 'Coordinator: prepare a revision',
  accepted: 'Operations: schedule the authorized jobs',
  declined: '—',
  expired: 'Coordinator: re-issue if still wanted',
  superseded: '—',
};
</script>
<template>
  <div class="mx-auto max-w-6xl">
    <PageHeader title="Quotations" />
    <ListToolbar v-model:view="status" v-model:search="search" :views="views" placeholder="Number, client, request…" search-label="Search quotations" :total="loading ? null : filtered.length" noun="quotations">
      <template #filters>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="newest">Sort: recently issued</option><option value="validity">Sort: validity ending</option><option v-if="s.isProvider" value="client">Sort: client</option></select>
      </template>
    </ListToolbar>
    <StateBlock :loading="loading" :error="error" :empty="!filtered.length" :empty-title="search || status ? 'No quotation matches' : 'No quotations yet'" @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead><tr><th>Number</th><th v-if="s.isProvider">Client</th><th>Request</th><th>Latest revision</th><th class="text-right">Total (VAT incl.)</th><th>Valid until</th><th v-if="s.isProvider">Next</th></tr></thead>
          <tbody>
            <tr v-for="q in paged" :key="q.id">
              <td class="col-id"><RouterLink class="link font-mono font-medium" :to="`/quotations/${q.id}`">{{ q.number }}</RouterLink><span v-if="q.is_variation" class="sub">variation</span></td>
              <td v-if="s.isProvider" class="col-name">{{ q.client_name }}</td>
              <td class="font-mono text-[13px]">{{ q.request_number }}</td>
              <td class="col-status">Rev {{ q.rev_no }} <Badge :value="q.status" /></td>
              <td class="col-num">{{ peso(q.total_cents) }}</td>
              <td class="col-date">{{ date(q.valid_until) }}<span v-if="soon(q)" class="sub text-warn">expires soon</span></td>
              <td v-if="s.isProvider" class="text-[12.5px] text-ink-2">{{ NEXT[q.status] ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
    </StateBlock>
  </div>
</template>
