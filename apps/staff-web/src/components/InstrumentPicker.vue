<script setup lang="ts">
import { computed, ref } from 'vue';
import { instrumentSuitability, QUANTITIES } from '@bsp/shared';
import { fileUrl } from '@bsp/ui/api';
import { date, label } from '@bsp/ui/format';

/**
 * The instruments the technician actually uses (docs/24). The certificate must be valid on the service date (hard
 * rule). For what the job measures, each instrument shows what its recorded capabilities and certificate coverage
 * say: suitable, needs the reviewer's confirmation (records incomplete), or not suitable. The office's plan is shown,
 * never ticked for the technician: only what is ticked here is recorded. The server checks it all again on submit.
 */
const props = defineProps<{
  instruments: any[];
  serviceDate: string;
  /** Quantities this job measures (from the checklist's measurement points and the rows recorded). */
  needs: { quantity: string; label: string }[];
  planned?: string[];
  exceptions?: any[];
}>();
const chosen = defineModel<string[]>({ required: true });
const viewing = ref<string | null>(null);
const qLabel = (q: string) => (QUANTITIES as Record<string, { label: string }>)[q]?.label ?? q;

const rated = computed(() =>
  props.instruments.map((i) => {
    const per = props.needs.map((n) => {
      const s = instrumentSuitability({ instrument: { tag: i.tag, capabilities: i.capabilities ?? [] }, coveredQuantities: i.covered_quantities ?? null, measurement: { quantity: n.quantity } });
      const ex = (props.exceptions ?? []).find((x) => !x.revoked_at && x.instrument_id === i.instrument_id && x.quantity === n.quantity);
      return { ...n, ...s, exception: ex?.reason ?? null };
    });
    const fits = per.filter((p) => p.status === 'suitable' || p.exception);
    const unsure = per.filter((p) => p.status === 'unverified' && !p.exception);
    const group = !i.usable ? 'blocked' : !props.needs.length ? (i.capabilities ? 'fit' : 'unsure') : fits.length ? 'fit' : unsure.length ? 'unsure' : 'unfit';
    return { ...i, per, group, planned: (props.planned ?? []).includes(i.instrument_id) };
  }),
);
const groups = computed(() => [
  { key: 'fit', title: props.needs.length ? 'Suitable for what this job measures' : 'Instruments with recorded capabilities', items: rated.value.filter((i) => i.group === 'fit') },
  { key: 'unsure', title: 'Records incomplete: the Technical reviewer confirms suitability', items: rated.value.filter((i) => i.group === 'unsure') },
  { key: 'unfit', title: 'Not suitable for what this job measures', items: rated.value.filter((i) => i.group === 'unfit') },
  { key: 'blocked', title: 'Not usable on this date', items: rated.value.filter((i) => i.group === 'blocked') },
]);
const showOthers = ref(false);
/** Each quantity the job measures, and which ticked instrument covers it. */
const coverage = computed(() =>
  props.needs.map((n) => ({
    ...n,
    by: rated.value.filter((i) => chosen.value.includes(i.instrument_id)).filter((i) => i.per.some((p: any) => p.quantity === n.quantity && p.status !== 'unsuitable')).map((i) => i.tag),
  })),
);
const caps = (i: any) =>
  i.capabilities === null || i.capabilities === undefined
    ? 'Capabilities not recorded'
    : i.capabilities.length
      ? i.capabilities.map((c: any) => `${qLabel(c.quantity)}${c.range_min !== null || c.range_max !== null ? ` ${c.range_min ?? '…'}–${c.range_max ?? '…'} ${c.unit}` : ''}`).join(' · ')
      : 'No capabilities recorded';
