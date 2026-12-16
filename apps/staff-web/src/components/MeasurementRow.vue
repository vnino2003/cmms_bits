<script setup lang="ts">
import { computed } from 'vue';
import { instrumentSuitability, QUANTITIES, QUANTITY_KEYS, unitsOf, type MeasurementKind } from '@bsp/shared';

/**
 * One measurement, shown as what it is (docs/24): a calibration point (setting, as found, as left, uncertainty), a
 * safety test (measured value against its limit) or a check taken during maintenance, repair or inspection (value,
 * unit, any limit). A row from the checklist template has its name, quantity and unit fixed and says whether it is
 * required. Nothing is preselected: the assessment stays empty until the technician chooses.
 */
const props = defineProps<{ index: number; kind: MeasurementKind; instruments: any[]; scopeItems: any[]; exceptions?: any[] }>();
const r = defineModel<any>({ required: true });
const emit = defineEmits<{ remove: [] }>();
const id = (k: string) => `m-${props.index}-${k}`;
const fromTemplate = computed(() => Boolean(r.value.point_key));
const units = computed(() => (r.value.quantity ? unitsOf(r.value.quantity) : []));
const word = computed(() => (props.kind === 'safety_test' ? 'Test' : props.kind === 'calibration_point' ? 'Point' : 'Measurement'));
const CHOICES = computed(() =>
  props.kind === 'check'
    ? [
        { v: 'pass', t: 'Within limit' },
        { v: 'fail', t: 'Outside limit' },
        { v: 'na', t: 'Not judged' },
      ]
    : [
        { v: 'pass', t: 'Pass' },
        { v: 'fail', t: 'Fail' },
        { v: 'na', t: 'N/A' },
      ],
);
const notApplicable = computed(() => r.value.result === 'na' && !String(r.value.as_found ?? '').trim());
const instrumentRequired = computed(() => props.kind !== 'check');
const suit = computed(() => {
  const i = props.instruments.find((x) => x.instrument_id === r.value.instrument_id);
  if (!i) return null;
  const s = instrumentSuitability({ instrument: { tag: i.tag, capabilities: i.capabilities ?? [] }, coveredQuantities: i.covered_quantities ?? null, measurement: { quantity: r.value.quantity, unit: r.value.unit, value: r.value.as_found } });
  const ex = (props.exceptions ?? []).find((x) => !x.revoked_at && x.instrument_id === i.instrument_id && x.quantity === (r.value.quantity || 'other'));
  return { ...s, exception: ex?.reason ?? null };
});
function setQuantity(q: string) {
  r.value.quantity = q;
  const u = unitsOf(q);
  if (u.length && !u.includes(r.value.unit)) r.value.unit = u[0];
}
</script>
<template>
  <fieldset class="tile" :data-reading="index + 1" :data-point="r.point_key || undefined" :data-kind="kind">
    <legend class="px-1 text-[13px] font-semibold">
      {{ fromTemplate ? r.parameter : `${word} ${index + 1}` }}
      <span v-if="fromTemplate" class="ml-1 font-normal" :class="r.required ? 'text-bad' : 'text-ink-3'" data-need>{{ r.required ? 'Required by the checklist' : 'Optional' }}</span>
    </legend>
    <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      <template v-if="!fromTemplate">
        <div class="col-span-2"><label class="label" :for="id('name')">{{ kind === 'safety_test' ? 'Test' : 'What was measured' }}</label><input :id="id('name')" v-model="r.parameter" class="input input-lg" :aria-label="`${word} ${index + 1} name`" /></div>
        <div class="col-span-2 sm:col-span-1">
          <label class="label" :for="id('qty')">Measured quantity</label>
          <select :id="id('qty')" :value="r.quantity ?? ''" class="input input-lg" @change="setQuantity(($event.target as HTMLSelectElement).value)">
            <option value="" disabled>Choose…</option>
            <option v-for="q in QUANTITY_KEYS" :key="q" :value="q">{{ QUANTITIES[q].label }}</option>
          </select>
        </div>
      </template>
      <p v-else class="col-span-2 text-[13px] text-ink-3 sm:col-span-4">
        {{ QUANTITIES[r.quantity as keyof typeof QUANTITIES]?.label ?? 'Measurement' }}<template v-if="r.nominal"> · setting {{ r.nominal }} {{ r.unit }}</template><template v-if="r.limit_text"> · limit {{ r.limit_text }}</template>
      </p>
      <div>
        <label class="label" :for="id('unit')">Unit</label>
        <select v-if="units.length" :id="id('unit')" v-model="r.unit" class="input input-lg" :disabled="fromTemplate"><option v-for="u in units" :key="u" :value="u">{{ u }}</option></select>
        <input v-else :id="id('unit')" v-model="r.unit" class="input input-lg" :readonly="fromTemplate" />
      </div>
      <div v-if="kind === 'calibration_point' && !fromTemplate"><label class="label" :for="id('nominal')">Setting</label><input :id="id('nominal')" v-model="r.nominal" class="input input-lg" inputmode="decimal" /></div>
      <div><label class="label" :for="id('found')">{{ kind === 'calibration_point' ? 'As found' : kind === 'safety_test' ? 'Measured' : 'Value' }}</label><input :id="id('found')" v-model="r.as_found" class="input input-lg" inputmode="decimal" :aria-label="`${word} ${index + 1} value`" /></div>
      <div v-if="kind === 'calibration_point'"><label class="label" :for="id('left')">As left</label><input :id="id('left')" v-model="r.as_left" class="input input-lg" inputmode="decimal" :aria-label="`${word} ${index + 1} as left`" /></div>
      <div v-if="!fromTemplate || !r.limit_text" class="col-span-2">
        <label class="label" :for="id('limit')">Limit {{ kind === 'check' ? '(if there is one)' : '(from the method)' }}</label><input :id="id('limit')" v-model="r.limit_text" class="input input-lg" />
      </div>
      <div v-if="kind === 'calibration_point'"><label class="label" :for="id('unc')">Uncertainty</label><input :id="id('unc')" v-model="r.uncertainty" class="input input-lg" placeholder="if evaluated" /></div>
      <div class="col-span-2 sm:col-span-4">
        <label class="label" :for="id('inst')">Instrument used {{ instrumentRequired ? '' : '(if any)' }}</label>
        <select :id="id('inst')" v-model="r.instrument_id" class="input input-lg" :aria-label="`${word} ${index + 1} instrument`">
          <option value="">{{ instruments.length ? (instrumentRequired ? 'Choose…' : 'None') : 'Tick the instruments you use first' }}</option>
          <option v-for="i in instruments" :key="i.instrument_id" :value="i.instrument_id">{{ i.tag }} — {{ i.description }}</option>
        </select>
        <p v-if="suit" class="mt-1 text-[12.5px]" :class="suit.exception ? 'text-warn' : suit.status === 'suitable' ? 'text-ok' : suit.status === 'unverified' ? 'text-warn' : 'text-bad'" data-row-suit>
          {{ suit.exception ? `Allowed by the Technical reviewer: ${suit.exception}` : suit.status === 'suitable' ? 'Suitable according to the records' : suit.status === 'unverified' ? `Reviewer will confirm: ${suit.reasons.join('; ')}` : `Not suitable: ${suit.reasons.join('; ')}` }}
        </p>
      </div>
      <div class="col-span-2 sm:col-span-4">
        <span :id="id('res')" class="label">{{ kind === 'check' ? 'Assessment' : 'Result' }} <span v-if="!r.result" class="font-normal text-warn">· not assessed yet</span></span>
        <div role="radiogroup" :aria-labelledby="id('res')" class="grid grid-cols-3 gap-2">
          <button v-for="o in CHOICES" :key="o.v" type="button" role="radio" :aria-checked="r.result === o.v" class="choice" :data-v="o.v" :aria-label="`${word} ${index + 1}: ${o.t}`" @click="r.result = r.result === o.v ? '' : o.v">{{ o.t }}</button>
        </div>
      </div>
      <div v-if="notApplicable" class="col-span-2 sm:col-span-4"><label class="label" :for="id('na')">Why it was not measured (required)</label><input :id="id('na')" v-model="r.na_reason" class="input input-lg" placeholder="e.g. Setting not used on this unit" /></div>
      <div v-if="scopeItems.length && kind !== 'check'" class="col-span-2 sm:col-span-4">
        <label class="label" :for="id('scope')">Accredited scope item</label>
        <select :id="id('scope')" v-model="r.scope_item_id" class="input input-lg">
          <option value="">Not covered by accreditation</option>
          <option v-for="it in scopeItems" :key="it.id" :value="it.id">{{ it.parameter }} · {{ it.range_text }} ({{ it.body }})</option>
        </select>
      </div>
    </div>
    <button v-if="!fromTemplate" type="button" class="btn btn-ghost mt-2 text-bad" @click="emit('remove')">Remove {{ word.toLowerCase() }} {{ index + 1 }}</button>
  </fieldset>
</template>
<style scoped>
.tile { border: 1px solid var(--color-line); border-radius: 10px; padding: 12px; background: var(--color-surface); }
.input-lg { min-height: 44px; font-size: 16px; }
.choice {
  min-height: 48px; border: 1.5px solid var(--color-line-strong); border-radius: 10px; background: var(--color-surface);
  font-size: 14.5px; font-weight: 600; color: var(--color-ink-2);
}
.choice:focus-visible { outline: 2px solid var(--color-brand-700); outline-offset: 2px; }
.choice[aria-checked='true'][data-v='pass'] { background: var(--color-ok-soft, #e6f4ec); border-color: var(--color-ok); color: var(--color-ok); }
.choice[aria-checked='true'][data-v='fail'] { background: var(--color-bad-soft); border-color: var(--color-bad); color: var(--color-bad); }
.choice[aria-checked='true'][data-v='na'] { background: var(--color-sunken, #eef1ef); border-color: var(--color-ink-3); color: var(--color-ink); }
</style>
