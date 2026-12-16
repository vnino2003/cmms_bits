<script setup lang="ts">
import RecordHistory from '../components/record/RecordHistory.vue';
import { ASSESSMENT_ARRANGEMENTS, ASSESSMENT_ARRANGEMENT_LABEL, DECISION_CHANNELS, SERVICE_TYPE_LABEL } from '@bsp/shared';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, apiUrl, ApiError } from '@bsp/ui/api';
import ModelPicker, { type ModelChoice } from '../components/ModelPicker.vue';
import Badge from '@bsp/ui/components/Badge.vue';
import MessagesPanel from '../components/MessagesPanel.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import FactList from '../components/record/FactList.vue';
import FileList from '../components/FileList.vue';
import NextStep from '../components/record/NextStep.vue';
import ProgressSteps from '../components/record/ProgressSteps.vue';
import { requestSteps } from '../lib/jobProgress';
import RecordHeader from '../components/record/RecordHeader.vue';
import RecordSection from '../components/record/RecordSection.vue';
import Uploader from '../components/Uploader.vue';
import RequestPlanning from '../components/planning/RequestPlanning.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, equipmentName, label, peso, today } from '@bsp/ui/format';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import { requestNext } from '../lib/nextStep';
import { canOpen } from '../nav';
import { useSession } from '../stores/session';

/*
 * Service request (docs/17): header → next step → summary column (who, where, when, source,
 * quotations, attachments) and work area (the request text, the units and services with their jobs,
 * coordinator actions, the client conversation and internal notes).
 */
const s = useSession();
const route = useRoute();
const router = useRouter();
const id = route.params.id as string;
const d = ref<any>(null);
const client = ref<any>(null);
const clientEquipment = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
/* Notes on the request are internal only; the client is written to from the conversation panel. */
const msg = reactive({ body: '', visibility: 'internal' });
const text = reactive({ question: '', declineReason: '', cancelReason: '' });
const selected = ref<string[]>([]);
const contractId = ref('');
const linking = ref<string | null>(null);
const cancelling = ref<string | null>(null);
const link = reactive({ equipment_id: '', manufacturer_name: '', model_name: '', serial_no: '', asset_tag: '' });
const linkModel = ref<ModelChoice>({ model_id: '', manufacturer_name: '', model_name: '', category: '', confirm_new: false });
const linkDup = ref<{ what: string; names: string[] } | null>(null);

async function load() {
  d.value = await api.get(`/requests/${id}`);
  if (s.isProvider && !client.value) {
    client.value = await api.get(`/clients/${d.value.request.client_org_id}`);
    if (s.can('equipment.manage')) clientEquipment.value = (await api.get(`/equipment?client_org_id=${d.value.request.client_org_id}&site_id=${d.value.request.site_id}&page_size=100&sort=model`)).items;
  }
}
onMounted(async () => {
  await load();
  // docs/25: a job's "whole conversation" link opens the request at its messages.
  if (route.query.tab === 'messages') {
    await nextTick();
    document.getElementById('messages')?.scrollIntoView({ block: 'start' });
  }
});
const r = computed(() => d.value?.request);
const messages = ref<InstanceType<typeof MessagesPanel> | null>(null);
const canMessage = computed(() => s.can('requests.manage', 'quotations.manage', 'jobs.close') && r.value?.channel !== 'hospital_integration');
/** The request's jobs and where each one is (a request "in delivery" has jobs at different stages). */
/** docs/35: the SR workspace (plan, confirm, prepare sheets) is for office staff who see every job. */
const showPlanning = computed(() => s.isProvider && s.can('jobs.read_all') && jobsOf.value.length > 0);
const jobsOf = computed(() => (d.value?.lines ?? []).filter((l: any) => l.job_id).map((l: any) => ({ id: l.job_id, number: l.job_number, status: l.job_status, unit: equipmentName(l), service: SERVICE_TYPE_LABEL[l.service_type as keyof typeof SERVICE_TYPE_LABEL] })));
function messageClient() {
  document.getElementById('messages')?.scrollIntoView({ block: 'start' });
  messages.value?.compose();
}
const open = computed(() => r.value && !['declined', 'withdrawn', 'completed'].includes(r.value.status));
const pendingLines = computed(() => (d.value?.lines ?? []).filter((l: any) => l.status === 'pending'));
const selectable = computed(() => s.isProvider && open.value && pendingLines.value.some((l: any) => l.equipment_id));
const contracts = computed(() => (client.value?.contracts ?? []).filter((c: any) => c.start_date <= today() && c.end_date >= today() && (!c.site_id || c.site_id === r.value?.site_id)));
const step = computed(() => (d.value ? requestNext(r.value, d.value.lines, d.value.quotations) : null));
/** Where the request stands, as steps (docs/29 §11); hidden once it is declined or withdrawn. */
const progress = computed(() => (d.value && !['declined', 'withdrawn'].includes(r.value.status) ? requestSteps(r.value, d.value.lines, d.value.quotations, jobsOf.value) : []));
// Same conditions as the server: scope only a submitted request; clarify while triaging; decline before any line is authorized.
const canScope = computed(() => s.can('requests.manage') && r.value?.status === 'submitted');
const canClarify = computed(() => s.can('requests.manage') && ['submitted', 'scoped'].includes(r.value?.status));
const canDecline = computed(() => s.can('requests.manage') && ['submitted', 'needs_clarification', 'scoped'].includes(r.value?.status) && !(d.value?.lines ?? []).some((l: any) => l.status === 'authorized'));
const canQuote = computed(() => s.can('quotations.manage') && open.value && pendingLines.value.length > 0);
const unlinked = computed(() => (d.value?.lines ?? []).filter((l: any) => !l.equipment_id && l.status === 'pending').length);

