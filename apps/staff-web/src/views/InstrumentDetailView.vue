<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QUANTITIES, QUANTITY_KEYS, unitsOf } from '@bsp/shared';
import { api, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, label } from '@bsp/ui/format';
import Uploader from '../components/Uploader.vue';
import AssetPanel from '../components/assets/AssetPanel.vue';

/*
 * One reference/test instrument (docs/24, docs/26): its company-asset side (tag, location, custodian, who has it now)
 * and its technical side (one operational status, what it measures, certificates), then what is planned or reserved
 * and — apart — the confirmed technical use recorded on submitted results.
 */
const route = useRoute();
const d = ref<any | null>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const { busy, error, ok, run } = useAction();
const id = computed(() => String(route.params.id));
async function load() {
  loadError.value = null;
  try {
    d.value = await api.get(`/instruments/${id.value}`);
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(id, load);
const inst = computed(() => d.value?.instrument);
const current = computed(() => d.value?.certificates.find((c: any) => c.status === 'active') ?? null);
const qLabel = (q: string) => (QUANTITIES as Record<string, { label: string }>)[q]?.label ?? q;
const capSummary = (caps: any[] | null) =>
  caps === null || caps === undefined ? null : caps.map((c) => `${qLabel(c.quantity)}${c.range_min !== null || c.range_max !== null ? ` ${c.range_min ?? '…'}–${c.range_max ?? '…'} ${c.unit}` : ''}`).join(' · ') || 'none';

// Operational status: the one authoritative status (the inventory shows the same).
const stOpen = ref(false);
const st = reactive({ status: 'out_for_calibration', reason: '' });
const changeStatus = () =>
  run(async () => {
    await api.post(`/instruments/${id.value}/status`, { ...st });
    stOpen.value = false;
    await load();
  }, 'Status changed');

// Capabilities
const capEdit = reactive({ open: false, rows: [] as { quantity: string; unit: string; range_min: string; range_max: string }[], note: '' });
function editCaps() {
  const caps = inst.value.capabilities ?? [];
  Object.assign(capEdit, { open: true, note: inst.value.capabilities_note ?? '', rows: caps.map((c: any) => ({ quantity: c.quantity, unit: c.unit, range_min: c.range_min ?? '', range_max: c.range_max ?? '' })) });
}
const num = (v: string) => (String(v).trim() === '' ? null : Number(v));
const saveCaps = () =>
  run(async () => {
    await api.put(`/instruments/${id.value}/capabilities`, { note: capEdit.note, capabilities: capEdit.rows.filter((r) => r.quantity).map((r) => ({ quantity: r.quantity, unit: r.unit, range_min: num(r.range_min), range_max: num(r.range_max) })) });
    capEdit.open = false;
    await load();
  }, 'Capabilities saved');

// Certificates
const covEdit = reactive<Record<string, string[] | undefined>>({});
const saveCoverage = (cid: string) =>
  run(async () => {
    await api.put(`/instruments/certificates/${cid}/coverage`, { covered_quantities: covEdit[cid] ?? [] });
    covEdit[cid] = undefined;
    await load();
  }, 'Coverage saved');
const certOpen = ref(false);
const nc = reactive({ cert_no: '', issuer: '', calibration_date: '', valid_until_stated: '', provider_due_date: '', scope_text: '', covered: [] as string[] });
const addCert = () =>
  run(async () => {
    await api.post(`/instruments/${id.value}/certificates`, { ...nc, covered: undefined, covered_quantities: nc.covered.length ? nc.covered : null, valid_until_stated: nc.valid_until_stated || null, provider_due_date: nc.provider_due_date || null });
    certOpen.value = false;
    Object.assign(nc, { cert_no: '', issuer: '', calibration_date: '', valid_until_stated: '', provider_due_date: '', scope_text: '', covered: [] });
    await load();
  }, 'Certificate recorded; upload its file in the list');
const inval = reactive<Record<string, string>>({});
const invalidate = (cid: string) =>
  run(async () => {
    const r = await api.post(`/instruments/certificates/${cid}/invalidate`, { reason: inval[cid] });
    await load();
    ok.value = `Certificate invalidated. Jobs to evaluate: ${r.affected_jobs.map((a: any) => a.number).join(', ') || 'none'}`;
  });

// An instrument without an asset record yet (tag taken by another asset): an explicit decision.
const linkTag = ref('');
const linkAsset = () =>
  run(async () => {
    await api.post('/inventory/link-instrument', { instrument_id: id.value, asset_tag: linkTag.value, reason: 'Asset record created for this instrument' });
    await load();
  }, 'Asset record created');
</script>

<template>
  <StateBlock :loading="loading" :error="loadError" @retry="load">
    <div v-if="d" class="space-y-4" data-instrument-detail>
      <div class="detail-head">
        <nav class="flex flex-wrap gap-x-3 text-[13px] text-ink-3" aria-label="Back to"><RouterLink to="/inventory?category=reference_instrument" class="hover:underline">← Company inventory</RouterLink><RouterLink to="/instruments" class="hover:underline">Reference instruments</RouterLink></nav>
        <div class="page-title mt-1"><p class="record-eyebrow font-mono">{{ inst.tag }}</p><h1 class="h1">{{ inst.description }}</h1></div>
        <p class="mt-1 flex flex-wrap items-center gap-2 text-[13.5px]">
          <Badge :value="inst.status" /><span v-if="inst.status_reason" class="text-ink-2">{{ inst.status_reason }}</span>
          <span v-if="current" class="text-ink-2">· certificate {{ current.cert_no }}, calibrated {{ date(current.calibration_date) }}</span><span v-else class="text-bad">· no current certificate</span>
        </p>
      </div>
      <ErrorBox :error="error" />
      <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

      <div class="grid gap-4 lg:grid-cols-2">
        <section class="card space-y-2" aria-labelledby="id-h">
          <h2 id="id-h" class="h2">Identity</h2>
          <dl class="factlist">
            <div><dt>Make / model</dt><dd>{{ [inst.manufacturer, inst.model].filter(Boolean).join(' ') || '—' }}</dd></div>
            <div><dt>Serial no.</dt><dd>{{ inst.serial_no || '—' }}</dd></div>
            <div><dt>Owner</dt><dd>Company</dd></div>
            <div><dt>Operational status</dt><dd><Badge :value="inst.status" /> <span class="text-[12.5px] text-ink-3">(the inventory shows this same status)</span></dd></div>
          </dl>
          <div v-if="d.can_edit">
            <button v-if="!stOpen" class="btn btn-sm" type="button" @click="stOpen = true">Change status…</button>
            <div v-else class="flex flex-wrap items-end gap-2">
              <select v-model="st.status" class="input w-48" aria-label="New status"><option v-for="x in ['in_service', 'out_for_calibration', 'withdrawn', 'retired']" :key="x" :value="x">{{ label(x) }}</option></select>
              <input v-model="st.reason" class="input min-w-48 flex-1" placeholder="Reason" aria-label="Reason" />
              <button class="btn btn-sm btn-primary" type="button" :disabled="!st.reason || busy" @click="changeStatus">Save</button><button class="btn btn-sm" type="button" @click="stOpen = false">Cancel</button>
            </div>
          </div>
        </section>
        <section class="card space-y-2" aria-labelledby="where-h">
          <h2 id="where-h" class="h2">Where it is and who answers for it</h2>
          <AssetPanel v-if="d.asset" :asset="d.asset" :can-edit="d.can_edit" @changed="load" />
          <div v-else class="callout callout-warn space-y-2 text-[13.5px]" data-needs-asset>
            <p>This instrument has no company-asset record yet (its tag is used by another asset), so no location or custodian is recorded.</p>
            <div v-if="d.can_edit" class="flex flex-wrap gap-2"><input v-model="linkTag" class="input w-44" placeholder="Asset tag to use" aria-label="Asset tag" /><button class="btn btn-sm" type="button" :disabled="busy || !linkTag.trim()" @click="linkAsset">Create asset record</button></div>
          </div>
        </section>
      </div>

      <section class="card space-y-2" aria-labelledby="cap-h" data-capabilities-editor>
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="cap-h" class="h2">What it measures</h2>
          <button v-if="!capEdit.open && d.can_capabilities" class="btn btn-sm" type="button" @click="editCaps">{{ inst.capabilities ? 'Edit' : 'Record capabilities' }}</button>
        </div>
        <p v-if="!capEdit.open" class="text-[14px]" :class="inst.capabilities ? '' : 'text-warn'">{{ capSummary(inst.capabilities) ?? 'Not recorded yet: technicians can still use it, and the Technical reviewer confirms its suitability on each result.' }}</p>
        <p v-if="!capEdit.open && inst.capabilities_note" class="text-[13px] text-ink-2">{{ inst.capabilities_note }}</p>
        <div v-if="capEdit.open" class="space-y-2">
          <div v-for="(r, i) in capEdit.rows" :key="i" class="grid gap-2 sm:grid-cols-[minmax(0,2fr)_6rem_6rem_6rem_auto]">
            <select v-model="r.quantity" class="input" :aria-label="`Quantity ${i + 1}`" @change="r.unit = unitsOf(r.quantity)[0] ?? ''"><option value="" disabled>Quantity…</option><option v-for="q in QUANTITY_KEYS" :key="q" :value="q">{{ QUANTITIES[q].label }}</option></select>
            <select v-if="unitsOf(r.quantity).length" v-model="r.unit" class="input" :aria-label="`Unit ${i + 1}`"><option v-for="u in unitsOf(r.quantity)" :key="u" :value="u">{{ u }}</option></select><input v-else v-model="r.unit" class="input" placeholder="Unit" :aria-label="`Unit ${i + 1}`" />
            <input v-model="r.range_min" class="input" inputmode="decimal" placeholder="From" :aria-label="`Range from ${i + 1}`" />
            <input v-model="r.range_max" class="input" inputmode="decimal" placeholder="To" :aria-label="`Range to ${i + 1}`" />
            <button class="btn" type="button" :aria-label="`Remove capability ${i + 1}`" @click="capEdit.rows.splice(i, 1)">×</button>
          </div>
          <button class="btn btn-sm" type="button" @click="capEdit.rows.push({ quantity: '', unit: '', range_min: '', range_max: '' })">Add a quantity</button>
          <input v-model="capEdit.note" class="input" placeholder="Source (e.g. manufacturer specification rev., certificate no.)" aria-label="Source" />
          <div class="form-actions"><button class="btn" type="button" @click="capEdit.open = false">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy" @click="saveCaps">Save capabilities</button></div>
        </div>
      </section>

      <section class="card space-y-2" aria-labelledby="cert-h" data-certificates>
        <div class="flex flex-wrap items-baseline justify-between gap-2"><h2 id="cert-h" class="h2">Certificates <span class="text-[13px] font-normal text-ink-3">(history kept)</span></h2><button v-if="d.can_edit" class="btn btn-sm" type="button" @click="certOpen = true">Record a new certificate…</button></div>
        <ul class="space-y-2">
          <li v-for="c in d.certificates" :key="c.id" class="rounded-md border border-line p-3 text-[13.5px]">
            <div class="flex flex-wrap items-center gap-2"><span class="font-medium">{{ c.cert_no }}</span><Badge :value="c.status" /><span class="text-ink-2">{{ c.issuer }}</span></div>
            <p class="text-ink-2">Calibrated {{ date(c.calibration_date) }} · stated validity {{ date(c.valid_until_stated) || '—' }} · provider due {{ date(c.provider_due_date) || '—' }}</p>
            <p v-if="c.scope_text" class="text-[12.5px] text-ink-3">{{ c.scope_text }}</p>
            <p class="text-[12.5px]" :class="c.covered_quantities ? '' : 'text-warn'" data-coverage>Covers: {{ c.covered_quantities ? c.covered_quantities.map(qLabel).join(', ') || 'nothing recorded' : 'not recorded' }}
              <button v-if="d.can_edit && !covEdit[c.id]" class="link ml-1" type="button" @click="covEdit[c.id] = [...(c.covered_quantities ?? [])]">Record coverage</button></p>
            <span v-if="covEdit[c.id]" class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
              <label v-for="q in QUANTITY_KEYS.filter((x) => x !== 'other')" :key="q" class="flex items-center gap-1"><input v-model="covEdit[c.id]" type="checkbox" :value="q" /> {{ QUANTITIES[q].label }}</label>
              <button class="btn h-7!" type="button" :disabled="busy" @click="saveCoverage(c.id)">Save</button><button class="btn h-7!" type="button" @click="covEdit[c.id] = undefined">Cancel</button>
            </span>
            <p v-if="c.invalidated_reason" class="text-[12.5px] text-bad">Invalidated: {{ c.invalidated_reason }}</p>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <a v-if="c.file_id" class="link" :href="fileUrl(c.file_id)" target="_blank" rel="noopener">{{ c.file_name ?? 'Certificate file' }}</a>
              <Uploader v-else-if="d.can_edit" owner-kind="instrument_certificate" :owner-id="c.id" kind="calibration_certificate" label="Upload certificate" @uploaded="load" />
              <span v-if="d.can_invalidate && c.status !== 'invalidated'" class="flex gap-1"><input v-model="inval[c.id]" class="input h-8! w-40" placeholder="Reason" :aria-label="`Reason to invalidate ${c.cert_no}`" /><button class="btn btn-sm btn-danger" type="button" :disabled="!inval[c.id] || busy" @click="invalidate(c.id)">Invalidate</button></span>
            </div>
          </li>
          <li v-if="!d.certificates.length" class="text-[13.5px] text-bad">No certificate recorded.</li>
        </ul>
      </section>

      <section class="card space-y-2" aria-labelledby="plan-h" data-instrument-planned>
        <h2 id="plan-h" class="h2">Planned and reserved</h2>
        <p class="hint">Open jobs that plan to use it. A plan or a reservation is not use: actual use appears below once a technician records it on a result.</p>
        <ul v-if="d.planned.length" class="divide-y divide-line text-[13.5px]">
          <li v-for="p in d.planned" :key="p.id" class="flex flex-wrap items-center gap-2 py-2">
            <RouterLink class="link font-medium" :to="`/jobs/${p.id}`">{{ p.number }}</RouterLink><span>{{ label(p.service_type) }} · {{ p.client_name }}</span>
            <span class="text-ink-2">visit {{ p.visit_date ? date(p.visit_date) : 'not scheduled' }}</span>
            <StatusBadge v-if="p.reservation" tone="info" :label="`Reserved for ${date(p.reservation.reserved_for)}`" /><StatusBadge v-else tone="neutral" label="Planned only" />
          </li>
        </ul>
        <p v-else class="text-[13.5px] text-ink-3">No open job plans it.</p>
      </section>

      <section class="card space-y-2" aria-labelledby="use-h" data-instrument-usage>
        <h2 id="use-h" class="h2">Used on</h2>
        <p class="hint">Confirmed by the technician on each submitted result, with the certificate valid that day. Only clients you can see are listed.</p>
        <div v-if="d.usage.length" class="overflow-x-auto">
          <table v-stack class="tbl">
            <thead><tr><th>Service date</th><th>Job</th><th>Client equipment</th><th>Performed by</th><th>Certificate</th><th>Result</th></tr></thead>
            <tbody>
              <tr v-for="u in d.usage" :key="u.use_id">
                <td class="col-date">{{ date(u.service_date) }}</td>
                <td class="col-id"><RouterLink v-if="u.can_open" class="link" :to="`/jobs/${u.job_id}`">{{ u.job_number }}</RouterLink><span v-else>{{ u.job_number }}</span><span class="sub">{{ label(u.service_type) }} · {{ u.client_name }}</span></td>
                <td class="col-text">{{ u.manufacturer }} {{ u.model }}<span class="sub">SN {{ u.serial_no }}</span></td>
                <td class="col-name">{{ u.performer_name }}</td>
                <td>{{ u.cert_no }}<span class="sub">due {{ date(u.effective_due) }}</span></td>
                <td>v{{ u.version }} · {{ label(u.result_status) }}<span v-if="u.review_decision" class="sub">review: {{ label(u.review_decision) }}</span>
                  <span v-if="u.was_planned === false" class="sub text-warn" data-replacement>Used instead of the planned instrument: {{ u.replacement_reason }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="text-[13.5px] text-ink-3">Not used on any result yet.</p>
      </section>

      <section v-if="d.asset_movements.length" class="card space-y-2" aria-labelledby="mv-h" data-asset-movements>
        <h2 id="mv-h" class="h2">Location, custodian and hand-outs</h2>
        <ol class="space-y-1 text-[13.5px]">
          <li v-for="m in d.asset_movements" :key="m.id" class="border-b border-line pb-1 last:border-0">
            <span class="font-medium">{{ ({ location: 'Moved', custodian: 'Custodian', checkout: 'Handed out', checkin: 'Back in', linked: 'Asset record linked', status: 'Status' } as Record<string, string>)[m.kind] ?? label(m.kind) }}</span>
            <template v-if="m.kind === 'location'"> to {{ m.location_name ?? (m.location || '—') }}</template>
            <template v-if="m.kind === 'custodian'"> → {{ m.custodian_name ?? 'unassigned' }}</template>
            <template v-if="m.kind === 'checkout'"> to {{ m.holder_name }}<template v-if="m.job_number"> for {{ m.job_number }}</template></template>
            <span v-if="m.reason" class="text-ink-2"> · {{ m.reason }}</span>
            <span class="block text-[12px] text-ink-3">{{ dateTime(m.at) }} · {{ m.actor_name }}</span>
          </li>
        </ol>
      </section>

      <UiDialog :open="certOpen" title="Record a new external calibration certificate" description="The previous certificate stays in the history; results keep the certificate valid on their service date." wide @close="certOpen = false">
        <div class="grid gap-2 sm:grid-cols-2">
          <div><label class="label" for="nc-no">Certificate no.</label><input id="nc-no" v-model="nc.cert_no" class="input" /></div>
          <div><label class="label" for="nc-is">Issuing laboratory</label><input id="nc-is" v-model="nc.issuer" class="input" /></div>
          <div><label class="label" for="nc-cd">Calibration date</label><input id="nc-cd" v-model="nc.calibration_date" type="date" class="input" /></div>
          <div><label class="label" for="nc-vu">Validity stated on it (if any)</label><input id="nc-vu" v-model="nc.valid_until_stated" type="date" class="input" /></div>
          <div><label class="label" for="nc-pd">Provider-assigned due date</label><input id="nc-pd" v-model="nc.provider_due_date" type="date" class="input" /></div>
          <div><label class="label" for="nc-sc">Scope as written</label><input id="nc-sc" v-model="nc.scope_text" class="input" /></div>
        </div>
        <fieldset class="text-[13px]"><legend class="label">Quantities it covers (leave empty if unsure)</legend><span class="flex flex-wrap gap-x-3 gap-y-1"><label v-for="q in QUANTITY_KEYS.filter((x) => x !== 'other')" :key="q" class="flex items-center gap-1"><input v-model="nc.covered" type="checkbox" :value="q" /> {{ QUANTITIES[q].label }}</label></span></fieldset>
        <template #footer><button class="btn" type="button" @click="certOpen = false">Cancel</button><button class="btn btn-primary" type="button" :disabled="!nc.cert_no || !nc.issuer || !nc.calibration_date || busy" @click="addCert">Save certificate</button></template>
      </UiDialog>
    </div>
  </StateBlock>
</template>
