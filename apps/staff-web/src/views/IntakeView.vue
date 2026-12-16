<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, equipmentName, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';
import ArrangeMovementDialog from '../components/movements/ArrangeMovementDialog.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import AcknowledgmentList from '../components/receipts/AcknowledgmentList.vue';

/*
 * Equipment intake & return (docs/25 §6–7): where each client unit physically is, per unit (not per job).
 *   expected (pickup to arrange / scheduled) → on the road (collected, not yet received) → with us → ready to return → returned
 * Pickups and return deliveries are logistics tasks of their own (/movements/:id). A unit the client brings in or
 * collects themselves is recorded here directly.
 * Intake records the hand-over, condition and accessories once for the unit, on every chosen job; a further
 * job for a unit already with us is linked to that intake. Return is one hand-over for every job holding it.
 * Return acknowledgment (docs/35): the client's signed hand-over or return slip for a returned unit is recorded and
 * reviewed here (and on the job); it replaced the separate Receipt sets page. Neither is a payment receipt or clinical acceptance.
 */
const s = useSession();
const route = useRoute();
const router = useRouter();
const units = ref<any[]>([]);
const loaded = ref(false);
const { busy, error, ok, run } = useAction();
const canManage = computed(() => s.can('custody.manage'));
async function load() {
  units.value = (await api.get('/custody/units')).items;
  loaded.value = true;
}
onMounted(load);

const STATES = [
  { key: 'expected', label: 'Expected', hint: 'Workshop work agreed; the unit has not left the client. Arrange a pickup, or record the intake when the client brings it in.' },
  { key: 'in_transit', label: 'On the road', hint: 'Collected from the client or handed to the driver, not yet received at the other end. Not on the Lab Board until it arrives.' },
  { key: 'in_custody', label: 'With us', hint: 'Received and held for work.' },
  { key: 'ready_to_return', label: 'Ready to return', hint: 'Every job holding the unit is reviewed or ended.' },
  { key: 'returned', label: 'Returned', hint: 'Back with the client (last 30 days).' },
  { key: 'acknowledge', label: 'Signed return form', hint: 'Returned units whose client-signed return/hand-over form is not on file yet. Attach the signed form (another person reviews it) or record a client concern. A form signed on the delivery task already counts; nothing else is asked of the client.' },
] as const;
/** Who sees and acts on return acknowledgments (same permissions as the server). */
const canAck = computed(() => s.can('custody.manage', 'jobs.close', 'jobs.assign'));
const ackCount = ref(0);
async function loadAckCount() {
  if (!canAck.value) return;
  try {
    ackCount.value = (await api.get<any>('/receipts?status=open&set_kind=unit_return')).items.length;
  } catch {
    ackCount.value = 0;
  }
}
onMounted(loadAckCount);
const tabs = computed(() => STATES.filter((x) => x.key !== 'acknowledge' || canAck.value));
const state = computed(() => (STATES.some((x) => x.key === route.query.state) ? String(route.query.state) : 'expected'));
const setState = (k: string) => router.replace({ query: { state: k === 'expected' ? undefined : k } });
const count = (k: string) => (k === 'acknowledge' ? ackCount.value : units.value.filter((u) => u.state === k).length);
const shown = computed(() => units.value.filter((u) => u.state === state.value));

