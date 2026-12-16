<script setup lang="ts">
import PdfLink from '../components/PdfLink.vue';
import HistoryButton from '../components/record/HistoryButton.vue';
import { DOC_KIND_LABEL, DOC_KINDS } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

const s = useSession();
const kind = ref('');
const status = ref('issued');
const items = ref<any[]>([]);
const loaded = ref(false);
const reasons = reactive<Record<string, string>>({});
const { busy, error, run } = useAction();
const load = async () => {
  items.value = (await api.get(`/documents?kind=${kind.value}`)).items;
  loaded.value = true;
};
// docs/30: 'to_deliver' = already issued reports/certificates still to send or hand over (not awaiting the signatory).
const byStatus = computed(() => (status.value === 'to_deliver' ? items.value.filter((d) => d.delivery_pending) : status.value ? items.value.filter((d) => d.status === status.value) : items.value));
const DELIVERY: Record<string, string> = { sent: 'E-mailed', recorded: 'Delivered', queued: 'In the outbox · not sent yet', failed: 'E-mail failed', none: 'To send or hand over' };
const { search, page, sort, pageSize, filtered, paged } = useList(byStatus, {
  fields: ['number', 'client_name', 'job_number', 'issued_by_name', 'sha256'],
  sorts: { newest: byText((d: any) => d.issued_at ?? '', -1), number: byText((d: any) => d.number) },
});
syncQuery({ status, kind, q: search, sort, page });
onMounted(load);
watch(kind, load);
const n = (st: string) => items.value.filter((d) => d.status === st).length;
const views = computed(() => [
  ...(s.can('custody.manage', 'jobs.close') ? [{ key: 'to_deliver', label: 'To send / hand over', count: items.value.filter((d) => d.delivery_pending).length }] : []),
  { key: 'issued', label: 'Current (issued)', count: n('issued') },
  { key: 'superseded', label: 'Superseded', count: n('superseded') },
  { key: 'withdrawn', label: 'Withdrawn', count: n('withdrawn') },
  { key: '', label: 'All', count: items.value.length },
]);
const chips = computed(() => (kind.value ? [{ key: 'kind', label: `Kind: ${DOC_KIND_LABEL[kind.value as keyof typeof DOC_KIND_LABEL]}` }] : []));
</script>
<template>
  <div class="mx-auto max-w-6xl">
    <PageHeader title="Controlled documents" />
    <ListToolbar v-model:view="status" v-model:search="search" :views="views" placeholder="Number, client, job…" search-label="Search documents" :total="loaded ? filtered.length : null" noun="documents" :chips="chips" @remove="kind = ''" @clear="(kind = ''), (search = '')">
      <template #filters>
        <select v-model="kind" class="lt-select" :class="{ 'is-set': kind }" aria-label="Document kind"><option value="">All kinds</option><option v-for="k in DOC_KINDS" :key="k" :value="k">{{ DOC_KIND_LABEL[k] }}</option></select>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="newest">Sort: newest issue</option><option value="number">Sort: number</option></select>
      </template>
    </ListToolbar>
    <ErrorBox :error="error" />
    <div class="card overflow-x-auto p-0">
      <table v-stack class="tbl">
        <thead><tr><th>Number</th><th>Kind</th><th v-if="s.isProvider">Client</th><th>Job</th><th>Status</th><th>Issued</th><th v-if="s.isProvider">Integrity (SHA-256)</th><th aria-label="History"></th><th v-if="s.can('documents.withdraw')"></th></tr></thead>
        <tbody>
          <tr v-for="d in paged" :key="d.id">
            <td class="col-id"><a class="link font-mono font-medium" :href="fileUrl(d.file_id)" target="_blank" rel="noopener">{{ d.number }}<span v-if="d.revision"> Rev {{ d.revision }}</span></a><span class="sub">template {{ d.template_key }} rev {{ d.template_revision }}</span></td>
            <td class="col-name">{{ DOC_KIND_LABEL[d.kind as keyof typeof DOC_KIND_LABEL] }}</td>
            <td v-if="s.isProvider" class="col-name">{{ d.client_name }}</td>
            <td class="nowrap"><RouterLink v-if="d.job_id" class="link font-mono text-[13px]" :to="`/jobs/${d.job_id}`">{{ d.job_number }}</RouterLink></td>
            <td class="min-w-36"><Badge :value="d.status" /><span v-if="d.delivery" class="sub" :class="d.delivery_pending ? (d.delivery.state === 'failed' ? 'text-bad' : 'text-warn') : 'text-ok'" data-delivery>{{ DELIVERY[d.delivery.state] ?? d.delivery.state }}<template v-if="d.delivery_pending && d.job_id"> · <RouterLink class="link" :to="`/jobs/${d.job_id}?tab=documents`">send or record</RouterLink></template></span><span v-if="d.status_reason" class="sub clamp-2" :title="d.status_reason">{{ d.status_reason }}</span><span v-if="d.amendment_reason" class="sub clamp-2 text-warn" :title="d.amendment_reason">Amendment: {{ d.amendment_reason }}</span></td>
            <td class="col-date">{{ dateTime(d.issued_at) }}<span class="sub">{{ d.issued_by_name }}</span></td>
            <td v-if="s.isProvider" class="font-mono text-xs" :title="d.sha256"><span class="block max-w-40 truncate">{{ d.sha256 }}</span></td>
            <td class="col-actions" data-label="History"><span class="flex items-center gap-1"><PdfLink :file-id="d.file_id" :doc="d.number" /><HistoryButton kind="document" :id="d.id" :title="`${d.number} Rev ${d.revision}`" /></span></td>
            <td v-if="s.can('documents.withdraw')" class="col-actions" data-label="Withdraw">
              <div v-if="d.status === 'issued'" class="flex gap-1"><input v-model="reasons[d.id]" class="input w-40" placeholder="Reason" /><button class="btn btn-danger" :disabled="!reasons[d.id] || busy" @click="run(async () => { await api.post(`/documents/${d.id}/withdraw`, { reason: reasons[d.id] }); await load(); })">Withdraw</button></div>
            </td>
          </tr>
          <tr v-if="loaded && !filtered.length"><td colspan="9" class="muted">No documents match.</td></tr>
        </tbody>
      </table>
    </div>
    <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
  </div>
</template>
