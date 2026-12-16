<script setup lang="ts">
import { CASE_STAGE_LABEL, type CaseStage } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { date, dateTime } from '@bsp/ui/format';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import { useList } from '@bsp/ui/components/useList';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

/*
 * Internal inbox (docs/09 §2): every public quotation request and contact message lands here.
 * Each case has a stage (derived from the inquiry, its request and the latest quotation), an owner
 * and a next action. Nothing here is visible to the public; submitting is never authorization.
 */
const stage = ref('open');
const kind = ref('');
const owner = ref('');
const f = reactive({ stage, kind, owner });
const items = ref<any[]>([]);
const counts = ref<Record<string, number>>({});
const loaded = ref(false);
const STAGE_TONE: Record<string, Tone> = { new: 'info', under_review: 'accent', clarification: 'warn', quotation_preparation: 'accent', awaiting_client_decision: 'warn', authorized: 'ok', declined: 'bad', closed: 'neutral' };
const OPEN = new Set(['new', 'under_review', 'clarification', 'quotation_preparation', 'awaiting_client_decision']);
const load = async () => {
  const stage = f.stage === 'open' ? '' : f.stage;
  const r = await api.get(`/inquiries?status=${stage}&kind=${f.kind}&owner=${f.owner}`);
  const all = r.items;
  counts.value = r.counts ?? {};
  items.value = f.stage === 'open' ? all.filter((i: any) => OPEN.has(i.stage)) : all;
  loaded.value = true;
};
const { search, page, pageSize, filtered, paged } = useList(items, { fields: ['reference', 'organization_name', 'contact_name', 'contact_email', 'owner_name', 'next_action', 'request_number'] });
syncQuery({ stage, kind, owner, q: search, page });
onMounted(load);
watch(f, load);
const RARE = new Set(['authorized', 'declined', 'closed']);
const views = computed(() => [
  { key: 'open', label: 'Open', count: [...OPEN].reduce((a, k) => a + (counts.value[k] ?? 0), 0) },
  ...Object.entries(CASE_STAGE_LABEL).map(([k, l]) => ({ key: k, label: k === 'authorized' ? 'Converted' : l, count: counts.value[k] ?? 0, more: RARE.has(k) })),
  { key: '', label: 'All', count: Object.values(counts.value).reduce((a, b) => a + b, 0), more: true },
]);
const chips = computed(() => [
  ...(kind.value ? [{ key: 'kind', label: kind.value === 'quotation' ? 'Quotation requests' : 'Contact messages' }] : []),
  ...(owner.value ? [{ key: 'owner', label: 'Owner: me' }] : []),
]);
const removeChip = (k: string) => (k === 'kind' ? (kind.value = '') : (owner.value = ''));
const clearAll = () => ((kind.value = ''), (owner.value = ''), (search.value = ''));
const today = new Date().toISOString().slice(0, 10);
const overdue = (d: string | null) => !!d && String(d).slice(0, 10) < today;
</script>
<template>
  <div class="space-y-3">
    <PageHeader title="Inquiries & quotes" />
    <ListToolbar v-model:view="stage" v-model:search="search" :views="views" placeholder="Reference, organisation, contact…" search-label="Search inquiries" :total="loaded ? filtered.length : null" noun="cases" :chips="chips" @remove="removeChip" @clear="clearAll">
      <template #filters>
        <select v-model="kind" class="lt-select" :class="{ 'is-set': kind }" aria-label="Kind"><option value="">All kinds</option><option value="quotation">Quotation requests</option><option value="general">Contact messages</option></select>
        <select v-model="owner" class="lt-select" :class="{ 'is-set': owner }" aria-label="Owner filter"><option value="">Any owner</option><option value="me">Owned by me</option></select>
      </template>
    </ListToolbar>
    <div class="card overflow-x-auto p-0">
      <table v-stack class="tbl">
        <thead><tr><th>Reference</th><th>From (as typed)</th><th>Stage</th><th>Owner</th><th>Next action</th><th>Received</th></tr></thead>
        <tbody>
          <tr v-for="i in paged" :key="i.id">
            <td class="col-id">
              <RouterLink class="link font-mono font-medium" :to="`/inquiries/${i.id}`">{{ i.reference }}</RouterLink>
              <div class="text-xs text-ink-3">{{ i.kind === 'general' ? 'Contact message' : `${i.units} unit(s)` }}<span v-if="i.request_number"> · {{ i.request_number }}</span></div>
            </td>
            <td class="col-name">{{ i.organization_name || i.contact_name }}<span class="sub">{{ i.contact_name }} · {{ i.contact_email }}</span></td>
            <td class="col-status"><StatusBadge :label="CASE_STAGE_LABEL[i.stage as CaseStage] ?? i.stage" :tone="STAGE_TONE[i.stage]" /></td>
            <td>{{ i.owner_name ?? '' }}<span v-if="!i.owner_name" class="text-ink-3">Unassigned</span></td>
            <td class="col-text">
              <span v-if="i.next_action">{{ i.next_action }}</span><span v-else class="text-ink-3">None set</span>
              <div v-if="i.next_action_due" class="text-xs" :class="overdue(i.next_action_due) ? 'font-semibold text-bad' : 'text-ink-3'">due {{ date(i.next_action_due) }}{{ overdue(i.next_action_due) ? ' · overdue' : '' }}</div>
            </td>
            <td class="col-date">{{ dateTime(i.created_at) }}<span v-if="i.last_correspondence_at" class="sub">last message {{ dateTime(i.last_correspondence_at) }}</span></td>
          </tr>
          <tr v-if="loaded && !filtered.length"><td colspan="6" class="muted">Nothing here.</td></tr>
        </tbody>
      </table>
    </div>
    <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
  </div>
</template>
