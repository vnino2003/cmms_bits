<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import { date } from '@bsp/ui/format';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Schedule this job without leaving it (docs/25 §3). Same visit model as the Visits page:
 *  - not in a visit: create a visit (optionally with other unscheduled jobs of the same site) or join a planned one;
 *  - in a visit: move the visit (all its jobs move) or take this job out of it.
 * Dates are Philippine time. The technician's other visits are shown to spot a clash; this is not an availability
 * calendar. Assigning a technician is a separate step.
 */
const props = defineProps<{ open: boolean; jobId: string; job: any; visit: any | null }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const ctx = ref<any>(null);
const { busy, error, run } = useAction();
const mode = ref<'new' | 'join' | 'move' | 'remove'>('new');
const f = reactive({ date: '', time: '', notes: '', others: [] as string[], visit_id: '', reason: '' });

watch(
  () => props.open,
  async (o) => {
    if (!o) return;
    Object.assign(f, { date: props.visit?.planned_date ? String(props.visit.planned_date).slice(0, 10) : '', time: props.visit?.planned_time ?? '', notes: '', others: [], visit_id: '', reason: '' });
    mode.value = props.visit ? 'move' : 'new';
    ctx.value = await api.get(`/jobs/${props.jobId}/schedule-context`);
  },
);
/** docs/27 §4: pickups and deliveries the technician also has that day (visits are listed just below). */
const dayWarn = ref<string[]>([]);
watch(
  () => [props.open, f.date, f.time],
  async () => {
    dayWarn.value = [];
    if (!props.open || !f.date || !props.job?.assignee_user_id || !props.job?.site_id) return;
    try {
      const r = await api.get(`/schedule/day?${new URLSearchParams({ date: f.date, user_ids: props.job.assignee_user_id, site_id: props.job.site_id, time: f.time, exclude: props.visit?.id ?? '' })}`);
      dayWarn.value = r.warnings.filter((w: string) => !/ on visit | has visit /.test(w));
    } catch { /* advisory */ }
  },
);
const clash = computed(() => (ctx.value?.assignee_visits ?? []).filter((v: any) => String(v.planned_date).slice(0, 10) === f.date));
const sharedCount = computed(() => props.visit?.jobs?.length ?? 1);
const valid = computed(() => {
  if (mode.value === 'join') return Boolean(f.visit_id);
  if (mode.value === 'remove') return Boolean(f.reason.trim());
  if (!f.date || (ctx.value && f.date < ctx.value.today)) return false;
  if (mode.value === 'move') return Boolean(f.reason.trim());
  return true;
});
const save = () =>
  run(async () => {
    if (mode.value === 'new') await api.post('/visits', { client_org_id: props.job.client_org_id, site_id: props.job.site_id, planned_date: f.date, planned_time: f.time || null, location: props.job.service_location, notes: f.notes, job_ids: [props.jobId, ...f.others] });
    else if (mode.value === 'join') await api.post(`/visits/${f.visit_id}/jobs`, { job_id: props.jobId });
    else if (mode.value === 'move') await api.post(`/visits/${props.visit.id}/reschedule`, { planned_date: f.date, planned_time: f.time || null, reason: f.reason });
    else await api.post(`/visits/${props.visit.id}/jobs/${props.jobId}/remove`, { reason: f.reason });
    emit('changed');
    emit('close');
  });
</script>