const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const dialog = ref<'' | 'intake' | 'return'>('');
const unit = ref<any>(null);
const f = reactive({ at: nowLocal(), counterparty_name: '', condition: '', accessories: '', notes: '', job_ids: [] as string[] });
function openIntake(u: any) {
  unit.value = u;
  Object.assign(f, { at: nowLocal(), counterparty_name: '', condition: '', accessories: '', notes: '', job_ids: u.jobs.filter((j: any) => !j.last_kind || j.last_kind === 'returned_to_client').filter((j: any) => j.service_location === 'provider_workshop' && !['closed', 'closed_with_exception', 'cancelled'].includes(j.status)).map((j: any) => j.id) });
  dialog.value = 'intake';
}
function openReturn(u: any) {
  unit.value = u;
  Object.assign(f, { at: nowLocal(), counterparty_name: '', condition: '', accessories: u.last?.accessories ?? '', notes: '', job_ids: [] });
  dialog.value = 'return';
}
/** docs/25 §7: pickup and return delivery tasks. */
const arrange = reactive({ open: false, direction: 'pickup' as 'pickup' | 'delivery', unit: null as any, jobs: [] as any[] });
const pickupJobs = (u: any) => u.jobs.filter((j: any) => j.service_location === 'provider_workshop' && !j.last_kind && !['closed', 'closed_with_exception', 'cancelled'].includes(j.status));
function openArrange(u: any, direction: 'pickup' | 'delivery') {
  Object.assign(arrange, {
    open: true,
    direction,
    unit: { equipment_id: u.equipment_id, client_org_id: u.client_org_id, name: unitName(u), site_id: u.site_id, site_name: u.site_name },
    jobs: direction === 'pickup' ? pickupJobs(u) : u.jobs.filter((j: any) => j.last_kind === 'received_from_client' || j.last_kind === 'returned_to_workshop'),
  });
}
const MV_TONE: Record<string, any> = { to_schedule: 'warn', scheduled: 'info', collected: 'violet', dispatched: 'violet', returning: 'warn' };
const mvLabel = (m: any) =>
  m.direction === 'pickup'
    ? ({ to_schedule: 'Pickup to arrange', scheduled: 'Pickup scheduled', collected: 'Collected · in transit' } as Record<string, string>)[m.status]
    : ({ to_schedule: 'Return to arrange', scheduled: 'Return scheduled', dispatched: 'Out for delivery', returning: 'Not delivered · coming back' } as Record<string, string>)[m.status];
const held = computed(() => (unit.value?.jobs ?? []).filter((j: any) => j.last_kind && j.last_kind !== 'returned_to_client'));
const notDone = computed(() => held.value.filter((j: any) => !['reviewed', 'closed', 'closed_with_exception', 'cancelled'].includes(j.status)));
const intakeChoices = computed(() => (unit.value?.jobs ?? []).filter((j: any) => (!j.last_kind || j.last_kind === 'returned_to_client') && !['closed', 'closed_with_exception', 'cancelled'].includes(j.status)));
const payload = () => ({ at: new Date(f.at).toISOString(), counterparty_name: f.counterparty_name, condition: f.condition, accessories: f.accessories, notes: f.notes });
const slipMsg = (r: any, what: string) => `${what}${r?.slip ? `; slip ${r.slip.number} issued` : ''}`;
let last: any = null;
const reIntake = (u: any) => u.jobs.some((j: any) => j.service_location === 'provider_workshop' && (!j.last_kind || j.last_kind === 'returned_to_client') && !['closed', 'closed_with_exception', 'cancelled'].includes(j.status));
const intake = () =>
  run(async () => {
    last = await api.post(`/custody/units/${unit.value.equipment_id}/intake`, { ...payload(), job_ids: f.job_ids });
    dialog.value = '';
    await load();
    ok.value = slipMsg(last, 'Intake recorded');
  });
const giveBack = () =>
  run(async () => {
    last = await api.post(`/custody/units/${unit.value.equipment_id}/return`, { ...payload(), confirm_unfinished_job_ids: f.job_ids });
    dialog.value = '';
    await load();
    ok.value = slipMsg(last, `Return recorded for ${last.jobs.join(', ')}; attach the client-signed return form to acknowledge it`);
  });
const link = (u: any, jobId: string) =>
  run(async () => {
    await api.post(`/custody/units/${u.equipment_id}/link`, { job_id: jobId });
    await load();
  }, 'Linked to the existing intake (no new hand-over)');
const unitName = (u: any) => equipmentName(u);

