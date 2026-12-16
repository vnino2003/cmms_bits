<script setup lang="ts">
import { ENCODED_CHANNELS, SERVICE_LOCATION_LABEL, SERVICE_LOCATIONS, SERVICE_TYPE_LABEL, SERVICE_TYPES } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { equipmentName, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';

const s = useSession();
const router = useRouter();
const route = useRoute();
// Context from a client or equipment record (New request for this unit / this client): no re-encoding.
const pre = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '');
const clients = ref<any[]>([]);
const sites = ref<any[]>([]);
const equipment = ref<any[]>([]);
/* Every unit seen in a search stays choosable on the lines: a later search must not drop a unit already chosen. */
const known = ref<Record<string, any>>({});
const lineUnits = computed(() => Object.values(known.value).filter((e: any) => e.site_id === form.site_id));
const clientUsers = ref<any[]>([]);
const form = reactive({
  client_org_id: pre('client_org_id') || (s.me?.client_org_id ?? ''),
  site_id: pre('site_id'),
  description: '',
  preferred_schedule: '',
  channel: 'phone',
  channel_evidence: '',
  requester_name: '',
  requested_by_user_id: '' as string,
});
interface Line {
  equipment_id: string;
  unknown: boolean;
  unknown_equipment: { manufacturer: string; model: string; serial_no: string; description: string };
  service_type: string;
  service_location: string;
  problem: string;
}
const blank = (): Line => ({ equipment_id: '', unknown: false, unknown_equipment: { manufacturer: '', model: '', serial_no: '', description: '' }, service_type: 'repair', service_location: 'on_site', problem: '' });
const lines = ref<Line[]>([blank()]);
const filter = ref('');
const idem = crypto.randomUUID();
const { busy, error, run } = useAction();

const requesterSites = computed(() => (s.isProvider ? sites.value : sites.value.filter((x) => s.hasAuthority('requester', x.id))));
const siteEquipment = computed(() => equipment.value.filter((e) => e.site_id === form.site_id && e.status !== 'inactive' && (!filter.value || equipmentName(e).toLowerCase().includes(filter.value.toLowerCase()))));

async function loadClient() {
  if (!form.client_org_id) return;
  const d = await api.get(`/clients/${form.client_org_id}`);
  sites.value = d.sites.filter((x: any) => x.is_active !== false);
  clientUsers.value = (d.contacts ?? []).filter((u: any) => u.is_active);
  await findUnits();
  if (!requesterSites.value.some((x) => x.id === form.site_id)) form.site_id = requesterSites.value[0]?.id ?? '';
}
/** Units of this client, searched on the server (a large register is never loaded whole). */
async function findUnits() {
  const q = new URLSearchParams({ client_org_id: form.client_org_id, page_size: '100', sort: 'model', q: filter.value.trim() });
  if (form.site_id) q.set('site_id', form.site_id);
  equipment.value = (await api.get(`/equipment?${q}`)).items;
  for (const e of equipment.value) known.value[e.id] = e;
}
onMounted(async () => {
  if (s.isProvider) clients.value = (await api.get('/clients')).items;
  await loadClient();
  const unit = pre('equipment_id');
  if (unit && equipment.value.some((e) => e.id === unit)) addUnits([unit]);
});
watch(() => form.client_org_id, loadClient);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch([filter, () => form.site_id], () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => form.client_org_id && findUnits(), 250);
});