<template>
  <UiDialog :open="open" :title="visit ? `Visit ${visit.number}` : 'Schedule this job'" :description="ctx ? `${ctx.client_name} · ${ctx.site_name}${ctx.site_address ? ' · ' + ctx.site_address : ''}` : undefined" wide @close="emit('close')">
    <p v-if="!ctx" class="muted">Loading…</p>
    <template v-else>
      <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
      <dl class="factlist">
        <div><dt>Technician</dt><dd>{{ ctx.assignee_name ?? 'Not assigned yet (assign separately)' }}</dd></div>
        <div v-if="ctx.preferred_schedule"><dt>Client asked for</dt><dd>{{ ctx.preferred_schedule }}</dd></div>
        <div v-if="visit"><dt>Now</dt><dd>{{ date(visit.planned_date) }}<template v-if="visit.planned_time"> · {{ visit.planned_time }}</template><span v-if="String(visit.original_planned_date).slice(0, 10) !== String(visit.planned_date).slice(0, 10)" class="block text-[12.5px] text-ink-3">First agreed for {{ date(visit.original_planned_date) }}</span></dd></div>
        <div v-if="visit?.jobs?.length > 1"><dt>Jobs in this visit</dt><dd>{{ visit.jobs.map((x: any) => x.number).join(', ') }}</dd></div>
      </dl>

      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="What to do">
        <template v-if="!visit">
          <button type="button" class="chip" role="radio" :aria-checked="mode === 'new'" :aria-pressed="mode === 'new'" @click="mode = 'new'">New visit</button>
          <button type="button" class="chip" role="radio" :aria-checked="mode === 'join'" :aria-pressed="mode === 'join'" :disabled="!ctx.open_visits.length" @click="mode = 'join'">Join a planned visit ({{ ctx.open_visits.length }})</button>
        </template>
        <template v-else-if="!ctx.job.started && visit.status === 'planned'">
          <button type="button" class="chip" role="radio" :aria-checked="mode === 'move'" :aria-pressed="mode === 'move'" @click="mode = 'move'">Move the visit</button>
          <button type="button" class="chip" role="radio" :aria-checked="mode === 'remove'" :aria-pressed="mode === 'remove'" :disabled="job.status !== 'scheduled'" @click="mode = 'remove'">Take this job out</button>
        </template>
      </div>
      <p v-if="visit && ctx.job.started" class="rounded-lg border border-line bg-canvas px-3 py-2 text-[13.5px]">The work has started, so the visit date is the record of when it was done. For a delay, put the job on hold; for remaining work on another day, agree it with the client and record it on the job.</p>

      <template v-if="mode === 'new' || mode === 'move'">
        <div class="grid gap-3 sm:grid-cols-2">
          <div><label class="label" for="s-date">Date (Philippine time)</label><input id="s-date" v-model="f.date" type="date" class="input" :min="ctx.today" /></div>
          <div><label class="label" for="s-time">Arrival time <span class="font-normal text-ink-3">(optional)</span></label><input id="s-time" v-model="f.time" type="time" class="input" /></div>
        </div>
        <p v-if="f.date && f.date < ctx.today" class="text-[13px] text-bad">The date is in the past.</p>
        <ul v-if="dayWarn.length" class="callout callout-warn space-y-0.5 text-[13px]" data-day-warnings><li v-for="x in dayWarn" :key="x">{{ x }}</li></ul>
        <p v-if="clash.length" class="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[13px]" data-schedule-clash>{{ ctx.assignee_name }} already has {{ clash.map((v: any) => `${v.number} (${v.client_name} · ${v.site_name}${v.planned_time ? ' ' + v.planned_time : ''})`).join(', ') }} that day.</p>
        <p v-if="mode === 'move' && sharedCount > 1" class="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[13px]" data-shared-visit>This visit has {{ sharedCount }} jobs: all of them move to the new date.</p>
        <div v-if="mode === 'move'"><label class="label" for="s-reason">Reason for the change (kept on each job's history)</label><input id="s-reason" v-model="f.reason" class="input" /></div>
        <template v-if="mode === 'new'">
          <fieldset v-if="ctx.unscheduled.length" class="space-y-1">
            <legend class="label">Also in this visit (same site, not scheduled yet)</legend>
            <label v-for="x in ctx.unscheduled" :key="x.id" class="flex items-start gap-2 text-[13.5px]"><input v-model="f.others" type="checkbox" :value="x.id" class="mt-1" /><span>{{ x.number }} · {{ x.model }} SN {{ x.serial_no }}<span class="block text-[12px] text-ink-3">{{ x.assignee_name ?? 'Not assigned' }}</span></span></label>
          </fieldset>
          <div><label class="label" for="s-notes">Notes for the visit <span class="font-normal text-ink-3">(internal)</span></label><input id="s-notes" v-model="f.notes" class="input" /></div>
        </template>
      </template>
      <fieldset v-else-if="mode === 'join'" class="space-y-1">
        <legend class="label">Planned visits at this site</legend>
        <label v-for="v in ctx.open_visits" :key="v.id" class="flex items-start gap-2 text-[13.5px]"><input v-model="f.visit_id" type="radio" name="join" :value="v.id" class="mt-1" /><span>{{ v.number }} · {{ date(v.planned_date) }}<template v-if="v.planned_time"> · {{ v.planned_time }}</template><span class="block text-[12px] text-ink-3">{{ v.job_numbers }}</span></span></label>
      </fieldset>
      <div v-else-if="mode === 'remove'"><label class="label" for="s-rm">Why this job leaves the visit</label><input id="s-rm" v-model="f.reason" class="input" /><p class="hint">The job becomes “ready to schedule” again. The other jobs keep the visit.</p></div>
    </template>
    <template #footer>
      <button class="btn" type="button" @click="emit('close')">Cancel</button>
      <button v-if="ctx && !(visit && ctx.job.started)" class="btn btn-primary" type="button" :disabled="busy || !valid" data-schedule-save @click="save">{{ mode === 'new' ? 'Create visit' : mode === 'join' ? 'Add to visit' : mode === 'move' ? 'Move visit' : 'Take out of visit' }}</button>
    </template>
  </UiDialog>
</template>
