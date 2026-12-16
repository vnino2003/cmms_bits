<script setup lang="ts">
import { ref } from 'vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import EquipmentBrowser from '../components/EquipmentBrowser.vue';
import EquipmentRegisterForm from '../components/EquipmentRegisterForm.vue';
import { useSession } from '../stores/session';
import { isTechnicianOnly } from '../nav';
import { useAction } from '@bsp/ui/components/useAsync';
import { openLabelsPdf } from '../lib/qrLabels';

const s = useSession();
const refresh = ref(0);
const registering = ref(false);
/* docs/31: batch label printing — pick units, preview, print (a reprint states why; the server checks it). */
const picking = ref(false);
const picked = ref<string[]>([]);
const printing = ref(false);
const layout = ref<'single_50x30' | 'sheet_a4_3x8'>('sheet_a4_3x8');
const reason = ref('');
const { busy, error, run } = useAction();
const print = (preview: boolean) => run(async () => { await openLabelsPdf(picked.value, layout.value, reason.value, preview); if (!preview) { printing.value = false; picking.value = false; picked.value = []; reason.value = ''; } }, preview ? undefined : 'Labels sent to print. Each print is recorded on its unit.');
const canPrint = () => s.can('custody.manage', 'jobs.assign', 'jobs.close');
</script>
<template>
  <div>
    <PageHeader title="Client equipment" :description="isTechnicianOnly(s) ? 'You see the units of your own jobs.' : undefined">
      <button v-if="canPrint()" type="button" class="btn" :aria-pressed="picking" data-pick-labels @click="picking = !picking; picked = []">{{ picking ? 'Cancel label selection' : 'Print QR labels…' }}</button>
      <button v-if="s.can('equipment.manage')" type="button" class="btn btn-primary" @click="registering = true">Register a unit</button>
    </PageHeader>
    <UiDialog :open="registering" title="Register a unit" wide @close="registering = false">
      <EquipmentRegisterForm @registered="refresh++; registering = false" />
    </UiDialog>
    <div v-if="picking" class="sticky top-16 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-accent/30 bg-accent-soft/80 px-3 py-2 backdrop-blur lg:top-16" role="status" data-label-picker>
      <span class="text-[13.5px]">{{ picked.length }} unit{{ picked.length === 1 ? '' : 's' }} selected for labels</span>
      <button type="button" class="btn btn-primary btn-sm ml-auto" :disabled="!picked.length" data-print-selected @click="printing = true">Print labels</button>
    </div>
    <EquipmentBrowser v-model:selected="picked" sync-url :refresh-key="refresh" :selectable="picking" />
    <UiDialog :open="printing" :title="`Print ${picked.length} QR label${picked.length === 1 ? '' : 's'}`" description="Attach a provider label only with the hospital’s permission, and never over the manufacturer’s or the hospital’s own labels." @close="printing = false">
      <div class="space-y-3">
        <label class="block">Label format <select v-model="layout" class="input"><option value="sheet_a4_3x8">A4 sheet, 24 labels (63.5 × 33.9 mm)</option><option value="single_50x30">Single labels 50 × 30 mm (label printer)</option></select></label>
        <label class="block">Reason, if any of these were printed before <input v-model="reason" class="input" maxlength="500" placeholder="e.g. labels damaged during cleaning" /></label>
        <p v-if="error" class="text-[13px] text-bad" role="alert">{{ error }}</p>
        <div class="flex flex-wrap justify-end gap-2"><button type="button" class="btn" :disabled="busy" @click="print(true)">Print preview</button><button type="button" class="btn btn-primary" :disabled="busy" data-confirm-print @click="print(false)">Print and record</button></div>
      </div>
    </UiDialog>
  </div>
</template>