</script>
<template>
  <div class="space-y-3">
    <p class="text-[13px] text-ink-3">Tick what you actually use. Certificates are checked for {{ serviceDate }}; one not valid that day cannot be chosen.</p>

    <div v-if="needs.length" class="rounded-lg border border-line bg-canvas p-3" data-coverage>
      <p class="text-[13.5px] font-semibold">This job measures</p>
      <ul class="mt-1 space-y-0.5 text-[13.5px]">
        <li v-for="n in coverage" :key="n.quantity" :data-need="n.quantity">
          {{ n.label }}: <span v-if="n.by.length" class="text-ok">{{ n.by.join(', ') }}</span><span v-else class="text-warn">no instrument ticked yet</span>
        </li>
      </ul>
      <p class="mt-1 text-[12px] text-ink-3">“Suitable” means the recorded capabilities, range and certificate coverage agree. It is a check of the records, not a full metrological assessment.</p>
    </div>

    <template v-for="g in groups" :key="g.key">
      <section v-if="g.items.length && (g.key === 'fit' || g.key === 'unsure' || showOthers || g.items.some((i) => chosen.includes(i.instrument_id)))" :data-group="g.key">
        <p class="mb-1.5 text-[13px] font-semibold" :class="g.key === 'fit' ? 'text-ok' : g.key === 'unsure' ? 'text-warn' : 'text-ink-3'">{{ g.title }}</p>
        <div class="space-y-2">
          <div v-for="i in g.items" :key="i.instrument_id" class="tile" :data-instrument="i.tag" :class="{ 'opacity-70': g.key === 'blocked' || g.key === 'unfit' }">
            <label class="flex cursor-pointer items-start gap-3">
              <input v-model="chosen" type="checkbox" class="mt-1 size-5 shrink-0" :value="i.instrument_id" :disabled="!i.usable" />
              <span class="min-w-0">
                <span class="block font-medium">{{ i.tag }} — {{ i.description }} <span v-if="i.planned" class="chip ml-1 align-middle text-[11.5px]">Planned by the office</span></span>
                <span class="block text-[12.5px] text-ink-3">{{ caps(i) }}</span>
                <span v-if="i.usable" class="block text-[12.5px] text-ok">Certificate {{ i.cert_no }} valid · due {{ date(i.effective_due) }}</span>
                <span v-else class="block text-[12.5px] text-bad">Not usable on this date: {{ label(i.check?.reason ?? i.instrument_status) }}</span>
                <span v-for="p in i.per" :key="p.quantity" class="block text-[12.5px]" :class="p.exception ? 'text-warn' : p.status === 'suitable' ? 'text-ok' : p.status === 'unverified' ? 'text-warn' : 'text-bad'" :data-suit="`${i.tag}:${p.quantity}:${p.exception ? 'exception' : p.status}`">
                  {{ p.label }}: {{ p.exception ? `allowed by the Technical reviewer (${p.exception})` : p.status === 'suitable' ? 'suitable' : p.reasons.join('; ') }}
                </span>
              </span>
            </label>
            <button type="button" class="btn btn-ghost mt-1 h-8! text-[13px]!" :aria-expanded="viewing === i.instrument_id" @click="viewing = viewing === i.instrument_id ? null : i.instrument_id">{{ viewing === i.instrument_id ? 'Hide certificate' : 'Certificate details' }}</button>
            <div v-if="viewing === i.instrument_id" class="mt-1 rounded border border-line bg-canvas p-3 text-[13px]">
              <p>{{ i.issuer }} · calibrated {{ date(i.calibration_date) }} · stated validity {{ date(i.valid_until_stated) }} · provider due date {{ date(i.provider_due_date) }}</p>
              <p class="mt-1">Covers: {{ i.covered_quantities ? i.covered_quantities.map(qLabel).join(', ') || 'nothing recorded' : 'coverage not recorded' }}</p>
              <p v-if="i.scope_text" class="mt-1 whitespace-pre-line">Scope as written on the certificate: {{ i.scope_text }}</p>
              <a v-if="i.file_id" class="link" :href="fileUrl(i.file_id)" target="_blank" rel="noopener">Open certificate file</a><span v-else class="text-warn">No certificate file uploaded.</span>
            </div>
          </div>
        </div>
      </section>
    </template>
    <button v-if="groups[2]!.items.length || groups[3]!.items.length" type="button" class="link text-[14px]" :aria-expanded="showOthers" @click="showOthers = !showOthers">
      {{ showOthers ? 'Hide' : 'Show' }} instruments not suitable or not usable ({{ groups[2]!.items.length + groups[3]!.items.length }})
    </button>
    <p v-if="!instruments.length" class="muted">No instrument has a certificate on or before this date.</p>
  </div>
</template>
<style scoped>
.tile { border: 1px solid var(--color-line); border-radius: 10px; padding: 12px; background: var(--color-surface); }
</style>
