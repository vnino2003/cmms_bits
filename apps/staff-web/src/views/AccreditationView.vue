<script setup lang="ts">
import { SERVICE_TYPE_LABEL, SERVICE_TYPES } from '@bsp/shared';
import { onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date } from '@bsp/ui/format';

/*
 * Accreditation actually held (docs/11, D3). It is recorded per parameter and range, exactly as on the
 * accreditation body's scope schedule. A technician puts a measurement under one of these items; only
 * those measurements print as accredited. A scope with no items makes no claim on any document.
 */
type Item = { parameter: string; range_text: string; cmc_text: string; method_text: string };
const blankItem = (): Item => ({ parameter: '', range_text: '', cmc_text: '', method_text: '' });
const items = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
const f = reactive({ body: '', standard: 'ISO/IEC 17025:2017', certificate_no: '', service_type: 'calibration', scope_text: '', valid_from: '', valid_until: '', statement: '', items: [blankItem()] as Item[] });
const reasons = reactive<Record<string, string>>({});
const adding = reactive<Record<string, Item[]>>({});
const load = async () => (items.value = (await api.get('/accreditation')).items);
onMounted(load);
const act = (fn: () => Promise<unknown>, msg: string) =>
  run(async () => {
    await fn();
    await load();
  }, msg);
