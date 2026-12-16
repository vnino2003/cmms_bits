<script setup lang="ts">
import RecordHistory from '../components/record/RecordHistory.vue';
import { computeQuoteTotals, DECISION_CHANNELS, parsePesoToCents } from '@bsp/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, apiUrl, fileUrl } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import CorrespondencePanel from '../components/CorrespondencePanel.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import Uploader from '../components/Uploader.vue';
import FactList from '../components/record/FactList.vue';
import NextStep from '../components/record/NextStep.vue';
import RecordHeader from '../components/record/RecordHeader.vue';
import RecordSection from '../components/record/RecordSection.vue';
import { quotationNext } from '../lib/nextStep';
import { canOpen } from '../nav';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, label, peso, today } from '@bsp/ui/format';
import { useSession } from '../stores/session';

const s = useSession();
const route = useRoute();
const id = route.params.id as string;
const d = ref<any>(null);
const approvers = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
interface EditLine {
  request_line_id: string | null;
  description: string;
  qty: number;
  price: string;
}
const edit = reactive({ valid_until: '', terms: '', scope_notes: '', exclusions: '', turnaround: '', internal_notes: '', discount: '0', lines: [] as EditLine[] });
/* Client decision recorded ON BEHALF OF the client (docs/09 §3). Sending is never acceptance. */
const rec = reactive({ decision: 'accept', method: 'purchase_order', authority_id: '', contact_name: '', channel: 'email', decision_date: today(), po_number: '', evidence_file_id: '', note: '' });
const confirmRec = ref(false);
const contactEmail = ref('');
const internalNote = ref('');
const issuedDocs = computed(() => revs.value.map((r: any) => r.document).filter((x: any) => x && x.status === 'issued'));
const recordDecision = (r: any) =>
  run(async () => {
    const accept = rec.decision === 'accept';
    await api.post(`/quotations/revisions/${r.id}/record-client-authorization`, {
      decision: rec.decision,
      method: accept ? rec.method : undefined,
      authority_id: rec.authority_id || null,
      contact_name: rec.contact_name,
      channel: rec.channel,
      decision_date: rec.decision_date,
      po_number: rec.po_number,
      evidence_file_id: rec.evidence_file_id || null,
      note: rec.note,
      confirm_total_cents: Number(r.total_cents),
    });
    confirmRec.value = false;
    await load();
  }, rec.decision === 'accept' ? 'Client acceptance recorded; the work is authorized' : 'Client decision recorded');

const revs = computed(() => d.value?.revisions ?? []);
const latest = computed(() => revs.value[revs.value.length - 1]);
const step = computed(() => (latest.value ? quotationNext(latest.value) : null));
const draft = computed(() => (s.can('quotations.manage') && latest.value && latest.value.status === 'draft' ? latest.value : null));

async function load() {
  d.value = await api.get(`/quotations/${id}`);
  const r = draft.value;
  if (r)
    Object.assign(edit, {
      valid_until: r.valid_until,
      terms: r.terms,
      scope_notes: r.scope_notes,
      exclusions: r.exclusions,
      turnaround: r.turnaround,
      internal_notes: r.internal_notes ?? '',
      discount: (Number(r.discount_cents) / 100).toFixed(2),
      lines: r.lines.map((l: any) => ({ request_line_id: l.request_line_id, description: l.description, qty: Number(l.qty), price: (Number(l.unit_price_cents) / 100).toFixed(2) })),
    });
  if (s.can('quotations.manage') && !approvers.value.length) {
    const c = await api.get(`/clients/${d.value.quotation.client_org_id}`);
    approvers.value = c.contacts.flatMap((u: any) => u.authorities.filter((a: any) => a.kind === 'approver' && !a.revoked_at && (!a.site_id || a.site_id === d.value.quotation.site_id)).map((a: any) => ({ id: a.id, name: `${u.full_name} (${a.basis})`, email: u.email })));
    contactEmail.value = approvers.value.find((a) => a.email)?.email ?? '';
  }
}
onMounted(load);