const lastError = ref<ApiError | null>(null);
const setProcedure = (lineId: string, pid: string) =>
  run(async () => {
    await api.put(`/requests/${id}/lines/${lineId}/procedure`, { procedure_id: pid || null });
    await load();
  }, pid ? 'Checklist attached to the line' : 'The line will use the preselected checklist');
/** Service checklists (docs/21): the office attaches one; when none applies, it asks the Technical reviewer. */
const TIER: Record<string, string> = { model: 'this model', category: 'this category', general: 'any unit' };
const askWhy = reactive<Record<string, string>>({});
const askReviewer = (lineId: string) =>
  run(async () => {
    await api.post('/procedures/requests', { kind: 'new', request_line_id: lineId, reason: askWhy[lineId] });
    await load();
  }, 'Sent to the Technical reviewer');
const act = (path: string, data: unknown, msgOk: string) =>
  run(async () => {
    lastError.value = null;
    try {
      await api.post(`/requests/${id}${path}`, data);
    } catch (e) {
      if (e instanceof ApiError) {
        lastError.value = e;
        const det = e.details as unknown;
        if (Array.isArray(det) && det.length) throw new Error(`${e.message}: ${det.join('; ')}`);
      }
      throw e;
    }
    await load();
  }, msgOk);

/* Diagnosis / assessment first (docs/23): terms agreed at intake, then the client's permission to assess. */
const asmTerms = reactive<Record<string, { arrangement: string; scope_conditions: string; disassembly_allowed: boolean }>>({});
const asmConsent = reactive<Record<string, { authority_id: string; given_by_name: string; channel: string; consent_date: string; contract_id: string; note: string }>>({});
const termsFor = (l: any) => (asmTerms[l.id] ??= { arrangement: l.assessment_terms?.arrangement ?? 'free', scope_conditions: l.assessment_terms?.scope_conditions ?? '', disassembly_allowed: Boolean(l.assessment_terms?.disassembly_allowed) });
const consentFor = (l: any) => (asmConsent[l.id] ??= { authority_id: '', given_by_name: '', channel: 'phone', consent_date: today(), contract_id: '', note: '' });
const editingTerms = ref<string | null>(null);
const contacts = computed(() =>
  (client.value?.contacts ?? []).flatMap((u: any) => (u.authorities ?? []).filter((a: any) => !a.revoked_at && (!a.site_id || a.site_id === r.value?.site_id)).map((a: any) => ({ id: a.id, name: `${u.full_name} (${a.kind})` }))),
);
const asmContracts = computed(() => contracts.value.filter((c: any) => (c.service_types ?? []).includes('assessment')));
const saveTerms = (l: any) =>
  run(async () => {
    await api.put(`/requests/${id}/lines/${l.id}/assessment-terms`, termsFor(l));
    editingTerms.value = null;
    await load();
  }, 'Assessment terms saved');
