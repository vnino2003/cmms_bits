<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { QUANTITIES } from '@bsp/shared';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import { date, label } from '@bsp/ui/format';
import { useSession } from '../stores/session';

/* Reference / test instruments (docs/24, docs/26): a view of the company assets that are instruments, with their
 * certificate status. Each opens its own page; new ones are registered once, through the Company inventory. */
const s = useSession();
const router = useRouter();
const items = ref<any[]>([]);
const loading = ref(true);
const loadError = ref<string | null>(null);
const qLabel = (q: string) => (QUANTITIES as Record<string, { label: string }>)[q]?.label ?? q;
const capSummary = (caps: any[] | null) =>
  caps === null || caps === undefined ? null : caps.map((c) => `${qLabel(c.quantity)}${c.range_min !== null || c.range_max !== null ? ` ${c.range_min ?? '…'}–${c.range_max ?? '…'} ${c.unit}` : ''}`).join(' · ') || 'none';
async function load() {
  loadError.value = null;
  try {
    items.value = (await api.get('/instruments')).items;
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
<template>
  <div class="space-y-3">
    <PageHeader title="Reference / test instruments" description="Validity is checked on the date the work was done: the effective due date is the earlier of the certificate’s stated validity and the provider’s assigned due date.">
      <RouterLink v-if="s.can('instruments.manage')" class="btn btn-primary" to="/inventory?register=1" data-register-instrument>Register instrument</RouterLink>
    </PageHeader>
    <StateBlock :loading="loading" :error="loadError" :empty="!items.length" empty-title="No instruments yet" empty-text="Register one through the Company inventory." @retry="load">
      <div class="card table-region overflow-x-auto p-0">
        <table v-stack class="tbl">
          <thead><tr><th>Tag</th><th>Instrument</th><th>Status</th><th>Current certificate</th><th>Valid today?</th></tr></thead>
          <tbody>
            <tr v-for="i in items" :key="i.id" class="cursor-pointer hover:bg-canvas" @click="router.push(`/instruments/${i.id}`)">
              <td class="col-id font-mono font-medium"><RouterLink class="link" :to="`/instruments/${i.id}`" @click.stop>{{ i.tag }}</RouterLink></td>
              <td class="col-text">{{ i.description }}<span class="sub">{{ i.manufacturer }} {{ i.model }} SN {{ i.serial_no }}</span><span class="sub" :class="i.capabilities ? 'text-ink-2' : 'text-warn'" data-capabilities>{{ capSummary(i.capabilities) ?? 'Capabilities not recorded' }}</span></td>
              <td class="col-status"><Badge :value="i.status" /></td>
              <td><template v-if="i.current_certificate">{{ i.current_certificate.cert_no }}<span class="sub">{{ i.current_certificate.issuer }} · {{ date(i.current_certificate.calibration_date) }}</span></template><span v-else class="text-bad">none</span></td>
              <td><span v-if="i.validity_on_date.ok" class="text-ok">Yes, due {{ date(i.validity_on_date.due) }}</span><span v-else class="text-bad">No — {{ label(i.validity_on_date.reason) }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </StateBlock>
  </div>
</template>