const preview = computed(() => {
  try {
    const lines = edit.lines.map((l) => ({ qty: Number(l.qty), unit_price_cents: parsePesoToCents(l.price || '0') }));
    return computeQuoteTotals(lines, parsePesoToCents(edit.discount || '0'), draft.value?.vat_rate_bp ?? 1200);
  } catch (e) {
    return { error: (e as Error).message } as const;
  }
});

const saveDraft = () =>
  run(async () => {
    await api.put(`/quotations/revisions/${draft.value.id}`, {
      valid_until: edit.valid_until,
      terms: edit.terms,
      scope_notes: edit.scope_notes,
      exclusions: edit.exclusions,
      turnaround: edit.turnaround,
      internal_notes: edit.internal_notes,
      discount_cents: parsePesoToCents(edit.discount || '0'),
      lines: edit.lines.map((l) => ({ request_line_id: l.request_line_id, description: l.description, qty: Number(l.qty), unit_price_cents: parsePesoToCents(l.price || '0') })),
    });
    await load();
  }, 'Draft saved');
const post = (path: string, data: unknown, msg: string) =>
  run(async () => {
    await api.post(path, data);
    await load();
  }, msg);
</script>
<template>
  <div v-if="d">
    <RecordHeader :type="d.quotation.is_variation ? 'Variation quotation' : 'Quotation'" :title="d.quotation.number">
      <template #badges><Badge v-if="latest" :value="latest.status" /></template>
      <template #subtitle>
        <span class="block text-[15px] font-medium text-ink">{{ d.quotation.client_name }}</span>
        <dl class="hfacts">
          <div><dt>Request</dt><dd><RouterLink v-if="canOpen(s, '/requests')" class="link" :to="`/requests/${d.quotation.request_id}`">{{ d.quotation.request_number }}</RouterLink><span v-else>{{ d.quotation.request_number }}</span></dd></div>
          <div v-if="d.quotation.is_variation"><dt>Variation for</dt><dd class="font-mono">{{ d.quotation.variation_job_number }}</dd></div>
          <template v-if="latest">
            <div><dt>Revision</dt><dd>Rev {{ latest.rev_no }}</dd></div>
            <div><dt>Total (VAT incl.)</dt><dd class="tnum">{{ peso(latest.total_cents) }}</dd></div>
            <div><dt>Valid until</dt><dd>{{ date(latest.valid_until) }}</dd></div>
          </template>
        </dl>
      </template>
      <template #actions>
        <a v-if="latest?.document_file_id" class="btn" :href="fileUrl(latest.document_file_id)" target="_blank" rel="noopener">Issued PDF (Rev {{ latest.rev_no }})</a>
        <a v-else-if="latest && s.can('quotations.manage', 'quotations.approve_internal')" class="btn" :href="apiUrl(`/quotation-revisions/${latest.id}/draft.pdf`)" target="_blank" rel="noopener">Preview PDF (draft)</a>
      </template>
      <template #next>
        <NextStep :step="step">
          <template v-if="s.can('quotations.manage') && latest && ['issued', 'revision_requested', 'declined', 'expired'].includes(latest.status)" #actions>
            <button class="btn" :disabled="busy" @click="post(`/quotations/${id}/revise`, {}, 'New draft revision started')">Start new revision</button>
          </template>
        </NextStep>
      </template>
    </RecordHeader>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div class="record-grid">
      <aside class="record-aside">
        <RecordSection title="Summary">
          <FactList
            v-if="latest"
            :facts="[
              { label: 'Client', value: d.quotation.client_name, to: canOpen(s, '/clients') ? `/clients/${d.quotation.client_org_id}` : null },
              { label: 'Request', value: d.quotation.request_number, to: canOpen(s, '/requests') ? `/requests/${d.quotation.request_id}` : null },
              { label: 'Current revision', value: `Rev ${latest.rev_no}`, sub: label(latest.status) },
              { label: 'Total (VAT incl.)', value: peso(latest.total_cents) },
              { label: 'Valid until', value: date(latest.valid_until) },
              { label: 'Prepared by', value: latest.prepared_by_name },
              { label: 'Pricing approved by', value: latest.internal_approved_by_name, hidden: !latest.internal_approved_by_name },
              { label: 'Issued', value: latest.issued_at ? `${dateTime(latest.issued_at)}` : 'Not issued', sub: latest.issued_by_name },
              { label: 'Client decision', value: latest.decided_at ? label(latest.status) : 'None recorded', sub: latest.po_number ? `PO ${latest.po_number}` : null },
            ]"
          />
        </RecordSection>
      </aside>

      <div class="record-main">
        <!-- Draft editor (service coordinator) -->
        <RecordSection v-if="draft" id="draft" :title="`Draft Rev ${draft.rev_no}`" action description="Not visible to the client until issued. Save before issuing; issuing creates a controlled PDF and lines cannot change afterwards (a change needs a new revision).">
          <div class="table-region rounded-lg border border-line">
            <table class="tbl tbl-fit">
              <thead><tr><th>Description</th><th class="w-24">Qty</th><th class="w-40">Unit price (₱, VAT excl.)</th><th class="w-32 text-right">Line total</th><th aria-label="Remove"></th></tr></thead>
              <tbody>
                <tr v-for="(l, i) in edit.lines" :key="i">
                  <td><textarea v-model="l.description" class="input" rows="1" :aria-label="`Line ${i + 1} description`" /></td>
                  <td><input v-model.number="l.qty" type="number" min="1" class="input" :aria-label="`Line ${i + 1} quantity`" /></td>
                  <td><input v-model="l.price" class="input" inputmode="decimal" :aria-label="`Line ${i + 1} unit price`" /></td>
                  <td class="col-num">{{ (() => { try { return peso(Number(l.qty) * parsePesoToCents(l.price || '0')); } catch { return '—'; } })() }}</td>
                  <td class="col-actions"><button class="btn btn-ghost text-bad" :disabled="edit.lines.length === 1" :aria-label="`Remove line ${i + 1}`" @click="edit.lines.splice(i, 1)">Remove</button></td>
                </tr>
              </tbody>
            </table>
          </div>
          <button class="btn" @click="edit.lines.push({ request_line_id: null, description: '', qty: 1, price: '0.00' })">Add line (parts, travel…)</button>
          <div class="rounded-md bg-canvas px-3 py-2 text-[13.5px] tnum">
            <template v-if="'error' in preview"><span class="text-bad">{{ preview.error }}</span></template>
            <template v-else>Subtotal {{ peso(preview.subtotal_cents) }} · less discount {{ peso(preview.discount_cents) }} · VAT {{ peso(preview.vat_cents) }} · <strong>Total {{ peso(preview.total_cents) }}</strong></template>
          </div>
          <fieldset class="form-group">
            <legend>Commercial terms (printed on the quotation)</legend>
            <div class="grid gap-3 md:grid-cols-3">
              <div><label class="label" for="q-disc">Discount (₱)</label><input id="q-disc" v-model="edit.discount" class="input" /></div>
              <div><label class="label" for="q-valid">Valid until</label><input id="q-valid" v-model="edit.valid_until" type="date" class="input" /></div>
              <div><label class="label" for="q-tat">Turnaround</label><input id="q-tat" v-model="edit.turnaround" class="input" /></div>
              <div class="md:col-span-3"><label class="label" for="q-scope">Scope notes</label><textarea id="q-scope" v-model="edit.scope_notes" class="input" rows="2" /></div>
              <div class="md:col-span-3"><label class="label" for="q-excl">Exclusions</label><textarea id="q-excl" v-model="edit.exclusions" class="input" rows="2" /></div>
              <div class="md:col-span-3"><label class="label" for="q-terms">Terms (payment, warranty)</label><textarea id="q-terms" v-model="edit.terms" class="input" rows="3" /></div>
            </div>
          </fieldset>
          <div><label class="label" for="q-internal">Internal notes (never shown to the client)</label><textarea id="q-internal" v-model="edit.internal_notes" class="input" rows="2" /></div>
          <div class="form-actions">
            <button class="btn" :disabled="busy" @click="saveDraft">Save draft</button>
            <a class="btn" :href="apiUrl(`/quotation-revisions/${draft.id}/draft.pdf`)" target="_blank" rel="noopener">Preview PDF (DRAFT)</a>
            <template v-if="draft.approval_reason">
              <button class="btn btn-primary" :disabled="busy" @click="post(`/quotations/revisions/${draft.id}/submit-internal`, {}, 'Sent to the Service manager for pricing approval')">Ask for pricing approval</button>
            </template>
            <template v-else>
              <button class="btn" :disabled="busy" @click="post(`/quotations/revisions/${draft.id}/submit-internal`, {}, 'Sent to the Service manager for pricing approval')">Ask for approval anyway</button>
              <button class="btn btn-primary" :disabled="busy" @click="post(`/quotations/revisions/${draft.id}/issue`, {}, 'Issued. Send it to the client from the conversation below.')">Issue</button>
            </template>
          </div>
          <p v-if="draft.approval_reason" class="callout callout-warn mt-2 text-[13px]">Needs the Service manager’s pricing approval before issue: {{ draft.approval_reason }}</p>
          <p v-else class="hint mt-2">Within the pricing policy: you can issue it directly. Issuing is not the client’s acceptance; record their decision when it arrives.</p>
        </RecordSection>

        <!-- Revisions, newest first (history is kept) -->
        <RecordSection v-for="r in [...revs].reverse().filter((x: any) => x !== draft)" :key="r.id" :title="`Revision ${r.rev_no}`" :action="['pending_internal_approval', 'issued'].includes(r.status) && r === latest">
          <template #badges><Badge :value="r.status" /></template>
          <template #actions>
            <a v-if="r.document_file_id" class="btn" :href="fileUrl(r.document_file_id)" target="_blank" rel="noopener">Issued PDF</a>
            <a v-if="r.evidence_file_id && s.isProvider" class="btn" :href="fileUrl(r.evidence_file_id)" target="_blank" rel="noopener">Authorization evidence</a>
          </template>
          <p class="hint">
            Prepared by {{ r.prepared_by_name ?? '—' }}<span v-if="r.internal_approved_by_name"> · pricing approved by {{ r.internal_approved_by_name }}</span><span v-if="r.issued_at"> · issued {{ dateTime(r.issued_at) }} by {{ r.issued_by_name }}</span> · valid until {{ date(r.valid_until) }}
          </p>
          <div class="table-region rounded-lg border border-line">
            <table class="tbl tbl-fit">
              <thead><tr><th class="w-8">#</th><th>Description</th><th class="text-right">Qty</th><th class="text-right">Unit price</th><th class="text-right">Amount</th></tr></thead>
              <tbody>
                <tr v-for="(l, i) in r.lines" :key="l.id"><td class="col-num">{{ Number(i) + 1 }}</td><td class="col-text">{{ l.description }}</td><td class="col-num">{{ l.qty }}</td><td class="col-num">{{ peso(l.unit_price_cents) }}</td><td class="col-num">{{ peso(l.line_total_cents) }}</td></tr>
                <tr><td colspan="4" class="text-right text-ink-2">Subtotal</td><td class="col-num">{{ peso(r.subtotal_cents) }}</td></tr>
                <tr v-if="Number(r.discount_cents)"><td colspan="4" class="text-right text-ink-2">Discount</td><td class="col-num">-{{ peso(r.discount_cents) }}</td></tr>
                <tr><td colspan="4" class="text-right text-ink-2">VAT ({{ r.vat_rate_bp / 100 }}%)</td><td class="col-num">{{ peso(r.vat_cents) }}</td></tr>
                <tr><td colspan="4" class="text-right font-semibold">Total</td><td class="col-num font-semibold">{{ peso(r.total_cents) }}</td></tr>
              </tbody>
            </table>
          </div>
          <dl v-if="r.scope_notes || r.exclusions || r.terms || r.turnaround" class="factlist">
            <div v-if="r.scope_notes"><dt>Scope</dt><dd class="whitespace-pre-line">{{ r.scope_notes }}</dd></div>
            <div v-if="r.exclusions"><dt>Exclusions</dt><dd class="whitespace-pre-line">{{ r.exclusions }}</dd></div>
            <div v-if="r.turnaround"><dt>Turnaround</dt><dd>{{ r.turnaround }}</dd></div>
            <div v-if="r.terms"><dt>Terms</dt><dd class="whitespace-pre-line">{{ r.terms }}</dd></div>
          </dl>
          <p v-if="r.decided_at" class="rounded-md bg-canvas px-3 py-2 text-[13.5px]">
            Client decision: <Badge :value="r.status" /> {{ label(r.decision_method) }} by {{ r.decided_contact_name ?? r.decided_by_name }}<span v-if="r.decision_channel"> ({{ label(r.decision_channel) }}, {{ date(r.decision_date) }})</span><span v-else> on {{ dateTime(r.decided_at) }}</span><span v-if="r.po_number"> · PO {{ r.po_number }}</span><span v-if="r.recorded_by_name"> · recorded by {{ r.recorded_by_name }}</span><span v-if="r.decision_note"> — {{ r.decision_note }}</span>
          </p>

          <!-- Pricing approval (Service manager; never the preparer) -->
          <div v-if="r.status === 'pending_internal_approval' && s.can('quotations.approve_internal')" class="form-group">
            <label class="label" for="internal-note">Pricing decision note (required to return)</label>
            <input id="internal-note" v-model="internalNote" class="input" />
            <p v-if="r.approval_reason" class="hint">Why it needs approval: {{ r.approval_reason }}</p>
            <div class="form-actions">
              <button class="btn btn-primary" :disabled="busy" @click="post(`/quotations/revisions/${r.id}/internal-decision`, { decision: 'approve', note: internalNote }, 'Pricing approved')">Approve pricing</button>
              <button class="btn" :disabled="busy" @click="post(`/quotations/revisions/${r.id}/internal-decision`, { decision: 'return', note: internalNote }, 'Returned to preparer')">Return</button>
            </div>
          </div>
          <div v-if="r.status === 'pending_internal_approval' && r.internal_approved_by_name && s.can('quotations.manage')">
            <button class="btn btn-primary" :disabled="busy" @click="post(`/quotations/revisions/${r.id}/issue`, {}, 'Issued. Send it to the client from the conversation below.')">Issue</button>
          </div>

          <p v-if="r.status === 'issued' && d.connected_case" class="rounded-md border border-info/25 bg-info-soft px-3 py-2 text-[13px] text-info">This case came from the hospital's connected CMMS. The quotation decision is made there; it is shown here read-only so the two systems never record conflicting decisions.</p>
          <!-- Client decision, recorded by staff on the client's behalf (no client accounts) -->
          <form v-if="r.status === 'issued' && !d.connected_case && s.can('quotations.manage')" class="form-group" @submit.prevent="confirmRec = true">
            <h3 class="text-[14px] font-semibold">Record the client's decision</h3>
            <p class="hint">Record what the client actually decided, with evidence. Sending or opening the quotation is not acceptance. Acceptance needs the designated approver, the date, the channel and the PO, signed quotation or written approval.</p>
            <div class="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Decision">
              <label v-for="(l, k) in { accept: 'Accepted', request_revision: 'Asked for a revision', decline: 'Declined' }" :key="k" class="inline-flex items-center gap-1.5"><input v-model="rec.decision" type="radio" :value="k" /> {{ l }}</label>
            </div>
            <Uploader v-if="rec.decision === 'accept'" owner-kind="quotation_revision" :owner-id="r.id" kind="client_authorization" label="Upload the PO, signed quotation or written approval" @uploaded="(f) => (rec.evidence_file_id = f.id)" />
            <p v-if="rec.evidence_file_id" class="text-xs text-ok">Evidence uploaded to this revision.</p>
            <div class="grid gap-3 md:grid-cols-3">
              <label class="text-sm">Client contact
                <select v-if="rec.decision === 'accept'" v-model="rec.authority_id" class="input" required><option value="">Designated approver…</option><option v-for="a in approvers" :key="a.id" :value="a.id">{{ a.name }}</option></select>
                <input v-else v-model="rec.contact_name" class="input" required maxlength="200" placeholder="Who gave this decision" />
              </label>
              <label class="text-sm">Received by <select v-model="rec.channel" class="input"><option v-for="c in DECISION_CHANNELS" :key="c" :value="c">{{ label(c) }}</option></select></label>
              <label class="text-sm">Decision date <input v-model="rec.decision_date" class="input" type="date" :max="d.today" required /></label>
              <template v-if="rec.decision === 'accept'">
                <label class="text-sm">Evidence <select v-model="rec.method" class="input"><option value="purchase_order">Purchase order</option><option value="signed_quotation">Signed quotation</option><option value="written_approval">Written approval</option></select></label>
                <label class="text-sm">PO number <input v-model="rec.po_number" class="input" maxlength="100" :required="rec.method === 'purchase_order'" /></label>
              </template>
              <label class="text-sm" :class="rec.decision === 'accept' ? '' : 'md:col-span-3'">{{ rec.decision === 'accept' ? 'Note' : 'Reason the client gave *' }} <input v-model="rec.note" class="input" maxlength="2000" :required="rec.decision !== 'accept'" /></label>
            </div>
            <p v-if="rec.decision === 'accept' && !approvers.length" class="text-[12.5px] text-warn">No contact holds an approver designation for this site. Add one under Clients &amp; contacts first.</p>
            <div v-if="!confirmRec"><button class="btn btn-primary" :disabled="busy || (rec.decision === 'accept' && (!rec.evidence_file_id || !rec.authority_id))">Record decision…</button></div>
            <div v-else class="rounded-lg border border-warn/30 bg-warn-soft p-3 text-sm" role="alertdialog" aria-label="Confirm decision">
              <p v-if="rec.decision === 'accept'">Record that the client <strong>accepted Rev {{ r.rev_no }} for {{ peso(r.total_cents) }}</strong>? This authorizes the work and creates the jobs.</p>
              <p v-else>Record that the client {{ rec.decision === 'decline' ? 'declined' : 'asked for a revision of' }} Rev {{ r.rev_no }}?</p>
              <div class="mt-2 flex gap-2"><button class="btn btn-primary" type="button" :disabled="busy" @click="recordDecision(r)">Yes, record it</button><button class="btn" type="button" @click="confirmRec = false">Not yet</button></div>
            </div>
          </form>
        </RecordSection>

        <CorrespondencePanel v-if="s.can('quotations.manage', 'requests.manage') && !d.connected_case" :parent="{ request_id: d.quotation.request_id }" :default-to="contactEmail" :default-subject="`Quotation ${d.quotation.number}${latest ? ' Rev ' + latest.rev_no : ''}`" :documents="issuedDocs" />

        <RecordSection id="history" title="History" description="All revisions, approvals, issue and client decisions.">
          <RecordHistory kind="quotation" :id="id" :refresh-key="d" />
        </RecordSection>
      </div>
    </div>
  </div>
</template>
