<script setup lang="ts">
import type { ProviderRole } from '@bsp/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import UiButton from '@bsp/ui/components/ui/UiButton.vue';
import { dateTime } from '@bsp/ui/format';
import { canOpen, navMode } from '../nav';
import { useSession } from '../stores/session';
import TechJobList from '../components/TechJobList.vue';
import AdminDesk from '../components/overview/AdminDesk.vue';
import KpiTiles, { type Kpi } from '../components/overview/KpiTiles.vue';
import MyQueue from '../components/overview/MyQueue.vue';
import Pipeline, { type PipeAside, type PipeStage } from '../components/overview/Pipeline.vue';
import TechSide from '../components/overview/TechSide.vue';
import WeekSchedule from '../components/overview/WeekSchedule.vue';
import type { Queue, WorkspaceSummary } from '../components/overview/types';

/*
 * Overview, one per person (docs/29 §10). Built only from live, scoped server data:
 *  - Office roles: role-aware KPI tiles, the pipeline (/dashboard counts, coordinators and managers),
 *    "My queue" (/workspace records whose next step is this person's), this week's schedule and activity.
 *  - Technician: the day — what to fix first, the next job, sheets to get signed, pickups and deliveries.
 *  - System admin: access and system tasks, and the latest audit entries.
 * Nothing is estimated, charted or hidden to make the screen look calmer.
 */
interface Workspace { today: string; summary?: WorkspaceSummary; queues: Queue[]; activity: { id: string; at: string; note: string; kind: string; job_id: string; job_number: string; actor: string | null }[] }

const s = useSession();
const d = ref<any>(null);
const ws = ref<Workspace | null>(null);
const error = ref<string | null>(null);
const refreshing = ref(false);
const myJobs = ref<any[]>([]);
const technician = computed(() => navMode(s) === 'technician');
/** docs/35: reviewed-not-closed work opens Sign-off & closure where the person can act on it; otherwise the release queue. */
const signoffTo = computed(() => (s.can('jobs.close', 'custody.manage', 'jobs.assign') ? '/jobs?queue=completion&stage=ready_to_close' : '/jobs?queue=issuance'));
const ACTIVE = ['returned_for_correction', 'in_progress', 'scheduled', 'ready_to_schedule', 'on_hold'];
const openJobs = computed(() => myJobs.value.filter((j) => ACTIVE.includes(j.status)));

async function load() {
  error.value = null;
  refreshing.value = Boolean(ws.value);
  try {
    const [dash, work, mine] = await Promise.all([api.get('/dashboard'), api.get('/workspace'), technician.value ? api.get('/jobs?queue=mine') : null]);
    if (mine) myJobs.value = mine.items;
    d.value = dash;
    ws.value = work as Workspace;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    refreshing.value = false;
  }
}
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void load();
  timer = setInterval(() => document.visibilityState === 'visible' && void load(), 60_000);
});
onBeforeUnmount(() => timer && clearInterval(timer));

const hasActivity = computed(() => showFlow.value && Boolean(ws.value?.activity?.length));
const showWeek = computed(() => !isAdminOnly.value && canOpen(s, '/visits'));
const todayLabel = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
const roles = computed(() => (s.me?.roles ?? []) as ProviderRole[]);
const has = (r: ProviderRole) => roles.value.includes(r);
const isAdminOnly = computed(() => navMode(s) === 'access');

/** The workspace's name: what this desk is for, not "Dashboard". */
const title = computed(() => {
  if (technician.value) return 'Today';
  if (has('coordinator')) return 'Coordination desk';
  if (has('service_manager') || has('ops_manager')) return 'Service management';
  if (has('reviewer')) return 'Technical review';
  if (has('signatory')) return 'Report release';
  if (isAdminOnly.value) return 'Administration';
  return 'Overview';
});

/* ---- Office: queues --------------------------------------------------------------------- */
const visibleQueues = computed(() => (ws.value?.queues ?? []).filter((q) => canOpen(s, q.to) && q.key !== 'my_movements'));
const active = computed(() => visibleQueues.value.filter((q) => q.total > 0));
const quiet = computed(() => visibleQueues.value.filter((q) => q.total === 0));
const urgent = computed(() => active.value.filter((q) => q.tone === 'bad').reduce((n, q) => n + q.total, 0));
const attention = computed(() => active.value.filter((q) => q.tone !== 'neutral').reduce((n, q) => n + q.total, 0));

