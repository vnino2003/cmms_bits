<script setup lang="ts">
/*
 * One hospital connection: identity and authorization, compatibility check, status, credential
 * (hint and rotation dates only), verified unit mapping, delivery/activity and failed items.
 * Same operations as /api/v1/integrations; nothing here is simulated.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiButton from '@bsp/ui/components/ui/UiButton.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import UiField from '@bsp/ui/components/ui/UiField.vue';
import RecordHistory from '../components/record/RecordHistory.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime, label } from '@bsp/ui/format';
import { useToast } from '@bsp/ui/stores/toast';

const route = useRoute();
const toast = useToast();
const id = computed(() => String(route.params.id));
const d = ref<any>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const section = ref<'activity' | 'failures' | 'units' | 'history'>('activity');

async function load() {
  loadError.value = null;
  try {
    d.value = await api.get(`/integrations/connections/${id.value}`);
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const k = computed(() => d.value?.connection);
const openFailures = computed(() => (d.value?.failures ?? []).filter((f: any) => !f.reviewed_at));
const waitingEvents = computed(() => (d.value?.events ?? []).filter((e: any) => !e.acknowledged).length);
const overlap = computed(() => k.value?.previous_valid_until && new Date(k.value.previous_valid_until) > new Date());
const contactOf = (c: any) => [c?.name, c?.designation, c?.email, c?.phone].filter(Boolean).join(' · ');
function ago(v: string | null | undefined) {
  if (!v) return 'never';
  const m = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

// ---- compatibility ------------------------------------------------------------------------------
const checkResult = ref<any>(null);
const checkAction = useAction();
const levelTone: Record<string, Tone> = { pass: 'ok', warn: 'warn', fail: 'bad' };
async function runCheck() {
  await checkAction.run(async () => {
    checkResult.value = await api.post(`/integrations/connections/${id.value}/check`, {});
  });
}

// ---- dialogs --------------------------------------------------------------------------------------
type Kind = '' | 'suspended' | 'active' | 'revoked' | 'retire' | 'review' | 'map' | 'unmap';
const dlg = reactive({ kind: '' as Kind, target: null as any, text: '', equipment_id: '', unit_ref: '', filter: '', confirmed: false });
const dlgAction = useAction();
function open(kind: Kind, target: any = null) {
  dlgAction.error.value = null;
  Object.assign(dlg, { kind, target, text: '', equipment_id: '', unit_ref: target?.unit_ref ?? '', filter: '', confirmed: false });
}
const titles: Record<Kind, string> = {
  '': '',
  suspended: 'Suspend connection',
  active: 'Resume connection',
  revoked: 'Revoke connection',
  retire: 'Retire the previous credential now',
  review: 'Mark failed item reviewed',
  map: 'Map hospital unit to registered equipment',
  unmap: 'Remove unit mapping',
};
const descriptions = computed<Record<Kind, string | undefined>>(() => ({
  '': undefined,
  suspended: 'Commands, events and pickups stop with 403 forbidden_scope until you resume. History stays.',
  active: 'The hospital can send requests and poll events again.',
  revoked: 'Final. The credential stops working immediately (401). History stays; to connect again the hospital must pair again with a new invitation.',
  retire: `Ends the 24-hour overlap early. Calls with the previous credential get 401 from now on${k.value?.previous_valid_until ? ` (it would otherwise work until ${dateTime(k.value.previous_valid_until)})` : ''}.`,
  review: 'Rejected calls changed nothing here. The hospital keeps the message and must correct or resend it; record what you did about it.',
  map: 'Only for a unit you verified (asset tag on site, an asset list reconciled with the hospital…). Serial or model matches are suggestions, never proof. Future requests for this unit link to the equipment automatically.',
  unmap: 'Future requests for this hospital unit arrive as unlinked snapshots again. Lines already received keep their equipment.',
}));
const statusChange = (kind: Kind) => ['suspended', 'active', 'revoked'].includes(kind);
const candidates = computed(() => {
  const unit = dlg.target?.unit ?? {};
  const f = dlg.filter.trim().toLowerCase();
  return (d.value?.equipment ?? [])
    .map((e: any) => ({ ...e, suggested: !!unit.serial && e.serial_no?.toLowerCase() === String(unit.serial).toLowerCase() }))
    .filter((e: any) => !f || [e.serial_no, e.asset_tag, e.model, e.manufacturer, e.site_name, e.description].join(' ').toLowerCase().includes(f))
    .sort((a: any, b: any) => Number(b.suggested) - Number(a.suggested))
    .slice(0, 200);
});
async function submit() {
  const t = dlg.target;
  const base = `/integrations/connections/${id.value}`;
  const ok = await dlgAction.run(async () => {
    if (statusChange(dlg.kind)) {
      await api.post(`${base}/status`, { status: dlg.kind, reason: dlg.text });
      toast.ok({ suspended: 'Connection suspended.', active: 'Connection resumed.', revoked: 'Connection revoked. Its credential no longer works.' }[dlg.kind as 'active']);
      checkResult.value = null;
    } else if (dlg.kind === 'retire') {
      await api.post(`${base}/retire-previous-credential`, { reason: dlg.text });
      toast.ok('Previous credential retired.');
    } else if (dlg.kind === 'review') {
      await api.post(`${base}/failures/${t.id}/review`, { note: dlg.text });
      toast.ok('Failed item marked reviewed.');
    } else if (dlg.kind === 'map') {
      await api.post(`${base}/unit-links`, { unit_ref: dlg.unit_ref, equipment_id: dlg.equipment_id, basis: dlg.text });
      toast.ok(`Hospital unit ${dlg.unit_ref} mapped.`);
    } else if (dlg.kind === 'unmap') {
      await api.post(`${base}/unit-links/remove`, { unit_ref: t.unit_ref, reason: dlg.text });
      toast.ok('Mapping removed.');
    }
  });
  if (ok) {
    dlg.kind = '';
    await load();
  }
}
const canSubmit = computed(() => {
  if (!dlg.text.trim()) return false;
  if (dlg.kind === 'map') return !!dlg.equipment_id && /^[A-Za-z0-9._:-]{1,64}$/.test(dlg.unit_ref) && dlg.confirmed;
  if (dlg.kind === 'revoked') return dlg.confirmed;
  return true;
});
const unitName = (u: any) => [u?.name, u?.manufacturer, u?.model].filter(Boolean).join(' · ') || '—';
</script>

<template>
  <div>
    <RouterLink to="/admin/integrations" class="link mb-3 inline-flex items-center gap-1 text-[14px]">← Hospital Connections</RouterLink>
    <StateBlock :loading="loading" :error="loadError" :lines="6" @retry="load">
      <div v-if="d && k">
        <PageHeader eyebrow="Administration · Integrations · Hospital connection" :title="k.client_name" :description="`${k.organization_name ?? 'Hospital CMMS'} — ${k.installation_label ?? ''}`">
          <UiButton :loading="checkAction.busy.value" :disabled="k.status === 'revoked'" @click="runCheck">Test compatibility</UiButton>
          <UiButton v-if="k.status === 'active'" @click="open('suspended')">Suspend</UiButton>
          <UiButton v-if="k.status === 'suspended'" variant="primary" @click="open('active')">Resume</UiButton>
          <UiButton v-if="k.status !== 'revoked'" variant="danger" @click="open('revoked')">Revoke</UiButton>
          <template #meta>
            <div class="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
              <Badge :value="k.status" />
              <span class="font-mono text-[12px]">{{ k.connection_ref }}</span>
              <span>· release <code class="font-mono text-[12px]">{{ k.contract_release }}</code></span>
              <span>· last communication {{ ago(k.last_seen_at) }}</span>
            </div>
          </template>
        </PageHeader>

        <div class="space-y-5">
          <ErrorBox :error="checkAction.error.value" />
          <p v-if="k.status !== 'active' && k.status_reason" class="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn">{{ label(k.status) }}: {{ k.status_reason }}</p>

          <section v-if="checkResult" class="card enter-fade" aria-label="Compatibility check">
            <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 class="h2 mb-0">Compatibility check</h2>
              <span class="text-xs text-ink-3">Server-side, {{ dateTime(checkResult.checked_at) }} · no message sent to the hospital</span>
            </div>
            <ul class="stagger divide-y divide-line">
              <li v-for="c in checkResult.checks" :key="c.key" class="flex items-start gap-3 py-2">
                <StatusBadge :tone="levelTone[c.level]" :label="c.level === 'pass' ? 'Pass' : c.level === 'warn' ? 'Check' : 'Fail'" />
                <div><div class="text-[14px] font-medium">{{ c.label }}</div><div class="text-[13px] text-ink-3">{{ c.detail }}</div></div>
              </li>
            </ul>
            <p class="mt-3 text-[13px] text-ink-3">The hospital tests connectivity from its side with health and capabilities, which create no service work.</p>
          </section>

          <div class="stagger grid gap-4 lg:grid-cols-3">
            <section class="card lg:col-span-2" aria-label="Identity and authorization">
              <h2 class="h2">Identity and authorization</h2>
              <dl class="kv">
                <dt>Registered client</dt><dd>{{ k.client_name }} <span class="text-xs text-ink-3">{{ k.client_code }}</span><span v-if="!k.client_active" class="text-bad"> · inactive</span></dd>
                <dt>Hospital (stated)</dt><dd>{{ k.organization_name ?? '—' }}</dd>
                <dt>Hospital system id</dt><dd class="font-mono text-[13px]">{{ k.hospital_system_id }}</dd>
                <dt>Administrator</dt><dd>{{ contactOf(k.admin_contact) || '—' }}</dd>
                <dt>Approval basis</dt><dd>{{ k.approval_basis }}</dd>
                <dt>Verification</dt><dd>{{ k.verification_note }}</dd>
                <dt>Activated</dt><dd>{{ dateTime(k.activated_at) }} by {{ k.activated_by_name ?? '—' }} <span class="font-mono text-[12px] text-ink-3">{{ k.proposal_ref }}</span></dd>
                <dt>Allowed sites</dt>
                <dd><span v-for="s in d.sites" :key="s.site_ref" class="mr-3 inline-block">{{ s.name }} <code class="font-mono text-[12px] text-ink-3">{{ s.site_ref }}</code><span v-if="!s.active" class="text-bad"> (inactive)</span></span></dd>
              </dl>
            </section>
            <section class="card" aria-label="Credential">
              <h2 class="h2">Credential</h2>
              <dl class="kv">
                <dt>Collected</dt><dd>{{ k.credential_collected ? dateTime(k.credential_issued_at) : 'Not yet' }}</dd>
                <dt>Current</dt><dd class="font-mono text-[13px]">{{ k.credential_hint ?? '—' }}</dd>
                <dt>Last rotated</dt><dd>{{ k.credential_rotated_at ? dateTime(k.credential_rotated_at) : 'Never' }}</dd>
                <dt v-if="overlap">Previous valid until</dt><dd v-if="overlap">{{ dateTime(k.previous_valid_until) }}</dd>
              </dl>
              <p class="mt-3 text-[13px] text-ink-3">Credentials are never shown or stored here (hash and hint only). The hospital rotates its own credential through the contract; the previous one keeps working for 24 hours. Provider-initiated rotation is not part of integration-v1 {{ k.contract_release }}: to replace a credential from this side, revoke and pair again.</p>
              <UiButton v-if="overlap && k.status !== 'revoked'" class="mt-3" size="sm" variant="danger" @click="open('retire')">Retire previous credential now</UiButton>
            </section>
          </div>

          <div class="lt-views tabs-sticky"><div class="lt-strip" role="tablist" aria-label="Connection details">
            <button class="lt-tab" role="tab" :aria-pressed="section === 'activity'" :aria-selected="section === 'activity'" @click="section = 'activity'">Delivery & activity</button>
            <button class="lt-tab" role="tab" :aria-pressed="section === 'failures'" :aria-selected="section === 'failures'" @click="section = 'failures'">Failed items ({{ openFailures.length }} open)</button>
            <button class="lt-tab" role="tab" :aria-pressed="section === 'units'" :aria-selected="section === 'units'" @click="section = 'units'">Unit mapping ({{ d.unmapped_units.length }} to map)</button>
            <button class="lt-tab" role="tab" :aria-pressed="section === 'history'" :aria-selected="section === 'history'" @click="section = 'history'">History</button>
          </div></div>

          <section v-if="section === 'history'" class="enter-fade card" aria-label="History">
            <RecordHistory kind="connection" :id="id" :limit="20" />
          </section>

          <!-- Activity -->
          <section v-if="section === 'activity'" class="enter-fade space-y-4" aria-label="Delivery and activity">
            <div class="card p-0">
              <div class="px-5 pt-4"><h2 class="h2">Received from the hospital</h2><p class="muted mb-3">Accepted messages (latest 50). Each one is a normal service request here.</p></div>
              <StateBlock :empty="!d.messages.length" empty-title="No messages yet">
                <div class="table-region">
                  <table v-stack class="tbl">
                    <thead><tr><th>Received</th><th>Message</th><th>Result</th><th>Case</th></tr></thead>
                    <tbody>
                      <tr v-for="m in d.messages" :key="m.message_id">
                        <td class="whitespace-nowrap">{{ dateTime(m.received_at) }}</td>
                        <td>{{ m.event_type }}<div class="font-mono text-[11px] text-ink-3">{{ m.correlation_id }}</div></td>
                        <td><StatusBadge :tone="m.result === 'business_applied' ? 'ok' : 'info'" :label="label(m.result)" /></td>
                        <td><RouterLink v-if="m.request_id" class="link" :to="`/requests/${m.request_id}`">{{ m.references?.provider_request ?? 'Open' }}</RouterLink><span v-else>—</span></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </StateBlock>
            </div>
            <div class="card p-0">
              <div class="px-5 pt-4"><h2 class="h2">Sent to the hospital</h2><p class="muted mb-3">The hospital polls these events and acknowledges them; {{ waitingEvents }} waiting.</p></div>
              <StateBlock :empty="!d.events.length" empty-title="No events yet">
                <div class="table-region">
                  <table v-stack class="tbl">
                    <thead><tr><th>#</th><th>Event</th><th>Created</th><th>Delivery</th></tr></thead>
                    <tbody>
                      <tr v-for="e in d.events" :key="e.seq">
                        <td class="tnum">{{ e.seq }}</td>
                        <td>{{ e.event_type }}<div class="font-mono text-[11px] text-ink-3">{{ e.correlation_id }}</div></td>
                        <td class="whitespace-nowrap">{{ dateTime(e.created_at) }}</td>
                        <td><StatusBadge :tone="e.acknowledged ? 'ok' : 'info'" :label="e.acknowledged ? 'Acknowledged' : 'Waiting for pickup'" /></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </StateBlock>
            </div>
          </section>

          <!-- Failures -->
          <section v-if="section === 'failures'" class="enter-fade card p-0" aria-label="Failed items">
            <div class="px-5 pt-4">
              <h2 class="h2">Failed integration items</h2>
              <p class="muted mb-3">Calls from this hospital that were refused. A refused call changed nothing here and stored no payload; the hospital keeps its message and corrects or resends it. Contact the hospital administrator, then mark the item reviewed.</p>
            </div>
            <StateBlock :empty="!d.failures.length" empty-title="No failed items">
              <div class="table-region">
                <table v-stack class="tbl">
                  <thead><tr><th>When</th><th>Call</th><th>Error</th><th>Review</th></tr></thead>
                  <tbody>
                    <tr v-for="f in d.failures" :key="f.id" :class="f.reviewed_at ? 'opacity-70' : ''">
                      <td class="whitespace-nowrap">{{ dateTime(f.occurred_at) }}</td>
                      <td class="text-[13px]">{{ f.operation }}<div v-if="f.event_type" class="text-xs">{{ f.event_type }}</div><div v-if="f.correlation_id" class="font-mono text-[11px] text-ink-3">{{ f.correlation_id }}</div><div v-if="f.message_id" class="font-mono text-[11px] text-ink-3">msg {{ f.message_id }}</div></td>
                      <td><StatusBadge tone="bad" :label="`${f.http_status} ${f.code}`" /><div class="mt-1 max-w-sm text-[13px] text-ink-2">{{ f.message }}</div></td>
                      <td class="min-w-[10rem]">
                        <template v-if="f.reviewed_at"><StatusBadge tone="ok" label="Reviewed" /><div class="text-xs text-ink-3">{{ f.reviewed_by }} · {{ dateTime(f.reviewed_at) }}</div><div class="text-xs">{{ f.review_note }}</div></template>
                        <UiButton v-else size="sm" @click="open('review', f)">Mark reviewed…</UiButton>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </StateBlock>
          </section>

          <!-- Units -->
          <section v-if="section === 'units'" class="enter-fade space-y-4" aria-label="Unit mapping">
            <div class="card p-0">
              <div class="px-5 pt-4"><h2 class="h2">Hospital units not yet mapped</h2><p class="muted mb-3">Seen in this hospital's requests. Their lines wait as snapshots for a coordinator until you map the unit to registered equipment at an agreed site.</p></div>
              <StateBlock :empty="!d.unmapped_units.length" empty-title="Nothing to map">
                <div class="table-region">
                  <table v-stack class="tbl">
                    <thead><tr><th>Hospital unit</th><th>Snapshot</th><th>Last seen</th><th><span class="sr-only">Action</span></th></tr></thead>
                    <tbody>
                      <tr v-for="u in d.unmapped_units" :key="u.unit_ref">
                        <td class="font-mono text-[13px]">{{ u.unit_ref }}<div class="font-sans text-xs text-ink-3">asset {{ u.unit.asset_no ?? '—' }}</div></td>
                        <td>{{ unitName(u.unit) }}<div class="text-xs text-ink-3">serial {{ u.unit.serial ?? '—' }}<span v-if="u.unit.department_name"> · {{ u.unit.department_name }}</span></div></td>
                        <td class="whitespace-nowrap">{{ dateTime(u.last_seen) }}<div><RouterLink v-if="u.request_id" class="link text-xs" :to="`/requests/${u.request_id}`">{{ u.request_number }}</RouterLink></div></td>
                        <td class="text-right"><UiButton size="sm" :disabled="k.status === 'revoked'" @click="open('map', u)">Map…</UiButton></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </StateBlock>
            </div>
            <div class="card p-0">
              <div class="px-5 pt-4 pb-1 flex flex-wrap items-center justify-between gap-2">
                <h2 class="h2">Verified mappings</h2>
                <UiButton size="sm" :disabled="k.status === 'revoked'" @click="open('map', { unit_ref: '', unit: {} })">Add mapping…</UiButton>
              </div>
              <StateBlock :empty="!d.unit_links.length" empty-title="No mappings yet">
                <div class="table-region">
                  <table v-stack class="tbl">
                    <thead><tr><th>Hospital unit</th><th>Registered equipment</th><th>Basis</th><th><span class="sr-only">Action</span></th></tr></thead>
                    <tbody>
                      <tr v-for="l in d.unit_links" :key="l.unit_ref">
                        <td class="font-mono text-[13px]">{{ l.unit_ref }}</td>
                        <td>{{ l.manufacturer }} {{ l.model }}<div class="text-xs text-ink-3">SN {{ l.serial_no }}<span v-if="l.asset_tag"> · tag {{ l.asset_tag }}</span> · {{ l.site_name }}<span v-if="l.equipment_status !== 'active'" class="text-bad"> · {{ l.equipment_status }}</span></div></td>
                        <td class="max-w-xs text-[13px]">{{ l.basis }}<div class="text-xs text-ink-3">{{ l.linked_by ?? '—' }} · {{ dateTime(l.created_at) }}</div></td>
                        <td class="text-right"><UiButton size="sm" variant="danger" @click="open('unmap', l)">Remove…</UiButton></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </StateBlock>
            </div>
          </section>
        </div>
      </div>
    </StateBlock>

    <UiDialog :open="!!dlg.kind" :wide="dlg.kind === 'map'" :title="titles[dlg.kind]" :description="descriptions[dlg.kind]" @close="dlg.kind = ''">
      <ErrorBox :error="dlgAction.error.value" />
      <template v-if="dlg.kind === 'map'">
        <UiField v-if="!dlg.target?.unit_ref" v-slot="{ id: fid }" label="Hospital unit_ref" hint="Exactly as the hospital CMMS sends it.">
          <input :id="fid" v-model="dlg.unit_ref" class="input font-mono" maxlength="64" />
        </UiField>
        <div v-else class="rounded-lg bg-sunken px-3 py-2 text-[13px]">
          <strong class="font-mono">{{ dlg.unit_ref }}</strong> — {{ unitName(dlg.target.unit) }}, serial {{ dlg.target.unit.serial ?? '—' }}, asset {{ dlg.target.unit.asset_no ?? '—' }}
        </div>
        <UiField v-slot="{ id: fid }" label="Registered equipment at an agreed site">
          <input :id="fid" v-model="dlg.filter" class="input" placeholder="Filter by serial, tag, model, site" />
        </UiField>
        <div class="max-h-64 overflow-y-auto rounded-lg border border-line" role="radiogroup" aria-label="Registered equipment">
          <label v-for="e in candidates" :key="e.id" class="flex cursor-pointer items-start gap-2 border-b border-line px-3 py-2 text-[14px] last:border-b-0 hover:bg-canvas">
            <input v-model="dlg.equipment_id" type="radio" :value="e.id" class="mt-1" />
            <span>{{ e.manufacturer }} {{ e.model }} <span class="text-ink-3">SN {{ e.serial_no }}<span v-if="e.asset_tag"> · tag {{ e.asset_tag }}</span> · {{ e.site_name }}</span>
              <StatusBadge v-if="e.suggested" class="ml-1" tone="info" label="Serial matches — verify" /></span>
          </label>
          <p v-if="!candidates.length" class="muted px-3 py-3">No registered active equipment at the agreed sites matches.</p>
        </div>
        <UiField v-slot="{ id: fid }" label="How you verified this is the same unit">
          <textarea :id="fid" v-model="dlg.text" rows="2" class="input" maxlength="500" />
        </UiField>
        <label class="flex items-start gap-2 text-[14px]"><input v-model="dlg.confirmed" type="checkbox" class="mt-1" /> I verified the unit itself; this is not based only on a serial or model match.</label>
      </template>
      <template v-else>
        <UiField v-slot="{ id: fid }" :label="dlg.kind === 'review' ? 'What was done' : 'Reason'">
          <textarea :id="fid" v-model="dlg.text" rows="2" class="input" maxlength="1000" />
        </UiField>
        <label v-if="dlg.kind === 'revoked'" class="flex items-start gap-2 text-[14px]"><input v-model="dlg.confirmed" type="checkbox" class="mt-1" /> I understand revocation is final for this connection.</label>
      </template>
      <template #footer>
        <UiButton @click="dlg.kind = ''">Back</UiButton>
        <UiButton :variant="['revoked', 'suspended', 'retire', 'unmap'].includes(dlg.kind) ? 'danger' : 'primary'" :loading="dlgAction.busy.value" :disabled="!canSubmit" @click="submit">{{ titles[dlg.kind] }}</UiButton>
      </template>
    </UiDialog>
  </div>
</template>