const filled = (list: Item[]) => list.filter((i) => i.parameter.trim() || i.range_text.trim());
async function save() {
  const done = await act(() => api.post('/accreditation', { ...f, items: filled(f.items) }), 'Recorded');
  if (done !== undefined) Object.assign(f, { body: '', certificate_no: '', scope_text: '', valid_from: '', valid_until: '', statement: '', items: [blankItem()] });
}
async function addItems(scopeId: string) {
  await act(() => api.post(`/accreditation/${scopeId}/items`, { items: filled(adding[scopeId] ?? []) }), 'Scope items added');
  adding[scopeId] = [blankItem()];
}
</script>
<template>
  <div class="space-y-3">
    <div class="page-title"><p class="record-eyebrow">Quality</p><h1 class="h1">Accreditation scope</h1></div>
    <p class="rounded border border-warn/30 bg-warn-soft p-2 text-sm">
      Record only an accreditation the provider actually holds, copying each parameter and range from the accreditation body's scope schedule (for example the ANAB scope document or the FDA certificate). A document claims accreditation only for the measurements a technician put under one of these items; every other result is marked as not accredited. The system never prints an accreditation symbol.
    </p>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <div v-for="a in items" :key="a.id" class="card space-y-2 text-sm">
      <div class="flex justify-between"><strong>{{ a.body }} · {{ a.standard }} · {{ a.certificate_no }}</strong><Badge :value="a.revoked_at ? 'withdrawn' : 'active'" /></div>
      <p>{{ SERVICE_TYPE_LABEL[a.service_type as keyof typeof SERVICE_TYPE_LABEL] ?? a.service_type }} · {{ date(a.valid_from) }} to {{ date(a.valid_until) }}</p>
      <p class="whitespace-pre-line text-ink-2">{{ a.scope_text }}</p>
      <p class="italic">Statement printed: “{{ a.statement }}”</p>
      <table v-stack class="tbl">
        <thead><tr><th>Parameter</th><th>Range</th><th>CMC / uncertainty</th><th>Method</th><th aria-label="Withdraw"></th></tr></thead>
        <tbody>
          <tr v-for="it in a.items" :key="it.id" :class="it.revoked_at ? 'text-ink-3 line-through' : ''">
            <td class="col-name">{{ it.parameter }}</td><td class="col-name">{{ it.range_text }}</td><td class="col-name">{{ it.cmc_text || '—' }}</td><td class="col-text">{{ it.method_text || '—' }}</td>
            <td>
              <span v-if="it.revoked_at" class="no-underline">withdrawn: {{ it.revoked_reason }}</span>
              <span v-else-if="!a.revoked_at" class="flex gap-1">
                <input v-model="reasons[it.id]" class="input w-36" placeholder="Reason" :aria-label="`Reason to withdraw ${it.parameter}`" />
                <button class="btn btn-danger" :disabled="!reasons[it.id] || busy" @click="act(() => api.post(`/accreditation/items/${it.id}/revoke`, { reason: reasons[it.id] }), 'Item withdrawn')">Withdraw</button>
              </span>
            </td>
          </tr>
          <tr v-if="!a.items.length"><td colspan="5" class="text-warn">No parameter and range recorded yet. Until one is added, no document claims this accreditation.</td></tr>
        </tbody>
      </table>
      <template v-if="!a.revoked_at">
        <details>
          <summary class="cursor-pointer font-semibold">Add parameters and ranges</summary>
          <div v-for="(it, i) in (adding[a.id] ??= [blankItem()])" :key="i" class="mt-2 grid gap-2 md:grid-cols-4">
            <input v-model="it.parameter" class="input" placeholder="Parameter" /><input v-model="it.range_text" class="input" placeholder="Range" />
            <input v-model="it.cmc_text" class="input" placeholder="CMC / uncertainty (as stated)" /><input v-model="it.method_text" class="input" placeholder="Method (optional)" />
          </div>
          <div class="mt-2 flex gap-2"><button class="btn" @click="adding[a.id]!.push(blankItem())">Another row</button><button class="btn btn-primary" :disabled="busy || !filled(adding[a.id] ?? []).length" @click="addItems(a.id)">Add to scope</button></div>
        </details>
        <div class="flex gap-2"><input v-model="reasons[a.id]" class="input w-64" placeholder="Reason" /><button class="btn btn-danger" :disabled="!reasons[a.id] || busy" @click="act(() => api.post(`/accreditation/${a.id}/revoke`, { reason: reasons[a.id] }), 'Withdrawn')">Withdraw accreditation</button></div>
      </template>
    </div>
    <p v-if="!items.length" class="muted">No accreditation recorded. Documents say no accreditation is claimed.</p>
    <details class="card">
      <summary class="cursor-pointer font-semibold">Record accreditation held</summary>
      <div class="mt-2 grid gap-2 md:grid-cols-2">
        <input v-model="f.body" class="input" placeholder="Accreditation body (e.g. ANAB, Philippine FDA)" /><input v-model="f.standard" class="input" />
        <input v-model="f.certificate_no" class="input" placeholder="Certificate / accreditation no." /><select v-model="f.service_type" class="input"><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t] }}</option></select>
        <label class="text-xs">Valid from<input v-model="f.valid_from" type="date" class="input" /></label><label class="text-xs">Valid until<input v-model="f.valid_until" type="date" class="input" /></label>
        <textarea v-model="f.scope_text" class="input md:col-span-2" rows="2" placeholder="Scope summary exactly as on the accreditation schedule" />
        <input v-model="f.statement" class="input md:col-span-2" placeholder="Statement to print on covered documents" />
      </div>
      <h3 class="mt-3 text-sm font-semibold">Accredited parameters and ranges</h3>
      <div v-for="(it, i) in f.items" :key="i" class="mt-2 grid gap-2 md:grid-cols-4">
        <input v-model="it.parameter" class="input" placeholder="Parameter (e.g. Leakage current)" /><input v-model="it.range_text" class="input" placeholder="Range (e.g. 0 to 10 mA)" />
        <input v-model="it.cmc_text" class="input" placeholder="CMC / uncertainty (as stated)" /><input v-model="it.method_text" class="input" placeholder="Method (optional)" />
      </div>
      <div class="mt-2 flex gap-2"><button class="btn" @click="f.items.push(blankItem())">Another row</button><button class="btn btn-primary" :disabled="busy" @click="save">Save</button></div>
    </details>
  </div>
</template>