/* ---- Office: lifecycle flow (coordinators and managers) ---------------------------------- */
const canSeeJobs = computed(() => s.can('jobs.work', 'jobs.assign', 'jobs.review', 'jobs.read_all', 'documents.issue', 'custody.manage'));
const showFlow = computed(() => has('coordinator') || has('service_manager') || has('ops_manager'));
type Stage = Omit<PipeStage, 'value'> & { value: number | undefined; show: boolean };
const stages = computed<PipeStage[]>(() => {
  if (!d.value || !showFlow.value) return [];
  const j = d.value.jobs ?? {};
  const r = d.value.requests ?? {};
  const q = d.value.quotations ?? {};
  const rc = d.value.receipts ?? {};
  const jobs = canSeeJobs.value;
  const all: Stage[] = [
    { key: 'new', label: 'New requests', owner: 'Coordinator', value: (r.new_requests ?? 0) + (r.clarification ?? 0), to: '/requests?status=submitted', phase: 1, show: s.can('requests.manage') },
    { key: 'quote', label: 'To quote', owner: 'Coordinator', value: r.scoped, to: '/requests?status=scoped', phase: 1, show: s.can('requests.manage', 'quotations.manage') },
    { key: 'pricing', label: 'Pricing approval', owner: 'Service manager', value: q.awaiting_internal, to: '/quotations?status=pending_internal_approval', phase: 1, show: s.can('quotations.manage', 'quotations.approve_internal') },
    { key: 'client', label: 'With the client', owner: 'Client decision', value: q.awaiting_client, to: '/quotations?status=issued', phase: 1, show: s.can('quotations.manage', 'quotations.approve_internal') },
    { key: 'schedule', label: 'To schedule', owner: 'Coordinator', value: j.ready_to_schedule, to: '/jobs?queue=prepare', phase: 2, show: jobs },
    { key: 'scheduled', label: 'Scheduled', owner: 'Technician', value: j.scheduled, to: '/jobs?queue=open', phase: 2, show: jobs },
    { key: 'work', label: 'In work', owner: 'Technician', value: j.in_progress, to: '/jobs?queue=open', phase: 2, show: jobs },
    { key: 'review', label: 'Technical review', owner: 'Reviewer', value: j.awaiting_review, to: '/jobs?queue=review', phase: 3, show: jobs },
    { key: 'release', label: 'Release and close', owner: 'Signatory, then closure', value: j.reviewed_not_closed, to: signoffTo.value, phase: 3, show: jobs && s.can('documents.issue', 'jobs.close', 'jobs.assign', 'jobs.read_all') },
    { key: 'receipts', label: 'Returns to acknowledge', owner: 'Coordinator', value: rc.pending_unit_returns, to: '/intake?state=acknowledge', phase: 4, show: s.can('jobs.close', 'custody.manage', 'jobs.assign') },
  ];
  return all.filter((x) => x.show && x.value !== undefined && canOpen(s, x.to)).map(({ show: _s, ...x }) => ({ ...x, value: Number(x.value ?? 0) }));
});
const asides = computed<PipeAside[]>(() => {
  if (!d.value || !showFlow.value) return [];
  const j = d.value.jobs ?? {};
  const out: (PipeAside & { show: boolean })[] = [
    { key: 'holds', label: 'On hold', value: Number(j.on_hold ?? 0), to: '/jobs?queue=holds', tone: 'warn', show: canSeeJobs.value },
    { key: 'returned', label: 'Returned for correction', value: Number(j.returned ?? 0), to: '/jobs?queue=corrections', tone: 'bad', show: canSeeJobs.value },
    { key: 'complaints', label: 'Open complaints', value: Number(d.value.complaints?.open_complaints ?? 0), to: '/complaints', tone: 'bad', show: s.can('quality.manage', 'jobs.assign') },
  ];
  return out.filter((x) => x.show && canOpen(s, x.to));
});

