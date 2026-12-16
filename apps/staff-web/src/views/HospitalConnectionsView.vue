<script setup lang="ts">
/*
 * Administration / Integrations → Hospital Connections.
 * Same operations as the sandbox CLI and /api/v1/integrations (integration-v1, frozen 1.0-rc3).
 * Secrets: the invitation exists in clear text only in the one response that creates it and is
 * dropped from memory when its dialog closes. Connection credentials are never shown here.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import StateBlock from '@bsp/ui/components/ui/StateBlock.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import UiButton from '@bsp/ui/components/ui/UiButton.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import UiField from '@bsp/ui/components/ui/UiField.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime, label } from '@bsp/ui/format';
import { useToast } from '@bsp/ui/stores/toast';

const toast = useToast();
const d = ref<any>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const tab = ref<'connections' | 'proposals' | 'invitations'>('connections');

async function load() {
  loadError.value = null;
  try {
    d.value = await api.get('/integrations');
  } catch (e) {
    loadError.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const pending = computed(() => (d.value?.proposals ?? []).filter((p: any) => p.state === 'pending_verification'));
const decided = computed(() => (d.value?.proposals ?? []).filter((p: any) => p.state !== 'pending_verification'));
const attention = computed(() => (d.value?.connections ?? []).filter((k: any) => k.status !== 'revoked' && (k.open_failures || !k.credential_collected || k.status === 'suspended' || !k.client_active)));
const openInvitations = computed(() => (d.value?.invitations ?? []).filter((i: any) => i.state === 'open'));

function ago(v: string | null | undefined) {
  if (!v) return 'Never';
  const m = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
const contactOf = (c: any) => [c?.name, c?.designation, c?.email, c?.phone].filter(Boolean).join(' · ');

// ---- invite -----------------------------------------------------------------------------------
const clients = ref<any[]>([]);
const inv = reactive({ open: false, client_org_id: '', sites: {} as Record<string, { on: boolean; ref: string }>, approval_basis: '', hours: 72 });
const invAction = useAction();
const issued = ref<{ invitation: string; expires_at: string; provider_system_id: string; contract_release: string; client: string } | null>(null);
const copied = ref(false);
const slug = (s: string) => ('site-' + s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 64);
const invClient = computed(() => clients.value.find((c) => c.id === inv.client_org_id));
function pickClient() {
  inv.sites = {};
  for (const s of invClient.value?.sites ?? []) inv.sites[s.id] = { on: false, ref: slug(s.name) };
}
async function openInvite() {
  invAction.error.value = null;
  Object.assign(inv, { open: true, client_org_id: '', sites: {}, approval_basis: '', hours: 72 });
  clients.value = (await api.get('/integrations/clients')).items;
}
const chosenSites = computed(() => Object.entries(inv.sites).filter(([, v]) => v.on).map(([site_id, v]) => ({ site_id, site_ref: v.ref.trim() })));
async function createInvite() {
  await invAction.run(async () => {
    const r = await api.post('/integrations/invitations', { client_org_id: inv.client_org_id, sites: chosenSites.value, approval_basis: inv.approval_basis, expires_in_hours: Number(inv.hours) });
    issued.value = { ...r, client: invClient.value?.name ?? '' };
    copied.value = false;
    inv.open = false;
    await load();
  });
}
async function copyInvitation() {
  if (!issued.value) return;
  await navigator.clipboard.writeText(issued.value.invitation);
  copied.value = true;
}
function closeIssued() {
  issued.value = null; // the only copy in this browser
  copied.value = false;
}

// ---- proposal decisions / invitation cancel ------------------------------------------------------
const decision = reactive({ kind: '' as '' | 'activate' | 'reject' | 'cancel', target: null as any, text: '', confirmed: false });
const decAction = useAction();
function openDecision(kind: 'activate' | 'reject' | 'cancel', target: any) {
  decAction.error.value = null;
  Object.assign(decision, { kind, target, text: '', confirmed: false });
}
const decisionTitle = computed(() => ({ activate: 'Activate this connection', reject: 'Reject this proposal', cancel: 'Cancel this invitation', '': '' })[decision.kind]);
async function submitDecision() {
  const t = decision.target;
  const ok = await decAction.run(async () => {
    if (decision.kind === 'activate') {
      const r = await api.post(`/integrations/proposals/${t.id}/activate`, { verification_note: decision.text });
      toast.ok(`Connection ${r.connection_ref} activated. The hospital can now collect its credential with its pickup secret.`);
    } else if (decision.kind === 'reject') {
      await api.post(`/integrations/proposals/${t.id}/reject`, { reason: decision.text });
      toast.ok('Proposal rejected. No connection was created.');
    } else {
      await api.post(`/integrations/invitations/${t.id}/cancel`, { reason: decision.text });
      toast.ok('Invitation cancelled. It can no longer be used.');
    }
  });
  if (ok) {
    decision.kind = '';
    await load();
  }
}
const proposalWarnings = (p: any) =>
  [
    p.contract_release !== d.value?.contract.release && `Asks for release ${p.contract_release}; this server serves ${d.value?.contract.release}. Reject it.`,
    p.live_connection_ref && `This hospital system already has a live connection (${p.live_connection_ref}) for this client.`,
    !p.client_active && 'The client organization is no longer active.',
    (p.site_names ?? []).some((s: any) => !s.active) && 'An invited site is no longer active.',
  ].filter(Boolean) as string[];
const siteRefOf = (p: any, siteId: string) => (p.invited_sites ?? p.sites ?? []).find((s: any) => s.site_id === siteId)?.site_ref;
</script>

<template>
  <div>
    <PageHeader title="Hospital Connections" description="Connections between client hospital CMMS installations and this provider workspace (integration-v1). Every request they send becomes a normal service request here.">
      <UiButton variant="primary" :disabled="!d" @click="openInvite">Invite a hospital</UiButton>
      <template #meta>
        <div v-if="d" class="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
          <StatusBadge :tone="d.contract.loaded ? 'ok' : 'bad'" :label="d.contract.loaded ? `Contract ${d.contract.release} verified` : 'Contract not loaded'" :title="`Digest ${d.contract.digest}`" />
          <StatusBadge :tone="d.contract.enabled ? 'ok' : 'warn'" :label="d.contract.enabled ? 'Integration API on' : 'Integration API off on this server'" />
          <span>Provider system id <code class="font-mono text-[12px]">{{ d.contract.provider_system_id }}</code></span>
        </div>
      </template>
    </PageHeader>

    <StateBlock :loading="loading" :error="loadError" :lines="5" @retry="load">
      <div v-if="d" class="space-y-5">
        <div v-if="pending.length || attention.length" class="stagger grid gap-3 sm:grid-cols-2">
          <button v-if="pending.length" class="card flex items-start gap-3 text-left transition-colors hover:border-accent" @click="tab = 'proposals'">
            <StatusBadge tone="warn-strong" :label="String(pending.length)" />
            <span><strong class="block text-[14px]">Pairing proposal{{ pending.length > 1 ? 's' : '' }} to verify</strong><span class="text-[13px] text-ink-3">Verify the hospital independently, then activate or reject.</span></span>
          </button>
          <button v-if="attention.length" class="card flex items-start gap-3 text-left transition-colors hover:border-accent" @click="tab = 'connections'">
            <StatusBadge tone="warn" :label="String(attention.length)" />
            <span><strong class="block text-[14px]">Connection{{ attention.length > 1 ? 's' : '' }} needing attention</strong><span class="text-[13px] text-ink-3">Failed items, suspended, credential not yet collected, or inactive client.</span></span>
          </button>
        </div>

        <div class="lt-views"><div class="lt-strip" role="tablist" aria-label="Hospital connections sections">
          <button class="lt-tab" role="tab" :aria-pressed="tab === 'connections'" :aria-selected="tab === 'connections'" @click="tab = 'connections'">Connections ({{ d.connections.length }})</button>
          <button class="lt-tab" role="tab" :aria-pressed="tab === 'proposals'" :aria-selected="tab === 'proposals'" @click="tab = 'proposals'">Pairing proposals ({{ pending.length }} to verify)</button>
          <button class="lt-tab" role="tab" :aria-pressed="tab === 'invitations'" :aria-selected="tab === 'invitations'" @click="tab = 'invitations'">Invitations ({{ openInvitations.length }} open)</button>
        </div></div>

        <!-- Connections -->
        <section v-if="tab === 'connections'" class="enter-fade" aria-label="Connections">
          <StateBlock :empty="!d.connections.length" empty-title="No hospital connections yet" empty-text="Invite a registered client for the sites you agreed. The hospital administrator then sends a pairing proposal from their CMMS.">
            <template #action><UiButton variant="primary" size="sm" @click="openInvite">Invite a hospital</UiButton></template>
            <div class="card table-region p-0">
              <table v-stack class="tbl">
                <thead>
                  <tr><th>Client hospital</th><th>Allowed sites</th><th>Release</th><th>Status</th><th>Last communication</th><th>Needs attention</th><th><span class="sr-only">Open</span></th></tr>
                </thead>
                <tbody>
                  <tr v-for="k in d.connections" :key="k.id">
                    <td>
                      <RouterLink class="link font-medium" :to="`/admin/integrations/connections/${k.id}`">{{ k.client_name }}</RouterLink>
                      <div class="text-xs text-ink-3">Registered client {{ k.client_code }}<span v-if="!k.client_active" class="text-bad"> · inactive</span></div>
                      <div class="font-mono text-[12px] text-ink-3">{{ k.hospital_system_id }} · {{ k.connection_ref }}</div>
                    </td>
                    <td>
                      <div class="flex max-w-xs flex-wrap gap-1">
                        <span v-for="s in k.sites" :key="s.site_ref" class="rounded border border-line px-1.5 py-0.5 text-[12px]" :class="s.active ? '' : 'border-bad/40 text-bad'" :title="s.site_ref">{{ s.name }}<span v-if="!s.active"> (inactive)</span></span>
                      </div>
                    </td>
                    <td class="whitespace-nowrap font-mono text-[13px]">{{ k.contract_release }}<div v-if="k.contract_release !== d.contract.release" class="font-sans text-xs text-bad">Not served</div></td>
                    <td><Badge :value="k.status" /><div v-if="k.status_reason && k.status !== 'active'" class="mt-1 max-w-[14rem] text-xs text-ink-3">{{ k.status_reason }}</div></td>
                    <td class="whitespace-nowrap">
                      {{ ago(k.last_seen_at) }}
                      <div class="text-xs text-ink-3">{{ k.messages }} message(s) · {{ k.events }} event(s)</div>
                    </td>
                    <td class="min-w-[12rem]">
                      <div v-if="k.status === 'revoked'" class="text-xs text-ink-3">Revoked {{ k.status_reason ? '— ' + k.status_reason : '' }}</div>
                      <template v-else>
                        <div v-if="k.open_failures" class="text-[13px] text-bad">{{ k.open_failures }} failed item(s): <span class="font-mono text-[12px]">{{ k.last_failure?.code }}</span><div class="text-xs text-ink-3">{{ k.last_failure?.message }}</div></div>
                        <div v-if="!k.credential_collected" class="text-[13px] text-warn">Credential not collected yet</div>
                        <div v-if="k.unacked_events" class="text-xs text-ink-3">{{ k.unacked_events }} event(s) not yet acknowledged</div>
                        <div v-if="k.previous_valid_until && new Date(k.previous_valid_until) > new Date()" class="text-xs text-ink-3">Previous credential valid until {{ dateTime(k.previous_valid_until) }}</div>
                        <div v-if="!k.open_failures && k.credential_collected && !k.unacked_events" class="text-xs text-ok">Nothing open</div>
                      </template>
                    </td>
                    <td class="text-right"><UiButton size="sm" :to="`/admin/integrations/connections/${k.id}`">Manage</UiButton></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </StateBlock>
        </section>

        <!-- Proposals -->
        <section v-if="tab === 'proposals'" class="enter-fade space-y-4" aria-label="Pairing proposals">
          <StateBlock :empty="!pending.length" empty-title="No proposals waiting" empty-text="A proposal appears here when a hospital administrator enters your invitation in their CMMS. Nothing activates by itself." />
          <article v-for="p in pending" :key="p.id" class="card space-y-4">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p class="eyebrow">Proposal {{ p.proposal_ref }} · received {{ dateTime(p.created_at) }}</p>
                <h2 class="text-[17px] font-semibold">{{ p.organization_name }} <span class="font-normal text-ink-3">for client</span> {{ p.client_name }}</h2>
              </div>
              <Badge :value="p.state" />
            </div>
            <div v-for="w in proposalWarnings(p)" :key="w" class="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-[13px] text-bad" role="alert">{{ w }}</div>
            <div class="grid gap-5 lg:grid-cols-2">
              <div>
                <h3 class="h2">Stated by the hospital (unverified)</h3>
                <dl class="kv">
                  <dt>Organization</dt><dd>{{ p.organization_name }}</dd>
                  <dt>System id</dt><dd class="font-mono text-[13px]">{{ p.hospital_system_id }}</dd>
                  <dt>Installation</dt><dd>{{ p.installation_label }}</dd>
                  <dt>Administrator</dt><dd>{{ contactOf(p.admin_contact) || '—' }}</dd>
                  <dt>Contract release</dt><dd class="font-mono text-[13px]">{{ p.contract_release }} <span v-if="p.contract_release === d.contract.release" class="font-sans text-xs text-ok">served here</span></dd>
                </dl>
              </div>
              <div>
                <h3 class="h2">Your invitation (authorization and scope)</h3>
                <dl class="kv">
                  <dt>Registered client</dt><dd>{{ p.client_name }} <span class="text-xs text-ink-3">{{ p.client_code }}</span></dd>
                  <dt>Allowed sites</dt>
                  <dd><span v-for="s in p.site_names" :key="s.site_id" class="mr-2 inline-block">{{ s.name }} <code class="font-mono text-[12px] text-ink-3">{{ siteRefOf(p, s.site_id) }}</code></span></dd>
                  <dt>Approval basis</dt><dd>{{ p.approval_basis }}</dd>
                  <dt>Invited</dt><dd>{{ dateTime(p.invited_at) }} by {{ p.invited_by ?? '—' }}</dd>
                </dl>
              </div>
            </div>
            <p class="rounded-lg bg-sunken px-3 py-2 text-[13px] text-ink-2">Verify the organization, system and administrator <strong>independently</strong> — for example by calling the hospital on a number you already hold. A name, code, URL or email domain alone is not proof (contract §9).</p>
            <div class="flex flex-wrap justify-end gap-2">
              <UiButton variant="danger" @click="openDecision('reject', p)">Reject</UiButton>
              <UiButton variant="primary" :disabled="proposalWarnings(p).length > 0" @click="openDecision('activate', p)">Activate…</UiButton>
            </div>
          </article>

          <details v-if="decided.length" class="card">
            <summary class="cursor-pointer text-[14px] font-semibold">Decided proposals ({{ decided.length }})</summary>
            <div class="table-region mt-3">
              <table v-stack class="tbl">
                <thead><tr><th>Proposal</th><th>Hospital</th><th>Client</th><th>Decision</th><th>By</th><th>Note</th></tr></thead>
                <tbody>
                  <tr v-for="p in decided" :key="p.id">
                    <td class="font-mono text-[12px]">{{ p.proposal_ref }}</td>
                    <td>{{ p.organization_name }}<div class="font-mono text-[12px] text-ink-3">{{ p.hospital_system_id }}</div></td>
                    <td>{{ p.client_name }}</td>
                    <td><Badge :value="p.state" /><div class="text-xs text-ink-3">{{ dateTime(p.decided_at) }}</div><div v-if="p.state === 'active'" class="text-xs" :class="p.credential_collected ? 'text-ok' : 'text-warn'">{{ p.credential_collected ? 'Credential collected' : 'Credential not collected yet' }}</div></td>
                    <td>{{ p.decided_by ?? '—' }}</td>
                    <td class="max-w-xs text-[13px]">{{ p.decision_note }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </details>
        </section>

        <!-- Invitations -->
        <section v-if="tab === 'invitations'" class="enter-fade" aria-label="Invitations">
          <StateBlock :empty="!d.invitations.length" empty-title="No invitations yet" empty-text="Invitations are single use, expire, and are stored only as a hash.">
            <div class="card table-region p-0">
              <table v-stack class="tbl">
                <thead><tr><th>Client</th><th>Allowed sites</th><th>State</th><th>Expires</th><th>Created</th><th>Proposal</th><th><span class="sr-only">Action</span></th></tr></thead>
                <tbody>
                  <tr v-for="i in d.invitations" :key="i.id">
                    <td>{{ i.client_name }}<div class="max-w-xs text-xs text-ink-3">{{ i.approval_basis }}</div></td>
                    <td><span v-for="s in i.site_names" :key="s.site_id" class="mr-2 inline-block">{{ s.name }} <code class="font-mono text-[12px] text-ink-3">{{ siteRefOf(i, s.site_id) }}</code></span></td>
                    <td><StatusBadge :tone="i.state === 'open' ? 'info' : i.state === 'used' ? 'ok' : 'neutral'" :label="label(i.state)" /><div v-if="i.cancel_reason" class="text-xs text-ink-3">{{ i.cancel_reason }}</div></td>
                    <td class="whitespace-nowrap">{{ dateTime(i.expires_at) }}</td>
                    <td class="whitespace-nowrap">{{ dateTime(i.created_at) }}<div class="text-xs text-ink-3">{{ i.created_by }}</div></td>
                    <td class="font-mono text-[12px]">{{ i.proposal_ref ?? '—' }}</td>
                    <td class="text-right"><UiButton v-if="i.state === 'open'" size="sm" variant="danger" @click="openDecision('cancel', i)">Cancel</UiButton></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </StateBlock>
        </section>
      </div>
    </StateBlock>

    <!-- Invite dialog -->
    <UiDialog :open="inv.open" wide title="Invite a hospital" description="Only registered, active client organizations and their active sites can be invited. The hospital may send requests for the sites you tick, nothing else." @close="inv.open = false">
      <ErrorBox :error="invAction.error.value" />
      <UiField v-slot="{ id }" label="Client hospital">
        <select :id="id" v-model="inv.client_org_id" class="input" @change="pickClient">
          <option value="" disabled>Choose a registered client</option>
          <option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }} ({{ c.code }})</option>
        </select>
      </UiField>
      <fieldset v-if="invClient" class="space-y-2">
        <legend class="label">Allowed sites and the reference the hospital will use</legend>
        <p v-if="!invClient.sites.length" class="muted">This client has no active sites.</p>
        <div v-for="s in invClient.sites" :key="s.id" class="flex flex-wrap items-center gap-2">
          <label class="flex min-w-[12rem] flex-1 items-center gap-2 text-[14px]"><input v-model="inv.sites[s.id]!.on" type="checkbox" /> {{ s.name }}</label>
          <input v-model="inv.sites[s.id]!.ref" class="input w-56 font-mono text-[13px]" :disabled="!inv.sites[s.id]!.on" :aria-label="`site_ref for ${s.name}`" />
        </div>
      </fieldset>
      <UiField v-slot="{ id }" label="Partnership approval basis" hint="Who approved this connection and where it is recorded (e.g. memo or agreement reference).">
        <textarea :id="id" v-model="inv.approval_basis" rows="2" class="input" maxlength="1000" />
      </UiField>
      <UiField v-slot="{ id }" label="Invitation expires after">
        <select :id="id" v-model="inv.hours" class="input w-48"><option :value="24">24 hours</option><option :value="72">72 hours</option><option :value="168">7 days</option></select>
      </UiField>
      <template #footer>
        <UiButton @click="inv.open = false">Cancel</UiButton>
        <UiButton variant="primary" :loading="invAction.busy.value" :disabled="!inv.client_org_id || !chosenSites.length || !inv.approval_basis.trim()" @click="createInvite">Create invitation</UiButton>
      </template>
    </UiDialog>

    <!-- One-time invitation -->
    <UiDialog :open="!!issued" title="Invitation created — shown once" description="Only a hash is stored. Closing this window removes the invitation from this page; if it is lost, cancel it and create another." @close="closeIssued">
      <template v-if="issued">
        <div class="rounded-lg border border-warn/30 bg-warn-soft p-3">
          <p class="mb-2 text-[13px] font-medium text-warn">Give it only to {{ issued.client }}’s CMMS administrator, through a channel your organization has approved. Do not paste it into tickets or chats.</p>
          <code class="block break-all rounded bg-surface p-2 font-mono text-[13px]" data-testid="one-time-invitation">{{ issued.invitation }}</code>
        </div>
        <dl class="kv">
          <dt>Expires</dt><dd>{{ dateTime(issued.expires_at) }}</dd>
          <dt>Provider system id</dt><dd class="font-mono text-[13px]">{{ issued.provider_system_id }}</dd>
          <dt>Contract release</dt><dd class="font-mono text-[13px]">{{ issued.contract_release }}</dd>
        </dl>
      </template>
      <template #footer>
        <UiButton @click="copyInvitation">{{ copied ? 'Copied' : 'Copy invitation' }}</UiButton>
        <UiButton variant="primary" @click="closeIssued">Done</UiButton>
      </template>
    </UiDialog>

    <!-- Activate / reject / cancel -->
    <UiDialog :open="!!decision.kind" :title="decisionTitle" :description="decision.kind === 'activate' ? `${decision.target?.organization_name} · ${decision.target?.hospital_system_id} for ${decision.target?.client_name}` : undefined" @close="decision.kind = ''">
      <ErrorBox :error="decAction.error.value" />
      <template v-if="decision.kind === 'activate'">
        <UiField v-slot="{ id }" label="How you verified the hospital" hint="Who you contacted, how, and what you confirmed (organization, system id, administrator). Recorded with the connection.">
          <textarea :id="id" v-model="decision.text" rows="3" class="input" maxlength="2000" />
        </UiField>
        <label class="flex items-start gap-2 text-[14px]"><input v-model="decision.confirmed" type="checkbox" class="mt-1" /> I verified this hospital independently of the details it stated, and the scope and approval basis are correct.</label>
      </template>
      <UiField v-else v-slot="{ id }" label="Reason">
        <textarea :id="id" v-model="decision.text" rows="2" class="input" maxlength="1000" />
      </UiField>
      <template #footer>
        <UiButton @click="decision.kind = ''">Back</UiButton>
        <UiButton :variant="decision.kind === 'activate' ? 'primary' : 'danger'" :loading="decAction.busy.value" :disabled="!decision.text.trim() || (decision.kind === 'activate' && !decision.confirmed)" @click="submitDecision">
          {{ decision.kind === 'activate' ? 'Activate connection' : decision.kind === 'reject' ? 'Reject proposal' : 'Cancel invitation' }}
        </UiButton>
      </template>
    </UiDialog>
  </div>
</template>