/* docs/32: one scannable row per unit — identity, client, stage, schedule, who, next action. */
const q = ref('');
const open = ref<string | null>(null);
const filtered = computed(() => {
  const t = q.value.trim().toLowerCase();
  if (!t) return shown.value;
  return shown.value.filter((u) => [u.serial_no, u.asset_tag, u.manufacturer, u.model, u.client_name, u.site_name, u.movement?.number, ...u.jobs.map((j: any) => j.number)].filter(Boolean).join(' ').toLowerCase().includes(t));
});
const STAGE: Record<string, { label: string; tone: any }> = {
  expected: { label: 'Expected', tone: 'warn' },
  in_transit: { label: 'On the road', tone: 'violet' },
  in_custody: { label: 'With us', tone: 'info' },
  ready_to_return: { label: 'Ready to return', tone: 'ok' },
  returned: { label: 'Returned', tone: 'neutral' },
};
const stageOf = (u: any) => (u.movement ? { label: mvLabel(u.movement) ?? u.movement.status, tone: MV_TONE[u.movement.status] ?? 'info' } : STAGE[u.state] ?? { label: u.state, tone: 'neutral' });
const when = (u: any) =>
  u.movement?.handover_at ? `Collected ${dateTime(u.movement.handover_at)}`
  : u.movement?.planned_date ? `${date(u.movement.planned_date)}${u.movement.planned_time ? ' ' + u.movement.planned_time : ''}`
  : u.last && !['expected', 'in_transit'].includes(u.state) ? `${u.state === 'returned' ? 'Returned' : 'Received'} ${dateTime(u.last.at)}`
  : 'Not scheduled';
const who = (u: any) => u.movement?.collector_name ?? (u.last && !['expected', 'in_transit'].includes(u.state) ? u.last.counterparty_name : null);
type Act = { label: string; key: string; primary?: boolean; run?: () => void; to?: string };
function actions(u: any): Act[] {
  if (!canManage.value) return u.movement ? [{ label: 'Open task', key: 'open', to: `/movements/${u.movement.id}` }] : [];
  const out: Act[] = [];
  if (u.movement?.status === 'collected') out.push({ label: 'Confirm arrival', key: 'open-arrival', primary: true, to: `/movements/${u.movement.id}` });
  else if (u.movement) out.push({ label: u.movement.direction === 'pickup' ? 'Open pickup' : 'Open delivery', key: 'open', primary: true, to: `/movements/${u.movement.id}` });
  if (!u.movement && (u.state === 'expected' || (u.state === 'returned' && reIntake(u)))) {
    out.push({ label: 'Arrange pickup', key: 'arrange-pickup', primary: true, run: () => openArrange(u, 'pickup') });
    out.push({ label: 'Client brought it in', key: 'intake', run: () => openIntake(u) });
  }
  if (!u.movement && (u.state === 'ready_to_return' || u.state === 'in_custody')) {
    out.push({ label: 'Arrange return', key: 'arrange-return', primary: u.state === 'ready_to_return', run: () => openArrange(u, 'delivery') });
    out.push({ label: 'Client collects it', key: 'return', run: () => openReturn(u) });
  }
  for (const j of u.expected_jobs ?? []) out.push({ label: `Link ${j.number} to this intake`, key: 'link', run: () => void link(u, j.id) });
  return out;
}
</script>

