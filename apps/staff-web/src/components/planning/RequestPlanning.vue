<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, fileUrl } from '@bsp/ui/api';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import UiField from '@bsp/ui/components/ui/UiField.vue';
import { date, today as todayIso } from '@bsp/ui/format';
import { useToast } from '@bsp/ui/stores/toast';
import SideSheet from '../SideSheet.vue';
import { herePath, setJobNav } from '../../lib/jobNav';

/*
 * docs/35 — SR workspace: every job of the request in one place (unit, service, technician, checklist, visit, readiness,
 * Service Sheet, status, next action), with counts per stage instead of one linear bar. Bulk planning:
 *   select jobs → Assign technician → Schedule (one visit) → Confirm visit → Prepare Service Sheet.
 * Every bulk action first asks the server which selected jobs can take it and why not; then it is applied with the
 * existing per-record endpoints (each checks again). Nothing is applied to a job the preview did not accept.
 */
const props = defineProps<{ requestId: string }>();
const emit = defineEmits<{ changed: [] }>();
const toast = useToast();
const d = ref<any>(null);
const error = ref<string | null>(null);
const selected = ref<string[]>([]);
const filter = ref('');
const groupBy = ref<'visit' | 'list'>('visit');
const q = ref('');

async function load() {
  try {
    d.value = await api.get(`/planning/requests/${props.requestId}`);
    selected.value = selected.value.filter((id) => d.value.items.some((i: any) => i.id === id));
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const BUCKETS: [string, string, string][] = [
  ['to_plan', 'To plan', 'warn'],
  ['tentative', 'Visit to confirm', 'warn'],
  ['sheet', 'Service Sheet to prepare', 'info'],
  ['ready', 'Ready for the visit', 'ok'],
  ['in_work', 'In work', 'info'],
  ['review', 'In review', 'info'],
  ['release', 'Release · send · close', 'info'],
  ['closed', 'Closed', 'neutral'],
  ['cancelled', 'Cancelled', 'neutral'],
];
const items = computed<any[]>(() => d.value?.items ?? []);
const shown = computed(() => {
  const t = q.value.trim().toLowerCase();
  return items.value.filter((i) => (!filter.value || i.bucket === filter.value) && (!t || [i.number, i.unit, i.serial_no, i.asset_tag, i.department, i.service_label, i.assignee_name, i.visit?.number].join(' ').toLowerCase().includes(t)));
});
type Group = { key: string; title: string; visit: any | null; jobs: any[] };
const groups = computed<Group[]>(() => {
  if (groupBy.value === 'list') return [{ key: 'all', title: '', visit: null, jobs: shown.value }];
  const out = new Map<string, Group>();
  for (const v of d.value?.visits ?? []) out.set(v.id, { key: v.id, title: v.number, visit: v, jobs: [] });
  for (const i of shown.value) {
    const k = i.visit && i.visit.status !== 'cancelled' ? i.visit.id : i.service_location === 'on_site' ? 'none' : 'workshop';
    if (!out.has(k)) out.set(k, { key: k, title: k === 'none' ? 'Not on a visit yet' : 'Workshop work (no client visit)', visit: null, jobs: [] });
    out.get(k)!.jobs.push(i);
  }
  return [...out.values()].filter((g) => g.jobs.length || (g.visit && g.visit.status === 'planned' && !filter.value && !q.value));
});
const open = (i: any) => !['closed', 'closed_with_exception', 'cancelled'].includes(i.status);
const toggleAll = (jobs: any[]) => {
  const ids = jobs.filter(open).map((j) => j.id);
  const all = ids.every((id) => selected.value.includes(id));
  selected.value = all ? selected.value.filter((id) => !ids.includes(id)) : [...new Set([...selected.value, ...ids])];
};
const selJobs = computed(() => items.value.filter((i) => selected.value.includes(i.id)));
/** Opening a job keeps this list (order and filters) for previous / next and the way back. */
function remember() {
  const list = groups.value.flatMap((g) => g.jobs);
  setJobNav({ ids: list.map((j) => j.id), numbers: Object.fromEntries(list.map((j) => [j.id, j.number])), back: herePath().replace(/#.*$/, '') + '#planning', label: d.value.request.number });
}
const visitTone = (v: any) => (!v ? 'neutral' : v.state === 'Confirmed' ? 'ok' : v.state === 'Tentative' ? 'warn' : v.state === 'Cancelled' ? 'bad' : 'neutral');
const sheetTone = (s: any) => (s.state === 'signed' ? 'ok' : s.state === 'outdated' ? 'bad' : 'info');
const sheetLabel = (s: any) => (s.state === 'signed' ? 'Signed' : s.state === 'outdated' ? 'Outdated' : 'Prepared');

/* ---------------------------------------------------------------- bulk planning (one side sheet, one step at a time) */
type Mode = 'assign' | 'checklist' | 'schedule' | 'move' | 'sheet';
const MODE_TITLE: Record<Mode, string> = { assign: 'Assign technician', checklist: 'Attach service checklist', schedule: 'Schedule one visit', move: 'Move to another visit', sheet: 'Prepare Service Sheet' };
const BASIS = [
  ['provider_schedule', 'Provider schedule (no client confirmation recorded)'],
  ['client_phone', 'Client agreed by phone'],
  ['client_email', 'Client agreed by e-mail'],
  ['client_in_person', 'Client agreed in person'],
  ['client_letter', 'Client agreed in writing'],
] as const;
const mode = ref<Mode | null>(null);
const f = reactive({ assignee_user_id: '', procedure_id: '', target: 'new', visit_id: '', planned_date: todayIso(), planned_time: '', notes: '', reason: '', confirm: false, basis: 'provider_schedule', contact: '' });
const preview = ref<any>(null);
const results = ref<{ number: string; ok: boolean; message: string }[]>([]);
const busy = ref(false);
const sheetError = ref<string | null>(null);
function startMode(m: Mode, ids?: string[]) {
  if (ids) selected.value = ids;
  mode.value = m;
  preview.value = null;
  results.value = [];
  sheetError.value = null;
  Object.assign(f, { assignee_user_id: '', procedure_id: '', target: 'new', visit_id: '', planned_date: todayIso(), planned_time: '', notes: '', reason: '', confirm: false, basis: 'provider_schedule', contact: '' });
  if (m === 'sheet') void check();
}
/** Checklists that fit at least one selected job, with how many. */
const checklistChoices = computed(() => (d.value?.checklists ?? []).map((p: any) => ({ ...p, n: p.fits.filter((id: string) => selected.value.includes(id)).length })).filter((p: any) => p.n).sort((a: any, b: any) => b.n - a.n));
const plannedVisits = computed(() => (d.value?.visits ?? []).filter((v: any) => v.status === 'planned'));
const formReady = computed(() => {
  if (!mode.value) return false;
  if (mode.value === 'assign') return Boolean(f.assignee_user_id);
  if (mode.value === 'checklist') return Boolean(f.procedure_id);
  if (mode.value === 'schedule' || mode.value === 'move') {
    if (f.target === 'existing') return Boolean(f.visit_id) && (mode.value === 'schedule' || f.reason.trim().length > 0);
    return Boolean(f.planned_date) && (mode.value === 'schedule' || f.reason.trim().length > 0) && (!f.confirm || f.basis === 'provider_schedule' || f.contact.trim().length > 0);
  }
  return true;
});
async function check() {
  if (!mode.value) return;
  busy.value = true;
  sheetError.value = null;
  try {
    preview.value = await api.post('/planning/preview', {
      request_id: props.requestId,
      job_ids: selected.value,
      action: mode.value,
      assignee_user_id: f.assignee_user_id || undefined,
      procedure_id: f.procedure_id || undefined,
      visit_id: f.target === 'existing' && f.visit_id ? f.visit_id : undefined,
      planned_date: f.target === 'new' && ['schedule', 'move'].includes(mode.value) ? f.planned_date : undefined,
      planned_time: f.planned_time || null,
    });
  } catch (e) {
    sheetError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const eligibleIds = computed<string[]>(() => (preview.value?.items ?? []).filter((i: any) => i.eligible).map((i: any) => i.job_id));
const numberOf = (id: string) => items.value.find((i) => i.id === id)?.number ?? id;
async function apply() {
  const ids = eligibleIds.value;
  if (!ids.length || !mode.value) return;
  busy.value = true;
  sheetError.value = null;
  results.value = [];
  const done = (id: string, ok: boolean, message: string) => results.value.push({ number: numberOf(id), ok, message });
  const each = async (id: string, fn: () => Promise<unknown>, okMsg: string) => {
    try {
      await fn();
      done(id, true, okMsg);
    } catch (e) {
      done(id, false, (e as Error).message);
    }
  };
  try {
    const r = d.value.request;
    if (mode.value === 'assign') for (const id of ids) await each(id, () => api.post(`/jobs/${id}/assign`, { assignee_user_id: f.assignee_user_id }), 'Assigned');
    if (mode.value === 'checklist') for (const id of ids) await each(id, () => api.post(`/jobs/${id}/procedure`, { procedure_id: f.procedure_id }), 'Checklist attached');
    if (mode.value === 'schedule') {
      let visitId = f.visit_id;
      if (f.target === 'new') {
        const v = await api.post<any>('/visits', { client_org_id: r.client_org_id, site_id: items.value.find((i) => i.id === ids[0])!.site_id, planned_date: f.planned_date, planned_time: f.planned_time || null, notes: f.notes, job_ids: ids });
        visitId = v.id;
        ids.forEach((id) => done(id, true, `In ${v.number} (tentative)`));
      } else for (const id of ids) await each(id, () => api.post(`/visits/${visitId}/jobs`, { job_id: id }), 'Added to the visit');
      if (f.target === 'new' && f.confirm) {
        await api.post(`/visits/${visitId}/confirm`, { basis: f.basis, client_contact_name: f.contact, note: f.notes });
        results.value = results.value.map((x) => ({ ...x, message: x.message.replace('(tentative)', '(confirmed)') }));
      }
    }
    if (mode.value === 'move') {
      const bySource = new Map<string, string[]>();
      for (const id of ids) {
        const src = items.value.find((i) => i.id === id)!.visit_id as string;
        bySource.set(src, [...(bySource.get(src) ?? []), id]);
      }
      for (const [src, list] of bySource) {
        try {
          const res = await api.post<any>(`/visits/${src}/split`, {
            job_ids: list, reason: f.reason, ...(f.target === 'existing' ? { to_visit_id: f.visit_id } : { planned_date: f.planned_date, planned_time: f.planned_time || null }),
            ...(f.target === 'new' && f.confirm ? { confirm_basis: f.basis, client_contact_name: f.contact } : {}),
          });
          list.forEach((id) => done(id, true, `Moved to ${res.number}`));
          if (res.warnings?.length) toast.push(res.warnings.join(' · '));
        } catch (e) {
          list.forEach((id) => done(id, false, (e as Error).message));
        }
      }
    }
    if (mode.value === 'sheet') {
      const res = await api.post<any>('/completion/service-sheets', { job_ids: ids, reason: f.reason });
      ids.forEach((id) => done(id, true, `On ${res.number}`));
      window.open(fileUrl(res.file_id), '_blank', 'noopener');
    }
  } catch (e) {
    sheetError.value = (e as Error).message;
  } finally {
    busy.value = false;
    preview.value = null;
    await load();
    emit('changed');
  }
}

/* ---------------------------------------------------------------- visit actions (small dialogs, never stacked) */
const vd = ref<{ kind: 'confirm' | 'reschedule' | 'early' | 'cancel' | 'unconfirm'; visit: any } | null>(null);
const vf = reactive({ basis: 'provider_schedule', contact: '', note: '', planned_date: '', planned_time: '', reason: '' });
const vError = ref<string | null>(null);
function visitAction(kind: 'confirm' | 'reschedule' | 'early' | 'cancel' | 'unconfirm', visit: any) {
  Object.assign(vf, { basis: 'provider_schedule', contact: '', note: '', planned_date: visit.planned_date, planned_time: visit.planned_time ?? '', reason: '' });
  vError.value = null;
  vd.value = { kind, visit };
}
const V_TITLE = { confirm: 'Confirm visit', reschedule: 'Reschedule visit', early: 'Allow an early start', cancel: 'Cancel visit', unconfirm: 'Back to tentative' } as const;
async function submitVisit() {
  if (!vd.value) return;
  const { kind, visit } = vd.value;
  busy.value = true;
  vError.value = null;
  try {
    if (kind === 'confirm') await api.post(`/visits/${visit.id}/confirm`, { basis: vf.basis, client_contact_name: vf.contact, note: vf.note });
    if (kind === 'reschedule') {
      const r = await api.post<any>(`/visits/${visit.id}/reschedule`, { planned_date: vf.planned_date, planned_time: vf.planned_time || null, reason: vf.reason });
      toast.push(`Visit moved. It is tentative until confirmed again${r.warnings?.length ? ' · ' + r.warnings.join(' · ') : ''}`);
    }
    if (kind === 'early') await api.post(`/visits/${visit.id}/early-start`, { reason: vf.reason });
    if (kind === 'cancel') await api.post(`/visits/${visit.id}/cancel`, { reason: vf.reason });
    if (kind === 'unconfirm') await api.post(`/visits/${visit.id}/unconfirm`, { reason: vf.reason });
    if (kind !== 'reschedule') toast.push(`${visit.number}: ${V_TITLE[kind].toLowerCase()} recorded`);
    vd.value = null;
    await load();
    emit('changed');
  } catch (e) {
    vError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const vReady = computed(() => {
  if (!vd.value) return false;
  if (vd.value.kind === 'confirm') return vf.basis === 'provider_schedule' || vf.contact.trim().length > 0;
  if (vd.value.kind === 'reschedule') return Boolean(vf.planned_date) && vf.reason.trim().length > 0;
  if (vd.value.kind === 'early') return vf.reason.trim().length >= 10;
  return vf.reason.trim().length > 0;
});
const visitJobs = (v: any) => items.value.filter((i) => i.visit_id === v.id && open(i));
const sheetsOf = (v: any) => {
  const seen = new Map<string, any>();
  for (const i of items.value.filter((x) => x.visit_id === v.id && x.sheet)) seen.set(i.sheet.id, i.sheet);
  return [...seen.values()];
};
defineExpose({ reload: load });
</script>

<template>
  <section id="planning" class="scroll-mt-20" data-request-planning>
    <p v-if="error" class="callout callout-warn" role="alert">{{ error }}</p>
    <template v-if="d">
      <!-- Counts per stage: the jobs of one request move on their own. -->
      <div class="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Jobs by stage" data-plan-counts>
        <button type="button" class="chip" :aria-pressed="!filter" @click="filter = ''">All <span class="ml-1 tabular-nums opacity-70">{{ items.length }}</span></button>
        <template v-for="[k, l] in BUCKETS" :key="k">
          <button v-if="d.counts[k]" type="button" class="chip" :aria-pressed="filter === k" :data-bucket="k" @click="filter = filter === k ? '' : k">{{ l }} <span class="ml-1 tabular-nums opacity-70">{{ d.counts[k] }}</span></button>
        </template>
      </div>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <input v-model="q" type="search" class="input h-9 min-w-0 flex-1 sm:max-w-xs" placeholder="Job, unit, serial, technician, visit…" aria-label="Search the jobs of this request" />
        <div class="inline-flex rounded-md border border-line p-0.5 text-[13px]" role="group" aria-label="Group jobs">
          <button type="button" class="rounded px-2.5 py-1" :class="groupBy === 'visit' ? 'bg-sunken font-medium' : ''" :aria-pressed="groupBy === 'visit'" @click="groupBy = 'visit'">By visit</button>
          <button type="button" class="rounded px-2.5 py-1" :class="groupBy === 'list' ? 'bg-sunken font-medium' : ''" :aria-pressed="groupBy === 'list'" @click="groupBy = 'list'">List</button>
        </div>
      </div>

      <div v-for="g in groups" :key="g.key" class="mb-4 rounded-lg border border-line bg-surface" :data-plan-group="g.key">
        <header v-if="g.title" class="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div class="min-w-0">
            <p class="flex flex-wrap items-center gap-2 text-[14px] font-medium">
              <span class="font-mono">{{ g.title }}</span>
              <template v-if="g.visit">
                <span class="font-normal">{{ date(g.visit.planned_date) }}<template v-if="g.visit.planned_time"> · {{ g.visit.planned_time }}</template></span>
                <StatusBadge :label="g.visit.state" :tone="visitTone(g.visit)" data-visit-state />
                <span v-if="g.visit.early_start_allowed_at" class="text-[12px] font-normal text-info">early start allowed</span>
              </template>
            </p>
            <p v-if="g.visit?.basis_label" class="text-[12px] text-ink-3">{{ g.visit.basis_label }}<template v-if="g.visit.client_contact_name"> · {{ g.visit.client_contact_name }}</template><template v-if="g.visit.confirmed_by_name"> · by {{ g.visit.confirmed_by_name }}</template></p>
            <p v-if="g.visit && sheetsOf(g.visit).length" class="text-[12px] text-ink-3">
              <template v-for="sh in sheetsOf(g.visit)" :key="sh.id">Sheet <a class="link font-mono" :href="fileUrl(sh.file_id)" target="_blank" rel="noopener" data-sheet-pdf>{{ sh.number }}</a> <StatusBadge :label="sheetLabel(sh)" :tone="sheetTone(sh)" /><span v-if="sh.reasons.length" class="text-bad"> {{ sh.reasons.join('; ') }}</span><span v-if="sh.uncovered.length"> · not covered: {{ sh.uncovered.join(', ') }}</span> </template>
            </p>
          </div>
          <div v-if="g.visit && g.visit.status === 'planned' && d.can.confirm" class="flex flex-wrap gap-1.5">
            <button v-if="!g.visit.confirmed_at" type="button" class="btn btn-primary btn-sm" data-visit-confirm @click="visitAction('confirm', g.visit)">Confirm visit…</button>
            <button v-else-if="d.can.sheet && visitJobs(g.visit).length" type="button" class="btn btn-primary btn-sm" data-visit-sheet @click="startMode('sheet', visitJobs(g.visit).filter((j) => j.service_location === 'on_site').map((j) => j.id))">Prepare Service Sheet…</button>
            <button type="button" class="btn btn-sm" @click="visitAction('reschedule', g.visit)">Reschedule…</button>
            <button v-if="g.visit.confirmed_at && !g.visit.early_start_allowed_at && g.visit.planned_date > d.today" type="button" class="btn btn-sm btn-ghost" @click="visitAction('early', g.visit)">Allow early start…</button>
            <button v-if="g.visit.confirmed_at" type="button" class="btn btn-sm btn-ghost" @click="visitAction('unconfirm', g.visit)">Back to tentative…</button>
            <button type="button" class="btn btn-sm btn-ghost" @click="visitAction('cancel', g.visit)">Cancel visit…</button>
          </div>
        </header>

        <!-- Desktop / tablet: one row per job -->
        <div class="hidden overflow-x-auto md:block">
          <table class="tbl text-[13px]" data-plan-table>
            <thead>
              <tr>
                <th class="w-8"><input type="checkbox" :aria-label="`Select every open job${g.title ? ' in ' + g.title : ''}`" :checked="g.jobs.filter(open).length > 0 && g.jobs.filter(open).every((j) => selected.includes(j.id))" @change="toggleAll(g.jobs)" /></th>
                <th>Job · unit</th><th>Service · checklist</th><th>Technician</th><th v-if="groupBy === 'list'">Visit</th><th>Status · readiness</th><th>Next</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="i in g.jobs" :key="i.id" :data-plan-job="i.number" :data-next="i.next.key">
                <td><input v-if="open(i)" v-model="selected" type="checkbox" :value="i.id" :aria-label="`Select ${i.number}`" /></td>
                <td class="min-w-48">
                  <RouterLink class="link font-mono font-medium" :to="`/jobs/${i.id}`" @click="remember">{{ i.number }}</RouterLink>
                  <span class="sub">{{ i.unit }} · SN {{ i.serial_no }}<template v-if="i.asset_tag"> · {{ i.asset_tag }}</template></span>
                  <span v-if="i.department" class="sub">{{ i.department }}</span>
                </td>
                <td class="min-w-44">{{ i.service_label }} <span class="text-ink-3">· {{ i.service_location === 'on_site' ? 'on site' : 'workshop' }}</span>
                  <span class="sub" :class="i.procedure_id ? (i.checklist_problem || i.procedure_status === 'draft' ? 'text-bad' : '') : 'text-warn'">{{ i.procedure_label ?? 'No checklist' }}<template v-if="i.checklist_problem"> · {{ i.checklist_problem }}</template></span>
                </td>
                <td class="min-w-32" :class="i.assignee_name ? '' : 'text-warn'">{{ i.assignee_name ?? 'Unassigned' }}</td>
                <td v-if="groupBy === 'list'" class="min-w-32"><template v-if="i.visit"><span class="font-mono">{{ i.visit.number }}</span><span class="sub">{{ date(i.visit.planned_date) }} · {{ i.visit.state }}</span></template><span v-else class="text-ink-3">{{ i.service_location === 'on_site' ? 'None' : '—' }}</span></td>
                <td class="min-w-44"><StatusBadge :label="i.lifecycle.label" tone="neutral" wrap />
                  <span v-for="gap in i.readiness.slice(0, 2)" :key="gap" class="sub text-warn">· {{ gap }}</span>
                  <span v-if="i.start_note && !i.readiness.length" class="sub text-ink-3">· not before {{ i.visit?.planned_date }}</span>
                  <span v-if="i.sheet && groupBy === 'list'" class="sub">Sheet {{ i.sheet.number }} · {{ sheetLabel(i.sheet) }}</span>
                </td>
                <td class="min-w-40"><span class="block" :class="i.next.mine ? 'font-medium text-ink' : 'text-ink-2'">{{ i.next.action }}</span><span class="sub">{{ i.next.mine ? 'Your action' : `Waiting for ${i.next.owner}` }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <!-- Phones: one card per job -->
        <ul class="divide-y divide-line md:hidden">
          <li v-for="i in g.jobs" :key="i.id" class="flex gap-3 px-3.5 py-3 text-[13.5px]" :data-plan-job="i.number">
            <input v-if="open(i)" v-model="selected" type="checkbox" class="mt-1 size-5 shrink-0" :value="i.id" :aria-label="`Select ${i.number}`" />
            <div class="min-w-0 flex-1">
              <p class="flex flex-wrap items-center gap-2"><RouterLink class="link font-mono font-medium" :to="`/jobs/${i.id}`" @click="remember">{{ i.number }}</RouterLink><StatusBadge :label="i.lifecycle.label" tone="neutral" /></p>
              <p>{{ i.unit }} <span class="text-ink-3">SN {{ i.serial_no }}</span></p>
              <p class="text-ink-3">{{ i.service_label }} · {{ i.assignee_name ?? 'Unassigned' }}<template v-if="groupBy === 'list' && i.visit"> · {{ i.visit.number }} {{ i.visit.state }}</template></p>
              <p v-if="i.readiness.length" class="text-[12.5px] text-warn">{{ i.readiness[0] }}</p>
              <p class="mt-0.5" :class="i.next.mine ? 'font-medium' : 'text-ink-2'">{{ i.next.action }} <span class="text-[12px] font-normal text-ink-3">· {{ i.next.mine ? 'Your action' : `Waiting for ${i.next.owner}` }}</span></p>
            </div>
          </li>
        </ul>
      </div>
      <p v-if="!shown.length" class="muted">No job matches.</p>

      <!-- Bulk bar: sticky while jobs are selected (bottom of the screen on phones too). -->
      <div v-if="selected.length && d.can.plan" class="sticky bottom-2 z-20 mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 py-2 shadow-lg" role="toolbar" aria-label="Plan the selected jobs" data-plan-bar>
        <span class="mr-1 text-[13px] font-medium">{{ selected.length }} selected</span>
        <button type="button" class="btn btn-sm" data-bulk="assign" @click="startMode('assign')">Assign technician…</button>
        <button type="button" class="btn btn-sm" data-bulk="checklist" @click="startMode('checklist')">Attach checklist…</button>
        <button type="button" class="btn btn-sm" data-bulk="schedule" @click="startMode('schedule')">Schedule visit…</button>
        <button v-if="selJobs.some((j) => j.visit_id)" type="button" class="btn btn-sm" data-bulk="move" @click="startMode('move')">Move to another visit…</button>
        <button v-if="d.can.sheet" type="button" class="btn btn-sm" data-bulk="sheet" @click="startMode('sheet')">Prepare Service Sheet…</button>
        <button type="button" class="btn btn-sm btn-ghost ml-auto" @click="selected = []">Clear</button>
      </div>
    </template>
    <p v-else-if="!error" class="muted">Loading the jobs…</p>

    <SideSheet :open="Boolean(mode)" :title="mode ? MODE_TITLE[mode] : ''" :eyebrow="d ? `${d.request.number} · ${selected.length} selected` : ''" @close="mode = null">
      <div v-if="mode" class="space-y-4 text-[14px]" data-plan-sheet>
        <p class="text-[13px] text-ink-3">{{ selJobs.map((j) => j.number).join(', ') }}</p>
        <template v-if="!results.length">
          <UiField v-if="mode === 'assign'" v-slot="{ id }" label="Technician" hint="Each job keeps its own assignee; this sets the same person on the jobs that can take it.">
            <select :id="id" v-model="f.assignee_user_id" class="field-input" @change="preview = null"><option value="">Choose…</option><option v-for="t in d.technicians" :key="t.id" :value="t.id">{{ t.name }}{{ t.roles.includes('service_manager') ? ' (Service manager)' : '' }}</option></select>
          </UiField>
          <template v-if="mode === 'checklist'">
            <UiField v-slot="{ id }" label="Published checklist" hint="Only checklists written for the service and the unit are offered; jobs it does not fit are left unchanged and listed below.">
              <select :id="id" v-model="f.procedure_id" class="field-input" @change="preview = null"><option value="">Choose…</option><option v-for="p in checklistChoices" :key="p.id" :value="p.id">{{ p.code }} v{{ p.revision }} — {{ p.title }} (fits {{ p.n }} of {{ selected.length }})</option></select>
            </UiField>
            <p v-if="!checklistChoices.length" class="callout callout-warn">No published checklist fits these units and services. The Technical reviewer prepares one.</p>
          </template>
          <template v-if="mode === 'schedule' || mode === 'move'">
            <fieldset class="space-y-1.5">
              <legend class="mb-1 text-[13px] font-medium">{{ mode === 'schedule' ? 'Visit' : 'Move to' }}</legend>
              <label class="flex items-center gap-2"><input v-model="f.target" type="radio" value="new" @change="preview = null" /> A new visit</label>
              <label class="flex items-center gap-2" :class="plannedVisits.length ? '' : 'opacity-50'"><input v-model="f.target" type="radio" value="existing" :disabled="!plannedVisits.length" @change="preview = null" /> An existing planned visit of this request</label>
            </fieldset>
            <div v-if="f.target === 'new'" class="grid gap-3 sm:grid-cols-2">
              <UiField v-slot="{ id }" label="Date (Philippine time)"><input :id="id" v-model="f.planned_date" type="date" class="field-input" :min="d.today" @change="preview = null" /></UiField>
              <UiField v-slot="{ id }" label="Time" optional><input :id="id" v-model="f.planned_time" type="time" class="field-input" @change="preview = null" /></UiField>
            </div>
            <UiField v-else v-slot="{ id }" label="Visit"><select :id="id" v-model="f.visit_id" class="field-input" @change="preview = null"><option value="">Choose…</option><option v-for="v in plannedVisits" :key="v.id" :value="v.id">{{ v.number }} · {{ v.planned_date }}{{ v.planned_time ? ' ' + v.planned_time : '' }} · {{ v.state }}</option></select></UiField>
            <UiField v-if="mode === 'move'" v-slot="{ id }" label="Reason (kept in each job’s history)"><input :id="id" v-model="f.reason" class="field-input" maxlength="1000" /></UiField>
            <UiField v-if="mode === 'schedule' && f.target === 'new'" v-slot="{ id }" label="Note for the team" optional><input :id="id" v-model="f.notes" class="field-input" maxlength="2000" /></UiField>
            <template v-if="f.target === 'new'">
              <label class="flex items-start gap-2 text-[13.5px]"><input v-model="f.confirm" type="checkbox" class="mt-1" /> <span>Confirm this visit now <span class="block text-[12.5px] text-ink-3">Otherwise it stays tentative: no Service Sheet and no start until someone confirms it.</span></span></label>
              <div v-if="f.confirm" class="grid gap-3 sm:grid-cols-2">
                <UiField v-slot="{ id }" label="Basis"><select :id="id" v-model="f.basis" class="field-input"><option v-for="[k, l] in BASIS" :key="k" :value="k">{{ l }}</option></select></UiField>
                <UiField v-if="f.basis !== 'provider_schedule'" v-slot="{ id }" label="Client contact who agreed"><input :id="id" v-model="f.contact" class="field-input" maxlength="200" /></UiField>
              </div>
            </template>
          </template>
          <template v-if="mode === 'sheet'">
            <p class="text-[13px] text-ink-2">One sheet for jobs of one request, one site and one confirmed visit. Different services may share it; each job keeps its own checklist, results, review and closure. Printing before the visit day is fine and does not start any job.</p>
            <UiField v-if="preview?.items?.some((i: any) => i.note && /signed/.test(i.note))" v-slot="{ id }" label="Reason for another sheet (for example a second visit)"><input :id="id" v-model="f.reason" class="field-input" maxlength="1000" /></UiField>
          </template>

          <!-- Per-job eligibility -->
          <div v-if="preview" class="rounded-md border border-line" data-plan-preview>
            <p class="border-b border-line px-3 py-2 text-[13px] font-medium">{{ preview.eligible }} of {{ preview.total }} can take this<span v-if="preview.eligible < preview.total" class="font-normal text-ink-3"> · the others stay unchanged</span></p>
            <ul class="divide-y divide-line text-[13px]">
              <li v-for="i in preview.items" :key="i.job_id" class="px-3 py-2" :data-eligible="i.eligible">
                <span class="font-mono">{{ i.number }}</span>
                <span v-if="i.eligible" class="ml-2 text-ok">✓ {{ i.note ?? 'OK' }}</span>
                <span v-else class="ml-2 text-bad">✕ {{ i.problems.join('; ') }}</span>
              </li>
            </ul>
            <ul v-if="preview.warnings?.length" class="border-t border-line px-3 py-2 text-[12.5px] text-warn"><li v-for="w in preview.warnings" :key="w">⚠ {{ w }}</li></ul>
          </div>
        </template>
        <div v-else class="rounded-md border border-line" data-plan-results>
          <p class="border-b border-line px-3 py-2 text-[13px] font-medium">Done</p>
          <ul class="divide-y divide-line text-[13px]"><li v-for="x in results" :key="x.number" class="px-3 py-2"><span class="font-mono">{{ x.number }}</span> <span :class="x.ok ? 'text-ok' : 'text-bad'">{{ x.ok ? '✓' : '✕' }} {{ x.message }}</span></li></ul>
        </div>
        <p v-if="sheetError" class="text-[13px] text-bad" role="alert">{{ sheetError }}</p>
      </div>
      <template #footer>
        <span v-if="mode && !results.length && !formReady" class="mr-auto text-[12.5px] text-ink-3">Complete the fields above.</span>
        <button type="button" class="btn" @click="mode = null">{{ results.length ? 'Close' : 'Cancel' }}</button>
        <template v-if="!results.length">
          <button v-if="!preview || mode !== 'sheet'" type="button" class="btn" :disabled="!formReady || busy" data-plan-check @click="check">Check the selection</button>
          <button type="button" class="btn btn-primary" :disabled="!preview || !eligibleIds.length || busy || (mode === 'move' && !f.reason.trim())" data-plan-apply @click="apply">{{ mode === 'sheet' ? `Prepare sheet for ${eligibleIds.length}` : `Apply to ${eligibleIds.length}` }}</button>
        </template>
      </template>
    </SideSheet>

    <UiDialog :open="Boolean(vd)" :title="vd ? `${V_TITLE[vd.kind]} ${vd.visit.number}` : ''" :description="vd?.kind === 'confirm' ? 'An explicit, recorded confirmation. Choose who agreed: the provider schedule alone is not a client confirmation.' : vd?.kind === 'reschedule' ? 'The visit becomes tentative again until confirmed for the new date. Prepared unsigned sheets show as outdated.' : vd?.kind === 'early' ? 'Lets the assigned technicians start before the planned date. Kept in the visit and job history.' : vd?.kind === 'cancel' ? 'Jobs not started go back to “ready to schedule”. History is kept.' : 'For example the client asked to hold the date.'" @close="vd = null">
      <div v-if="vd" class="space-y-3">
        <template v-if="vd.kind === 'confirm'">
          <UiField v-slot="{ id }" label="Basis"><select :id="id" v-model="vf.basis" class="field-input"><option v-for="[k, l] in BASIS" :key="k" :value="k">{{ l }}</option></select></UiField>
          <UiField v-if="vf.basis !== 'provider_schedule'" v-slot="{ id }" label="Client contact who agreed"><input :id="id" v-model="vf.contact" class="field-input" maxlength="200" /></UiField>
          <UiField v-slot="{ id }" label="Note" optional><input :id="id" v-model="vf.note" class="field-input" maxlength="1000" /></UiField>
        </template>
        <div v-if="vd.kind === 'reschedule'" class="grid gap-3 sm:grid-cols-2">
          <UiField v-slot="{ id }" label="New date"><input :id="id" v-model="vf.planned_date" type="date" class="field-input" :min="d?.today" /></UiField>
          <UiField v-slot="{ id }" label="Time" optional><input :id="id" v-model="vf.planned_time" type="time" class="field-input" /></UiField>
        </div>
        <UiField v-if="vd.kind !== 'confirm'" v-slot="{ id }" :label="vd.kind === 'early' ? 'Reason (at least 10 characters)' : 'Reason'"><textarea :id="id" v-model="vf.reason" class="field-input" rows="2" maxlength="1000" /></UiField>
        <p v-if="vError" class="text-[13px] text-bad" role="alert">{{ vError }}</p>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="vd = null">Cancel</button>
        <button type="button" class="btn" :class="vd?.kind === 'cancel' ? 'btn-danger' : 'btn-primary'" :disabled="!vReady || busy" data-visit-submit @click="submitVisit">{{ vd ? V_TITLE[vd.kind] : '' }}</button>
      </template>
    </UiDialog>
  </section>
</template>
