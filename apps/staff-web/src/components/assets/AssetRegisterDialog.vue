<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { QUANTITIES, QUANTITY_KEYS, unitsOf } from '@bsp/shared';
import { api, ApiError } from '@bsp/ui/api';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { label } from '@bsp/ui/format';
import LocationSelect from './LocationSelect.vue';

/*
 * One registration for every company asset (docs/26 §1). A reference/test instrument is registered here too: the
 * asset record and its technical record (what it measures, its current certificate) are created together, so an
 * analyzer is never entered twice. Client equipment held for service is never registered here.
 */
const props = defineProps<{ open: boolean; categories: string[]; canInstrument: boolean; preset?: string }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const opts = ref<{ staff: any[]; locations: any[] } | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const duplicate = ref<{ to: string; text: string } | null>(null);
const blank = () => ({ asset_tag: '', name: '', category: props.preset ?? 'tool', manufacturer: '', model: '', serial_no: '', location_id: null as string | null, custodian_user_id: '', notes: '', confirm_not_duplicate: false });
const n = reactive(blank());
const caps = ref<{ quantity: string; unit: string; range_min: string; range_max: string }[]>([]);
const cert = reactive({ add: true, cert_no: '', issuer: '', calibration_date: '', valid_until_stated: '', provider_due_date: '', scope_text: '', covered: [] as string[] });
const isInstrument = computed(() => n.category === 'reference_instrument');
watch(
  () => props.open,
  async (o) => {
    if (!o) return;
    Object.assign(n, blank());
    caps.value = [];
    Object.assign(cert, { add: true, cert_no: '', issuer: '', calibration_date: '', valid_until_stated: '', provider_due_date: '', scope_text: '', covered: [] });
    error.value = null;
    duplicate.value = null;
    if (!opts.value) opts.value = await api.get('/inventory/options');
  },
  { immediate: true },
);
const num = (v: string) => (String(v).trim() === '' ? null : Number(v));
const certReady = computed(() => !isInstrument.value || !cert.add || (cert.cert_no && cert.issuer && cert.calibration_date && (cert.valid_until_stated || cert.provider_due_date)));
async function save() {
  busy.value = true;
  error.value = null;
  try {
    const r = await api.post('/inventory', {
      ...n,
      custodian_user_id: n.custodian_user_id || null,
      instrument: isInstrument.value
        ? {
            capabilities: caps.value.filter((x) => x.quantity).map((x) => ({ quantity: x.quantity, unit: x.unit, range_min: num(x.range_min), range_max: num(x.range_max) })),
            certificate: cert.add ? { cert_no: cert.cert_no, issuer: cert.issuer, calibration_date: cert.calibration_date, valid_until_stated: cert.valid_until_stated || null, provider_due_date: cert.provider_due_date || null, scope_text: cert.scope_text, covered_quantities: cert.covered.length ? cert.covered : null } : null,
          }
        : null,
    });
    emit('close');
    await router.push(r.instrument_id ? `/instruments/${r.instrument_id}` : `/inventory/${r.id}`);
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'possible_duplicate' && err.fields?.duplicate) {
      const [kind, id] = err.fields.duplicate.split(':');
      duplicate.value = { to: kind === 'instrument' ? `/instruments/${id}` : `/inventory/${id}`, text: err.message };
    } else error.value = err.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog :open="open" :title="isInstrument ? 'Register a reference / test instrument' : 'Register a company asset'" description="Owned by the company. Client units held for service are not registered here." wide @close="emit('close')">
    <form id="asset-register" class="space-y-4" @submit.prevent="save">
      <fieldset class="grid gap-3 sm:grid-cols-2">
        <legend class="mb-1 text-[13px] font-semibold">Asset</legend>
        <div><label class="label" for="ar-cat">Kind</label><select id="ar-cat" v-model="n.category" class="input"><option v-for="c in categories" :key="c" :value="c">{{ label(c) }}</option><option v-if="canInstrument" value="reference_instrument">Reference / test instrument</option></select></div>
        <div><label class="label" for="ar-tag">Asset tag</label><input id="ar-tag" v-model="n.asset_tag" class="input" required maxlength="50" :placeholder="isInstrument ? 'e.g. IDA-02 (also the instrument tag)' : 'e.g. TL-014'" /></div>
        <div class="sm:col-span-2"><label class="label" for="ar-name">{{ isInstrument ? 'Description' : 'Name' }}</label><input id="ar-name" v-model="n.name" class="input" required maxlength="200" /></div>
        <div><label class="label" for="ar-mk">Make</label><input id="ar-mk" v-model="n.manufacturer" class="input" maxlength="100" /></div>
        <div><label class="label" for="ar-md">Model</label><input id="ar-md" v-model="n.model" class="input" maxlength="100" /></div>
        <div><label class="label" for="ar-sn">Serial no.</label><input id="ar-sn" v-model="n.serial_no" class="input" maxlength="100" /></div>
        <div><label class="label" for="ar-loc">Location</label><LocationSelect id="ar-loc" v-model="n.location_id" :locations="opts?.locations ?? []" can-add @added="(l) => opts?.locations.push(l)" /></div>
        <div class="sm:col-span-2"><label class="label" for="ar-cus">Custodian (accountable staff member)</label><select id="ar-cus" v-model="n.custodian_user_id" class="input"><option value="">Unassigned</option><option v-for="u in opts?.staff ?? []" :key="u.id" :value="u.id">{{ u.full_name }}{{ u.position_title ? ` — ${u.position_title}` : '' }}</option></select></div>
      </fieldset>

      <template v-if="isInstrument">
        <fieldset class="space-y-2 rounded-lg border border-line p-3">
          <legend class="px-1 text-[13px] font-semibold">What it measures</legend>
          <p class="hint">From the manufacturer’s specification and the certificate: quantity, unit and range. Can be completed later on the instrument page.</p>
          <div v-for="(r, i) in caps" :key="i" class="grid gap-2 sm:grid-cols-[minmax(0,2fr)_6rem_6rem_6rem_auto]">
            <select v-model="r.quantity" class="input" :aria-label="`Quantity ${i + 1}`" @change="r.unit = unitsOf(r.quantity)[0] ?? ''"><option value="" disabled>Quantity…</option><option v-for="q in QUANTITY_KEYS" :key="q" :value="q">{{ QUANTITIES[q].label }}</option></select>
            <select v-if="unitsOf(r.quantity).length" v-model="r.unit" class="input" :aria-label="`Unit ${i + 1}`"><option v-for="u in unitsOf(r.quantity)" :key="u" :value="u">{{ u }}</option></select><input v-else v-model="r.unit" class="input" placeholder="Unit" :aria-label="`Unit ${i + 1}`" />
            <input v-model="r.range_min" class="input" inputmode="decimal" placeholder="From" :aria-label="`Range from ${i + 1}`" />
            <input v-model="r.range_max" class="input" inputmode="decimal" placeholder="To" :aria-label="`Range to ${i + 1}`" />
            <button type="button" class="btn" :aria-label="`Remove ${i + 1}`" @click="caps.splice(i, 1)">×</button>
          </div>
          <button type="button" class="btn btn-sm" @click="caps.push({ quantity: '', unit: '', range_min: '', range_max: '' })">Add a quantity</button>
        </fieldset>
        <fieldset class="space-y-2 rounded-lg border border-line p-3">
          <legend class="px-1 text-[13px] font-semibold">Current calibration certificate</legend>
          <label class="flex items-center gap-2 text-[13.5px]"><input v-model="cert.add" type="checkbox" /> Record it now (the file is uploaded on the instrument page)</label>
          <div v-if="cert.add" class="grid gap-2 sm:grid-cols-2">
            <div><label class="label" for="ac-no">Certificate no.</label><input id="ac-no" v-model="cert.cert_no" class="input" /></div>
            <div><label class="label" for="ac-iss">Issuing laboratory</label><input id="ac-iss" v-model="cert.issuer" class="input" /></div>
            <div><label class="label" for="ac-cd">Calibration date</label><input id="ac-cd" v-model="cert.calibration_date" type="date" class="input" /></div>
            <div><label class="label" for="ac-vu">Validity stated on it</label><input id="ac-vu" v-model="cert.valid_until_stated" type="date" class="input" /></div>
            <div><label class="label" for="ac-pd">Provider-assigned due date</label><input id="ac-pd" v-model="cert.provider_due_date" type="date" class="input" /></div>
            <div><label class="label" for="ac-sc">Scope as written</label><input id="ac-sc" v-model="cert.scope_text" class="input" /></div>
            <fieldset class="sm:col-span-2 text-[13px]"><legend class="label">Quantities it covers</legend><span class="flex flex-wrap gap-x-3 gap-y-1"><label v-for="q in QUANTITY_KEYS.filter((x) => x !== 'other')" :key="q" class="flex items-center gap-1"><input v-model="cert.covered" type="checkbox" :value="q" /> {{ QUANTITIES[q].label }}</label></span></fieldset>
          </div>
        </fieldset>
      </template>
      <div v-if="duplicate" class="callout callout-warn space-y-1" role="alert" data-duplicate>
        <p>{{ duplicate.text }}</p>
        <p><RouterLink class="link" :to="duplicate.to" @click="emit('close')">Open the existing record</RouterLink></p>
        <label class="flex items-center gap-2"><input v-model="n.confirm_not_duplicate" type="checkbox" /> It is a different unit: register it</label>
      </div>
      <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    </form>
    <template #footer><button class="btn" type="button" @click="emit('close')">Cancel</button><button class="btn btn-primary" type="submit" form="asset-register" :disabled="busy || !n.asset_tag || !n.name || !certReady || (duplicate !== null && !n.confirm_not_duplicate)" data-register-save>Register</button></template>
  </UiDialog>
</template>
