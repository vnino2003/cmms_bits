<script setup lang="ts">
import { ref } from 'vue';
import { api } from '@bsp/ui/api';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import ScanPanel from '../components/ScanPanel.vue';
import ScanResult from '../components/ScanResult.vue';

/* docs/31: Search or scan — find a unit by its label and open the right job. Reads only. */
const result = ref<any | null>(null);
const panel = ref<InstanceType<typeof ScanPanel> | null>(null);
function again() {
  result.value = null;
}
async function pick(serial: string) {
  result.value = { ...(await api.post('/scan/resolve', { text: serial, via: 'typed' })), scanned: serial, via: 'typed' };
}
</script>

<template>
  <div class="mx-auto max-w-xl">
    <PageHeader title="Scan or find a unit" description="Scan the BITS label on the equipment, or type its code, serial number or asset tag. Scanning opens nothing by itself." />
    <ScanPanel v-if="!result" ref="panel" @result="(r) => (result = r)" />
    <ScanResult v-else :result="result" @again="again" @pick="pick" />
    <p class="mt-6 text-[12.5px] text-ink-3">A code from another system (for example the hospital’s own sticker) is found only if the office mapped it to the unit; links are never opened.</p>
  </div>
</template>
