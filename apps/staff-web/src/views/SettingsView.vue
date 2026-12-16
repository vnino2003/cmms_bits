<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Settings (docs/29 §13): the stored keys and values are unchanged; the page only groups them into
 * sections, shows on/off rules as switches and numbers with their unit, and keeps Save in reach.
 */
const settings = ref<Record<string, any> | null>(null);
const saved = ref('');
const { busy, error, ok, run } = useAction();
const loadError = ref<string | null>(null);
onMounted(async () => {
  try {
    settings.value = (await api.get('/admin/settings')).settings;
    saved.value = JSON.stringify(settings.value);
  } catch (e) {
    loadError.value = (e as Error).message;
  }
});

interface Field { label: string; help: string; unit?: string; hint?: (v: any) => string; options?: { value: string; label: string }[] }
const peso = (c: number) => `₱${(Number(c || 0) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
const FIELDS: Record<string, Field> = {
  provider_name: { label: 'Company name', help: 'Printed on every document.' },
  provider_address: { label: 'Address', help: 'Printed on every document.' },
  provider_contact: { label: 'Contact line', help: 'Phone and e-mail printed on every document.' },
  corporate_site_url: { label: 'Company website', help: 'Link to your public company website.' },
  vat_rate_bp: { label: 'VAT rate', help: 'In basis points: 1200 = 12%.', unit: 'bp', hint: (v) => `= ${(Number(v || 0) / 100).toLocaleString('en-PH')}%` },
  quotation_validity_days: { label: 'Quotation validity', help: 'Default validity of a new quotation revision.', unit: 'days' },
  quotation_internal_approval_required: { label: 'Approve every quotation', help: 'Every quotation needs a Service manager’s pricing approval before issue. Off: only exceptions do.' },
  quotation_approval_discount_pct: { label: 'Discount needing approval', help: 'A discount above this share of the subtotal needs approval. 0 = no discount check.', unit: '%' },
  quotation_approval_total_cents: { label: 'Total needing approval', help: 'A total at or above this amount needs approval. 0 = no amount check. In centavos.', unit: 'centavos', hint: (v) => `= ${peso(v)}` },
  allow_self_review_exception: { label: 'Self-review by exception', help: 'A Service manager who did the work may also review it, with a recorded reason (very small teams only). Issuing one’s own work is never allowed.' },
  report_due_hours: { label: 'Review due after', help: 'Hours after submission before a technical review is overdue.', unit: 'hours' },
  receipt_reminder_days: { label: 'Receipt reminders', help: 'Days between reminders for a pending client receipt.', unit: 'days' },
  receipt_exception_after_days: { label: 'Close receipt by exception after', help: 'Days after which a pending receipt may be closed by exception.', unit: 'days' },
  work_acknowledgment_evidence: { label: 'Client sign-off for closure', help: 'The Service Sheet signed at the visit acknowledges the work, after the Signed Service Sheet review. The earlier completion form is retired.', options: [{ value: 'service_sheet', label: 'Service Sheet signed at the visit' }] },
  service_sheet_template_approved: { label: 'Own Service Sheet template approved', help: 'On when the company has approved its own Service Sheet form.' },
  service_sheet_template_ref: { label: 'Service Sheet template reference', help: 'Printed on the sheet when your own template is approved.' },
  document_delivery_required_for_closure: { label: 'Delivery before closure', help: 'Issued documents must be sent to the client, or their receipt recorded, before a job closes.' },
  document_receipt_required_for_closure: { label: 'Client receipt before closure', help: 'The client must also acknowledge receiving the documents. Sent is never treated as received.' },
  integrated_closure_requires_signed_form: { label: 'Signed form for connected hospitals', help: 'For hospital-connection cases, normal closure also needs the client-signed form; an electronic receipt does not replace it.' },
  pickup_independent_receiving_required: { label: 'Independent receiving', help: 'The person who collected a unit may not also confirm its arrival at the workshop. Off: allowed with a recorded reason.' },
};
const SECTIONS = [
  { id: 'company', title: 'Company on documents', desc: 'How your company appears on quotations, reports and certificates.', icon: 'documents', keys: ['provider_name', 'provider_address', 'provider_contact', 'corporate_site_url'] },
  { id: 'pricing', title: 'Quotations and pricing', desc: 'Tax, validity and when a quotation needs a manager’s approval.', icon: 'quotations', keys: ['vat_rate_bp', 'quotation_validity_days', 'quotation_internal_approval_required', 'quotation_approval_discount_pct', 'quotation_approval_total_cents'] },
  { id: 'review', title: 'Review and release', desc: 'Separation of duties and review deadlines.', icon: 'review', keys: ['allow_self_review_exception', 'report_due_hours'] },
  { id: 'receipts', title: 'Receipts and equipment returns', desc: 'Client receipts and custody hand-overs.', icon: 'receipts', keys: ['receipt_reminder_days', 'receipt_exception_after_days', 'pickup_independent_receiving_required'] },
  { id: 'closure', title: 'Sign-off and closure', desc: 'What a job needs from the client before it can close.', icon: 'checklists', keys: ['work_acknowledgment_evidence', 'service_sheet_template_approved', 'service_sheet_template_ref', 'document_delivery_required_for_closure', 'document_receipt_required_for_closure', 'integrated_closure_requires_signed_form'] },
];
/** Readable label for a key with no entry above (the key itself is unchanged). */
const title = (k: string) => {
  const t = k.replace(/_bp$/, ' (basis points)').replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const sections = computed(() => {
  if (!settings.value) return [];
  const known = new Set(SECTIONS.flatMap((x) => x.keys));
  const out = SECTIONS.map((x) => ({ ...x, keys: x.keys.filter((k) => k in settings.value!) })).filter((x) => x.keys.length);
  const other = Object.keys(settings.value).filter((k) => !known.has(k));
  if (other.length) out.push({ id: 'other', title: 'Other', desc: 'Further workflow settings.', icon: 'settings', keys: other });
  return out;
});
const field = (k: string): Field => FIELDS[k] ?? { label: title(k), help: '' };
const dirty = computed(() => !!settings.value && JSON.stringify(settings.value) !== saved.value);
const save = () =>
  run(async () => {
    settings.value = (await api.put('/admin/settings', settings.value)).settings;
    saved.value = JSON.stringify(settings.value);
  }, 'Settings saved');
function discard() {
  settings.value = JSON.parse(saved.value);
  ok.value = null;
}
</script>

<template>
  <div class="mx-auto max-w-5xl">
    <PageHeader title="Settings" description="Company details printed on documents, and the rules the workflow enforces." />
    <p v-if="loadError" class="callout callout-warn max-w-3xl" role="alert">{{ loadError }}</p>
    <div v-else-if="settings" class="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <nav class="st-index" aria-label="Settings sections">
        <a v-for="x in sections" :key="x.id" :href="`#st-${x.id}`" class="st-index-link"><NavIcon :name="x.icon" :size="16" />{{ x.title }}</a>
        <RouterLink to="/settings/email" class="st-index-link"><NavIcon name="mail" :size="16" />Company e-mail<NavIcon name="arrow" :size="13" class="ml-auto opacity-60" /></RouterLink>
        <RouterLink to="/settings/documents" class="st-index-link" data-settings-documents><NavIcon name="documents" :size="16" />Document templates<NavIcon name="arrow" :size="13" class="ml-auto opacity-60" /></RouterLink>
      </nav>

      <form class="min-w-0 space-y-5 pb-4" @submit.prevent="save">
        <section v-for="x in sections" :id="`st-${x.id}`" :key="x.id" class="st-card" :aria-labelledby="`st-h-${x.id}`">
          <header class="st-head">
            <span class="st-head-icon"><NavIcon :name="x.icon" :size="17" /></span>
            <div>
              <h2 :id="`st-h-${x.id}`" class="text-[15px] font-semibold text-ink">{{ x.title }}</h2>
              <p class="text-[13px] text-ink-3">{{ x.desc }}</p>
            </div>
          </header>
          <div v-for="k in x.keys" :key="k" class="st-row">
            <div class="min-w-0">
              <label :for="`set-${k}`" class="block text-[13.5px] font-medium text-ink">{{ field(k).label }}</label>
              <p v-if="field(k).help" class="mt-0.5 text-[12.5px] leading-snug text-ink-3">{{ field(k).help }}</p>
            </div>
            <div class="st-control">
              <label v-if="typeof settings[k] === 'boolean'" class="st-switch">
                <input :id="`set-${k}`" v-model="settings[k]" type="checkbox" role="switch" class="peer sr-only" />
                <span class="st-switch-track" aria-hidden="true"><span class="st-switch-thumb" /></span>
                <span class="text-[13px] text-ink-2">{{ settings[k] ? 'On' : 'Off' }}</span>
              </label>
              <template v-else-if="typeof settings[k] === 'number'">
                <div class="st-num">
                  <input :id="`set-${k}`" v-model.number="settings[k]" type="number" class="input" />
                  <span v-if="field(k).unit" class="st-unit">{{ field(k).unit }}</span>
                </div>
                <p v-if="field(k).hint" class="mt-1 text-right text-[12px] text-ink-3 tnum">{{ field(k).hint!(settings[k]) }}</p>
              </template>
              <select v-else-if="field(k).options" :id="`set-${k}`" v-model="settings[k]" class="input">
                <option v-for="o in field(k).options" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
              <input v-else :id="`set-${k}`" v-model="settings[k]" class="input" />
            </div>
          </div>
        </section>

        <ErrorBox :error="error" />
        <div class="st-savebar" :data-dirty="dirty || undefined">
          <p class="text-[13px]" :class="dirty ? 'font-medium text-ink' : ok ? 'text-ok' : 'text-ink-3'" role="status">
            {{ dirty ? 'You have unsaved changes' : ok ?? 'All changes saved' }}
          </p>
          <div class="flex gap-2">
            <button v-if="dirty" type="button" class="btn" @click="discard">Discard</button>
            <button type="submit" class="btn btn-primary" :disabled="busy || !dirty">Save settings</button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.st-index { display: none; }
