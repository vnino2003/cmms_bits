<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import { useAction } from '@bsp/ui/components/useAsync';
import { openLabelsPdf } from '../lib/qrLabels';

/*
 * docs/31: the unit's QR label. The code identifies the physical unit for all its jobs and never changes with edits.
 * Printing is recorded; a reprint states why. Identifiers already on the unit (the hospital's own QR or sticker) can
 * be mapped so a scan of them finds the unit — matched exactly, never opened as links.
 */
const props = defineProps<{ equipmentId: string; active: boolean }>();
const { busy, run } = useAction();
const info = ref<any | null>(null);
const layout = ref<'single_50x30' | 'sheet_a4_3x8'>('single_50x30');
const reason = ref('');
const ext = reactive({ scheme: 'hospital_qr', value: '', note: '' });
const SCHEME: Record<string, string> = { hospital_qr: 'Hospital QR / barcode', hospital_asset_tag: 'Hospital asset sticker', manufacturer_udi: 'Manufacturer UDI', other: 'Other identifier' };
const load = async () => (info.value = await api.get(`/labels/equipment/${props.equipmentId}`));
onMounted(() => void run(load));
const printed = () => (info.value?.prints?.length ?? 0) > 0;
const print = (preview: boolean) => run(async () => {
  await openLabelsPdf([props.equipmentId], layout.value, preview ? '' : reason.value, preview);
  if (!preview) { reason.value = ''; await load(); }
}, preview ? undefined : 'Label sent to print. The print is recorded on the unit.');
const addExt = () => run(async () => {
  await api.post(`/labels/equipment/${props.equipmentId}/external`, { ...ext });
  Object.assign(ext, { value: '', note: '' });
  await load();
}, 'Identifier mapped: scanning it now finds this unit.');
const removeExt = (xid: string) => run(async () => { await api.post(`/labels/external/${xid}/remove`); await load(); }, 'Identifier removed (kept in the history).');
</script>

<template>
  <section class="card space-y-3" aria-labelledby="qr-h" data-equipment-label>
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="qr-h" class="h2">QR label</h2>
      <span v-if="info?.display" class="font-mono text-[14px] font-semibold" data-label-code>{{ info.display }}</span>
    </div>
    <template v-if="info?.code">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-start">
        <!-- On-screen preview at about the printed proportions (50 × 30 mm). -->
        <div class="label-preview" aria-label="Label preview">
          <div class="label-qr" v-html="info.svg" />
          <div class="min-w-0">
            <p class="text-[8px] text-ink-3">BITS Biomedical</p>
            <p class="font-mono text-[12px] font-bold">{{ info.lines.code }}</p>
            <p class="text-[9px] leading-tight">{{ info.lines.model }}</p>
            <p class="font-mono text-[9px] font-semibold break-all">{{ info.lines.serial }}</p>
            <p v-if="info.lines.tag" class="text-[8.5px]">{{ info.lines.tag }}</p>
          </div>
        </div>
        <div class="min-w-0 flex-1 space-y-2 text-[13.5px]">
          <p class="text-ink-2">The QR holds only <span class="font-mono">{{ info.payload }}</span>: no link, no client details, no results. The code stays the same for every job on this unit.</p>
          <p class="rounded-md border border-warn/30 bg-warn-soft/50 px-2.5 py-1.5 text-[12.5px] text-ink-2">Attach a provider label only with the hospital’s permission, and never over the manufacturer’s or the hospital’s own labels.</p>
          <template v-if="info.can_print && active">
            <label class="block">Label format
              <select v-model="layout" class="input"><option value="single_50x30">Single label 50 × 30 mm (label printer)</option><option value="sheet_a4_3x8">A4 sheet, 24 labels (63.5 × 33.9 mm)</option></select>
            </label>
            <label v-if="printed()" class="block">Why is it reprinted? (required)
              <input v-model="reason" class="input" maxlength="500" placeholder="e.g. label damaged or unreadable" data-reprint-reason />
            </label>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn" :disabled="busy" data-label-preview @click="print(true)">Print preview</button>
              <button type="button" class="btn btn-primary" :disabled="busy || (printed() && reason.trim().length < 5)" data-label-print @click="print(false)">{{ printed() ? 'Reprint label' : 'Print label' }}</button>
            </div>
          </template>
          <p v-else-if="!active" class="text-[12.5px] text-ink-3">Inactive units get no new label.</p>
        </div>
      </div>
      <details v-if="info.prints?.length" class="text-[12.5px]">
        <summary class="cursor-pointer text-ink-3">Printed {{ info.prints.length }} time{{ info.prints.length === 1 ? '' : 's' }}</summary>
        <ul class="mt-1 space-y-0.5"><li v-for="p in info.prints" :key="p.id">{{ dateTime(p.printed_at) }} · {{ p.printed_by }} · {{ p.layout === 'single_50x30' ? 'single label' : 'A4 sheet' }}<template v-if="p.reprint"> · reprint: {{ p.reason }}</template></li></ul>
      </details>
    </template>
    <p v-else class="text-[13.5px] text-ink-3">No label code yet. The office issues one when it opens this unit.</p>

    <div class="space-y-2 border-t border-line pt-3" data-external-ids>
      <p class="text-[13.5px] font-medium">Labels already on the unit</p>
      <p class="text-[12.5px] text-ink-3">Map the hospital’s own QR or sticker so a scan of it finds this unit. Exact text only; it is never opened as a link.</p>
      <ul v-if="info?.external?.length" class="space-y-1 text-[13px]">
        <li v-for="x in info.external" :key="x.id" class="flex flex-wrap items-center gap-2"><span class="text-ink-3">{{ SCHEME[x.scheme] }}</span><span class="font-mono break-all">{{ x.value }}</span><button v-if="info.can_print" type="button" class="link text-[12px]" @click="removeExt(x.id)">Remove</button></li>
      </ul>
      <form v-if="info?.can_print" class="grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto]" @submit.prevent="addExt">
        <select v-model="ext.scheme" class="input" aria-label="Kind of identifier"><option v-for="(l, k) in SCHEME" :key="k" :value="k">{{ l }}</option></select>
        <input v-model="ext.value" class="input font-mono" maxlength="500" placeholder="Exact text of the existing label" aria-label="Identifier text" />
        <button class="btn" :disabled="busy || ext.value.trim().length < 3">Map</button>
      </form>
    </div>
  </section>
</template>

<style scoped>
.label-preview { display: grid; grid-template-columns: 34% 1fr; gap: 6px; align-items: center; width: 250px; aspect-ratio: 50 / 30; padding: 8px; border: 1px dashed var(--color-line-strong); border-radius: 8px; background: #fff; color: #000; flex-shrink: 0; }
.label-qr :deep(svg) { width: 100%; height: auto; display: block; }
</style>