/* ---- KPI tiles: the few numbers that matter to this person ---------------------------------- */
const queueBy = (k: string) => visibleQueues.value.find((q) => q.key === k);
const tiles = computed<Kpi[]>(() => {
  if (!ws.value) return [];
  if (technician.value) {
    const sig = ws.value.queues.find((q) => q.key === 'completion_mine');
    const mv = ws.value.queues.find((q) => q.key === 'my_movements');
    const back = myJobs.value.filter((j) => j.status === 'returned_for_correction').length;
    return [
      { key: 'open', label: 'Open jobs', value: openJobs.value.length, to: '/jobs', hint: 'Assigned to you' },
      { key: 'returned', label: 'Returned to you', value: back, to: '/jobs', hint: 'Correct and resubmit', tone: 'bad' },
      ...(sig ? [{ key: 'sheets', label: 'Sheets to get signed', value: sig.total, to: sig.to, hint: 'Sign on site, upload in the job', tone: 'warn' as const }] : []),
      ...(mv ? [{ key: 'moves', label: 'Pickups and deliveries', value: mv.total, to: mv.to, hint: 'Logistics only' }] : []),
    ];
  }
  const j = d.value?.jobs ?? {};
  const r = d.value?.requests ?? {};
  const rc = d.value?.receipts ?? {};
  const firstBad = active.value.find((q) => q.tone === 'bad');
  const c: Record<string, Kpi | null> = {
    mine: { key: 'mine', label: 'Needs my action', value: attention.value, to: '/app#my-queue', hint: `of ${active.value.reduce((n, q) => n + q.total, 0)} in your queue` },
    blocked: { key: 'blocked', label: 'Overdue or blocked', value: urgent.value, to: firstBad?.to ?? '/app#my-queue', hint: firstBad?.title ?? 'Nothing blocked', tone: 'bad' },
    requests: s.can('requests.manage') ? { key: 'requests', label: 'New requests', value: Number(r.new_requests ?? 0) + Number(r.clarification ?? 0), to: '/requests?status=submitted', hint: 'To triage or clarify' } : null,
    open: canSeeJobs.value ? { key: 'open', label: 'Open jobs', value: Number(j.open_jobs ?? 0), to: '/jobs?queue=open', hint: `${Number(j.in_progress ?? 0)} in work` } : null,
    review: canSeeJobs.value ? { key: 'review', label: 'Awaiting review', value: Number(j.awaiting_review ?? 0), to: '/jobs?queue=review', hint: Number(j.report_overdue ?? 0) ? `${j.report_overdue} report overdue` : 'Technical review', tone: Number(j.report_overdue ?? 0) ? 'bad' : undefined } : null,
    release: canSeeJobs.value && s.can('documents.issue', 'jobs.close', 'jobs.assign', 'jobs.read_all') ? { key: 'release', label: 'Ready to release', value: Number(j.reviewed_not_closed ?? 0), to: signoffTo.value, hint: 'Reviewed, not closed' } : null,
    returned: canSeeJobs.value ? { key: 'returned', label: 'Returned', value: Number(j.returned ?? 0), to: '/jobs?queue=corrections', hint: 'Back with the technician', tone: 'bad' } : null,
    lab: queueBy('ready_to_return') ? { key: 'lab', label: 'Ready to return', value: queueBy('ready_to_return')!.total, to: queueBy('ready_to_return')!.to, hint: 'Units at the workshop', tone: 'warn' } : null,
    receipts: s.can('jobs.close', 'custody.manage', 'jobs.assign') ? { key: 'receipts', label: 'Returns to acknowledge', value: Number(rc.pending_unit_returns ?? 0), to: '/intake?state=acknowledge', hint: 'Signed hand-over not on file' } : null,
    issue: queueBy('issuance') ? { key: 'issue', label: 'To release', value: queueBy('issuance')!.total, to: queueBy('issuance')!.to, hint: 'Reports to sign' } : null,
  };
  const order = has('coordinator')
    ? ['mine', 'blocked', 'requests', 'open', 'lab', 'receipts']
    : has('service_manager') || has('ops_manager')
      ? ['mine', 'blocked', 'open', 'review', 'release', 'receipts']
      : has('reviewer')
        ? ['mine', 'review', 'returned', 'blocked']
        : has('signatory')
          ? ['mine', 'issue', 'release', 'blocked']
          : ['mine', 'blocked'];
  return order.map((k) => c[k]).filter((t): t is Kpi => Boolean(t) && (t!.to.startsWith('/app') || canOpen(s, t!.to)));
});

/* ---- Technician ------------------------------------------------------------------------- */
const myMoves = computed(() => ws.value?.queues.find((q) => q.key === 'my_movements')?.items ?? []);
const mySignatures = computed(() => ws.value?.queues.find((q) => q.key === 'completion_mine')?.items ?? []);
/** Wide screens put the technician's paperwork in a side column; phones keep it right after "Next up". */
const wideMq = window.matchMedia('(min-width: 1280px)');
const wide = ref(wideMq.matches);
const onWide = () => (wide.value = wideMq.matches);
onMounted(() => wideMq.addEventListener('change', onWide));
onBeforeUnmount(() => wideMq.removeEventListener('change', onWide));
</script>