function addUnits(ids: string[]) {
  for (const id of ids) if (!lines.value.some((l) => l.equipment_id === id)) lines.value.push({ ...blank(), equipment_id: id, service_type: lines.value[0]?.service_type ?? 'repair' });
  lines.value = lines.value.filter((l) => l.unknown || l.equipment_id);
  if (!lines.value.length) lines.value.push(blank());
}
async function submit() {
  const payload: Record<string, unknown> = {
    site_id: form.site_id,
    description: form.description,
    preferred_schedule: form.preferred_schedule,
    idempotency_key: idem,
    lines: lines.value.map((l) => ({
      equipment_id: l.unknown ? null : l.equipment_id || null,
      unknown_equipment: l.unknown ? l.unknown_equipment : null,
      service_type: l.service_type,
      service_location: l.service_location,
      problem: l.problem,
    })),
  };
  if (s.isProvider) Object.assign(payload, { client_org_id: form.client_org_id, channel: form.channel, channel_evidence: form.channel_evidence, requester_name: form.requested_by_user_id ? (clientUsers.value.find((u: any) => u.id === form.requested_by_user_id)?.full_name ?? form.requester_name) : form.requester_name, requested_by_user_id: form.requested_by_user_id || null });
  let id = '';
  if (await run(async () => (id = (await api.post('/requests', payload)).id))) await router.push(`/requests/${id}`);
}
</script>
<template>
  <form class="space-y-4" @submit.prevent="submit">
    <div class="page-title"><p class="record-eyebrow">Service requests</p><h1 class="h1">New service request</h1></div>
    <div class="card grid gap-3 md:grid-cols-2">
      <template v-if="s.isProvider">
        <div><label class="label">Client</label><select v-model="form.client_org_id" class="input" required><option value="" disabled>Choose…</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }}</option></select></div>
        <div><label class="label">Received through</label><select v-model="form.channel" class="input"><option v-for="ch in ENCODED_CHANNELS" :key="ch" :value="ch">{{ label(ch) }}</option></select></div>
        <div>
          <label class="label">Actual requester (client contact)</label>
          <select v-model="form.requested_by_user_id" class="input"><option value="">Not a recorded contact (type the name below)</option><option v-for="u in clientUsers" :key="u.id" :value="u.id">{{ u.full_name }}</option></select>
          <input v-if="!form.requested_by_user_id" v-model="form.requester_name" class="input mt-1" placeholder="Name and position of the person who asked" required />
        </div>
        <div><label class="label">Evidence of the request</label><input v-model="form.channel_evidence" class="input" placeholder="e.g. Call 10:15 to Carla; email subject …" required /></div>
      </template>
      <div><label class="label">Site</label><select v-model="form.site_id" class="input" required><option v-for="x in requesterSites" :key="x.id" :value="x.id">{{ x.name }}</option></select></div>
      <div><label class="label">Preferred schedule</label><input v-model="form.preferred_schedule" class="input" placeholder="e.g. weekdays after 2 PM" /></div>
      <div class="md:col-span-2"><label class="label">What is needed</label><textarea v-model="form.description" class="input" rows="2" required /></div>
    </div>

    <div class="card space-y-2">
      <h2 class="h2">Add registered units of this site</h2>
      <input v-model="filter" class="input" placeholder="Search serial, asset tag, model…" />
      <div class="max-h-56 overflow-y-auto rounded border border-line">
        <label v-for="e in siteEquipment" :key="e.id" class="flex items-center gap-2 border-b border-line px-2 py-1 text-sm">
          <input type="checkbox" :checked="lines.some((l) => l.equipment_id === e.id)" @change="($event.target as HTMLInputElement).checked ? addUnits([e.id]) : (lines = lines.filter((l) => l.equipment_id !== e.id))" />
          {{ equipmentName(e) }} <span class="text-xs text-ink-3">{{ e.department_name }}</span>
        </label>
        <p v-if="!siteEquipment.length" class="muted p-2">No registered units match.</p>
      </div>
      <button type="button" class="btn" @click="addUnits(siteEquipment.map((e) => e.id))">Add all listed</button>
    </div>

    <div class="card space-y-2">
      <h2 class="h2">Equipment lines ({{ lines.length }}) — each unit gets its own job and result</h2>
      <div v-for="(l, i) in lines" :key="i" class="grid gap-2 rounded border border-line p-2 md:grid-cols-12">
        <div class="md:col-span-4">
          <template v-if="!l.unknown">
            <select v-model="l.equipment_id" class="input" required><option value="" disabled>Choose unit…</option><option v-for="e in lineUnits" :key="e.id" :value="e.id">{{ equipmentName(e) }}</option></select>
          </template>
          <div v-else class="grid grid-cols-2 gap-1">
            <input v-model="l.unknown_equipment.description" class="input col-span-2" placeholder="Describe the unit (required)" required />
            <input v-model="l.unknown_equipment.manufacturer" class="input" placeholder="Brand" />
            <input v-model="l.unknown_equipment.model" class="input" placeholder="Model" />
            <input v-model="l.unknown_equipment.serial_no" class="input col-span-2" placeholder="Serial no." />
          </div>
          <label class="mt-1 flex items-center gap-1 text-xs"><input v-model="l.unknown" type="checkbox" /> Unit not in the list</label>
        </div>
        <div class="md:col-span-2"><select v-model="l.service_type" class="input"><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t] }}</option></select></div>
        <div class="md:col-span-2"><select v-model="l.service_location" class="input"><option v-for="t in SERVICE_LOCATIONS" :key="t" :value="t">{{ SERVICE_LOCATION_LABEL[t] }}</option></select></div>
        <div class="md:col-span-3"><input v-model="l.problem" class="input" placeholder="Problem / notes for this unit" /></div>
        <div class="md:col-span-1"><button type="button" class="btn btn-danger" :disabled="lines.length === 1" @click="lines.splice(i, 1)">Remove</button></div>
      </div>
      <button type="button" class="btn" @click="lines.push(blank())">Add line</button>
    </div>
    <ErrorBox :error="error" />
    <button class="btn btn-primary" :disabled="busy">Submit request</button>
  </form>
</template>
