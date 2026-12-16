<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, equipmentName, label, today } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import ListToolbar from '../components/list/ListToolbar.vue';
import { syncQuery } from '../lib/urlState';

/*
 * docs/27 §4 — Schedule: service visits and pickups / return deliveries in one plan, each read from its own record
 * (visits, unit_movements) and opened there. No calendar copy exists; rescheduling and cancelling stay on the record.
 * Warnings (same person at the same time, or at two client sites the same day) come from the server and never block.
 */
const s = useSession();
const { busy, error, ok, run } = useAction();
const items = ref<any[]>([]);
const todayStr = ref(today());
const view = ref('upcoming');
const kind = ref('');
const search = ref('');
syncQuery({ view, kind, q: search });
const loading = ref(true);
async function load() {
  const r = await api.get(`/schedule?view=${view.value}`);
  items.value = r.items;
  todayStr.value = r.today;
  loading.value = false;
}
onMounted(load);
watch(view, load);

const KIND_LABEL: Record<string, string> = { visit: 'Service visit', pickup: 'Pickup', delivery: 'Return delivery' };
const KIND_TONE: Record<string, any> = { visit: 'info', pickup: 'violet', delivery: 'ok' };
const MV_STATUS: Record<string, string> = { to_schedule: 'To arrange', scheduled: 'Scheduled', collected: 'Collected · on the road', received: 'Received', dispatched: 'Out for delivery', returning: 'Not delivered · coming back', delivered: 'Delivered', cancelled: 'Cancelled' };
const statusText = (i: any) => (i.kind === 'visit' ? label(i.status) : MV_STATUS[i.status] ?? label(i.status));
const statusTone = (i: any) => (['cancelled', 'done', 'delivered', 'received'].includes(i.status) ? 'neutral' : i.status === 'returning' || i.status === 'to_schedule' ? 'warn' : 'info');
const shown = computed(() => {
  const t = search.value.trim().toLowerCase();
  return items.value.filter((i) => (!kind.value || (kind.value === 'visit' ? i.kind === 'visit' : i.kind !== 'visit')) && (!t || [i.number, i.client_name, i.site_name, i.unit, ...(i.people ?? []).map((p: any) => p.name), ...(i.jobs ?? []).map((j: any) => j.number)].join(' ').toLowerCase().includes(t)));
});
/** Grouped by date; tasks still to arrange (no date) first. */
const days = computed(() => {
  const m = new Map<string, any[]>();
  for (const i of shown.value) m.set(i.date ?? '', [...(m.get(i.date ?? '') ?? []), i]);
  return [...m].map(([d, list]) => ({ date: d, list }));
});
const dayTitle = (d: string) => (!d ? 'Date not agreed yet' : d === todayStr.value ? `Today · ${date(d)}` : new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric' }));
const views = computed(() => [
  { key: 'upcoming', label: 'Upcoming', count: view.value === 'upcoming' ? items.value.length : undefined },
  { key: 'past', label: 'Past' },
  { key: 'all', label: 'All' },
]);
const chips = computed(() => (kind.value ? [{ key: 'kind', label: kind.value === 'visit' ? 'Service visits' : 'Pickups and deliveries' }] : []));
const warnCount = computed(() => shown.value.filter((i) => i.warnings?.length).length);
const canOpenMovement = computed(() => s.can('custody.manage', 'jobs.assign', 'jobs.read_all'));

/* ---------- planning a visit (existing function, unchanged rules) */
const planOpen = ref(false);
const jobs = ref<any[]>([]);
const f = reactive({ planned_date: today(), location: 'on_site', notes: '', job_ids: [] as string[] });
async function openPlan() {
  jobs.value = (await api.get('/jobs?queue=open')).items.filter((j: any) => !j.visit_id && ['ready_to_schedule', 'scheduled', 'on_hold'].includes(j.status));
  Object.assign(f, { planned_date: today(), location: 'on_site', notes: '', job_ids: [] });
  planOpen.value = true;
}
const first = computed(() => jobs.value.find((j) => j.id === f.job_ids[0]));
const compatible = (j: any) => !first.value || (j.client_org_id === first.value.client_org_id && j.site_id === first.value.site_id);
const create = () =>
  run(async () => {
    await api.post('/visits', { client_org_id: first.value.client_org_id, site_id: first.value.site_id, planned_date: f.planned_date, location: f.location, notes: f.notes, job_ids: f.job_ids });
    planOpen.value = false;
    await load();
  }, 'Visit planned');

/* ---------- visit actions on the visit record */
const re = reactive({ open: false, visit: null as any, date: '', time: '', reason: '' });
const reWarn = ref<string[]>([]);
const openReschedule = (v: any) => Object.assign(re, { open: true, visit: v, date: v.date, time: v.time ?? '', reason: '' });
watch(
  () => [re.open, re.date, re.time],
  async () => {
    reWarn.value = [];
    const ids = (re.visit?.people ?? []).map((p: any) => p.id);
    if (!re.open || !re.date || !ids.length) return;
    try {
      reWarn.value = (await api.get(`/schedule/day?${new URLSearchParams({ date: re.date, user_ids: ids.join(','), site_id: re.visit.site_id, time: re.time, exclude: re.visit.id })}`)).warnings;
    } catch { /* advisory */ }
  },
);
const reschedule = () =>
  run(async () => {
    const r = await api.post(`/visits/${re.visit.id}/reschedule`, { planned_date: re.date, planned_time: re.time || null, reason: re.reason });
    re.open = false;
    await load();
    if (r.warnings?.length) error.value = `Rescheduled. Note: ${r.warnings.join('; ')}`;
  }, 'Visit rescheduled');
const post = (path: string, msg: string) =>
  run(async () => {
    await api.post(path, {});
    await load();
  }, msg);
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div class="page-title"><p class="record-eyebrow">Scheduling</p><h1 class="h1">Schedule</h1><p class="text-[13.5px] text-ink-3">Service visits, pickups and return deliveries. Each opens its own record.</p></div>
      <button v-if="s.can('jobs.assign')" class="btn btn-primary" type="button" data-plan-visit @click="openPlan">Plan a visit…</button>
    </div>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <ListToolbar v-model:view="view" v-model:search="search" :views="views" placeholder="Number, client, unit, person…" search-label="Search the schedule" :total="loading ? null : shown.length" noun="entries" :chips="chips" @remove="kind = ''" @clear="(kind = ''), (search = '')">
      <template #filters>
        <select v-model="kind" class="lt-select" :class="{ 'is-set': kind }" aria-label="Kind">
          <option value="">Visits and logistics</option>
          <option value="visit">Service visits</option>
          <option value="logistics">Pickups and deliveries</option>
        </select>
      </template>
    </ListToolbar>
    <p v-if="warnCount" class="callout callout-warn text-[13.5px]" data-schedule-warnings>{{ warnCount }} {{ warnCount === 1 ? 'entry has' : 'entries have' }} a planning warning: the same person twice at one time, or at two client sites the same day.</p>

    <p v-if="!loading && !days.length" class="muted">Nothing here.</p>
    <section v-for="g in days" :key="g.date" class="space-y-2" :data-day="g.date || 'unscheduled'">
      <h2 class="text-[13px] font-semibold tracking-wide text-ink-3 uppercase">{{ dayTitle(g.date) }}</h2>
      <ul class="card divide-y divide-line p-0">
        <li v-for="i in g.list" :key="i.id" class="grid gap-2 px-4 py-3 sm:grid-cols-[8.75rem_minmax(0,1fr)_auto] sm:items-start" :data-kind="i.kind" :data-number="i.number">
          <div class="flex items-center gap-2 sm:block">
            <StatusBadge :label="KIND_LABEL[i.kind] ?? i.kind" :tone="KIND_TONE[i.kind]" />
            <p class="text-[13px] text-ink-2 sm:mt-1">{{ i.time ?? (i.date ? 'Any time' : '') }}</p>
          </div>
          <div class="min-w-0 text-[13.5px]">
            <p class="font-medium">
              <RouterLink v-if="i.kind !== 'visit' && canOpenMovement" class="link font-mono" :to="`/movements/${i.id}`">{{ i.number }}</RouterLink>
              <span v-else class="font-mono">{{ i.number }}</span>
              · {{ i.client_name }} · {{ i.site_name }}
            </p>
            <p v-if="i.unit" class="text-ink-2">{{ i.unit }}</p>
            <p class="text-ink-3">
              <template v-if="i.jobs?.length">Jobs: <template v-for="(j, n) in (i.jobs as any[])" :key="j.id"><RouterLink class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink><template v-if="Number(n) < i.jobs.length - 1">, </template></template></template>
              <template v-if="i.request_number"> · <RouterLink v-if="s.can('requests.manage', 'jobs.read_all') && i.request_id" class="link" :to="`/requests/${i.request_id}`">{{ i.request_number }}</RouterLink><span v-else>{{ i.request_number }}</span></template>
            </p>
            <p class="text-ink-3">{{ i.kind === 'visit' ? 'Technicians' : 'Collector' }}: <span class="text-ink">{{ i.people?.length ? i.people.map((p: any) => p.name).join(', ') : 'not chosen yet' }}</span><span v-if="i.original_date && i.original_date !== i.date" class="text-warn"> · originally {{ date(i.original_date) }}</span></p>
            <ul v-if="i.warnings?.length" class="mt-1 space-y-0.5 text-[12.5px] text-warn" data-warnings><li v-for="w in i.warnings" :key="w">⚠ {{ w }}</li></ul>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 sm:justify-end">
            <StatusBadge :label="statusText(i)" :tone="statusTone(i)" />
            <template v-if="i.kind === 'visit' && s.can('jobs.assign') && i.status === 'planned'">
              <button class="btn btn-sm" type="button" @click="openReschedule(i)">Reschedule…</button>
              <button class="btn btn-sm" type="button" :disabled="busy" @click="post(`/visits/${i.id}/complete`, 'Visit marked done')">Mark done</button>
            </template>
            <a v-if="i.summary_file_id" class="link text-[13px]" :href="fileUrl(i.summary_file_id)" target="_blank" rel="noopener">Service summary</a>
            <button v-if="i.kind === 'visit' && s.can('jobs.assign') && i.status === 'done'" class="btn btn-sm" type="button" :disabled="busy" @click="post(`/visits/${i.id}/issue-summary`, 'Summary issued')">{{ i.summary_file_id ? 'Issue summary again' : 'Issue service summary' }}</button>
            <RouterLink v-if="i.kind !== 'visit' && canOpenMovement && ['to_schedule', 'scheduled'].includes(i.status)" class="btn btn-sm" :to="`/movements/${i.id}`">{{ i.status === 'to_schedule' ? 'Schedule…' : 'Reschedule or cancel…' }}</RouterLink>
          </div>
        </li>
      </ul>
    </section>

    <UiDialog :open="planOpen" title="Plan a visit" description="One client site; each job keeps its own result. Jobs not yet started and without a visit are listed." wide @close="planOpen = false">
      <div class="max-h-72 overflow-y-auto rounded border border-line">
        <label v-for="j in jobs" :key="j.id" :class="['flex items-center gap-2 border-b border-line px-2 py-1.5 text-sm', compatible(j) ? '' : 'opacity-40']">
          <input v-model="f.job_ids" type="checkbox" :value="j.id" :disabled="!compatible(j)" />
          <span><span class="font-mono">{{ j.number }}</span> · {{ j.client_name }} / {{ j.site_name }} · {{ equipmentName(j) }} · {{ label(j.service_type) }} <Badge :value="j.status" /></span>
        </label>
        <p v-if="!jobs.length" class="muted p-2">No unscheduled jobs.</p>
      </div>
      <div class="grid gap-2 sm:grid-cols-2">
        <div><label class="label" for="pv-d">Date</label><input id="pv-d" v-model="f.planned_date" type="date" class="input" /></div>
        <div><label class="label" for="pv-l">Where</label><select id="pv-l" v-model="f.location" class="input"><option value="on_site">On site</option><option value="provider_workshop">Workshop</option></select></div>
      </div>
      <div><label class="label" for="pv-n">Notes</label><input id="pv-n" v-model="f.notes" class="input" placeholder="Access, contact person" /></div>
      <template #footer><button class="btn" type="button" @click="planOpen = false">Cancel</button><button class="btn btn-primary" type="button" :disabled="!f.job_ids.length || busy" @click="create">Create visit with {{ f.job_ids.length }} job(s)</button></template>
    </UiDialog>

    <UiDialog :open="re.open" :title="`Reschedule ${re.visit?.number ?? ''}`" description="The original date stays on the record and each job's history; the client's requester is told." @close="re.open = false">
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="rv-d">New date</label><input id="rv-d" v-model="re.date" type="date" class="input" /></div>
        <div><label class="label" for="rv-t">Time (optional)</label><input id="rv-t" v-model="re.time" type="time" class="input" /></div>
      </div>
      <ul v-if="reWarn.length" class="callout callout-warn space-y-0.5 text-[13px]" data-day-warnings><li v-for="w in reWarn" :key="w">{{ w }}</li></ul>
      <div><label class="label" for="rv-r">Reason</label><input id="rv-r" v-model="re.reason" class="input" placeholder="e.g. Client asked to move it" /></div>
      <template #footer><button class="btn" type="button" @click="re.open = false">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !re.date || !re.reason.trim()" @click="reschedule">Reschedule</button></template>
    </UiDialog>
  </div>
</template>
