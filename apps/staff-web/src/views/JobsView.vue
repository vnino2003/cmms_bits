<script setup lang="ts">
import { serviceShort } from '../lib/labels';
import { SERVICE_TYPE_LABEL, SERVICE_TYPES, jobLifecycle } from '@bsp/shared';
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { byText, useList } from '@bsp/ui/components/useList';
import { date, equipmentName, label } from '@bsp/ui/format';
import { canOpen, navMode } from '../nav';
import TechJobList from '../components/TechJobList.vue';
import CompletionQueue from '../components/job/CompletionQueue.vue';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';
import { herePath, setJobNav } from '../lib/jobNav';
import { useSession } from '../stores/session';

const s = useSession();
const queues = computed(() =>
  [
    // Primary views: the steps this person acts on. Rarer views sit under More. Keys and meanings are the server's queues.
    { key: 'mine', label: 'My work', show: s.can('jobs.work') },
    { key: 'prepare', label: 'To prepare', show: s.can('jobs.assign') },
    { key: 'review', label: 'Awaiting review', show: s.can('jobs.review') },
    { key: 'issuance', label: 'Ready to issue', show: s.can('documents.issue') },
    // docs/35: sign-off & closure (signed Service Sheet, its review, document follow-up, closure) — was the Service completion page.
    { key: 'completion', label: s.can('jobs.close') ? 'Sign-off & closure' : 'Sign-off', show: s.can('jobs.close', 'custody.manage', 'jobs.assign') },
    { key: 'open', label: 'All open', show: true },
    { key: 'reassignment', label: 'Reassignment', show: s.can('jobs.assign', 'jobs.handover') },
    { key: 'unassigned', label: 'Unassigned', show: s.can('jobs.assign'), more: true },
    { key: 'corrections', label: 'Returned for correction', show: s.isProvider, more: true },
    { key: 'holds', label: 'On hold', show: s.isProvider, more: true },
    { key: 'all', label: 'All jobs', show: true, more: true },
  ]
    .filter((q) => q.show)
    .map((q) => ({ ...q, count: q.key === 'completion' ? signoffCount.value : counts.value[q.key] ?? null })),
);
/** Technician-only accounts get large work-order cards instead of the table (mobile-first). */
const cards = computed(() => navMode(s) === 'technician');
const queue = ref(navMode(s) === 'technician' ? 'mine' : 'open');
/** Jobs needing this person's sign-off action (from the completion workspace; shown on the Sign-off tab). */
const signoffCount = ref<number | null>(null);
const service = ref('');
/* Technician (docs/33): filters that fit their own work — service (or pickups & deliveries) and client. */
const client = ref('');
const moves = ref<any[]>([]);
const items = ref<any[]>([]);
const counts = ref<Record<string, number>>({});
const loading = ref(true);
const error = ref<string | null>(null);
async function load() {
  error.value = null;
  loading.value = !items.value.length;
  try {
    const [r, mv] = await Promise.all([api.get<any>(`/jobs?queue=${queue.value === 'completion' ? 'closable' : queue.value}`), cards.value ? api.get<any>('/movements?mine=1&open=1') : null]);
    if (mv) moves.value = mv.items;
    items.value = r.items;
    counts.value = r.counts ?? {};
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
/* docs/35: office filters and grouping — technician, visit state, and group by request / client-site / visit / technician. */
const tech = ref('');
const vstate = ref('');
const group = ref('');
const visitState = (j: any) => (j.service_location !== 'on_site' ? 'workshop' : !j.visit_number || j.visit_status === 'cancelled' ? 'none' : j.visit_confirmed_at ? 'confirmed' : 'tentative');
const VSTATE_LABEL: Record<string, string> = { confirmed: 'Visit confirmed', tentative: 'Visit tentative', none: 'No visit yet', workshop: 'Workshop' };
const byService = computed(() =>
  items.value.filter(
    (j) =>
      (!service.value || (service.value !== 'logistics' && j.service_type === service.value)) &&
      (!client.value || j.client_name === client.value) &&
      (!tech.value || (tech.value === '-' ? !j.assignee_name : j.assignee_name === tech.value)) &&
      (!vstate.value || visitState(j) === vstate.value) &&
      !(cards.value && service.value === 'logistics'),
  ),
);
const officeTechs = computed(() => [...new Set(items.value.map((j) => j.assignee_name).filter(Boolean))].sort());
const officeClients = computed(() => [...new Set(items.value.map((j) => j.client_name).filter(Boolean))].sort());
const groupKey = (j: any): string =>
  group.value === 'request'
    ? `${j.request_number} · ${j.client_name}`
    : group.value === 'site'
      ? `${j.client_name} · ${j.site_name}`
      : group.value === 'visit'
        ? j.visit_number && j.visit_status !== 'cancelled'
          ? `${j.planned_date ? String(j.planned_date).slice(0, 10) : ''} · ${j.visit_number} · ${j.client_name} · ${visitState(j) === 'confirmed' ? 'Confirmed' : 'Tentative'}`
          : j.service_location === 'on_site' ? 'No visit yet' : 'Workshop'
        : group.value === 'technician'
          ? (j.assignee_name ?? 'Unassigned')
          : '';
const grouped = computed(() => (group.value ? [...byService.value].sort((a, b) => groupKey(a).localeCompare(groupKey(b))) : byService.value));
/** The technician's open pickups and deliveries, filtered the same way (search, client); hidden when a service is chosen. */
const movesShown = computed(() => {
  if (service.value && service.value !== 'logistics') return [];
  const t = search.value.trim().toLowerCase();
  return moves.value.filter((m) => (!client.value || m.client_name === client.value) && (!t || [m.number, m.unit, m.serial_no, m.client_name, m.site_name].join(' ').toLowerCase().includes(t)));
});
const techServices = computed(() => [...new Set(items.value.map((j) => j.service_type))].filter(Boolean).sort());
const techClients = computed(() => [...new Set([...items.value.map((j) => j.client_name), ...moves.value.map((m) => m.client_name)])].filter(Boolean).sort());
/** When grouped, rows stay together by group; the chosen sort orders them inside each group. */
const inGroup = (cmp: (a: any, b: any) => number) => (a: any, b: any) => (group.value ? groupKey(a).localeCompare(groupKey(b)) : 0) || cmp(a, b);
const { search, page, sort, pageSize, filtered, paged } = useList(grouped, {
  fields: ['number', 'request_number', 'visit_number', 'client_name', 'site_name', 'department_name', 'serial_no', 'asset_tag', 'model', 'manufacturer', 'assignee_name', 'status'],
  sorts: { planned: inGroup(byText((j: any) => j.planned_date ?? '9999')), number: inGroup(byText((j: any) => j.number, -1)), client: inGroup(byText((j: any) => j.client_name)) },
});
syncQuery({ queue, q: search, service, sort, page, client, tech, vstate, group });
/** Grouped view: a header row where the group changes (groups keep their order; sort applies inside them). */
const rows = computed(() => {
  if (!group.value) return paged.value.map((j: any) => ({ j, head: null as string | null, n: 0 }));
  const sizes = new Map<string, number>();
  for (const j of filtered.value as any[]) sizes.set(groupKey(j), (sizes.get(groupKey(j)) ?? 0) + 1);
  let last: string | null = null;
  return paged.value.map((j: any) => {
    const k = groupKey(j);
    const head = k !== last ? k : null;
    last = k;
    return { j, head, n: sizes.get(k) ?? 0 };
  });
});
/** Opening a job keeps this list (filters, order) for previous / next and the way back (docs/35). */
function remember() {
  const list = filtered.value as any[];
  const q = queues.value.find((x) => x.key === queue.value);
  setJobNav({ ids: list.map((j) => j.id), numbers: Object.fromEntries(list.map((j) => [j.id, j.number])), back: herePath(), label: `Jobs · ${q?.label ?? 'list'}` });
}
onMounted(load);
onMounted(async () => {
  if (cards.value || !s.can('jobs.close', 'custody.manage', 'jobs.assign')) return;
  try {
    signoffCount.value = (await api.get<any>('/completion/workspace')).items.filter((i: any) => i.my_action).length;
  } catch {
    signoffCount.value = null;
  }
});
watch(queue, () => void load());
const chips = computed(() => [
  ...(service.value ? [{ key: 'service', label: `Service: ${SERVICE_TYPE_LABEL[service.value as keyof typeof SERVICE_TYPE_LABEL]}` }] : []),
  ...(client.value && !cards.value ? [{ key: 'client', label: `Client: ${client.value}` }] : []),
  ...(tech.value ? [{ key: 'tech', label: `Technician: ${tech.value === '-' ? 'Unassigned' : tech.value}` }] : []),
  ...(vstate.value ? [{ key: 'vstate', label: VSTATE_LABEL[vstate.value] ?? vstate.value }] : []),
]);
const removeChip = (k: string) => {
  if (k === 'service') service.value = '';
  if (k === 'client') client.value = '';
  if (k === 'tech') tech.value = '';
  if (k === 'vstate') vstate.value = '';
};
const clear = () => {
  tech.value = '';
  vstate.value = '';
  service.value = '';
  search.value = '';
  client.value = '';
};

/** Who acts next: shown so nobody has to guess the owner of a job. */
/** The next action, short; the owner is named only when it is not simply the assigned technician. */
function next(j: any): { action: string; owner: string | null } {
  switch (j.status) {
    case 'ready_to_schedule':
      return j.assignee_name ? { action: 'Plan the visit', owner: 'Coordinator' } : { action: 'Assign a technician', owner: 'Coordinator' };
    case 'scheduled':
      if (j.service_location === 'on_site' && !j.visit_confirmed_at) return { action: 'Confirm the visit', owner: 'Coordinator' };
      return { action: 'Perform and submit', owner: j.assignee_name ? null : 'Technician' };
    case 'in_progress':
      return { action: 'Perform and submit', owner: j.assignee_name ? null : 'Technician' };
    case 'on_hold':
      return { action: 'Resolve the hold', owner: 'Service manager' };
    case 'awaiting_review':
      return { action: 'Technical review', owner: 'Reviewer' };
    case 'returned_for_correction':
      return { action: 'Correct and resubmit', owner: j.assignee_name ? null : 'Technician' };
    case 'reviewed':
      // docs/28: derived — report release first, then the remaining completion requirements, then closure.
      return j.issued ? { action: 'Send documents, then close', owner: 'Coordinator · Service manager' } : { action: 'Release the report', owner: 'Authorized signatory' };
    default:
      return { action: '—', owner: null };
  }
}
</script>
<template>
  <div>
    <PageHeader :title="navMode(s) === 'technician' ? 'My jobs' : 'Service jobs'" />
    <!-- Technician: own jobs grouped by what to do (docs/19 §5); search only, no office queues. -->
    <template v-if="cards">
      <div class="max-w-2xl">
        <div class="mb-4 flex flex-wrap items-center gap-2" data-tech-filters>
          <label class="sr-only" for="tech-search">Search my jobs</label>
          <input id="tech-search" v-model="search" type="search" class="input h-11! min-w-0 basis-full text-[16px]!" placeholder="Search unit, serial, hospital, job…" />
          <select v-model="service" class="lt-select h-10 min-w-0 flex-1" :class="{ 'is-set': service }" aria-label="Kind of work" data-filter-service>
            <option value="">All my work</option>
            <option value="logistics">Pickups &amp; deliveries</option>
            <option v-for="t in techServices" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t as keyof typeof SERVICE_TYPE_LABEL] ?? t }}</option>
          </select>
          <select v-model="client" class="lt-select h-10 min-w-0 flex-1" :class="{ 'is-set': client }" aria-label="Client" data-filter-client>
            <option value="">All clients</option>
            <option v-for="c in techClients" :key="c" :value="c">{{ c }}</option>
          </select>
          <button v-if="search || service || client" type="button" class="link shrink-0 text-[13.5px]" data-filter-clear @click="clear">Clear</button>
        </div>
        <StateBlock :loading="loading" :error="error" @retry="load"><TechJobList :jobs="filtered" :movements="movesShown" :next-up="!search && !service && !client" /></StateBlock>
      </div>
    </template>
    <template v-else>
    <ListToolbar v-model:view="queue" v-model:search="search" :views="queues" placeholder="Job, client, serial, assignee…" search-label="Search jobs" :total="loading || queue === 'completion' ? null : filtered.length" noun="jobs" :chips="chips" @remove="removeChip" @clear="clear">
      <template #filters>
        <select v-model="service" class="lt-select" :class="{ 'is-set': service }" aria-label="Service"><option value="">All services</option><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t] }}</option></select>
        <select v-model="client" class="lt-select" :class="{ 'is-set': client }" aria-label="Client" data-filter-client><option value="">All clients</option><option v-for="c in officeClients" :key="c" :value="c">{{ c }}</option></select>
        <select v-if="s.isProvider" v-model="tech" class="lt-select" :class="{ 'is-set': tech }" aria-label="Technician" data-filter-tech><option value="">All technicians</option><option value="-">Unassigned</option><option v-for="t in officeTechs" :key="t" :value="t">{{ t }}</option></select>
        <select v-if="s.isProvider" v-model="vstate" class="lt-select" :class="{ 'is-set': vstate }" aria-label="Visit" data-filter-visit><option value="">Any visit state</option><option v-for="(l, k) in VSTATE_LABEL" :key="k" :value="k">{{ l }}</option></select>
        <select v-model="group" class="lt-select" :class="{ 'is-set': group }" aria-label="Group" data-group-by><option value="">No grouping</option><option value="request">Group: request</option><option value="site">Group: client · site</option><option value="visit">Group: visit / date</option><option v-if="s.isProvider" value="technician">Group: technician</option></select>
        <select v-model="sort" class="lt-select" aria-label="Sort"><option value="planned">Sort: visit date</option><option value="number">Sort: newest job</option><option v-if="s.isProvider" value="client">Sort: client</option></select>
      </template>
    </ListToolbar>
    <CompletionQueue v-if="queue === 'completion'" :search="search" @count="(n) => (signoffCount = n)" />
    <StateBlock v-else :loading="loading" :error="error" :empty="!filtered.length" empty-title="Nothing in this queue" :empty-text="search ? 'Try a different search.' : 'Work appears here when it reaches this step.'" @retry="load">
      <div class="card table-region overflow-x-auto p-0" @click.capture="(e: MouseEvent) => (e.target as HTMLElement | null)?.closest('a[data-job-link]') && remember()">
        <table v-stack class="tbl">
          <thead><tr><th>Job</th><th class="w-[30%]">Unit{{ s.isProvider ? ' and client' : '' }}</th><th>Service</th><th>Status</th><th>{{ s.isProvider ? 'Technician / visit' : 'Visit' }}</th><th>Next</th></tr></thead>
          <tbody>
            <template v-for="{ j, head, n } in rows" :key="j.id">
            <tr v-if="head" class="bg-sunken" data-group-head><td colspan="6" class="py-1.5! text-[12.5px] font-semibold text-ink-2">{{ head }} <span class="font-normal text-ink-3">· {{ n }}</span></td></tr>
            <tr>
              <td class="col-id"><RouterLink class="link font-mono font-medium" :to="`/jobs/${j.id}`" data-job-link>{{ j.number }}</RouterLink><RouterLink v-if="s.isProvider && canOpen(s, '/requests')" class="sub font-mono hover:underline" :to="`/requests/${j.request_id}`" :aria-label="`Request ${j.request_number}`">{{ j.request_number }}</RouterLink><span v-else class="sub font-mono">{{ j.request_number }}</span></td>
              <td class="min-w-56"><span class="cell-2"><span class="clamp-2 font-medium" :title="equipmentName(j)">{{ equipmentName(j) }}</span><span v-if="s.isProvider" class="clamp-1" :title="`${j.client_name} · ${j.site_name}`">{{ j.client_name }} · {{ j.site_name }}</span></span></td>
              <td class="nowrap"><span class="cell-2"><span>{{ serviceShort(j.service_type) }}</span><span>{{ j.service_location === 'on_site' ? 'On site' : 'Workshop' }}</span></span></td>
              <td><span class="flex flex-wrap items-center gap-1"><Badge :value="j.status" /><Badge v-if="j.standing_outcome" :value="j.standing_outcome" /></span><span v-if="s.isProvider && ['awaiting_review', 'reviewed', 'closed'].includes(j.status)" class="sub" data-life>{{ jobLifecycle(j.status, { issued: j.issued, outcome: j.latest_outcome }).label }}</span><span v-if="j.hold_reason" class="sub text-warn">{{ label(j.hold_reason) }}</span><span v-if="j.needs_reassignment" class="sub text-bad">needs reassignment</span></td>
              <td class="nowrap"><span class="cell-2"><span v-if="s.isProvider" :class="j.assignee_name ? '' : 'text-ink-3!'">{{ j.assignee_name ?? 'Unassigned' }}</span><span v-if="j.visit_number"><template v-if="j.planned_date">{{ date(j.planned_date) }} · </template><span class="font-mono">{{ j.visit_number }}</span><template v-if="j.service_location === 'on_site' && j.visit_status === 'planned'"> · {{ j.visit_confirmed_at ? 'confirmed' : 'tentative' }}</template></span><span v-else-if="s.isProvider">No visit</span></span></td>
              <td class="min-w-36 max-w-52"><span class="cell-2"><span class="text-[13px] text-ink">{{ next(j).action }}</span><span v-if="next(j).owner">{{ next(j).owner }}</span></span></td>
            </tr>
            </template>
          </tbody>
        </table>
      </div>
      <Pager v-model:page="page" :page-size="pageSize" :total="filtered.length" />
    </StateBlock>
    </template>
  </div>
</template>
