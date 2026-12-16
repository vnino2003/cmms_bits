<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime, label } from '@bsp/ui/format';
import RecordHistory from '../components/record/RecordHistory.vue';
import AssetPanel from '../components/assets/AssetPanel.vue';

const STATUSES = ['in_service', 'in_use_on_job', 'out_for_calibration', 'under_repair', 'out_of_service', 'retired'];
const route = useRoute();
const router = useRouter();
const data = ref<any | null>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const options = ref<{ staff: any[]; jobs: any[] }>({ staff: [], jobs: [] });
const st = reactive({ status: '', reason: '', job_id: '' });
const ed = reactive({ name: '', manufacturer: '', model: '', serial_no: '', notes: '' });
const editing = ref(false);
const { busy, error, ok, run } = useAction();

const item = computed(() => data.value?.item);
const editable = computed(() => data.value?.can_edit && item.value?.status !== 'retired');

async function load() {
  loadError.value = null;
  try {
    const r = await api.get(`/inventory/${route.params.id}`);
    // A reference instrument is one record, shown on its instrument page (asset, certificates, use).
    if (r.item.instrument_id) return void router.replace(`/instruments/${r.item.instrument_id}`);
    data.value = r;
    const i = r.item;
    Object.assign(st, { status: '', reason: '', job_id: '' });
    Object.assign(ed, { name: i.name, manufacturer: i.manufacturer, model: i.model, serial_no: i.serial_no, notes: i.notes });
    if (data.value.can_edit && !options.value.staff.length) options.value = await api.get('/inventory/options');
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(() => route.params.id, load);

const changeStatus = () =>
  run(async () => {
    await api.post(`/inventory/${item.value.id}/status`, {
      status: st.status || item.value.status,
      reason: st.reason,
      job_id: (st.status || item.value.status) === 'in_use_on_job' ? st.job_id || null : null,
    });
    await load();
  }, 'Status recorded');
const saveDetails = () =>
  run(async () => {
    await api.patch(`/inventory/${item.value.id}`, { ...ed });
    editing.value = false;
    await load();
  }, 'Details saved');
</script>
<template>
  <StateBlock :loading="loading" :error="loadError" @retry="load">
    <div v-if="item" class="space-y-4">
      <div class="detail-head">
        <RouterLink to="/inventory" class="text-[13px] text-ink-3 hover:underline">← Company inventory</RouterLink>
        <div class="page-title mt-1"><p class="record-eyebrow font-mono">{{ item.asset_tag }}</p><h1 class="h1">{{ item.name }}</h1></div>
      </div>
      <dl class="facts">
        <div><dt>Status</dt><dd><Badge :value="item.status" /><RouterLink v-if="item.status_job_number" class="link ml-2 text-[13px]" :to="`/jobs/${item.status_job_id}`">{{ item.status_job_number }}</RouterLink></dd></div>
        <div><dt>Category</dt><dd>{{ label(item.category) }}</dd></div>
        <div><dt>Make / model</dt><dd>{{ [item.manufacturer, item.model].filter(Boolean).join(' ') || '—' }}</dd></div>
        <div><dt>Serial no.</dt><dd>{{ item.serial_no || '—' }}</dd></div>
        <div><dt>Owner</dt><dd>Company</dd></div>
        <div><dt>Registered</dt><dd>{{ dateTime(item.created_at) }} · {{ item.created_by_name }}</dd></div>
      </dl>
      <p v-if="item.notes" class="text-[13.5px] text-ink-2 whitespace-pre-line">{{ item.notes }}</p>
      <div v-if="item.status === 'retired'" class="callout callout-info">Retired items are kept as a record and can no longer be changed.</div>
      <ErrorBox :error="error" />
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

      <section class="card space-y-2" aria-labelledby="where-h">
        <h2 id="where-h" class="h2">Where it is and who answers for it</h2>
        <AssetPanel :asset="{ ...item, location_text: item.location }" :can-edit="editable" @changed="load" />
      </section>

      <section v-if="editable" class="card space-y-3" aria-labelledby="status-h">
        <h2 id="status-h" class="h2">Change status</h2>
        <form class="grid gap-3 sm:grid-cols-2" @submit.prevent="changeStatus">
          <label class="label">New status<select v-model="st.status" class="input"><option value="">Keep {{ label(item.status).toLowerCase() }}</option><option v-for="x in STATUSES.filter((s) => s !== item.status)" :key="x" :value="x">{{ label(x) }}</option></select></label>
          <label v-if="(st.status || item.status) === 'in_use_on_job'" class="label">Job<select v-model="st.job_id" class="input" required><option value="">Choose…</option><option v-for="j in options.jobs" :key="j.id" :value="j.id">{{ j.number }} · {{ j.client_name }}</option></select></label>
          <label class="label sm:col-span-2">Reason (kept in the history)<textarea v-model="st.reason" class="input" rows="2" required maxlength="1000" /></label>
          <p v-if="st.status === 'retired'" class="callout callout-warn sm:col-span-2">Retiring is final: the item stays in the register as a record and cannot be changed again.</p>
          <div class="sm:col-span-2"><button class="btn btn-primary" :disabled="busy || !st.reason.trim()">{{ st.status === 'retired' ? 'Retire item' : 'Record change' }}</button></div>
        </form>
      </section>

      <section v-if="editable" class="card space-y-3">
        <div class="flex items-center justify-between"><h2 class="h2">Details</h2><button v-if="!editing" class="btn" @click="editing = true">Edit details</button></div>
        <form v-if="editing" class="grid gap-3 sm:grid-cols-2" @submit.prevent="saveDetails">
          <label class="label sm:col-span-2">Name<input v-model="ed.name" class="input" required maxlength="200" /></label>
          <label class="label">Make<input v-model="ed.manufacturer" class="input" maxlength="100" /></label>
          <label class="label">Model<input v-model="ed.model" class="input" maxlength="100" /></label>
          <label class="label">Serial no.<input v-model="ed.serial_no" class="input" maxlength="100" /></label>
          <label class="label sm:col-span-2">Notes<textarea v-model="ed.notes" class="input" rows="2" maxlength="2000" /></label>
          <div class="flex gap-2 sm:col-span-2"><button class="btn btn-primary" :disabled="busy">Save</button><button type="button" class="btn" @click="editing = false">Cancel</button></div>
        </form>
        <p v-else class="muted text-[13px]">Changes to details are recorded in the audit log with the old and new values.</p>
      </section>

      <section v-if="data.movements.length" aria-labelledby="mov-h" data-asset-movements>
        <h2 id="mov-h" class="h2 mb-2">Location, custodian and hand-outs</h2>
        <ol class="space-y-1 text-[13.5px]">
          <li v-for="m in data.movements" :key="m.id" class="rounded-md border border-line px-3 py-2">
            <span class="font-medium">{{ { location: 'Moved', custodian: 'Custodian', checkout: 'Handed out', checkin: 'Back in', linked: 'Linked' }[m.kind as string] ?? label(m.kind) }}</span>
            <template v-if="m.kind === 'location'"> to {{ m.location_name ?? (m.location || '—') }}</template>
            <template v-if="m.kind === 'custodian'"> → {{ m.custodian_name ?? 'unassigned' }}</template>
            <template v-if="m.kind === 'checkout'"> to {{ m.holder_name }}<template v-if="m.job_number"> for {{ m.job_number }}</template></template>
            <span v-if="m.reason" class="text-ink-2"> · {{ m.reason }}</span>
            <span class="block text-[12px] text-ink-3">{{ dateTime(m.at) }} · {{ m.actor_name }}</span>
          </li>
        </ol>
      </section>
      <section aria-labelledby="hist-h">
        <h2 id="hist-h" class="h2 mb-2">Status history</h2>
        <ol class="space-y-2">
          <li v-for="h in data.history" :key="h.id" class="card p-3">
            <div class="flex flex-wrap items-center gap-2 text-[13px]">
              <Badge v-if="h.from_status" :value="h.from_status" /><span v-if="h.from_status" aria-hidden="true">→</span><Badge :value="h.to_status" />
              <RouterLink v-if="h.job_number" class="link" :to="`/jobs/${h.job_id}`">{{ h.job_number }}</RouterLink>
            </div>
            <p class="mt-1 text-[13.5px]">{{ h.reason }}</p>
            <p class="mt-1 text-[12px] text-ink-3">{{ dateTime(h.at) }} · {{ h.actor_name }}<template v-if="h.location"> · {{ h.location }}</template><template v-if="h.custodian_name"> · custodian {{ h.custodian_name }}</template></p>
          </li>
        </ol>
      </section>
      <section class="card" aria-labelledby="rec-h">
        <h2 id="rec-h" class="h2 mb-2">History</h2>
        <RecordHistory kind="inventory" :id="String(route.params.id)" :refresh-key="data" />
      </section>
    </div>
  </StateBlock>
</template>
