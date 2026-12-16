<script setup lang="ts">
import { REQUEST_STATUSES } from '@bsp/shared';
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import UiButton from '@bsp/ui/components/ui/UiButton.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import { dateTime, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

const s = useSession();
const status = ref('');
const counts = ref<Record<string, number>>({});
const items = ref<any[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
async function load() {
  error.value = null;
  try {
    const r = await api.get<any>(`/requests?status=${status.value}`);
    items.value = r.items;
    counts.value = r.counts ?? {};
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
const { search, page, sort, pageSize, filtered, paged } = useList(items, {
  fields: ['number', 'description', 'client_name', 'site_name', 'requester_name', 'channel'],
  sorts: {
    newest: byText((r: any) => r.created_at, -1),
    oldest: byText((r: any) => r.created_at),
    client: byText((r: any) => r.client_name),
  },
});
syncQuery({ status, q: search, sort, page });
onMounted(load);
watch(status, () => void load());
const RARE = new Set(['completed', 'declined', 'withdrawn']);
const views = computed(() => [
  { key: '', label: 'All', count: Object.values(counts.value).reduce((a, b) => a + b, 0) },
  ...REQUEST_STATUSES.map((st) => ({ key: st, label: label(st), count: counts.value[st] ?? 0, more: RARE.has(st) })),
]);
// Who acts next on a request in each status (the request itself; individual jobs carry their own owners).
const NEXT: Record<string, [string, string] | null> = {
  submitted: ['Triage and confirm scope', 'Coordinator'],
  needs_clarification: ['Answer the clarification', 'Client requester'],
  scoped: ['Prepare the quotation or agreement basis', 'Coordinator'],
  in_delivery: ['Follow its jobs to closure', 'Each job has its own owner'],
  completed: null,
  declined: null,
  withdrawn: null,
};
</script>
<template>
  <div class="mx-auto max-w-6xl">
    <PageHeader title="Service requests">
      <UiButton v-if="s.hasAuthority('requester') || s.can('requests.manage')" to="/requests/new" variant="primary">New request</UiButton>
    </PageHeader>
    <ListToolbar v-model:view="status" v-model:search="search" :views="views" placeholder="Number, client, site, requester…" search-label="Search requests" :total="loading ? null : filtered.length" noun="requests">
      <template #filters>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="newest">Sort: newest</option><option value="oldest">Sort: oldest</option><option v-if="s.isProvider" value="client">Sort: client</option></select>
      </template>
    </ListToolbar>
    <StateBlock :loading="loading" :error="error" :empty="!filtered.length" :empty-title="search || status ? 'No request matches' : 'No requests yet'" @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead>
            <tr><th>Number</th><th v-if="s.isProvider">Client</th><th>Site</th><th>Requester / channel</th><th class="text-right">Units</th><th>Status</th><th>Next</th><th>Received</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in paged" :key="r.id">
              <td class="col-text"><RouterLink class="link font-mono font-medium" :to="`/requests/${r.id}`">{{ r.number }}</RouterLink><span class="sub clamp-1 max-w-72" :title="r.description">{{ r.description }}</span></td>
              <td v-if="s.isProvider" class="col-name">{{ r.client_name }}</td>
              <td class="col-name">{{ r.site_name }}</td>
              <td class="col-name">{{ r.requester_name }}<span class="sub">{{ label(r.channel) }}</span></td>
              <td class="col-num">{{ r.line_count }}</td>
              <td class="col-status"><Badge :value="r.status" /></td>
              <td class="min-w-40"><span v-if="NEXT[r.status]" class="cell-2"><span class="text-[13px] text-ink">{{ NEXT[r.status]![0] }}</span><span>{{ NEXT[r.status]![1] }}</span></span><span v-else class="text-ink-3">—</span></td>
              <td class="col-date">{{ dateTime(r.created_at) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
    </StateBlock>
  </div>
</template>