const recordConsent = (l: any) =>
  run(async () => {
    const c = consentFor(l);
    await api.post(`/requests/${id}/lines/${l.id}/assessment-consent`, { ...c, authority_id: c.authority_id || null, contract_id: c.contract_id || null });
    await load();
  }, 'Permission to assess recorded: the assessment job was created');

async function createQuotation() {
  let qid = '';
  if (await run(async () => (qid = (await api.post(`/quotations/from-request/${id}`, { line_ids: selected.value.length ? selected.value : undefined })).id))) await router.push(`/quotations/${qid}`);
}
async function saveLink(lineId: string) {
  const payload = link.equipment_id
    ? { equipment_id: link.equipment_id }
    : { register: { ...(linkModel.value.model_id ? { model_id: linkModel.value.model_id } : { manufacturer_name: linkModel.value.manufacturer_name, model_name: linkModel.value.model_name, category: linkModel.value.category, confirm_new: linkModel.value.confirm_new }), serial_no: link.serial_no, asset_tag: link.asset_tag } };
  if (await act(`/lines/${lineId}/link`, payload, 'Unit linked')) {
    linking.value = null;
    linkDup.value = null;
  } else if (lastError.value?.code === 'possible_duplicate') linkDup.value = { what: (lastError.value.fields as any)?.what ?? 'entry', names: (lastError.value.details as any) ?? [] };
}
function startLink(l: any) {
  cancelling.value = null;
  linking.value = l.id;
  Object.assign(link, { equipment_id: '', manufacturer_name: l.unknown_equipment?.manufacturer ?? '', model_name: l.unknown_equipment?.model ?? '', serial_no: l.unknown_equipment?.serial_no ?? '', asset_tag: '' });
}
async function cancelLine(lineId: string) {
  if (await act(`/lines/${lineId}/cancel`, { reason: text.cancelReason }, 'Line cancelled')) {
    cancelling.value = null;
    text.cancelReason = '';
  }
}
</script>
<template>
  <div v-if="d">
    <RecordHeader type="Service request" :title="r.number">
      <template #subtitle>
        <span class="block text-[15px] font-medium text-ink">{{ r.client_name }}</span>
        <dl class="hfacts">
          <div><dt>Site</dt><dd>{{ r.site_name }}</dd></div>
          <div><dt>Requested by</dt><dd>{{ r.requester_name }}<span class="text-ink-3"> · {{ label(r.channel) }}</span></dd></div>
          <div><dt>Received</dt><dd>{{ dateTime(r.created_at) }}</dd></div>
          <div><dt>Units</dt><dd>{{ d.lines.length }}<span v-if="pendingLines.length" class="text-ink-3"> · {{ pendingLines.length }} pending</span></dd></div>
          <div v-if="jobsOf.length"><dt>Jobs</dt><dd>{{ jobsOf.length }}</dd></div>
        </dl>
      </template>
      <template #badges><Badge :value="r.status" /></template>
      <template #actions><button v-if="canMessage" class="btn btn-primary" type="button" data-message-client-header @click="messageClient">Message client</button><a class="btn" :href="apiUrl(`/requests/${r.id}/request.pdf`)" target="_blank" rel="noopener">Print request (PDF)</a></template>
      <template v-if="s.isProvider && progress.length" #progress><ProgressSteps :steps="progress" /></template>
      <template #next>
        <NextStep :step="step">
          <template v-if="canScope" #actions>
            <button class="btn btn-primary" :disabled="busy || unlinked > 0" @click="act('/scope', {}, 'Scope confirmed')">Confirm scope</button>
          </template>
          <template v-else-if="canQuote && r.status === 'scoped' && !d.quotations.some((q: any) => ['draft', 'pending_internal_approval', 'issued'].includes(q.status))" #actions>
            <a class="btn" href="#lines">Go to units and quotation</a>
          </template>
        </NextStep>
      </template>
    </RecordHeader>

    <p v-if="canScope && unlinked" class="callout callout-warn mb-4">{{ unlinked }} {{ unlinked === 1 ? 'line has' : 'lines have' }} no registered unit yet. Link or register each unit before confirming the scope.</p>

    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div class="record-grid">
      <aside class="record-aside">
        <RecordSection title="Details">
          <FactList
            :facts="[
              { label: 'Client', value: r.client_name, to: canOpen(s, '/clients') ? `/clients/${r.client_org_id}` : null },
              { label: 'Encoded by', value: r.encoded_by_name, hidden: r.encoded_by_name === r.requester_name },
              { label: 'Preferred schedule', value: r.preferred_schedule, hidden: !r.preferred_schedule },
              { label: 'Web inquiry', value: r.inquiry_reference, to: `/inquiries/${r.inquiry_id}`, hidden: !r.inquiry_reference },
              { label: 'Channel evidence', value: r.channel_evidence, hidden: !s.isProvider || !r.channel_evidence },
            ]"
          />
        </RecordSection>
      </aside>


      <div class="record-main">
        <RecordSection title="Request">
          <p class="text-[14px] whitespace-pre-line text-ink">{{ r.description }}</p>
          <p v-if="r.status_reason" class="callout callout-warn">{{ r.status_reason }}</p>
        </RecordSection>

        <RecordSection v-if="showPlanning" title="Jobs and visits" :count="jobsOf.length" description="Each job is one unit and one service. A visit groups jobs done together on site; each job still starts, finishes and closes on its own. Select jobs to assign, attach a checklist, schedule, confirm the visit and prepare the Service Sheet.">
          <RequestPlanning :request-id="r.id" @changed="load" />
        </RecordSection>

        <RecordSection id="lines" title="Units and services" :count="d.lines.length" flush description="One job is created per authorized line. Each job then has its own owner, result and documents.">
          <div class="table-region">
            <table v-stack class="tbl">
              <thead>
                <tr><th>Unit</th><th>Service</th><th>Problem / scope</th><th>Line</th><th>Job</th><th v-if="selectable" aria-label="Select for quotation">Select</th><th v-if="s.isProvider && open" aria-label="Line actions"></th></tr>
              </thead>
              <tbody>
                <template v-for="l in d.lines" :key="l.id">
                  <tr>
                    <td class="col-name">
                      <RouterLink v-if="l.equipment_id && canOpen(s, '/equipment')" class="link" :to="`/equipment/${l.equipment_id}`">{{ equipmentName(l) }}</RouterLink>
                      <span v-else-if="l.equipment_id">{{ equipmentName(l) }}</span>
                      <span v-else class="text-warn">Not linked: {{ [l.unknown_equipment?.description, l.unknown_equipment?.manufacturer, l.unknown_equipment?.model, l.unknown_equipment?.serial_no].filter(Boolean).join(' · ') }}</span>
                    </td>
                    <td class="col-text">
                      {{ SERVICE_TYPE_LABEL[l.service_type as keyof typeof SERVICE_TYPE_LABEL] }}<span class="sub">{{ label(l.service_location) }}</span>
                      <!-- The service checklist the technician will follow is attached here by the office (docs/21 §2). -->
                      <template v-if="l.status === 'pending' && l.equipment_id && l.procedure_state">
                        <label class="sr-only" :for="`proc-${l.id}`">Service checklist for this line</label>
                        <select v-if="l.procedure_options.length" :id="`proc-${l.id}`" class="input mt-1 h-9! text-[13px]!" :value="l.procedure_id ?? ''" :disabled="busy" @change="setProcedure(l.id, ($event.target as HTMLSelectElement).value)">
                          <option value="">{{ l.procedure_suggested ? `Preselected: ${l.procedure_options.find((p: any) => p.id === l.procedure_suggested)?.code ?? ''}` : 'Choose a checklist…' }}</option>
                          <option v-for="p in l.procedure_options" :key="p.id" :value="p.id">{{ p.code }} v{{ p.revision }} — {{ p.title }} (for {{ TIER[p.tier] }})</option>
                        </select>
                        <span v-if="l.procedure_state === 'preselected'" class="sub text-ok" data-checklist-state="preselected">Only checklist that applies: preselected</span>
                        <span v-else-if="l.procedure_state === 'choose'" class="sub text-warn" data-checklist-state="choose">{{ l.procedure_options.filter((p: any) => p.tier === l.procedure_options[0].tier).length }} checklists apply: choose one</span>
                        <span v-else-if="l.procedure_state === 'set'" class="sub text-ok" data-checklist-state="set">Checklist attached</span>
                        <template v-else>
                          <span class="sub text-bad" data-checklist-state="none">No checklist applies to this unit</span>
                          <span v-if="l.procedure_request_id" class="sub">Asked the Technical reviewer</span>
                          <div v-else class="mt-1 flex gap-1"><input v-model="askWhy[l.id]" class="input h-9! text-[13px]!" :aria-label="`What checklist is needed for line ${l.id}`" placeholder="What is needed" /><button class="btn h-9! text-[13px]!" :disabled="busy || !askWhy[l.id]" @click="askReviewer(l.id)">Ask reviewer</button></div>
                        </template>
                      </template>
                      <span v-else-if="l.procedure_code" class="sub">Checklist: {{ l.procedure_code }} v{{ l.procedure_revision }}</span>
                    </td>
                    <td class="col-text">{{ l.problem || '—' }}<span v-if="l.origin_job_id" class="sub">From assessment <RouterLink class="link" :to="`/jobs/${l.origin_job_id}`">{{ l.origin_job_number }}</RouterLink> (reviewed findings)</span></td>
                    <td class="col-status"><Badge :value="l.status" /></td>
                    <td class="nowrap">
                      <template v-if="l.job_id"><RouterLink class="link font-mono text-[13px]" :to="`/jobs/${l.job_id}`">{{ l.job_number }}</RouterLink> <Badge :value="l.job_status" /> <Badge v-if="l.standing_outcome" :value="l.standing_outcome" /></template>
                      <span v-else class="text-ink-3">No job yet</span>
                    </td>
                    <td v-if="selectable"><input v-if="l.status === 'pending' && l.equipment_id" v-model="selected" class="size-4" type="checkbox" :value="l.id" :aria-label="`Select ${equipmentName(l)}`" /></td>
                    <td v-if="s.isProvider && open" class="col-actions" data-label="">
                      <div class="flex flex-wrap gap-1.5 sm:justify-end">
                        <button v-if="s.can('equipment.manage') && !l.equipment_id && l.status === 'pending'" class="btn" @click="startLink(l)">Link / register unit</button>
                        <button v-if="s.can('requests.manage') && l.status === 'pending'" class="btn btn-ghost text-bad" @click="(cancelling = l.id), (linking = null)">Cancel line…</button>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="l.service_type === 'assessment' && s.isProvider" :data-assessment-line="l.id">
                    <td colspan="7" class="bg-canvas">
                      <div class="form-group bg-surface text-[13.5px]">
                        <p class="font-medium">Diagnosis / assessment: inspect and test only. Repair, parts and other charges need their own quotation and the client’s acceptance.</p>
                        <template v-if="l.assessment_terms && editingTerms !== l.id">
                          <p class="mt-1"><span class="text-ink-3">Arrangement:</span> {{ ASSESSMENT_ARRANGEMENT_LABEL[l.assessment_terms.arrangement as keyof typeof ASSESSMENT_ARRANGEMENT_LABEL] }}</p>
                          <p><span class="text-ink-3">Authorized checks:</span> {{ l.assessment_terms.scope_conditions }} · Disassembly {{ l.assessment_terms.disassembly_allowed ? 'permitted' : 'not permitted' }}</p>
                          <button v-if="l.status === 'pending' && s.can('requests.manage') && open" class="btn btn-ghost mt-1 h-8! text-[13px]!" @click="editingTerms = l.id">Change terms</button>
                        </template>
                        <div v-else-if="l.status === 'pending' && s.can('requests.manage') && open" class="mt-2 grid gap-2 md:grid-cols-[14rem_minmax(0,1fr)]">
                          <label class="text-[13px]">Arrangement<select v-model="termsFor(l).arrangement" class="input"><option v-for="a in ASSESSMENT_ARRANGEMENTS" :key="a" :value="a">{{ ASSESSMENT_ARRANGEMENT_LABEL[a] }}</option></select></label>
                          <label class="text-[13px]">Authorized diagnostic checks and conditions<input v-model="termsFor(l).scope_conditions" class="input" maxlength="2000" placeholder="e.g. Visual check, self-test and occlusion test; rear cover may be opened" /></label>
                          <label class="flex items-center gap-2 text-[13px] md:col-span-2"><input v-model="termsFor(l).disassembly_allowed" type="checkbox" /> The client permits disassembly within this scope</label>
                          <div class="md:col-span-2"><button class="btn" :disabled="busy || !termsFor(l).scope_conditions.trim()" @click="saveTerms(l)">Save terms</button></div>
                        </div>
                        <p v-else class="mt-1 text-warn">Assessment terms were not recorded.</p>

                        <p v-if="l.assessment_consent" class="mt-2 text-ok" data-assessment-consent>Permission to assess given by {{ l.assessment_consent.given_by_name }} ({{ label(l.assessment_consent.channel) }}, {{ date(l.assessment_consent.consent_date) }}); recorded by {{ l.assessment_consent.recorded_by_name }}.</p>
                        <p v-else-if="l.status === 'authorized' && l.quotation_revision_id" class="mt-2 text-ok">Diagnostic fee authorized by the accepted quotation.</p>
                        <template v-else-if="l.status === 'pending' && l.assessment_terms && editingTerms !== l.id && s.can('requests.manage') && open">
                          <p v-if="l.assessment_terms.arrangement === 'diagnostic_fee'" class="mt-2 text-ink-2">A diagnostic fee is chargeable: prepare the quotation for this line. The client’s acceptance authorizes the assessment.</p>
                          <div v-else class="mt-2 grid gap-2 md:grid-cols-3" data-consent-form>
                            <p class="md:col-span-3 font-medium">Record the client’s permission to assess</p>
                            <label class="text-[13px]">Client contact<select v-model="consentFor(l).authority_id" class="input"><option value="">Someone else (type the name)</option><option v-for="c in contacts" :key="c.id" :value="c.id">{{ c.name }}</option></select></label>
                            <label v-if="!consentFor(l).authority_id" class="text-[13px]">Name<input v-model="consentFor(l).given_by_name" class="input" maxlength="200" /></label>
                            <label class="text-[13px]">How<select v-model="consentFor(l).channel" class="input"><option v-for="c in DECISION_CHANNELS" :key="c" :value="c">{{ label(c) }}</option></select></label>
                            <label class="text-[13px]">Date<input v-model="consentFor(l).consent_date" type="date" class="input" :max="today()" /></label>
                            <label v-if="l.assessment_terms.arrangement === 'service_agreement'" class="text-[13px]">Service agreement<select v-model="consentFor(l).contract_id" class="input"><option value="">Choose…</option><option v-for="c in asmContracts" :key="c.id" :value="c.id">{{ c.ref_no }}</option></select><span v-if="!asmContracts.length" class="sub text-warn">No agreement in force covers assessment</span></label>
                            <label class="text-[13px] md:col-span-2">Note<input v-model="consentFor(l).note" class="input" maxlength="2000" placeholder="e.g. Agreed by phone with the biomed head" /></label>
                            <div class="md:col-span-3"><button class="btn btn-primary" :disabled="busy || (!consentFor(l).authority_id && !consentFor(l).given_by_name.trim()) || (l.assessment_terms.arrangement === 'service_agreement' && !consentFor(l).contract_id)" @click="recordConsent(l)">Record permission and create the assessment job</button></div>
                          </div>
                        </template>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="linking === l.id">
                    <td colspan="7" class="bg-canvas">
                      <fieldset class="form-group bg-surface">
                        <legend>Link this line to a registered unit</legend>
                        <div class="form-grid">
                          <div class="sm:col-span-2"><label class="label" :for="`link-${l.id}`">Unit at {{ r.site_name }}</label><select :id="`link-${l.id}`" v-model="link.equipment_id" class="input"><option value="">Register as a new unit…</option><option v-for="e in clientEquipment" :key="e.id" :value="e.id">{{ equipmentName(e) }}</option></select></div>
                          <template v-if="!link.equipment_id">
                            <div class="sm:col-span-2"><ModelPicker :id="`mp-${l.id}`" v-model="linkModel" :duplicate="linkDup" :initial-manufacturer="link.manufacturer_name" :initial-model="link.model_name" /></div>
                            <div><label class="label" :for="`sn-${l.id}`">Serial no.</label><input :id="`sn-${l.id}`" v-model="link.serial_no" class="input" /></div>
                            <div><label class="label" :for="`at-${l.id}`">Asset tag</label><input :id="`at-${l.id}`" v-model="link.asset_tag" class="input" /></div>
                          </template>
                        </div>
                        <div class="form-actions"><button class="btn btn-primary" :disabled="busy" @click="saveLink(l.id)">Save link</button><button class="btn" @click="linking = null">Cancel</button></div>
                      </fieldset>
                    </td>
                  </tr>
                  <tr v-if="cancelling === l.id">
                    <td colspan="7" class="bg-canvas">
                      <div class="form-group bg-surface">
                        <label class="label" :for="`cancel-${l.id}`">Reason for cancelling this line</label>
                        <input :id="`cancel-${l.id}`" v-model="text.cancelReason" class="input" maxlength="500" />
                        <div class="form-actions"><button class="btn btn-danger" :disabled="!text.cancelReason.trim() || busy" @click="cancelLine(l.id)">Cancel line</button><button class="btn" @click="cancelling = null">Keep line</button></div>
                      </div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
          <div v-if="canQuote || (s.can('requests.manage') && pendingLines.length && contracts.length)" class="flex flex-col gap-3 border-t border-line px-4 py-3 lg:flex-row lg:items-end lg:justify-between">
            <div v-if="canQuote" class="flex flex-wrap items-center gap-2">
              <button :class="['btn', r.status === 'scoped' && !d.quotations.some((q: any) => ['draft', 'pending_internal_approval', 'issued'].includes(q.status)) ? 'btn-primary' : '']" :disabled="busy" @click="createQuotation">Prepare quotation {{ selected.length ? `(${selected.length} selected)` : '(all pending lines)' }}</button>
              <span class="hint">Tick lines to quote only some of them.</span>
            </div>
            <div v-if="s.can('requests.manage') && pendingLines.length && contracts.length" class="flex flex-wrap items-end gap-2">
              <div class="min-w-60"><label class="label" for="contract">Or authorize the selected lines under an agreement</label><select id="contract" v-model="contractId" class="input"><option value="">Choose agreement in force…</option><option v-for="c in contracts" :key="c.id" :value="c.id">{{ c.ref_no }} · {{ c.service_types.join(', ') }} (to {{ date(c.end_date) }})</option></select></div>
              <button class="btn" :disabled="!contractId || !selected.length || busy" @click="act('/authorize-by-contract', { line_ids: selected, contract_id: contractId }, 'Authorized under the agreement')">Authorize</button>
            </div>
          </div>
        </RecordSection>

        <RecordSection v-if="canClarify || canDecline" title="Coordinator actions" description="Clarify with the client or decline the request. Quotations and agreements are with the units above.">
          <div class="grid items-start gap-4 md:grid-cols-2">
            <div v-if="canClarify" class="space-y-1.5">
              <label class="label" for="clarify">Ask the client for clarification</label>
              <textarea id="clarify" v-model="text.question" class="input" rows="3" maxlength="2000" />
              <button class="btn" :disabled="!text.question.trim() || busy" @click="act('/clarification', { question: text.question }, 'Clarification recorded').then(() => (text.question = ''))">Record question</button>
              <p class="hint">Recorded on the request and sets it to “needs clarification”. Send it to the client from the conversation below.</p>
            </div>
            <details v-if="canDecline" class="rounded-lg border border-line p-3">
              <summary class="cursor-pointer text-[13.5px] font-medium text-bad">Decline this request…</summary>
              <div class="mt-2 space-y-1.5">
                <label class="label" for="decline">Reason (kept on the request)</label>
                <input id="decline" v-model="text.declineReason" class="input" maxlength="500" />
                <button class="btn btn-danger" :disabled="!text.declineReason.trim() || busy" @click="act('/decline', { reason: text.declineReason }, 'Request declined')">Decline request</button>
              </div>
            </details>
          </div>
        </RecordSection>

        <div id="messages"><MessagesPanel v-if="canMessage" ref="messages" :request-id="id" :request-number="r.number" on-request :jobs="jobsOf.map((x: any) => ({ id: x.id, number: x.number }))" :quotations="[...new Map(d.quotations.map((q: any) => [q.id, { id: q.id, number: q.number }])).values()] as any" :default-to="r.requester_email ?? ''" :default-subject="`Service request ${r.number}`" :documents="d.quotations.map((q: any) => q.document).filter(Boolean)" :files="d.files" /></div>
        <p v-if="r.channel === 'hospital_integration'" class="callout">This request came through the hospital connection: decisions, receipts and released documents go through that connection, not e-mail.</p>

        <RecordSection title="Internal notes" :count="d.messages.length">
          <template #badges><span class="text-[12px] font-normal text-ink-3">· never e-mailed</span></template>
          <ol v-if="d.messages.length" class="space-y-2">
            <li v-for="m in d.messages" :key="m.id" :class="['rounded-md border p-2.5 text-[13.5px]', m.visibility === 'internal' ? 'border-line bg-canvas' : 'border-line']">
              <p class="text-[12px] text-ink-3">{{ m.author }} · {{ dateTime(m.created_at) }}<span v-if="m.visibility !== 'internal'"> · earlier client message (historical)</span></p>
              <p class="mt-0.5 whitespace-pre-line">{{ m.body }}</p>
            </li>
          </ol>
          <textarea v-model="msg.body" class="input" rows="2" placeholder="Internal note for the team" aria-label="Internal note" />
          <button class="btn" :disabled="!msg.body || busy" @click="act('/messages', { ...msg }, 'Note added').then(() => (msg.body = ''))">Add note</button>
        </RecordSection>

        <RecordSection id="history" title="History" description="Includes its lines, quotations and messages.">
          <RecordHistory kind="request" :id="id" :refresh-key="d" />
        </RecordSection>
      </div>

      <aside class="record-related" aria-label="Related records">
        <RecordSection title="Jobs" :count="jobsOf.length" data-request-jobs>
          <ul v-if="jobsOf.length" class="divide-y divide-line text-[13.5px]">
            <li v-for="x in jobsOf" :key="x.id" class="py-2 first:pt-0 last:pb-0">
              <div class="flex flex-wrap items-center justify-between gap-2"><RouterLink class="link font-mono text-[13px]" :to="`/jobs/${x.id}`">{{ x.number }}</RouterLink><Badge :value="x.status" /></div>
              <p class="text-[12.5px] text-ink-3">{{ x.service }} · {{ x.unit }}</p>
            </li>
          </ul>
          <p v-else class="muted">No job yet: jobs are created when lines are authorized.</p>
          <p v-if="r.status === 'in_delivery'" class="hint">Each job moves on its own.</p>
        </RecordSection>
        <RecordSection v-if="d.movements?.length" title="Pickups and returns" :count="d.movements.length" data-request-movements>
          <ul class="divide-y divide-line text-[13.5px]">
            <li v-for="m in d.movements" :key="m.id" class="py-2 first:pt-0 last:pb-0">
              <div class="flex flex-wrap items-center justify-between gap-2"><RouterLink class="link font-mono text-[13px]" :to="`/movements/${m.id}`">{{ m.number }}</RouterLink><StatusBadge :tone="['received', 'delivered'].includes(m.status) ? 'ok' : m.status === 'cancelled' ? 'neutral' : 'info'" :label="(m.direction === 'pickup' ? 'Pickup: ' : 'Return: ') + label(m.status)" /></div>
              <p class="text-[12.5px] text-ink-3">{{ (m.jobs ?? []).map((x: any) => x.number).join(', ') }}<template v-if="m.planned_date"> · {{ date(m.planned_date) }}</template><template v-if="m.collector_name"> · {{ m.collector_name }}</template><span v-if="m.discrepancy_status === 'open'" class="text-warn"> · discrepancy open</span></p>
            </li>
          </ul>
          <p class="hint">Logistics only: moving the unit is separate from the service work and from the client's receipts.</p>
        </RecordSection>
        <RecordSection title="Quotations" :count="d.quotations.length">
          <ul v-if="d.quotations.length" class="divide-y divide-line text-[13.5px]">
            <li v-for="q in d.quotations" :key="q.revision_id" class="py-2 first:pt-0 last:pb-0">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <RouterLink class="link font-mono text-[13px]" :to="`/quotations/${q.id}`">{{ q.number }} Rev {{ q.rev_no }}</RouterLink>
                <Badge :value="q.status" />
              </div>
              <p class="text-ink-2 tnum">{{ peso(q.total_cents) }}<span class="text-ink-3"> · valid until {{ date(q.valid_until) }}<template v-if="q.is_variation"> · variation</template></span></p>
            </li>
          </ul>
          <p v-else class="muted">None yet.</p>
        </RecordSection>

        <RecordSection title="Attachments" :count="d.files.length">
          <FileList :files="d.files" />
          <Uploader owner-kind="request" :owner-id="id" label="Attach a file (internal)" @uploaded="load" />
        </RecordSection>
      </aside>
    </div>
  </div>
</template>
