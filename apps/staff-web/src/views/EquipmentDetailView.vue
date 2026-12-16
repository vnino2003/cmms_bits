<script setup lang="ts">
/*
 * One client unit and the work done on it (docs/16 §5):
 * - Service history lists every job on the unit and every result version, so a later pass never hides
 *   an earlier failure.
 * - Documents carry revision / withdrawal state.
 * - Also shown: custody slips, completion evidence (where permitted) and registry activity.
 * Journeys: Hospital → Equipment → History → Job → Report, and Job → Equipment → earlier history.
 */
import RecordHistory from '../components/record/RecordHistory.vue';
import { useSession } from '../stores/session';
import { ASSESSMENT_CONCLUSION_LABEL, DOC_KIND_LABEL, SERVICE_TYPE_LABEL, readingKind, CUSTODY_KIND_LABEL } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import RecordHeader from '../components/record/RecordHeader.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import EquipmentLabel from '../components/EquipmentLabel.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, label } from '@bsp/ui/format';

const route = useRoute();
const router = useRouter();
const id = computed(() => route.params.id as string);
// Registry history is for office readers (same rule as the server).
const sess = useSession();
const office = computed(() => sess.can('jobs.read_all', 'clients.manage', 'equipment.manage', 'requests.manage', 'quotations.manage', 'contracts.manage', 'billing.manage', 'reports.read'));
const d = ref<any>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const org = ref<any>(null);
const { busy, error, ok, run } = useAction();
async function load() {
  loadError.value = null;
  try {
    d.value = await api.get(`/equipment/${id.value}`);
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(id, () => {
  loading.value = true;
  load();
});

const TABS = [
  { k: 'history', t: 'Service history' },
  { k: 'documents', t: 'Documents' },
  { k: 'custody', t: 'Custody & evidence' },
  { k: 'details', t: 'Record details' },
] as const;
const tab = computed(() => (TABS.some((t) => t.k === route.query.tab) ? (route.query.tab as string) : 'history'));
const setTab = (k: string) => router.replace({ query: { ...route.query, tab: k === 'history' ? undefined : k } });
function tabKey(e: KeyboardEvent, i: number) {
  const n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!n) return;
  const next = TABS[(i + n + TABS.length) % TABS.length]!;
  setTab(next.k);
  requestAnimationFrame(() => document.getElementById(`eqtab-${next.k}`)?.focus());
}

const e = computed(() => d.value?.equipment);
/** One physical movement per line, however many jobs it was recorded on (docs/25 §6). */
const custodyLines = computed(() => {
  const out: any[] = [];
  for (const c of d.value?.custody ?? []) {
    const same = c.movement_id && out.find((x) => x.movement_id === c.movement_id && x.kind === c.kind);
    if (same) same.jobs.push(c.job_number);
    else out.push({ ...c, jobs: [c.job_number] });
  }
  return out;
});
const resultsOf = (jobId: string) => (d.value?.results ?? []).filter((r: any) => r.job_id === jobId);
const docsOf = (jobId: string) => (d.value?.documents ?? []).filter((x: any) => x.job_id === jobId);
const reviewState = (r: any) => (r.status === 'approved' ? 'Reviewed and approved' : r.status === 'returned' ? 'Returned for correction' : 'Submitted, awaiting review');
const open = reactive<Record<string, boolean>>({});

/* Placement edit (equipment.manage): sites and departments of THIS client only. */
const edit = reactive({ open: false, site_id: '', department_id: '', asset_tag: '', description: '', status: 'active', reason: '' });
async function startEdit() {
  org.value = org.value ?? (await api.get(`/clients/${e.value.client_org_id}`));
  Object.assign(edit, { open: true, site_id: e.value.site_id, department_id: e.value.department_id ?? '', asset_tag: e.value.asset_tag, description: e.value.description, status: e.value.status === 'inactive' ? 'inactive' : 'active', reason: '' });
}
const editDepts = computed(() => (org.value?.departments ?? []).filter((x: any) => x.site_id === edit.site_id));
const save = () =>
  run(async () => {
    await api.patch(`/equipment/${id.value}`, { site_id: edit.site_id, department_id: edit.department_id || null, asset_tag: edit.asset_tag, description: edit.description, status: edit.status, reason: edit.reason });
    edit.open = false;
    await load();
  }, 'Unit record updated');
const newRequest = computed(() => (e.value ? `/requests/new?client_org_id=${e.value.client_org_id}&site_id=${e.value.site_id}&equipment_id=${e.value.id}` : ''));
</script>

<template>
  <StateBlock :loading="loading" :error="loadError" @retry="load">
    <div v-if="d" class="space-y-4">
      <nav class="text-[13px] text-ink-3" aria-label="Breadcrumb">
        <RouterLink class="link" :to="`/clients/${e.client_org_id}?tab=equipment`">{{ e.client_name }}</RouterLink> › <span>Equipment</span>
      </nav>
      <RecordHeader :type="`Client unit · ${e.category || 'no category'}`" :title="`${e.manufacturer} ${e.model}`" sans>
        <template v-if="e.status !== 'active'" #badges><Badge :value="e.status" /></template>
        <template #subtitle>
          <dl class="hfacts mt-3!">
            <div><dt>Serial no.</dt><dd class="font-mono">{{ e.serial_no }}</dd></div>
            <div><dt>Asset tag</dt><dd :class="e.asset_tag ? 'font-mono' : 'text-ink-3'">{{ e.asset_tag || 'None' }}</dd></div>
            <div class="hfacts-wide"><dt>Client</dt><dd>{{ e.client_name }}</dd></div>
            <div><dt>Site</dt><dd>{{ e.site_name }}<template v-if="e.department_name"> · {{ e.department_name }}</template></dd></div>
          </dl>
        </template>
        <template v-if="d.may.request || d.may.edit" #actions>
          <RouterLink v-if="d.may.request" class="btn btn-primary" :to="newRequest">New request for this unit</RouterLink>
          <button v-if="d.may.edit" class="btn" @click="startEdit">Edit record</button>
        </template>
      </RecordHeader>
      <ErrorBox :error="error" />
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
      <!-- Open findings (docs/23): an assessment's recommended work not yet done. A closed assessment is not a repair. -->
      <section v-if="d.open_findings?.length" class="rounded-lg border border-warn/30 bg-warn-soft p-3 text-[13.5px]" aria-label="Open findings" data-open-findings>
        <p class="font-semibold text-warn">Open finding{{ d.open_findings.length > 1 ? 's' : '' }}: not repaired</p>
        <ul class="mt-1 space-y-1">
          <li v-for="x in d.open_findings" :key="x.job_id">
            {{ ASSESSMENT_CONCLUSION_LABEL[x.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL] }} by assessment <RouterLink class="link font-mono" :to="`/jobs/${x.job_id}`">{{ x.job_number }}</RouterLink> ({{ date(x.service_date) }})<template v-if="x.recommended_work">: {{ x.recommended_work }}</template>
            <span class="block text-ink-2">
              <template v-if="x.repair_job_id">Repair job <RouterLink class="link font-mono" :to="`/jobs/${x.repair_job_id}`">{{ x.repair_job_number }}</RouterLink> is {{ label(x.repair_job_status) }}.</template>
              <template v-else-if="x.follow_status === 'cancelled'">{{ x.follow_reason }}. The unit was not repaired.</template>
              <template v-else-if="x.follow_status === 'pending'">Repair quotation pending the client’s decision.</template>
              <template v-else>Repair not yet quoted.</template>
            </span>
          </li>
        </ul>
      </section>

      <form v-if="edit.open" class="card grid gap-3 md:grid-cols-3" @submit.prevent="save">
        <div><label class="label" for="ed-site">Site</label><select id="ed-site" v-model="edit.site_id" class="input" @change="edit.department_id = ''"><option v-for="x in org?.sites ?? []" :key="x.id" :value="x.id">{{ x.name }}</option></select></div>
        <div><label class="label" for="ed-dept">Department</label><select id="ed-dept" v-model="edit.department_id" class="input"><option value="">None</option><option v-for="x in editDepts" :key="x.id" :value="x.id">{{ x.name }}</option></select></div>
        <div><label class="label" for="ed-status">Record status</label><select id="ed-status" v-model="edit.status" class="input"><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
        <div><label class="label" for="ed-tag">Asset tag</label><input id="ed-tag" v-model="edit.asset_tag" class="input" maxlength="100" /></div>
        <div class="md:col-span-2"><label class="label" for="ed-desc">Description</label><input id="ed-desc" v-model="edit.description" class="input" maxlength="500" /></div>
        <div class="md:col-span-3"><label class="label" for="ed-reason">Reason for the change *</label><input id="ed-reason" v-model="edit.reason" class="input" required maxlength="500" /></div>
        <div class="flex gap-2 md:col-span-3"><button class="btn btn-primary" :disabled="busy || !edit.reason.trim()">Save</button><button type="button" class="btn" @click="edit.open = false">Cancel</button></div>
      </form>

      <!-- docs/31: the unit's QR label and the identifiers already on it -->
      <EquipmentLabel :equipment-id="id" :active="e.status === 'active'" />

      <div class="tabs-sticky flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Unit record">
        <button
          v-for="(t, i) in TABS"
          :id="`eqtab-${t.k}`"
          :key="t.k"
          role="tab"
          class="-mb-px shrink-0 border-b-2 px-3 py-2 text-[13.5px] font-medium"
          :class="tab === t.k ? 'border-accent text-ink' : 'border-transparent text-ink-3'"
          :aria-selected="tab === t.k"
          :tabindex="tab === t.k ? 0 : -1"
          :aria-controls="`eqpanel-${t.k}`"
          @click="setTab(t.k)"
          @keydown="tabKey($event, i)"
        >
          {{ t.t }}
          <span v-if="t.k === 'history'" class="tnum text-ink-3">({{ d.jobs.length }})</span>
          <span v-if="t.k === 'documents'" class="tnum text-ink-3">({{ d.documents.length }})</span>
        </button>
      </div>

      <!-- Service history: every job, every result version -->
      <section v-if="tab === 'history'" id="eqpanel-history" role="tabpanel" aria-labelledby="eqtab-history" class="space-y-3">
        <p v-if="!d.jobs.length" class="card muted">No work recorded on this unit yet.</p>
        <article v-for="j in d.jobs" :key="j.id" class="card space-y-2" :data-history-job="j.number">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-semibold">
                <RouterLink v-if="j.can_open" class="link font-mono" :to="`/jobs/${j.id}`">{{ j.number }}</RouterLink><span v-else class="font-mono">{{ j.number }}</span>
                · {{ SERVICE_TYPE_LABEL[j.service_type as keyof typeof SERVICE_TYPE_LABEL] ?? label(j.service_type) }}
              </p>
              <p class="text-[13px] text-ink-3">
                {{ j.service_date ? `Service date ${date(j.service_date)}` : j.planned_date ? `Planned ${date(j.planned_date)}` : `Opened ${date(j.created_at)}` }}
                · {{ j.performed_by ? `performed by ${j.performed_by}` : j.assignee_name ? `assigned to ${j.assignee_name}` : 'not assigned' }} · request {{ j.request_number }}
              </p>
            </div>
            <div class="flex flex-wrap gap-1.5"><Badge :value="j.status" /><span v-if="j.standing_outcome" class="chip">Reviewed outcome: {{ label(j.standing_outcome) }}</span></div>
          </div>
          <p v-if="j.status === 'closed_with_exception'" class="text-[13px] text-warn">Closed by the provider with an exception, not client-signed: {{ j.close_reason }}</p>
          <ul v-if="resultsOf(j.id).length" class="divide-y divide-line rounded border border-line">
            <li v-for="r in resultsOf(j.id)" :key="r.id" class="p-2 text-[13.5px]">
              <button type="button" class="flex w-full flex-wrap items-center justify-between gap-2 text-left" :aria-expanded="Boolean(open[r.id])" @click="open[r.id] = !open[r.id]">
                <span>Result v{{ r.version }} · {{ date(r.service_date) }} · {{ r.performer_name }} · outcome <strong>{{ label(r.outcome) }}</strong></span>
                <span class="text-[12.5px]" :class="r.status === 'approved' ? 'text-ok' : r.status === 'returned' ? 'text-warn' : 'text-ink-3'">{{ reviewState(r) }} {{ open[r.id] ? '▴' : '▾' }}</span>
              </button>
              <div v-if="open[r.id]" class="mt-2 space-y-2">
                <p class="text-[12px] text-ink-3">Technician-entered result{{ r.status === 'approved' ? ', reviewed' : '' }}. The official result is the issued document.</p>
                <p v-if="r.procedure_label" class="text-[12.5px] text-ink-3">Procedure: {{ r.procedure_label }}</p>
                <p><span class="text-ink-3">Findings:</span> {{ r.findings }}</p>
                <p v-if="r.work_performed"><span class="text-ink-3">Work performed:</span> {{ r.work_performed }}</p>
                <p v-if="r.parts?.length"><span class="text-ink-3">Parts:</span> {{ r.parts.map((p: any) => `${p.qty} × ${p.description}`).join('; ') }}</p>
                <div v-if="r.readings?.length" class="table-region">
                  <table class="tbl tbl-fit text-[12.5px]">
                    <thead v-if="readingKind(r.readings[0], j.service_type) === 'calibration_point'"><tr><th>Parameter</th><th>Setting</th><th>As found</th><th>As left</th><th>Uncertainty</th><th>Limit</th><th>Result</th></tr></thead>
                    <thead v-else><tr><th>{{ j.service_type === 'electrical_safety' ? 'Test' : 'Measurement' }}</th><th>Value</th><th>Limit</th><th>Result</th></tr></thead>
                    <tbody v-if="readingKind(r.readings[0], j.service_type) === 'calibration_point'"><tr v-for="(x, i) in r.readings" :key="i"><td>{{ x.parameter }} ({{ x.unit }})</td><td>{{ x.nominal || '—' }}</td><td>{{ x.as_found || (x.result === 'na' ? 'N/A' : '—') }}</td><td>{{ x.as_left || '—' }}</td><td>{{ x.uncertainty || '—' }}</td><td>{{ x.limit_text || '—' }}</td><td>{{ x.result ? label(x.result) : 'Not assessed' }}</td></tr></tbody>
                    <tbody v-else><tr v-for="(x, i) in r.readings" :key="i"><td>{{ x.parameter }}</td><td>{{ x.as_found ? `${x.as_found} ${x.unit}` : x.result === 'na' ? 'N/A' : '—' }}</td><td>{{ x.limit_text || '—' }}</td><td>{{ x.result ? (readingKind(x, j.service_type) === 'check' ? { pass: 'Within limit', fail: 'Outside limit', na: 'Not judged' }[x.result as 'pass'] : label(x.result)) : 'Not assessed' }}</td></tr></tbody>
                  </table>
                </div>
                <p v-if="r.verification"><span class="text-ink-3">Post-service verification:</span> {{ label(r.verification.status) }} {{ r.verification.summary || r.verification.reason }}</p>
                <p v-if="r.references?.length" class="text-[12.5px]"><span class="text-ink-3">Reference instruments (certificate on the service date):</span> {{ r.references.map((x: any) => `${x.tag} cert ${x.cert_no}`).join('; ') }}</p>
                <p v-for="(rv, i) in r.reviews" :key="i" class="text-[12.5px]"><span class="text-ink-3">Review:</span> {{ rv.decision === 'approve' ? 'approved' : 'returned' }} by {{ rv.reviewer }} {{ dateTime(rv.at) }}<template v-if="rv.reason"> · {{ rv.reason }}</template></p>
              </div>
            </li>
          </ul>
          <ul v-if="docsOf(j.id).length" class="flex flex-wrap gap-2 text-[13px]">
            <li v-for="x in docsOf(j.id)" :key="x.id">
              <a class="link" :href="fileUrl(x.file_id)" target="_blank" rel="noopener">{{ DOC_KIND_LABEL[x.kind as keyof typeof DOC_KIND_LABEL] ?? label(x.kind) }} {{ x.number }} Rev {{ x.revision }}</a>
              <span class="text-ink-3"> · {{ label(x.status) }}</span>
            </li>
          </ul>
        </article>
      </section>

      <section v-if="tab === 'documents'" id="eqpanel-documents" role="tabpanel" aria-labelledby="eqtab-documents">
        <div class="card table-region p-0">
          <table v-stack class="tbl">
            <thead><tr><th>Document</th><th>Job</th><th>Issued</th><th>Status</th></tr></thead>
            <tbody>
              <tr v-for="x in d.documents" :key="x.id">
                <td><a class="link" :href="fileUrl(x.file_id)" target="_blank" rel="noopener">{{ DOC_KIND_LABEL[x.kind as keyof typeof DOC_KIND_LABEL] ?? label(x.kind) }} {{ x.number }} Rev {{ x.revision }}</a><div v-if="x.amendment_reason" class="text-xs text-ink-3">Amendment: {{ x.amendment_reason }}</div></td>
                <td class="font-mono text-[12.5px]">{{ x.job_number }}</td>
                <td>{{ date(x.issued_at) }}<div class="text-xs text-ink-3">{{ x.issued_by_name }}</div></td>
                <td><Badge :value="x.status" /><div v-if="x.status_reason" class="text-xs text-ink-3">{{ x.status_reason }}</div></td>
              </tr>
              <tr v-if="!d.documents.length"><td colspan="4" class="muted">No report or certificate issued for this unit yet.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="tab === 'custody'" id="eqpanel-custody" role="tabpanel" aria-labelledby="eqtab-custody" class="space-y-3">
        <div class="card space-y-1">
          <h2 class="h2">Physical custody</h2>
          <p class="text-[12.5px] text-ink-3">Where the unit physically was: intake at the workshop, dispatch and return. Not completion or acceptance.</p>
          <p v-for="c in custodyLines" :key="c.id" class="text-[13.5px]" data-custody-line>{{ dateTime(c.at) }} · {{ CUSTODY_KIND_LABEL[c.kind] ?? label(c.kind) }} · {{ c.counterparty_name }} · {{ c.jobs.length > 1 ? 'jobs' : 'job' }} <span class="font-mono">{{ c.jobs.join(', ') }}</span> · recorded by {{ c.recorded_by_name }}<template v-if="c.accessories"> · with {{ c.accessories }}</template></p>
          <p v-if="!d.custody.length" class="muted">The unit has not been in our custody (on-site work only).</p>
        </div>
        <div v-if="d.movements?.length" class="card space-y-1" data-equipment-movements>
          <h2 class="h2">Pickups and returns</h2>
          <p v-for="m in d.movements" :key="m.id" class="text-[13.5px]"><RouterLink class="link font-mono" :to="`/movements/${m.id}`">{{ m.number }}</RouterLink> · {{ m.direction === 'pickup' ? 'Pickup' : 'Return delivery' }} · {{ label(m.status) }}<template v-if="m.collector_name"> · {{ m.collector_name }}</template> · {{ (m.jobs ?? []).map((x: any) => x.number).join(', ') }}<span v-if="m.discrepancy_status === 'open'" class="text-warn"> · discrepancy open</span></p>
        </div>
        <div v-if="d.completion" class="card space-y-1">
          <h2 class="h2">Signed completion evidence</h2>
          <p class="text-[12.5px] text-ink-3">A signed Service Sheet acknowledges the visit and the work as written on it. It is not a blanket safety certification.</p>
          <p v-for="c in d.completion" :key="c.id" class="text-[13.5px]">{{ c.number }} · job {{ c.job_number }} · form {{ label(c.status) }}<template v-if="c.evidence_status"> · evidence {{ label(c.evidence_status) }}<template v-if="c.signer_name">, signed by {{ c.signer_name }} {{ date(c.signed_date) }}</template></template></p>
          <p v-if="!d.completion.length" class="muted">No signed Service Sheet for this unit yet.</p>
        </div>
      </section>

      <section v-if="tab === 'details'" id="eqpanel-details" role="tabpanel" aria-labelledby="eqtab-details" class="grid gap-3 md:grid-cols-2">
        <dl class="card kv">
          <dt>Client</dt><dd><RouterLink class="link" :to="`/clients/${e.client_org_id}`">{{ e.client_name }}</RouterLink></dd>
          <dt>Site / department</dt><dd>{{ e.site_name }}{{ e.department_name ? ` · ${e.department_name}` : '' }}</dd>
          <dt>Manufacturer / model</dt><dd>{{ e.manufacturer }} {{ e.model }}</dd>
          <dt>Category</dt><dd>{{ e.category || '—' }}</dd>
          <dt>Serial number</dt><dd class="font-mono">{{ e.serial_no }}</dd>
          <dt>Hospital asset tag</dt><dd>{{ e.asset_tag || '—' }}</dd>
          <dt>Description</dt><dd>{{ e.description || '—' }}</dd>
          <dt>Registered</dt><dd>{{ date(e.created_at) }}{{ e.created_by_name ? ` by ${e.created_by_name}` : '' }}</dd>
        </dl>
        <section v-if="office" class="card space-y-2" aria-labelledby="eq-hist">
          <h2 id="eq-hist" class="h2">History</h2>
          <RecordHistory kind="equipment" :id="id" :refresh-key="d" />
        </section>
      </section>
    </div>
  </StateBlock>
</template>
