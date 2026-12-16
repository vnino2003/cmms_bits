<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, label } from '@bsp/ui/format';
import Uploader from '../components/Uploader.vue';
import { useSession } from '../stores/session';
import { canOpen } from '../nav';
import ProgressSteps from '../components/record/ProgressSteps.vue';
import type { JobStep } from '../lib/jobProgress';
import { SERVICE_TYPE_LABEL } from '@bsp/shared';

/*
 * One pickup or return delivery (docs/25 §7). Kept apart:
 *  - the plan (who, when, where);
 *  - the collection at the client (collector: what was actually taken, from whom, when);
 *  - the arrival at the workshop (receiving staff: checked against the collection record) — the physical intake;
 *  - any discrepancy between the two, with the person following it up.
 * Neither is a technical review, and none of it is the job's completion evidence.
 */
const s = useSession();
const route = useRoute();
const d = ref<any | null>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const { busy, error, ok, run } = useAction();
const id = computed(() => String(route.params.id));
async function load() {
  loadError.value = null;
  try {
    d.value = await api.get(`/movements/${id.value}`);
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(id, load);
const m = computed(() => d.value?.movement);
const can = (a: string) => (d.value?.actions ?? []).includes(a);
const isPickup = computed(() => m.value?.direction === 'pickup');
const STAGES = computed(() =>
  isPickup.value
    ? [
        { key: 'to_schedule', label: 'To arrange' },
        { key: 'scheduled', label: 'Scheduled' },
        { key: 'collected', label: 'Collected · in transit' },
        { key: 'received', label: 'Received at the workshop' },
      ]
    : [
        { key: 'to_schedule', label: 'To arrange' },
        { key: 'scheduled', label: 'Scheduled' },
        { key: 'dispatched', label: 'Left the workshop' },
        // docs/27 §5: a failed attempt is its own state until the workshop confirms the unit is back.
        m.value?.status === 'returning' ? { key: 'returning', label: 'Not delivered · on the way back' } : { key: 'delivered', label: 'Delivered to the client' },
      ],
);
type Act = { key: string; label: string; kind: 'primary' | 'secondary' | 'danger'; attr?: string };
const acts = computed<Act[]>(() => {
  const all: (Act & { when: string })[] = [
    { when: 'collect', key: 'collect', label: 'Record collection…', kind: 'primary', attr: 'data-collect' },
    { when: 'receive', key: 'receive', label: 'Confirm arrival at the workshop…', kind: 'primary', attr: 'data-receive' },
    { when: 'dispatch', key: 'dispatch', label: 'Hand to the driver…', kind: 'primary', attr: 'data-dispatch' },
    { when: 'deliver', key: 'deliver', label: 'Record delivery…', kind: 'primary', attr: 'data-deliver' },
    { when: 'back_at_workshop', key: 'back', label: 'Confirm it is back at the workshop…', kind: 'primary', attr: 'data-back-at-workshop' },
    { when: 'schedule', key: 'schedule', label: m.value?.status === 'scheduled' ? 'Reschedule…' : 'Schedule…', kind: 'secondary', attr: 'data-schedule' },
    { when: 'link_job', key: 'link', label: 'Add a job…', kind: 'secondary' },
    { when: 'not_collected', key: 'not_collected', label: 'Not collected…', kind: 'secondary' },
    { when: 'not_delivered', key: 'not_delivered', label: 'Not delivered…', kind: 'secondary' },
    { when: 'resolve_discrepancy', key: 'resolve', label: 'Resolve discrepancy…', kind: 'secondary' },
    { when: 'cancel', key: 'cancel', label: 'Cancel task…', kind: 'danger' },
  ];
  return all.filter((a) => can(a.when));
});
/** Shown as buttons: every main step, else the first other action (e.g. Schedule…); the rest go under More. */
const shownActs = computed(() => { const p = acts.value.filter((a) => a.kind === 'primary'); return p.length ? p : acts.value.filter((a) => a.kind === 'secondary').slice(0, 1); });
const moreActs = computed(() => acts.value.filter((a) => !shownActs.value.includes(a)));
const menuOpen = ref(false);
const pickAct = (k: string) => { menuOpen.value = false; open(k as never); };
const stageIdx = computed(() => STAGES.value.findIndex((x) => x.key === m.value?.status));
/* The same progress stepper as jobs and requests (docs/29 §11): done, current (or blocked), waiting. */
const mvSteps = computed<JobStep[]>(() =>
  STAGES.value.map((x, i) => {
    const last = i === STAGES.value.length - 1;
    const state = i < stageIdx.value || (i === stageIdx.value && last && x.key !== 'returning') ? 'done' : i === stageIdx.value ? (x.key === 'returning' ? 'blocked' : 'current') : 'pending';
    const note = x.key === 'scheduled' && m.value?.planned_date ? `${m.value.planned_date}${m.value.planned_time ? ' · ' + m.value.planned_time : ''}` : x.key === 'collected' && m.value?.handover_at ? 'by ' + (m.value.collector_name ?? '') : '';
    return { key: x.key, label: x.label, state, note };
  }),
);
const TONE: Record<string, any> = { to_schedule: 'warn', scheduled: 'info', collected: 'violet', dispatched: 'violet', returning: 'warn', received: 'ok', delivered: 'ok', cancelled: 'neutral' };
const statusLabel = computed(() => (m.value?.status === 'cancelled' ? 'Cancelled' : STAGES.value[stageIdx.value]?.label ?? label(m.value?.status)));

const nowLocal = () => {
  const x = new Date();
  x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 16);
};
const iso = (v: string) => new Date(v).toISOString();
const dialog = ref<'' | 'schedule' | 'cancel' | 'collect' | 'not_collected' | 'receive' | 'resolve' | 'dispatch' | 'deliver' | 'not_delivered' | 'back' | 'link'>('');
const collectors = ref<any[]>([]);
const staff = ref<any[]>([]);
const f = reactive<Record<string, any>>({});
async function open(kind: typeof dialog.value) {
  error.value = null;
  const mv = m.value;
  if (kind === 'schedule') {
    collectors.value = (await api.get(`/movements/collectors?client_org_id=${mv.client_org_id}`)).items;
    Object.assign(f, { collector_user_id: mv.collector_user_id ?? '', planned_date: mv.planned_date ?? '', planned_time: mv.planned_time ?? '', location: mv.location ?? '', contact_name: mv.contact_name ?? '', contact_phone: mv.contact_phone ?? '', instructions: mv.instructions ?? '', reason: '' });
  } else if (kind === 'collect') Object.assign(f, { at: nowLocal(), client_person: mv.contact_name ?? '', serial_matches: null, serial_seen: '', condition: '', accessories: '', notes: '', evidence_file_id: null });
  else if (kind === 'receive') {
    if (!staff.value.length) staff.value = (await api.get('/movements/collectors?client_org_id=' + mv.client_org_id)).items;
    Object.assign(f, { at: nowLocal(), location: 'Workshop', serial_matches: null, condition: '', accessories: mv.handover_accessories ?? '', kinds: [], discrepancy_note: '', discrepancy_owner_user_id: '', same_person_reason: '', notes: '' });
  } else if (kind === 'dispatch') Object.assign(f, { at: nowLocal(), condition: '', accessories: '', notes: '' });
  else if (kind === 'deliver') Object.assign(f, { at: nowLocal(), client_person: mv.contact_name ?? '', condition: '', notes: '', evidence_file_id: null });
  else if (kind === 'not_delivered') Object.assign(f, { at: nowLocal(), reason: '', here: false, back_at: nowLocal(), condition: '', accessories: '', notes: '' });
  else if (kind === 'back') Object.assign(f, { back_at: nowLocal(), condition: '', accessories: '', notes: '' });
  else if (kind === 'link') {
    const u = (await api.get('/custody/units')).items.find((x: any) => x.equipment_id === mv.equipment_id);
    f.candidates = (u?.jobs ?? []).filter((j: any) => j.service_location === 'provider_workshop' && !['closed', 'closed_with_exception', 'cancelled'].includes(j.status) && !d.value.jobs.some((x: any) => x.id === j.id));
    f.job_id = f.candidates[0]?.id ?? '';
  } else Object.assign(f, { reason: '', resolution: '' });
  dialog.value = kind;
}
const sameCollector = computed(() => m.value?.handover_by === s.me?.id);
/** docs/27 §4: the same person elsewhere that day, from the visits and tasks already planned (a warning, not a block). */
const dayWarn = ref<string[]>([]);
watch(
  () => [dialog.value, f.collector_user_id, f.planned_date, f.planned_time],
  async () => {
    dayWarn.value = [];
    if (dialog.value !== 'schedule' || !f.collector_user_id || !f.planned_date) return;
    const qs = new URLSearchParams({ date: f.planned_date, user_ids: f.collector_user_id, site_id: m.value.site_id, time: f.planned_time || '', exclude: m.value.id });
    try { dayWarn.value = (await api.get(`/schedule/day?${qs}`)).warnings; } catch { /* the check is advisory */ }
  },
);
const notDelivered = () => {
  const back = f.here ? { back_at_workshop: { at: iso(f.back_at), condition: f.condition, accessories: f.accessories, notes: f.notes } } : {};
  return post('not-delivered', { at: iso(f.at), reason: f.reason, ...back }, f.here ? 'Recorded: not delivered, and back at the workshop. Arrange the return again.' : 'Recorded: not delivered. The unit is with the collector until the workshop confirms it is back.');
};
const post = (path: string, data: Record<string, unknown>, msg: string) =>
  run(async () => {
    const r = await api.post(`/movements/${id.value}/${path}`, data);
    dialog.value = '';
    await load();
    ok.value = r?.slip ? `${msg}; slip ${r.slip.number} issued` : msg;
  });
const DISCREPANCY = [
  ['serial_mismatch', 'Serial number differs'],
  ['missing_accessories', 'Accessories missing'],
  ['damage', 'Damage not noted at collection'],
  ['missing_handover_info', 'Hand-over details missing'],
  ['other', 'Other'],
];
const EVENT: Record<string, string> = { created: 'Arranged', scheduled: 'Scheduled', rescheduled: 'Rescheduled', cancelled: 'Cancelled', collected: 'Collected at the client', not_collected: 'Not collected', received: 'Received at the workshop', discrepancy_resolved: 'Discrepancy resolved', dispatched: 'Left the workshop', delivered: 'Delivered to the client', not_delivered: 'Not delivered (unit still with the collector)', back_at_workshop: 'Confirmed back at the workshop', job_linked: 'Job added' };
const evidence = (fid: string | null) => d.value?.files.find((x: any) => x.id === fid);
</script>

<template>
  <StateBlock :loading="loading" :error="loadError" @retry="load">
    <div v-if="m" class="space-y-4" data-movement :data-status="m.status">
      <div class="detail-head flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div class="min-w-0">
        <nav class="flex flex-wrap gap-x-3 text-[13px] text-ink-3" aria-label="Back to">
          <RouterLink v-if="s.can('custody.manage', 'jobs.read_all')" :to="`/intake?state=${isPickup ? (m.status === 'collected' ? 'in_transit' : 'expected') : ['dispatched', 'returning'].includes(m.status) ? 'in_transit' : 'ready_to_return'}`" class="hover:underline">← Equipment intake &amp; return</RouterLink>
          <RouterLink v-else to="/" class="hover:underline">← My work</RouterLink>
        </nav>
        <div class="page-title mt-1"><p class="record-eyebrow"><span class="font-mono">{{ m.number }}</span> · {{ isPickup ? 'Pickup' : 'Return delivery' }}</p><h1 class="h1">{{ m.manufacturer }} {{ m.model }} <span class="text-ink-3">SN {{ m.serial_no }}</span></h1></div>
        <p class="mt-1 flex flex-wrap items-center gap-2 text-[13.5px]"><StatusBadge :tone="TONE[m.status]" :label="statusLabel" /><span>{{ m.client_name }} · {{ m.site_name }}</span><RouterLink v-if="m.request_number && canOpen(s, '/requests')" class="link" :to="`/requests/${m.request_id}`">{{ m.request_number }}</RouterLink></p>
        </div>
        <div v-if="acts.length" class="flex shrink-0 flex-wrap items-center gap-2 lg:justify-end lg:pt-6" data-movement-actions>
          <button v-for="a in shownActs" :key="a.key" type="button" class="btn" :class="a.kind === 'primary' ? 'btn-primary' : ''" v-bind="a.attr ? { [a.attr]: '' } : {}" @click="open(a.key as never)">{{ a.label }}</button>
          <div v-if="moreActs.length" class="relative" @keydown.esc="menuOpen = false">
            <button type="button" class="btn" :aria-expanded="menuOpen" aria-haspopup="menu" data-more-actions @click="menuOpen = !menuOpen">More<svg class="size-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg></button>
            <div v-if="menuOpen" class="fixed inset-0 z-30" aria-hidden="true" @click="menuOpen = false" />
            <ul v-if="menuOpen" class="mv-menu" role="menu">
              <li v-for="a in moreActs" :key="a.key" role="none">
                <button type="button" role="menuitem" :class="a.kind === 'danger' ? 'text-bad' : ''" v-bind="a.attr ? { [a.attr]: '' } : {}" @click="pickAct(a.key)">{{ a.label }}</button>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <ErrorBox :error="error" />
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

      <ProgressSteps v-if="m.status !== 'cancelled'" :steps="mvSteps" data-stages />
      <p v-else class="callout callout-info">Cancelled: {{ m.cancel_reason }}</p>

      <!-- What the signed-in person can do now -->
      <!-- The collector with nothing to record yet is told what they are waiting for (not an empty page). -->
      <p v-if="!d.actions.length && m.collector_user_id === s.me?.id && ['scheduled','to_schedule','collected','returning','dispatched'].includes(m.status)" class="callout callout-info" data-collector-waiting>
        {{ m.direction === 'delivery'
          ? (m.status === 'scheduled' || m.status === 'to_schedule' ? 'The office hands the unit to you first (Hand to the driver). Then record the delivery here when the client\'s person receives it.' : 'The unit is on its way back to the workshop; the office confirms it there.')
          : m.status === 'collected' ? 'You recorded the collection. The receiving staff confirm the arrival at the workshop after checking the unit, condition and accessories.' : 'The office schedules this pickup; you can record the collection once it is scheduled.' }}
      </p>
      <p v-if="!d.actions.length && m.status === 'collected' && sameCollector && d.policy.independent_receiving_required" class="callout callout-info">Company policy: another receiving staff member confirms the arrival of a unit you collected.</p>
      <p v-if="m.status === 'returning'" class="callout callout-warn" data-returning>Not delivered. The unit is still with {{ m.collector_name ?? 'the collector' }} on the way back: it is not at the workshop until receiving staff confirm it. The return is arranged again after that.</p>

      <div v-if="m.discrepancy_status !== 'none'" class="callout space-y-1" :class="m.discrepancy_status === 'open' ? 'callout-warn' : 'callout-info'" data-discrepancy>
        <p class="font-semibold">{{ m.discrepancy_status === 'open' ? 'Discrepancy to follow up' : 'Discrepancy resolved' }}: {{ (m.discrepancy_kinds ?? []).map((k: string) => label(k)).join(', ') }}</p>
        <p v-if="m.discrepancy_note">{{ m.discrepancy_note }}</p>
        <p v-if="m.discrepancy_owner_name" class="text-[13px]">Follow-up: {{ m.discrepancy_owner_name }}</p>
        <p v-if="m.discrepancy_resolution" class="text-[13px]">Resolution: {{ m.discrepancy_resolution }} — {{ m.discrepancy_resolved_by_name }}, {{ dateTime(m.discrepancy_resolved_at) }}</p>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <section class="card space-y-2" aria-labelledby="plan-h">
          <h2 id="plan-h" class="h2">Plan</h2>
          <dl class="factlist">
            <div><dt>{{ isPickup ? 'Collector' : 'Delivered by' }}</dt><dd>{{ m.collector_name ?? 'Not chosen yet' }}</dd></div>
            <div><dt>Agreed date</dt><dd>{{ m.planned_date ? date(m.planned_date) : 'Not agreed yet' }}<template v-if="m.planned_time"> · {{ m.planned_time }}</template></dd></div>
            <div><dt>Where</dt><dd>{{ m.location || m.site_name }}<span v-if="m.site_address" class="block text-[12.5px] text-ink-3">{{ m.site_address }}</span></dd></div>
            <div><dt>Contact</dt><dd>{{ m.contact_name || '—' }}<template v-if="m.contact_phone"> · <a class="link" :href="`tel:${m.contact_phone}`">{{ m.contact_phone }}</a></template></dd></div>
            <div v-if="m.instructions"><dt>Instructions</dt><dd class="whitespace-pre-line">{{ m.instructions }}</dd></div>
            <div v-if="m.release_basis"><dt>Pull-out authorized by</dt><dd>{{ m.release_basis }}</dd></div>
            <div v-if="m.attempts"><dt>Earlier attempts</dt><dd>{{ m.attempts }}</dd></div>
            <div><dt>Arranged</dt><dd>{{ dateTime(m.created_at) }} · {{ m.created_by_name }}</dd></div>
          </dl>
        </section>
        <section class="card space-y-2" aria-labelledby="jobs-h" data-movement-jobs>
          <h2 id="jobs-h" class="h2">Jobs on this trip</h2>
          <p class="hint">One {{ isPickup ? 'pickup and one arrival' : 'return' }} for all of them. {{ isPickup ? 'Collecting is not service work: no readings or checklist here.' : '' }}</p>
          <ul class="divide-y divide-line text-[13.5px]">
            <li v-for="j in d.jobs" :key="j.id" class="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span><RouterLink v-if="j.open" class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink><span v-else class="font-mono">{{ j.number }}</span> · {{ SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL] ?? label(j.service_type) }}</span><Badge :value="j.status" />
            </li>
          </ul>
        </section>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <section v-if="m.handover_at" class="card space-y-2" aria-labelledby="col-h" data-collection-record>
          <h2 id="col-h" class="h2">{{ isPickup ? 'At the client (collection)' : 'At the client (delivery)' }}</h2>
          <dl class="factlist">
            <div><dt>{{ isPickup ? 'Collected' : 'Delivered' }}</dt><dd>{{ dateTime(m.handover_at) }} · {{ m.handover_by_name }}</dd></div>
            <div><dt>{{ isPickup ? 'Released by' : 'Received by' }}</dt><dd>{{ m.client_person }}</dd></div>
            <div v-if="isPickup"><dt>Serial seen</dt><dd>{{ m.serial_seen || 'Matches the record' }}</dd></div>
            <div v-if="m.handover_condition"><dt>Condition</dt><dd>{{ m.handover_condition }}</dd></div>
            <div v-if="m.handover_accessories"><dt>Accessories</dt><dd>{{ m.handover_accessories }}</dd></div>
            <div v-if="m.handover_notes"><dt>Notes</dt><dd>{{ m.handover_notes }}</dd></div>
            <div><dt>Signed hand-over</dt><dd><a v-if="evidence(m.handover_evidence_file_id)" class="link" :href="fileUrl(m.handover_evidence_file_id)" target="_blank" rel="noopener">{{ evidence(m.handover_evidence_file_id).original_name }}</a><span v-else class="text-ink-3">Not attached</span></dd></div>
          </dl>
        </section>
        <section v-if="m.workshop_at" class="card space-y-2" aria-labelledby="ws-h" data-arrival-record>
          <h2 id="ws-h" class="h2">{{ isPickup ? 'At the workshop (arrival)' : 'Left the workshop' }}</h2>
          <dl class="factlist">
            <div><dt>{{ isPickup ? 'Received' : 'Handed to the driver' }}</dt><dd>{{ dateTime(m.workshop_at) }} · {{ m.workshop_by_name }}</dd></div>
            <div v-if="m.workshop_location"><dt>Where</dt><dd>{{ m.workshop_location }}</dd></div>
            <div v-if="m.workshop_condition"><dt>Condition</dt><dd>{{ m.workshop_condition }}</dd></div>
            <div v-if="m.workshop_accessories"><dt>Accessories</dt><dd>{{ m.workshop_accessories }}</dd></div>
            <div v-if="m.same_person_reason"><dt>Same person collected and received</dt><dd>{{ m.same_person_reason }}</dd></div>
            <div v-if="m.workshop_notes"><dt>Notes</dt><dd>{{ m.workshop_notes }}</dd></div>
          </dl>
          <p v-for="sl in d.slips" :key="sl.id" class="text-[13px]">Slip <a v-if="sl.file_id" class="link" :href="fileUrl(sl.file_id)" target="_blank" rel="noopener">{{ sl.number }}</a><span v-else>{{ sl.number }}</span></p>
        </section>
      </div>

      <section class="card space-y-2" aria-labelledby="ev-h">
        <h2 id="ev-h" class="h2">History</h2>
        <ol class="space-y-1.5 text-[13.5px]">
          <li v-for="e in d.events" :key="e.id" class="border-b border-line pb-1.5 last:border-0">
            <span class="font-medium">{{ EVENT[e.kind] ?? label(e.kind) }}</span><span v-if="e.note" class="text-ink-2"> · {{ e.note }}</span>
            <span class="block text-[12px] text-ink-3">Recorded {{ dateTime(e.at) }} · {{ e.actor }}</span>
          </li>
        </ol>
      </section>

      <!-- Dialogs -->
      <UiDialog :open="dialog === 'schedule'" :title="m.status === 'scheduled' ? 'Reschedule' : 'Schedule'" description="Who goes, when and where. A change to an agreed date, time or person needs a reason (kept in the history)." wide @close="dialog = ''">
        <div><label class="label" for="sc-col">{{ isPickup ? 'Collector' : 'Delivered by' }}</label><select id="sc-col" v-model="f.collector_user_id" class="input"><option value="" disabled>Choose…</option><option v-for="u in collectors" :key="u.id" :value="u.id">{{ u.full_name }}{{ u.position_title ? ` — ${u.position_title}` : '' }}</option></select></div>
        <div class="grid gap-3 sm:grid-cols-2"><div><label class="label" for="sc-d">Date</label><input id="sc-d" v-model="f.planned_date" type="date" class="input" /></div><div><label class="label" for="sc-t">Time (optional)</label><input id="sc-t" v-model="f.planned_time" type="time" class="input" /></div></div>
        <div><label class="label" for="sc-l">Where</label><input id="sc-l" v-model="f.location" class="input" /></div>
        <div class="grid gap-3 sm:grid-cols-2"><div><label class="label" for="sc-cn">Contact</label><input id="sc-cn" v-model="f.contact_name" class="input" /></div><div><label class="label" for="sc-cp">Number</label><input id="sc-cp" v-model="f.contact_phone" class="input" inputmode="tel" /></div></div>
        <div><label class="label" for="sc-i">Instructions</label><textarea id="sc-i" v-model="f.instructions" class="input" rows="2" /></div>
        <ul v-if="dayWarn.length" class="callout callout-warn space-y-0.5 text-[13px]" data-day-warnings><li v-for="x in dayWarn" :key="x">{{ x }}</li></ul>
        <div v-if="m.status === 'scheduled'"><label class="label" for="sc-r">Reason for the change</label><input id="sc-r" v-model="f.reason" class="input" placeholder="e.g. Client asked to move it to Friday" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.collector_user_id || !f.planned_date" @click="post('schedule', { collector_user_id: f.collector_user_id, planned_date: f.planned_date, planned_time: f.planned_time || null, location: f.location, contact_name: f.contact_name, contact_phone: f.contact_phone, instructions: f.instructions, reason: f.reason }, 'Scheduled')">Save</button></template>
      </UiDialog>

      <UiDialog :open="dialog === 'collect'" title="Record collection" description="What you actually took, from whom and when. The unit is then in transit: the workshop confirms its arrival separately." @close="dialog = ''">
        <div><label class="label" for="co-at">Collected at</label><input id="co-at" v-model="f.at" type="datetime-local" class="input input-lg" /></div>
        <div><label class="label" for="co-who">Released by (client side)</label><input id="co-who" v-model="f.client_person" class="input input-lg" /></div>
        <fieldset><legend class="label">Serial on the unit: {{ m.serial_no }}?</legend>
          <div class="grid grid-cols-2 gap-2"><button type="button" class="btn btn-lg" :class="f.serial_matches === true ? 'btn-primary' : ''" :aria-pressed="f.serial_matches === true" @click="f.serial_matches = true">Matches</button><button type="button" class="btn btn-lg" :class="f.serial_matches === false ? 'btn-primary' : ''" :aria-pressed="f.serial_matches === false" @click="f.serial_matches = false">Different</button></div>
        </fieldset>
        <div v-if="f.serial_matches === false"><label class="label" for="co-sn">Serial seen</label><input id="co-sn" v-model="f.serial_seen" class="input" /></div>
        <div><label class="label" for="co-cond">Condition</label><textarea id="co-cond" v-model="f.condition" class="input" rows="2" placeholder="Visible damage, cleanliness…" /></div>
        <div><label class="label" for="co-acc">Accessories taken</label><input id="co-acc" v-model="f.accessories" class="input" placeholder="e.g. power cord, pole clamp" /></div>
        <div class="space-y-1"><p class="label">Signed hand-over or photo <span class="font-normal text-ink-3">(optional)</span></p>
          <Uploader owner-kind="unit_movement" :owner-id="m.id" kind="handover" label="Take photo or attach" accept="image/*,application/pdf" capture="environment" @uploaded="(x) => { f.evidence_file_id = x.id; load(); }" />
          <p v-if="f.evidence_file_id" class="text-[13px] text-ok">Attached.</p>
        </div>
        <div><label class="label" for="co-n">Notes</label><input id="co-n" v-model="f.notes" class="input" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" data-collect-save :disabled="busy || !f.client_person.trim() || f.serial_matches === null || (f.serial_matches === false && !f.serial_seen.trim())" @click="post('collect', { at: iso(f.at), client_person: f.client_person, serial_matches: f.serial_matches, serial_seen: f.serial_seen, condition: f.condition, accessories: f.accessories, evidence_file_id: f.evidence_file_id, notes: f.notes }, 'Collection recorded: the unit is in transit')">Record collection</button></template>
      </UiDialog>

      <UiDialog :open="dialog === 'receive'" title="Confirm arrival at the workshop" description="Check the unit against the collection record. This is the physical intake for every job on the trip (one slip), not a technical check." wide @close="dialog = ''">
        <div class="rounded-md border border-line p-2.5 text-[13px]" data-collection-summary>
          <p class="font-medium">Collected by {{ m.handover_by_name }}, {{ dateTime(m.handover_at) }}, from {{ m.client_person }}</p>
          <p v-if="m.handover_accessories">Accessories listed: {{ m.handover_accessories }}</p>
          <p v-if="m.handover_condition">Condition noted: {{ m.handover_condition }}</p>
        </div>
        <div v-if="sameCollector" class="callout callout-warn space-y-1"><p>You collected this unit yourself. Company policy allows it here; say why no one else can receive it.</p><input v-model="f.same_person_reason" class="input" aria-label="Why you receive it yourself" placeholder="e.g. Only receiving staff on duty today" /></div>
        <div class="grid gap-3 sm:grid-cols-2"><div><label class="label" for="rc-at">Arrived at</label><input id="rc-at" v-model="f.at" type="datetime-local" class="input" /></div><div><label class="label" for="rc-loc">Received at (place)</label><input id="rc-loc" v-model="f.location" class="input" /></div></div>
        <fieldset><legend class="label">Serial on the unit: {{ m.serial_no }}?</legend>
          <div class="grid grid-cols-2 gap-2"><button type="button" class="btn btn-lg" :class="f.serial_matches === true ? 'btn-primary' : ''" :aria-pressed="f.serial_matches === true" @click="f.serial_matches = true">Matches</button><button type="button" class="btn btn-lg" :class="f.serial_matches === false ? 'btn-primary' : ''" :aria-pressed="f.serial_matches === false" @click="f.serial_matches = false">Different</button></div>
        </fieldset>
        <div><label class="label" for="rc-cond">Condition on arrival</label><textarea id="rc-cond" v-model="f.condition" class="input" rows="2" /></div>
        <div><label class="label" for="rc-acc">Accessories received</label><input id="rc-acc" v-model="f.accessories" class="input" /></div>
        <fieldset class="text-[13.5px]"><legend class="label">Anything different from the collection record?</legend>
          <label v-for="[k, t] in DISCREPANCY" :key="k" class="flex items-center gap-2"><input v-model="f.kinds" type="checkbox" :value="k" /> {{ t }}</label>
        </fieldset>
        <template v-if="f.kinds.length || f.serial_matches === false">
          <div><label class="label" for="rc-dn">What is different</label><textarea id="rc-dn" v-model="f.discrepancy_note" class="input" rows="2" /></div>
          <div><label class="label" for="rc-do">Who follows it up</label><select id="rc-do" v-model="f.discrepancy_owner_user_id" class="input"><option value="">Me</option><option v-for="u in staff" :key="u.id" :value="u.id">{{ u.full_name }}</option></select></div>
        </template>
        <div><label class="label" for="rc-n">Notes</label><input id="rc-n" v-model="f.notes" class="input" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" data-receive-save :disabled="busy || f.serial_matches === null || !f.location.trim() || (sameCollector && !f.same_person_reason.trim()) || (f.kinds.length > 0 && !f.discrepancy_note.trim())" @click="post('receive', { at: iso(f.at), location: f.location, serial_matches: f.serial_matches, condition: f.condition, accessories: f.accessories, discrepancy_kinds: f.kinds, discrepancy_note: f.discrepancy_note, discrepancy_owner_user_id: f.discrepancy_owner_user_id || null, same_person_reason: f.same_person_reason, notes: f.notes }, 'Arrival confirmed')">Confirm arrival</button></template>
      </UiDialog>

      <UiDialog :open="dialog === 'dispatch'" title="Hand to the driver" :description="`The unit leaves the workshop with ${m.collector_name}. It stays our responsibility until the client receives it.`" @close="dialog = ''">
        <div><label class="label" for="dp-at">Left at</label><input id="dp-at" v-model="f.at" type="datetime-local" class="input" /></div>
        <div><label class="label" for="dp-c">Condition</label><textarea id="dp-c" v-model="f.condition" class="input" rows="2" /></div>
        <div><label class="label" for="dp-a">Accessories packed</label><input id="dp-a" v-model="f.accessories" class="input" /></div>
        <div><label class="label" for="dp-n">Notes</label><input id="dp-n" v-model="f.notes" class="input" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy" @click="post('dispatch', { at: iso(f.at), condition: f.condition, accessories: f.accessories, notes: f.notes }, 'The unit left the workshop')">Record</button></template>
      </UiDialog>

      <UiDialog :open="dialog === 'deliver'" title="Record delivery" description="The client's person receives the unit. Attach their signed hand-over if you have it: it acknowledges the return of the unit only — not the documents, payment or clinical acceptance." @close="dialog = ''">
        <div><label class="label" for="dl-at">Delivered at</label><input id="dl-at" v-model="f.at" type="datetime-local" class="input input-lg" /></div>
        <div><label class="label" for="dl-who">Received by (client side)</label><input id="dl-who" v-model="f.client_person" class="input input-lg" /></div>
        <div><label class="label" for="dl-c">Condition at hand-over</label><textarea id="dl-c" v-model="f.condition" class="input" rows="2" /></div>
        <div class="space-y-1"><p class="label">Signed hand-over or photo <span class="font-normal text-ink-3">(optional)</span></p><Uploader owner-kind="unit_movement" :owner-id="m.id" kind="handover" label="Take photo or attach" accept="image/*,application/pdf" capture="environment" @uploaded="(x) => { f.evidence_file_id = x.id; load(); }" /><p v-if="f.evidence_file_id" class="text-[13px] text-ok">Attached.</p></div>
        <div><label class="label" for="dl-n">Notes</label><input id="dl-n" v-model="f.notes" class="input" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.client_person.trim()" @click="post('deliver', { at: iso(f.at), client_person: f.client_person, condition: f.condition, evidence_file_id: f.evidence_file_id, notes: f.notes }, 'Delivery recorded')">Record delivery</button></template>
      </UiDialog>

      <UiDialog :open="['cancel', 'not_collected', 'resolve'].includes(dialog)" :title="dialog === 'cancel' ? 'Cancel this task' : dialog === 'not_collected' ? 'Not collected' : 'Resolve the discrepancy'" :description="dialog === 'not_collected' ? 'The task goes back to be arranged again; the attempt is counted.' : dialog === 'cancel' ? 'Only before the unit moves. The jobs stay as they are.' : 'What was found and done. Both records stay as they were.'" @close="dialog = ''">
        <div v-if="dialog === 'resolve'"><label class="label" for="rs-r">Resolution</label><textarea id="rs-r" v-model="f.resolution" class="input" rows="3" /></div>
        <div v-else><label class="label" for="cx-r">Reason</label><textarea id="cx-r" v-model="f.reason" class="input" rows="2" :placeholder="dialog === 'not_collected' ? 'e.g. Unit in use on a patient; contact absent' : ''" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Close</button>
          <button v-if="dialog === 'resolve'" class="btn btn-primary" type="button" :disabled="busy || !f.resolution.trim()" @click="post('resolve-discrepancy', { resolution: f.resolution }, 'Discrepancy resolved')">Save</button>
          <button v-else class="btn btn-primary" type="button" :disabled="busy || !f.reason.trim()" @click="post(dialog === 'cancel' ? 'cancel' : 'not-collected', { reason: f.reason }, dialog === 'cancel' ? 'Cancelled' : 'Recorded; arrange it again')">Save</button></template>
      </UiDialog>
      <UiDialog :open="dialog === 'not_delivered'" title="Not delivered" description="The client did not receive the unit. Until receiving staff confirm it is back, it stays with the collector (the provider's responsibility)." @close="dialog = ''">
        <div><label class="label" for="nd-at">Attempted at</label><input id="nd-at" v-model="f.at" type="datetime-local" class="input" /></div>
        <div><label class="label" for="nd-r">What happened</label><textarea id="nd-r" v-model="f.reason" class="input" rows="2" placeholder="e.g. Ward closed, nobody authorized to receive" /></div>
        <label v-if="s.can('custody.manage') && !(d.policy.independent_receiving_required && m.collector_user_id === s.me?.id)" class="flex items-start gap-2 text-[13.5px]"><input v-model="f.here" type="checkbox" class="mt-1" /> <span>The unit is already back here and I have checked it in</span></label>
        <template v-if="f.here">
          <div><label class="label" for="nd-bat">Back at the workshop at</label><input id="nd-bat" v-model="f.back_at" type="datetime-local" class="input" /></div>
          <div class="grid gap-3 sm:grid-cols-2"><div><label class="label" for="nd-c">Condition</label><input id="nd-c" v-model="f.condition" class="input" /></div><div><label class="label" for="nd-a">Accessories</label><input id="nd-a" v-model="f.accessories" class="input" /></div></div>
        </template>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Close</button><button class="btn btn-primary" type="button" :disabled="busy || !f.reason.trim()" @click="notDelivered">Save</button></template>
      </UiDialog>
      <UiDialog :open="dialog === 'back'" title="Back at the workshop" description="You have the unit in hand. This is not a hand-over from the client and issues no slip; the return is arranged again afterwards." @close="dialog = ''">
        <div><label class="label" for="bk-at">Arrived at</label><input id="bk-at" v-model="f.back_at" type="datetime-local" class="input" /></div>
        <div class="grid gap-3 sm:grid-cols-2"><div><label class="label" for="bk-c">Condition</label><input id="bk-c" v-model="f.condition" class="input" /></div><div><label class="label" for="bk-a">Accessories</label><input id="bk-a" v-model="f.accessories" class="input" /></div></div>
        <div><label class="label" for="bk-n">Notes</label><input id="bk-n" v-model="f.notes" class="input" placeholder="e.g. Shelf B" /></div>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Close</button><button class="btn btn-primary" type="button" :disabled="busy" @click="post('back-at-workshop', { at: iso(f.back_at), condition: f.condition, accessories: f.accessories, notes: f.notes }, 'Back at the workshop; arrange the return again')">Confirm</button></template>
      </UiDialog>
      <UiDialog :open="dialog === 'link'" title="Add a job to this pickup" description="A further workshop job for the same unit travels on the same trip: one arrival, one slip." @close="dialog = ''">
        <select v-if="f.candidates?.length" v-model="f.job_id" class="input" aria-label="Job"><option v-for="j in f.candidates" :key="j.id" :value="j.id">{{ j.number }} · {{ label(j.service_type) }}</option></select>
        <p v-else class="text-[13.5px] text-ink-3">No other open workshop job for this unit.</p>
        <template #footer><button class="btn" type="button" @click="dialog = ''">Close</button><button class="btn btn-primary" type="button" :disabled="busy || !f.job_id" @click="post('jobs', { job_id: f.job_id }, 'Job added to the pickup')">Add</button></template>
      </UiDialog>
    </div>
  </StateBlock>
</template>

<style scoped>
.mv-menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 40; min-width: 14rem; padding: 4px; border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); box-shadow: 0 8px 24px rgb(0 0 0 / 0.12); }
.mv-menu button { display: block; width: 100%; padding: 8px 10px; border-radius: 6px; text-align: left; font-size: 13.5px; }
.mv-menu button:hover, .mv-menu button:focus-visible { background: var(--color-sunken); outline: none; }
</style>