<template>
  <div>
    <header class="page-header flex flex-col sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <p class="page-eyebrow">{{ todayLabel }}</p>
        <h1>{{ title }}</h1>
        <p v-if="technician && ws" class="page-desc" aria-live="polite">{{ openJobs.length ? `${openJobs.length} open job${openJobs.length === 1 ? '' : 's'} assigned to you, today's first.` : 'No open jobs assigned to you.' }}</p>
        <p v-else-if="ws" class="page-desc" aria-live="polite">
          <template v-if="attention">
            <span class="font-medium text-ink">{{ attention }} item{{ attention === 1 ? '' : 's' }}</span> need{{ attention === 1 ? 's' : '' }} your action<template v-if="urgent">, <span class="font-medium text-bad">{{ urgent }} overdue or blocked</span></template>.
          </template>
          <template v-else-if="isAdminOnly"><span class="inline-flex items-center gap-1.5"><NavIcon name="checkCircle" :size="15" class="text-ok" />No failed e-mails and no hospital connection needs attention.</span></template>
          <template v-else>Nothing is waiting on you right now.</template>
        </p>
      </div>
      <div v-if="!technician" class="no-print flex shrink-0 flex-wrap gap-2">
        <UiButton v-if="canOpen(s, '/inquiries')" to="/inquiries" size="sm">Web inquiries</UiButton>
        <UiButton v-if="s.can('requests.manage')" to="/requests/new" variant="primary" size="sm"><NavIcon name="plus" :size="15" />New service request</UiButton>
      </div>
    </header>

    <!-- Technician: the day, in the order it is worked (docs/19 §5, docs/29 §10) -->
    <StateBlock v-if="technician" :loading="!ws && !error" :error="error" :lines="5" :refreshing="refreshing" @retry="load">
      <div class="space-y-6">
        <KpiTiles :tiles="tiles" />
        <!-- Desktop: today's work on the left, sheets and pickups beside it. Phone: one column, sheets right after "Next up". -->
        <div class="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div class="min-w-0 space-y-6">
            <TechJobList :jobs="myJobs" :show-done="false">
              <template v-if="!wide" #after-next><TechSide :signatures="mySignatures" :moves="myMoves" /></template>
            </TechJobList>
            <p class="text-center text-[13px]"><RouterLink to="/jobs" class="link">All my jobs, including submitted ones</RouterLink></p>
          </div>
          <aside v-if="wide" class="space-y-6 xl:sticky xl:top-20"><TechSide :signatures="mySignatures" :moves="myMoves" /></aside>
        </div>
      </div>
    </StateBlock>

    <!-- Office roles and administration -->
    <StateBlock v-else :loading="!ws && !error" :error="error" :lines="6" :refreshing="refreshing" @retry="load">
      <div class="space-y-6">
        <KpiTiles v-if="tiles.length && !isAdminOnly" :tiles="tiles" />
        <Pipeline v-if="stages.length" :stages="stages" :asides="asides" />
        <AdminDesk v-if="isAdminOnly" />

        <div class="grid items-start gap-6" :class="{ 'xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]': hasActivity || showWeek }">
          <div id="my-queue" class="min-w-0 scroll-mt-20">
            <MyQueue v-if="active.length" :queues="active" :quiet="quiet.length" :summary="ws?.summary" />
            <div v-else-if="!isAdminOnly" class="panel flex items-center gap-4 px-5 py-6">
              <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink" aria-hidden="true"><NavIcon name="checkCircle" :size="20" /></span>
              <div>
                <p class="text-[15px] font-medium text-ink">Your queue is clear</p>
                <p class="mt-0.5 text-[13.5px] text-ink-3">Records appear here when they reach a step you are responsible for.<template v-if="canSeeJobs"> Open work stays listed under <RouterLink to="/jobs" class="link">Jobs</RouterLink>.</template></p>
              </div>
            </div>
          </div>

          <div v-if="hasActivity || showWeek" class="min-w-0 space-y-6">
            <WeekSchedule v-if="showWeek" />
            <section v-if="hasActivity" class="panel overflow-hidden" aria-labelledby="activity-title">
              <div class="panel-head flex-nowrap items-start">
                <div>
                  <h2 id="activity-title" class="panel-title">Recent activity</h2>
                  <p class="panel-desc">The latest recorded steps on jobs.</p>
                </div>
                <RouterLink v-if="canSeeJobs" to="/jobs" class="btn btn-ghost h-8 px-2.5 text-[13px]">All jobs</RouterLink>
              </div>
              <ol class="rows">
                <li v-for="a in ws!.activity!.slice(0, 6)" :key="a.id">
                  <RouterLink :to="`/jobs/${a.job_id}`" class="flex gap-3 px-5 py-2.5 transition-colors hover:bg-canvas">
                    <span aria-hidden="true" class="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent/70" />
                    <span class="min-w-0 flex-1">
                      <span class="line-clamp-2 text-[13px] leading-snug text-ink first-letter:uppercase">{{ a.note ?? a.kind.replace(/_/g, ' ') }}</span>
                      <span class="mt-0.5 block truncate text-[12px] text-ink-3"><span class="font-mono font-medium text-ink-2">{{ a.job_number }}</span><template v-if="a.actor"> · {{ a.actor }}</template> · <span class="tnum">{{ dateTime(a.at) }}</span></span>
                    </span>
                  </RouterLink>
                </li>
              </ol>
            </section>
          </div>
        </div>
      </div>
    </StateBlock>
  </div>
</template>
