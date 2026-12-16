<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { label } from '@bsp/ui/format';

/*
 * docs/25 §7: a pickup (unit to the workshop) or a return delivery (unit back to the client) is a logistics task of its
 * own, separate from the service job: who goes, when, where and whom to meet. One task per unit trip, whatever the number
 * of jobs. Without a collector and date it waits under "to schedule".
 */
const props = defineProps<{
  open: boolean;
  direction: 'pickup' | 'delivery';
  unit: { equipment_id: string; client_org_id: string; name: string; site_id?: string; site_name?: string } | null;
  /** pickup: workshop jobs that can travel together; delivery: jobs holding the unit. */
  jobs: { id: string; number: string; status: string; service_type?: string }[];
  preset?: string[];
}>();
const emit = defineEmits<{ close: []; done: [string] }>();
const router = useRouter();
const DONE = ['reviewed', 'closed', 'closed_with_exception', 'cancelled'];
const collectors = ref<any[]>([]);
const busy = ref(false);
const error = ref<string | null>(null);
const f = reactive({ job_ids: [] as string[], confirm: [] as string[], reason: '', collector_user_id: '', planned_date: '', planned_time: '', location: '', contact_name: '', contact_phone: '', instructions: '' });
/** docs/27 §4: the chosen person's other visits and tasks that day (advisory; never blocks). */
const dayWarn = ref<string[]>([]);
watch(
  () => [props.open, f.collector_user_id, f.planned_date, f.planned_time],
  async () => {
    dayWarn.value = [];
    if (!props.open || !f.collector_user_id || !f.planned_date || !props.unit?.site_id) return;
    try {
      dayWarn.value = (await api.get(`/schedule/day?${new URLSearchParams({ date: f.planned_date, user_ids: f.collector_user_id, site_id: props.unit.site_id, time: f.planned_time })}`)).warnings;
    } catch { /* advisory */ }
  },
);
watch(
  () => props.open,
  async (o) => {
    if (!o || !props.unit) return;
    error.value = null;
    Object.assign(f, { job_ids: props.preset?.length ? [...props.preset] : props.jobs.map((j) => j.id), confirm: [], reason: '', collector_user_id: '', planned_date: '', planned_time: '', location: props.unit.site_name ?? '', contact_name: '', contact_phone: '', instructions: '' });
    collectors.value = (await api.get(`/movements/collectors?client_org_id=${props.unit.client_org_id}`)).items;
  },
  { immediate: true },
);
const unfinished = computed(() => (props.direction === 'delivery' ? props.jobs.filter((j) => !DONE.includes(j.status)) : []));
const ready = computed(() => (props.direction === 'pickup' ? f.job_ids.length > 0 : unfinished.value.every((j) => f.confirm.includes(j.id)) && (!unfinished.value.length || f.reason.trim())));
async function save() {
  busy.value = true;
  error.value = null;
  try {
    const r = await api.post('/movements', {
      direction: props.direction,
      equipment_id: props.unit!.equipment_id,
      job_ids: props.direction === 'pickup' ? f.job_ids : [],
      confirm_unfinished_job_ids: f.confirm,
      reason: f.reason,
      collector_user_id: f.collector_user_id || null,
      planned_date: f.planned_date || null,
      planned_time: f.planned_time || null,
      location: f.location,
      contact_name: f.contact_name,
      contact_phone: f.contact_phone,
      instructions: f.instructions,
    });
    emit('done', r.id);
    emit('close');
    await router.push(`/movements/${r.id}`);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog :open="open" :title="direction === 'pickup' ? 'Arrange pickup' : 'Arrange return delivery'" :description="`${unit?.name ?? ''}: ${direction === 'pickup' ? 'someone collects the unit from the client and brings it to the workshop' : 'the unit goes back to the client'}. A task of its own, not part of the service work.`" wide @close="emit('close')">
    <form id="arrange-movement" class="space-y-3" @submit.prevent="save">
      <fieldset v-if="direction === 'pickup'">
        <legend class="label">Jobs this trip is for (one pickup, one arrival)</legend>
        <label v-for="j in jobs" :key="j.id" class="flex items-center gap-2 text-[13.5px]"><input v-model="f.job_ids" type="checkbox" :value="j.id" /> {{ j.number }}<template v-if="j.service_type"> · {{ label(j.service_type) }}</template></label>
      </fieldset>
      <div v-else class="space-y-2">
        <p class="text-[13.5px]">One return for every job holding the unit: {{ jobs.map((j) => j.number).join(', ') }}.</p>
        <div v-if="unfinished.length" class="callout callout-warn space-y-1" data-unfinished>
          <p>Not finished yet — returning the unit now means this work cannot continue without another pickup. Confirm each one:</p>
          <label v-for="j in unfinished" :key="j.id" class="flex items-center gap-2"><input v-model="f.confirm" type="checkbox" :value="j.id" /> {{ j.number }} ({{ label(j.status) }}) goes back unfinished</label>
          <label class="label" for="am-why">Why it goes back now</label><input id="am-why" v-model="f.reason" class="input" placeholder="e.g. Client declined the repair after the assessment" />
        </div>
      </div>
      <div class="grid gap-3 sm:grid-cols-3">
        <div class="sm:col-span-3"><label class="label" for="am-col">{{ direction === 'pickup' ? 'Collector' : 'Delivered by' }} <span class="font-normal text-ink-3">(can be set later)</span></label><select id="am-col" v-model="f.collector_user_id" class="input"><option value="">Not chosen yet</option><option v-for="u in collectors" :key="u.id" :value="u.id">{{ u.full_name }}{{ u.position_title ? ` — ${u.position_title}` : '' }}</option></select></div>
        <div><label class="label" for="am-date">Agreed date</label><input id="am-date" v-model="f.planned_date" type="date" class="input" /></div>
        <div><label class="label" for="am-time">Time <span class="font-normal text-ink-3">(optional)</span></label><input id="am-time" v-model="f.planned_time" type="time" class="input" /></div>
      </div>
      <ul v-if="dayWarn.length" class="callout callout-warn space-y-0.5 text-[13px]" data-day-warnings><li v-for="x in dayWarn" :key="x">{{ x }}</li></ul>
      <div><label class="label" for="am-loc">Where</label><input id="am-loc" v-model="f.location" class="input" placeholder="Site, building, department" /></div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label" for="am-cn">Contact at the client</label><input id="am-cn" v-model="f.contact_name" class="input" /></div>
        <div><label class="label" for="am-cp">Contact number</label><input id="am-cp" v-model="f.contact_phone" class="input" inputmode="tel" /></div>
      </div>
      <div><label class="label" for="am-ins">Instructions for the {{ direction === 'pickup' ? 'collector' : 'driver' }}</label><textarea id="am-ins" v-model="f.instructions" class="input" rows="2" placeholder="e.g. Ask for the biomed office; bring the padded case" /></div>
      <p v-if="!f.collector_user_id || !f.planned_date" class="hint">Without a person and a date the task waits under “to schedule”.</p>
      <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    </form>
    <template #footer><button class="btn" type="button" @click="emit('close')">Cancel</button><button class="btn btn-primary" type="submit" form="arrange-movement" :disabled="busy || !ready" data-arrange-save>{{ direction === 'pickup' ? 'Arrange pickup' : 'Arrange return' }}</button></template>
  </UiDialog>
</template>