<template>
  <div class="space-y-4">
    <div class="page-title">
      <h1 class="h1">Equipment intake &amp; return</h1>
      <p class="text-[13.5px] text-ink-3">Client units that come to the workshop: where each one is and what happens next. On-site jobs never appear here. Company-owned instruments and tools are under Company inventory.</p>
    </div>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <!-- Stage filter and search, one row -->
    <div class="flex flex-wrap items-center gap-2">
      <nav class="rtabs min-w-0 flex-1" role="tablist" aria-label="Unit state">
        <button v-for="x in tabs" :key="x.key" type="button" role="tab" class="rtab" :aria-selected="state === x.key" :data-state="x.key" @click="setState(x.key)">{{ x.label }}<span v-if="count(x.key)" class="rsection-count">{{ count(x.key) }}</span></button>
      </nav>
      <input v-model="q" type="search" class="input h-9 w-full sm:w-64" placeholder="Serial, client, job, task…" aria-label="Search units" />
    </div>
    <p class="text-[13px] text-ink-3">{{ STATES.find((x) => x.key === state)?.hint }}</p>

    <AcknowledgmentList v-if="state === 'acknowledge'" set-kind="unit_return" status="open" :search="q" empty-text="Every returned unit has its signed return form on file." @changed="(loadAckCount(), load())" @loaded="(n) => !q.trim() && (ackCount = n)" />
    <template v-else-if="filtered.length">
      <!-- Desktop / tablet: one row per unit -->
      <div class="card hidden overflow-x-auto p-0 md:block">
        <table class="tbl intake-tbl" data-units>
          <thead><tr><th>Unit</th><th>Client · site</th><th>Stage</th><th>Schedule · who</th><th>Jobs</th><th class="text-right">Next</th></tr></thead>
          <tbody>
            <template v-for="u in filtered" :key="u.equipment_id">
              <tr data-unit :data-serial="u.serial_no">
                <td class="min-w-44">
                  <RouterLink v-if="s.can('equipment.manage', 'jobs.read_all', 'custody.manage')" class="link font-medium" :to="`/equipment/${u.equipment_id}`">{{ [u.manufacturer, u.model].filter(Boolean).join(' ') }}</RouterLink>
                  <span v-else class="font-medium">{{ [u.manufacturer, u.model].filter(Boolean).join(' ') }}</span>
                  <span class="sub font-mono">SN {{ u.serial_no }}<template v-if="u.asset_tag"> · {{ u.asset_tag }}</template></span>
                </td>
                <td class="col-name">{{ u.client_name }}<span class="sub">{{ u.site_name }}</span></td>
                <td class="min-w-36">
                  <StatusBadge :tone="stageOf(u).tone" :label="stageOf(u).label" />
                  <RouterLink v-if="u.movement" class="sub link font-mono" :to="`/movements/${u.movement.id}`" data-unit-movement>{{ u.movement.number }}</RouterLink>
                  <span v-if="u.movement?.discrepancy_status === 'open'" class="sub text-warn">check on arrival</span>
                </td>
                <td class="min-w-32">{{ when(u) }}<span v-if="who(u)" class="sub">{{ who(u) }}</span></td>
                <td>
                  <span v-for="j in u.jobs" :key="j.id" class="block whitespace-nowrap"><RouterLink class="link font-mono text-[12.5px]" :to="`/jobs/${j.id}`" :title="label(j.status)">{{ j.number }}</RouterLink></span>
                </td>
                <td class="w-px text-right">
                  <div class="flex flex-col items-end gap-1">
                    <template v-for="x in actions(u).slice(0, 1)" :key="x.key">
                      <RouterLink v-if="x.to" :to="x.to" class="btn btn-sm" :class="x.primary ? 'btn-primary' : ''" :[`data-${x.key}`]="''">{{ x.label }}</RouterLink>
                      <button v-else type="button" class="btn btn-sm" :class="x.primary ? 'btn-primary' : ''" :[`data-${x.key}`]="''" :disabled="busy" @click="x.run?.()">{{ x.label }}</button>
                    </template>
                    <button type="button" class="btn btn-sm btn-ghost" :aria-expanded="open === u.equipment_id" @click="open = open === u.equipment_id ? null : u.equipment_id">{{ actions(u).length > 1 ? 'More' : 'Details' }}</button>
                  </div>
                </td>
              </tr>
              <tr v-if="open === u.equipment_id" class="intake-more">
                <td colspan="6">
                  <div class="flex flex-wrap items-start justify-between gap-3 text-[13px]">
                    <div class="space-y-0.5">
                      <p v-if="u.last && !['expected', 'in_transit'].includes(u.state)">{{ u.state === 'returned' ? 'Returned' : 'Received' }} {{ dateTime(u.last.at) }} · {{ u.last.counterparty_name }}</p>
                      <p v-if="u.last?.condition" class="text-ink-3">Condition: {{ u.last.condition }}</p>
                      <p v-if="u.last?.accessories" class="text-ink-3">Accessories: {{ u.last.accessories }}</p>
                      <p v-for="j in u.jobs" :key="j.id" class="text-ink-3">{{ j.number }} · {{ label(j.service_type) }} · from <RouterLink class="link" :to="`/requests/${j.request_id}`">{{ j.request_number }}</RouterLink><template v-if="j.service_location === 'on_site'"> · on site</template></p>
                      <p v-if="u.expected_jobs?.length" class="text-warn">Another workshop job for this unit is not linked to the intake: {{ u.expected_jobs.map((j: any) => j.number).join(', ') }}.</p>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      <template v-for="x in actions(u).slice(1)" :key="x.key + x.label">
                        <RouterLink v-if="x.to" :to="x.to" class="btn btn-sm" :[`data-${x.key}`]="''">{{ x.label }}</RouterLink>
                        <button v-else type="button" class="btn btn-sm" :[`data-${x.key}`]="''" :disabled="busy" @click="x.run?.()">{{ x.label }}</button>
                      </template>
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <!-- Phone: a compact list; the main action at the right of each unit -->
      <ul class="intake-list md:hidden">
        <li v-for="u in filtered" :key="u.equipment_id" data-unit :data-serial="u.serial_no">
          <div class="min-w-0 flex-1">
            <p class="truncate font-medium">{{ [u.manufacturer, u.model].filter(Boolean).join(' ') }}</p>
            <p class="truncate font-mono text-[12.5px]">SN {{ u.serial_no }}</p>
            <p class="truncate text-[12.5px] text-ink-3">{{ u.client_name }} · {{ u.site_name }}</p>
            <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]"><StatusBadge :tone="stageOf(u).tone" :label="stageOf(u).label" /><span class="text-ink-3">{{ when(u) }}<template v-if="who(u)"> · {{ who(u) }}</template></span></p>
          </div>
          <div class="flex shrink-0 flex-col items-end gap-1.5">
            <template v-for="x in actions(u).slice(0, 1)" :key="x.key">
              <RouterLink v-if="x.to" :to="x.to" class="btn btn-sm" :class="x.primary ? 'btn-primary' : ''">{{ x.label }}</RouterLink>
              <button v-else type="button" class="btn btn-sm" :class="x.primary ? 'btn-primary' : ''" :disabled="busy" @click="x.run?.()">{{ x.label }}</button>
            </template>
            <button type="button" class="link text-[12.5px]" @click="open = open === u.equipment_id ? null : u.equipment_id">{{ open === u.equipment_id ? 'Less' : 'More' }}</button>
          </div>
          <div v-if="open === u.equipment_id" class="basis-full space-y-1 border-t border-line pt-2 text-[12.5px]">
            <p v-for="j in u.jobs" :key="j.id"><RouterLink class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink> · {{ label(j.status) }}</p>
            <p v-if="u.last?.condition" class="text-ink-3">Condition: {{ u.last.condition }}</p>
            <p v-if="u.last?.accessories" class="text-ink-3">Accessories: {{ u.last.accessories }}</p>
            <div class="flex flex-wrap gap-1.5 pt-1">
              <template v-for="x in actions(u).slice(1)" :key="x.key + x.label">
                <RouterLink v-if="x.to" :to="x.to" class="btn btn-sm">{{ x.label }}</RouterLink>
                <button v-else type="button" class="btn btn-sm" :disabled="busy" @click="x.run?.()">{{ x.label }}</button>
              </template>
            </div>
          </div>
        </li>
      </ul>
    </template>
    <p v-else-if="loaded" class="muted">{{ q.trim() ? 'No unit matches the search.' : state === 'expected' ? 'No unit is expected at the workshop.' : state === 'in_transit' ? 'No unit is on the road.' : state === 'in_custody' ? 'No client unit is with us.' : state === 'ready_to_return' ? 'Nothing is ready to go back.' : 'No unit returned in the last 30 days.' }}</p>

    <UiDialog :open="dialog === 'intake'" title="Client brought the unit in" :description="`${unit ? unitName(unit) : ''}: handed to us at the workshop. One hand-over and one slip, recorded on each job chosen.`" wide @close="dialog = ''">
      <fieldset>
        <legend class="label">Jobs this unit came in for</legend>
        <label v-for="j in intakeChoices" :key="j.id" class="flex items-center gap-2 text-[13.5px]"><input v-model="f.job_ids" type="checkbox" :value="j.id" :disabled="j.service_location !== 'provider_workshop'" /> {{ j.number }} · {{ label(j.service_type) }}<span v-if="j.service_location !== 'provider_workshop'" class="text-ink-3"> (on site: record the pull-out on the job first)</span></label>
      </fieldset>
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="in-at">Received at</label><input id="in-at" v-model="f.at" type="datetime-local" class="input" /></div>
        <div><label class="label" for="in-who">Handed over by (client side)</label><input id="in-who" v-model="f.counterparty_name" class="input" /></div>
      </div>
      <div><label class="label" for="in-cond">Condition as received</label><textarea id="in-cond" v-model="f.condition" class="input" rows="2" placeholder="Visible damage, missing labels, cleanliness…" /></div>
      <div><label class="label" for="in-acc">Accessories received</label><input id="in-acc" v-model="f.accessories" class="input" placeholder="e.g. power cord, pole clamp" /></div>
      <div><label class="label" for="in-notes">Notes <span class="font-normal text-ink-3">(optional)</span></label><input id="in-notes" v-model="f.notes" class="input" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.job_ids.length || !f.counterparty_name.trim()" data-intake-save @click="intake">Record intake</button></template>
    </UiDialog>

    <UiDialog :open="dialog === 'return'" title="Client collects the unit" :description="`${unit ? unitName(unit) : ''} goes back to the client at the workshop: one hand-over for ${held.map((j: any) => j.number).join(', ')}.`" wide @close="dialog = ''">
      <div v-if="notDone.length" class="callout callout-warn space-y-1" data-unfinished>
        <p>{{ notDone.map((j: any) => j.number).join(', ') }} {{ notDone.length === 1 ? 'is' : 'are' }} not finished. Work in progress or in review blocks the return; otherwise confirm each one and say in the notes why the unit goes back now.</p>
        <label v-for="j in notDone" :key="j.id" class="flex items-center gap-2"><input v-model="f.job_ids" type="checkbox" :value="j.id" /> {{ j.number }} ({{ label(j.status) }}) goes back unfinished</label>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="rt-at">Returned at</label><input id="rt-at" v-model="f.at" type="datetime-local" class="input" /></div>
        <div><label class="label" for="rt-who">Received by (client side)</label><input id="rt-who" v-model="f.counterparty_name" class="input" /></div>
      </div>
      <div><label class="label" for="rt-cond">Condition as returned</label><textarea id="rt-cond" v-model="f.condition" class="input" rows="2" /></div>
      <div><label class="label" for="rt-acc">Accessories returned</label><input id="rt-acc" v-model="f.accessories" class="input" /></div>
      <div><label class="label" for="rt-notes">Notes{{ notDone.length ? '' : ' (optional)' }}</label><input id="rt-notes" v-model="f.notes" class="input" /></div>
      <p class="hint">Have the client's representative sign the return slip; attaching the signed copy is the client's acknowledgment of the unit (not payment or clinical acceptance).</p>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.counterparty_name.trim() || (notDone.length > 0 && (!f.notes.trim() || notDone.some((j: any) => !f.job_ids.includes(j.id))))" data-return-save @click="giveBack">Record return</button></template>
    </UiDialog>
    <ArrangeMovementDialog :open="arrange.open" :direction="arrange.direction" :unit="arrange.unit" :jobs="arrange.jobs" @close="arrange.open = false" />
  </div>
</template>

<style scoped>
.intake-tbl td { vertical-align: top; }
.intake-more td { background: var(--color-canvas); }
.intake-list { border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); }
.intake-list > li { display: flex; flex-wrap: wrap; gap: 10px; padding: 10px 12px; }
.intake-list > li + li { border-top: 1px solid var(--color-line); }
</style>