@media (min-width: 1024px) {
  .st-index { position: sticky; top: 5rem; display: flex; flex-direction: column; gap: 2px; align-self: start; }
}
.st-index-link { display: flex; align-items: center; gap: 0.625rem; border-radius: 0.5rem; padding: 0.4rem 0.625rem; font-size: 13.5px; color: var(--color-ink-2); }
.st-index-link:hover { background: var(--color-surface); color: var(--color-ink); }
.st-index-link :deep(svg) { color: var(--color-ink-3); flex-shrink: 0; }
.st-card { scroll-margin-top: 5rem; overflow: hidden; border-radius: 0.75rem; border: 1px solid var(--color-line); background: var(--color-surface); box-shadow: var(--shadow-card); }
.st-head { display: flex; align-items: flex-start; gap: 0.875rem; border-bottom: 1px solid var(--color-line); padding: 1rem 1.25rem; }
.st-head-icon { display: grid; place-items: center; flex-shrink: 0; width: 2.25rem; height: 2.25rem; border-radius: 0.625rem; background: var(--color-accent-soft); color: var(--color-accent-ink); }
.st-row { display: grid; gap: 0.625rem; padding: 1rem 1.25rem; }
.st-row + .st-row { border-top: 1px solid var(--color-line); }
@media (min-width: 768px) {
  .st-row { grid-template-columns: minmax(0, 1fr) 17rem; align-items: center; gap: 2rem; }
}
.st-control { min-width: 0; }
.st-num { position: relative; }
.st-num .input { padding-right: 4.75rem; font-variant-numeric: tabular-nums; }
.st-unit { position: absolute; top: 50%; right: 0.75rem; transform: translateY(-50%); font-size: 12.5px; color: var(--color-ink-3); pointer-events: none; }
.st-switch { display: inline-flex; cursor: pointer; align-items: center; gap: 0.625rem; }
.st-switch-track { position: relative; width: 2.25rem; height: 1.25rem; flex-shrink: 0; border-radius: 9999px; background: var(--color-line-strong); transition: background-color 150ms; }
.st-switch-thumb { position: absolute; top: 2px; left: 2px; width: 1rem; height: 1rem; border-radius: 9999px; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 0.2); transition: transform 150ms; }
.peer:checked + .st-switch-track { background: var(--color-accent); }
.peer:checked + .st-switch-track .st-switch-thumb { transform: translateX(1rem); }
.peer:focus-visible + .st-switch-track { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.st-savebar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-radius: 0.75rem;
  border: 1px solid var(--color-line);
  background: color-mix(in srgb, var(--color-surface) 92%, transparent);
  padding: 0.75rem 1rem;
  box-shadow: var(--shadow-card);
  backdrop-filter: blur(8px);
}
.st-savebar[data-dirty] { position: sticky; bottom: 1rem; z-index: 10; }
.st-savebar[data-dirty] { border-color: color-mix(in srgb, var(--color-accent) 40%, transparent); box-shadow: var(--shadow-pop); }
</style>
