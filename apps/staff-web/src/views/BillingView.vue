<script setup lang="ts">
import { BILLING_STATUSES } from '@bsp/shared';
import { onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, label, peso } from '@bsp/ui/format';
import { useSession } from '../stores/session';

const s = useSession();
const items = ref<any[]>([]);
const ed = reactive<Record<string, any>>({});
const { busy, error, ok, run } = useAction();
async function load() {
  items.value = (await api.get('/billing')).items;
  for (const b of items.value)
    ed[b.id] = { status: b.status, invoice_no: b.invoice_no ?? '', invoice_date: b.invoice_date ?? '', amount: b.invoiced_amount_cents != null ? (b.invoiced_amount_cents / 100).toFixed(2) : '', payment_ref: b.payment_ref ?? '', paid_date: b.paid_date ?? '', notes: b.notes };
}
onMounted(load);
const save = (id: string) =>
  run(async () => {
    const e = ed[id];
    await api.patch(`/billing/${id}`, {
      status: e.status,
      invoice_no: e.invoice_no || null,
      invoice_date: e.invoice_date || null,
      invoiced_amount_cents: e.amount ? Math.round(Number(e.amount) * 100) : null,
      payment_ref: e.payment_ref || null,
      paid_date: e.paid_date || null,
      notes: e.notes,
    });
    await load();
  }, 'Saved');
</script>
<template>
  <div class="space-y-3">
    <div class="page-title"><p class="record-eyebrow">Records</p><h1 class="h1">Billing status</h1></div>
    <p class="muted">Status tracking only. Invoices/official receipts are issued from the provider’s BIR-registered invoicing system; record their numbers here. Billing status never affects technical results or document validity.</p>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <div class="card overflow-x-auto p-0">
      <table v-stack class="tbl">
        <thead><tr><th>Quotation</th><th>Client</th><th>Accepted amount</th><th>Status</th><th>Invoice no. / date / amount</th><th>Payment ref / date</th><th aria-label="Save"></th></tr></thead>
        <tbody>
          <tr v-for="b in items" :key="b.id">
            <td class="col-id"><span class="font-mono">{{ b.quotation_number }} Rev {{ b.rev_no }}</span><span class="sub">PO {{ b.po_number ?? '—' }} · {{ date(b.decided_at) }}</span></td>
            <td class="col-name">{{ b.client_name }}</td>
            <td class="col-num">{{ peso(b.total_cents) }}</td>
            <td><Badge :value="b.status" /></td>
            <template v-if="s.can('billing.manage')">
              <td class="min-w-44"><select v-model="ed[b.id].status" class="input mb-1"><option v-for="x in BILLING_STATUSES" :key="x" :value="x">{{ label(x) }}</option></select><input v-model="ed[b.id].invoice_no" class="input mb-1" placeholder="Invoice no." /><input v-model="ed[b.id].invoice_date" type="date" class="input mb-1" /><input v-model="ed[b.id].amount" class="input" placeholder="Amount ₱" /></td>
              <td class="min-w-40"><input v-model="ed[b.id].payment_ref" class="input mb-1" placeholder="OR / payment ref" /><input v-model="ed[b.id].paid_date" type="date" class="input" /></td>
              <td class="col-actions" data-label=""><button class="btn" :disabled="busy" @click="save(b.id)">Save</button></td>
            </template>
            <template v-else><td>{{ b.invoice_no ?? '—' }} {{ date(b.invoice_date) }} {{ peso(b.invoiced_amount_cents) }}</td><td>{{ b.payment_ref ?? '—' }} {{ date(b.paid_date) }}</td><td></td></template>
          </tr>
          <tr v-if="!items.length"><td colspan="7" class="muted">No accepted quotations yet.</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
