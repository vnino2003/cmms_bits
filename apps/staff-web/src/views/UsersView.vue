<script setup lang="ts">
/*
 * Staff accounts (docs/20). Six roles; Technical reviewer and Authorized signatory are roles granted by the
 * System admin with a basis, never to oneself. An Authorized signatory signs the document kinds in their
 * signing scope (all report kinds by default). Holders of a retired role keep their former access until the
 * admin moves them here, after seeing what they gain and lose.
 */
import { ACTIVE_ROLES, AUTHORITY_ROLES, DOC_KIND_LABEL, DOC_KINDS, ROLE_LABEL, ROLE_PURPOSE, isRetiredRole, type ActiveRole, type ProviderRole } from '@bsp/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import Pager from '@bsp/ui/components/ui/Pager.vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { useList } from '@bsp/ui/components/useList';
import { date, label } from '@bsp/ui/format';
import ListToolbar from '../components/list/ListToolbar.vue';
import HistoryButton from '../components/record/HistoryButton.vue';
import { syncQuery } from '../lib/urlState';
import { useSession } from '../stores/session';

const s = useSession();
const users = ref<any[]>([]);
const clients = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
const secret = ref<string | null>(null);
const providers = computed(() => users.value.filter((u) => u.kind === 'provider'));
async function load() {
  users.value = (await api.get('/admin/users')).items;
}
onMounted(async () => {
  await load();
  clients.value = (await api.get('/clients').catch(() => ({ items: [] }))).items;
});
const act = (fn: () => Promise<any>, msg: string) =>
  run(async () => {
    const r = await fn();
    secret.value = r?.temporary_password ?? null;
    await load();
    if (editing.value) {
      editing.value = providers.value.find((x) => x.id === editing.value.id) ?? null;
      if (editing.value) manage(editing.value, true);
    }
    return r;
  }, msg);

const roleLabel = (r: string) => ROLE_LABEL[r as ProviderRole] ?? label(r);
const retiredOf = (u: any) => u.roles.filter((r: any) => isRetiredRole(r.role));
const SHORT: Record<string, string> = { calibration_certificate: 'Calibration', test_report: 'Electrical safety', service_report: 'Service report', service_summary: 'Service summary' };

/* ---- list */
const view = ref('active');
const role = ref('');
const byView = computed(() =>
  providers.value.filter(
    (u) =>
      (view.value === 'active' ? u.is_active : view.value === 'inactive' ? !u.is_active : view.value === 'decide' ? u.is_active && retiredOf(u).length : true) &&
      (!role.value || u.roles.some((r: any) => r.role === role.value)),
  ),
);
const { search, page, filtered, paged } = useList(byView, { pageSize: 25, fields: ['full_name', 'email', 'position_title', (u: any) => u.roles.map((r: any) => roleLabel(r.role)).join(' ')] });
syncQuery({ view, role, q: search, page });
const views = computed(() => [
  { key: 'active', label: 'Active', count: providers.value.filter((u) => u.is_active).length },
  { key: 'decide', label: 'Role to decide', count: providers.value.filter((u) => u.is_active && retiredOf(u).length).length },
  { key: 'inactive', label: 'Deactivated', count: providers.value.filter((u) => !u.is_active).length, more: true },
  { key: 'all', label: 'All staff', count: providers.value.length, more: true },
]);
const chips = computed(() => (role.value ? [{ key: 'role', label: `Role: ${roleLabel(role.value)}` }] : []));

/* ---- manage one person (dialog) */
const editing = ref<any | null>(null);
const ed = reactive({ roles: [] as string[], basis: '', scope: [] as string[], reason: '', review_basis: '', sig_kind: 'service_report', sig_basis: '', revoke_reason: '' });
function manage(u: any, keepPreview = false) {
  editing.value = u;
  Object.assign(ed, { roles: u.roles.map((r: any) => r.role).filter((r: string) => !isRetiredRole(r)), basis: '', scope: [...u.client_scope], reason: '', review_basis: '', sig_basis: '', revoke_reason: '' });
  if (!keepPreview) preview.value = null;
  if (retiredOf(u).length && s.can('users.manage')) void loadPreview(u);
  else preview.value = null;
}
const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.splice(arr.indexOf(v), 1) : arr.push(v));
const isSignatory = computed(() => editing.value?.is_active && editing.value.roles.some((r: any) => r.role === 'signatory'));
/** Roles whose grant is recorded with a basis (designation). */
const needsBasis = computed(() => ed.roles.some((r) => (AUTHORITY_ROLES as string[]).includes(r) && !editing.value?.roles.some((x: any) => x.role === r)));
const canAuthorize = computed(() => s.can('authorizations.manage') && editing.value && editing.value.id !== s.me?.id);

/* ---- retired role move */
const preview = ref<any | null>(null);
const move = reactive({ roles: [] as string[], carry_review: false, basis: '' });
async function loadPreview(u: any) {
  preview.value = await api.get(`/admin/users/${u.id}/move-preview`);
  Object.assign(move, { roles: [...preview.value.suggested_roles], carry_review: preview.value.carry_review, basis: '' });
}
const PERM_LABEL: Record<string, string> = {
  'clients.manage': 'Clients and contacts', 'equipment.manage': 'Equipment records', 'catalog.manage': 'Equipment catalog', 'requests.manage': 'Requests', 'quotations.manage': 'Quotations',
  'contracts.manage': 'Service agreements', 'jobs.read_all': 'All jobs (read)', 'jobs.assign': 'Scheduling and assignment', 'jobs.work': 'Perform assigned work', 'jobs.close': 'Final closure and evidence review',
  'jobs.review': 'Technical review', 'documents.issue': 'Issue documents (within scope)', 'custody.manage': 'Custody records', 'instruments.manage': 'Reference instruments', 'billing.manage': 'Billing records',
  'training.manage': 'Training desk', 'quotations.approve_internal': 'Quotation pricing approval', 'procedures.manage': 'Procedures and checklists', 'quality.manage': 'Quality concerns and accreditation scope',
  'templates.manage': 'Document templates', 'documents.withdraw': 'Withdraw documents', 'instruments.invalidate': 'Invalidate instrument certificates', 'reports.read': 'Reports', 'audit.read': 'Audit log',
};
const permLabel = (p: string) => PERM_LABEL[p] ?? p;

/* ---- add staff */
const adding = ref(false);
const nu = reactive({ email: '', full_name: '', position_title: '', roles: ['technician'] as string[], role_basis: '', client_scope: [] as string[] });
async function create() {
  if (await act(() => api.post('/admin/users', { kind: 'provider', ...nu }), 'Account created')) {
    adding.value = false;
    Object.assign(nu, { email: '', full_name: '', position_title: '', roles: ['technician'], role_basis: '' });
  }
}
</script>

<template>
  <div class="mx-auto max-w-5xl">
    <PageHeader title="Staff and access" description="Six roles. Whoever does the work never reviews or signs it: the system enforces it." />
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <p v-if="secret" class="mb-2 rounded border border-warn/30 bg-warn-soft p-2 text-sm">Temporary password (shown once; the person must change it): <code class="font-mono">{{ secret }}</code></p>

    <ListToolbar v-model:view="view" v-model:search="search" :views="views" placeholder="Name, e-mail, position…" search-label="Search staff" :total="filtered.length" noun="people" :chips="chips" @remove="role = ''" @clear="(role = ''), (search = '')">
      <template #filters>
        <select v-model="role" class="lt-select" :class="{ 'is-set': role }" aria-label="Role"><option value="">All roles</option><option v-for="r in ACTIVE_ROLES" :key="r" :value="r">{{ roleLabel(r) }}</option></select>
      </template>
      <template v-if="s.can('users.manage')" #actions><button class="btn btn-primary" @click="adding = true">Add staff</button></template>
    </ListToolbar>

    <div class="card table-region p-0">
      <table v-stack class="tbl">
        <thead><tr><th>Person</th><th>Role</th><th>Signs</th><th>Client scope</th><th aria-label="Actions"></th></tr></thead>
        <tbody>
          <tr v-for="u in paged" :key="u.id" :class="{ 'opacity-60': !u.is_active }">
            <td class="col-name"><span class="font-medium">{{ u.full_name }}</span><span class="sub">{{ u.position_title || '—' }}<template v-if="u.email"> · {{ u.email }}</template></span><span v-if="!u.is_active" class="sub text-bad">Deactivated</span></td>
            <td class="col-text">
              <span v-for="r in u.roles.filter((x: any) => !isRetiredRole(x.role))" :key="r.role" class="block">{{ roleLabel(r.role) }}</span>
              <span v-if="retiredOf(u).length" class="mt-0.5 block text-[12.5px] text-warn">Retired: {{ retiredOf(u).map((r: any) => roleLabel(r.role).replace(' (retired role)', '')).join(', ') }} · role to decide</span>
            </td>
            <td class="col-text text-[13px]">
              <span v-if="u.signatory_scopes.length" class="block">{{ u.signatory_scopes.map((g: any) => SHORT[g.doc_kind] ?? g.doc_kind).join(', ') }}</span>
              <span v-if="!u.signatory_scopes.length" class="text-ink-3">—</span>
            </td>
            <td class="col-text text-[13px]">{{ u.client_scope.length ? u.client_scope.map((c: string) => clients.find((x) => x.id === c)?.name ?? 'Client').join(', ') : 'All clients' }}</td>
            <td class="col-actions" data-label="">
              <span class="flex justify-end gap-1.5">
                <button v-if="u.id !== s.me?.id && (s.can('users.manage') || s.can('authorizations.manage'))" class="btn h-8! px-2.5! text-[13px]!" @click="manage(u)">Manage</button>
                <HistoryButton kind="user" :id="u.id" :title="u.full_name" />
              </span>
            </td>
          </tr>
          <tr v-if="!paged.length"><td colspan="5" class="muted">No staff match.</td></tr>
        </tbody>
      </table>
    </div>
    <Pager v-model:page="page" :page-size="25" :total="filtered.length" />

    <section class="mt-6 grid gap-3 sm:grid-cols-2" aria-label="The six roles">
      <div v-for="r in ACTIVE_ROLES" :key="r" class="rounded-lg border border-line bg-surface p-3">
        <p class="text-[14px] font-semibold">{{ roleLabel(r) }}</p>
        <p class="mt-0.5 text-[13px] text-ink-2">{{ ROLE_PURPOSE[r as ActiveRole] }}</p>
      </div>
    </section>

    <!-- Manage one person -->
    <UiDialog :open="Boolean(editing)" :title="editing ? editing.full_name : ''" :description="editing?.position_title" wide @close="editing = null">
      <div v-if="editing" class="space-y-5">
        <ErrorBox :error="error" />
        <!-- Retired role: deliberate move -->
        <section v-if="retiredOf(editing).length && s.can('users.manage')" class="rounded-lg border border-warn/40 bg-warn-soft/60 p-3" aria-labelledby="mv-h">
          <h3 id="mv-h" class="text-[14px] font-semibold">Move from a retired role</h3>
          <p class="mt-0.5 text-[13px] text-ink-2">Until you move this person, they keep exactly their former access.</p>
          <ul v-if="preview" class="mt-2 space-y-0.5 text-[13px]">
            <li v-for="n in preview.notes" :key="n.role"><strong>{{ roleLabel(n.role).replace(' (retired role)', '') }}</strong> → {{ roleLabel(n.to) }}. {{ n.note }}</li>
          </ul>
          <div v-if="preview" class="mt-3 space-y-2">
            <fieldset><legend class="label">New role(s)</legend>
              <div class="flex flex-wrap gap-3 text-[13.5px]"><label v-for="r in ACTIVE_ROLES" :key="r" class="flex items-center gap-1.5"><input type="checkbox" :checked="move.roles.includes(r)" @change="toggle(move.roles, r)" /> {{ roleLabel(r) }}</label></div>
            </fieldset>
            <div class="grid gap-2 text-[13px] sm:grid-cols-2">
              <div><p class="font-medium">Gains</p><p class="text-ink-2">{{ preview.gains.map(permLabel).join(', ') || 'Nothing' }}</p></div>
              <div><p class="font-medium">Loses</p><p class="text-ink-2">{{ preview.loses.map(permLabel).join(', ') || 'Nothing' }}</p></div>
            </div>
            <p class="text-[12px] text-ink-3">Shown for the suggested roles. Signatory scopes stay as they are.</p>
            <div><label class="label" for="mv-basis">Basis (e.g. office order, memo)</label><input id="mv-basis" v-model="move.basis" class="input" /></div>
            <button class="btn btn-primary" :disabled="busy || !move.basis.trim() || !move.roles.length" @click="act(() => api.post(`/admin/users/${editing.id}/move-role`, { ...move }), 'Role moved')">Move to {{ move.roles.map(roleLabel).join(' + ') }}</button>
          </div>
        </section>

        <!-- Roles and scope -->
        <section v-if="s.can('users.manage') && !retiredOf(editing).length" aria-labelledby="ro-h" class="space-y-2">
          <h3 id="ro-h" class="text-[14px] font-semibold">Role and client scope</h3>
          <div class="grid gap-2 sm:grid-cols-2">
            <label v-for="r in ACTIVE_ROLES" :key="r" class="flex items-start gap-2 rounded-md border border-line p-2.5 text-[13.5px]" :class="{ 'border-brand-700 bg-surface': ed.roles.includes(r) }">
              <input type="checkbox" class="mt-0.5" :checked="ed.roles.includes(r)" @change="toggle(ed.roles, r)" />
              <span><span class="font-medium">{{ roleLabel(r) }}</span><span class="block text-[12px] text-ink-3">{{ ROLE_PURPOSE[r as ActiveRole] }}</span></span>
            </label>
          </div>
          <div v-if="needsBasis"><label class="label" for="ro-basis">Basis for the new role (e.g. office order no.)</label><input id="ro-basis" v-model="ed.basis" class="input" /></div>
          <p v-if="ed.roles.includes('signatory') && !editing.roles.some((x: any) => x.role === 'signatory')" class="hint">An Authorized signatory signs calibration certificates, electrical safety reports, service reports and summaries. Narrow it below after saving.</p>
          <button class="btn" :disabled="busy || !ed.roles.length || (needsBasis && !ed.basis.trim())" @click="act(() => api.put(`/admin/users/${editing.id}/roles`, { roles: ed.roles, basis: ed.basis }), 'Roles saved')">Save roles</button>
          <fieldset class="pt-2"><legend class="label">Client scope (none ticked = all clients)</legend>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-[13.5px]"><label v-for="c in clients" :key="c.id" class="flex items-center gap-1.5"><input type="checkbox" :checked="ed.scope.includes(c.id)" @change="toggle(ed.scope, c.id)" /> {{ c.name }}</label></div>
          </fieldset>
          <button class="btn" :disabled="busy" @click="act(() => api.put(`/admin/users/${editing.id}/client-scope`, { client_scope: ed.scope }), 'Client scope saved')">Save client scope</button>
        </section>

        <!-- Signing scope (Authorized signatory only) -->
        <section v-if="s.can('authorizations.manage') && isSignatory" aria-labelledby="au-h" class="space-y-2 border-t border-line pt-4">
          <h3 id="au-h" class="text-[14px] font-semibold">What this signatory signs</h3>
          <p class="text-[12.5px] text-ink-3">Record the company's own decision. Nobody signs a document for work they performed.</p>
          <ul class="divide-y divide-line rounded-md border border-line text-[13.5px]">
            <li v-for="g in editing.signatory_scopes" :key="g.id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span class="min-w-0"><span class="font-medium">{{ DOC_KIND_LABEL[g.doc_kind as keyof typeof DOC_KIND_LABEL] }}</span><span class="block text-[12px] text-ink-3">{{ g.basis }}</span></span>
              <button v-if="canAuthorize" class="btn h-8! text-[13px]!" :disabled="busy || !ed.revoke_reason" @click="act(() => api.post(`/admin/signatory-scopes/${g.id}/revoke`, { reason: ed.revoke_reason }), 'Removed from the signing scope')">Remove</button>
            </li>
            <li v-if="!editing.signatory_scopes.length" class="px-3 py-2 text-warn">Signs nothing yet: add a document kind.</li>
          </ul>
          <div v-if="canAuthorize && editing.signatory_scopes.length"><label class="label" for="au-rev">Reason for removing a kind</label><input id="au-rev" v-model="ed.revoke_reason" class="input" /></div>
          <div v-if="canAuthorize" class="grid gap-2 sm:grid-cols-[14rem_1fr_auto] sm:items-end">
            <div><label class="label" for="au-kind">Add document kind</label><select id="au-kind" v-model="ed.sig_kind" class="input"><option v-for="k in DOC_KINDS.filter((x) => !editing.signatory_scopes.some((g: any) => g.doc_kind === x))" :key="k" :value="k">{{ DOC_KIND_LABEL[k] }}</option></select></div>
            <div><label class="label" for="au-sbasis">Basis</label><input id="au-sbasis" v-model="ed.sig_basis" class="input" /></div>
            <button class="btn" :disabled="busy || !ed.sig_basis.trim()" @click="act(() => api.post(`/admin/users/${editing.id}/signatory-scopes`, { doc_kind: ed.sig_kind, basis: ed.sig_basis }), 'Added to the signing scope')">Add</button>
          </div>
        </section>

        <!-- Account -->
        <section v-if="s.can('users.manage')" aria-labelledby="ac-h" class="space-y-2 border-t border-line pt-4">
          <h3 id="ac-h" class="text-[14px] font-semibold">Account</h3>
          <button v-if="editing.is_active" class="btn" :disabled="busy" @click="act(() => api.post(`/admin/users/${editing.id}/reset-password`), 'Password reset')">Reset password</button>
          <div v-if="editing.is_active" class="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
            <div><label class="label" for="ac-reason">Reason for deactivation</label><input id="ac-reason" v-model="ed.reason" class="input" /></div>
            <button class="btn btn-danger" :disabled="!ed.reason || busy" @click="act(() => api.post(`/admin/users/${editing.id}/deactivate`, { reason: ed.reason }), 'Deactivated; their open jobs went to reassignment')">Deactivate</button>
          </div>
        </section>
      </div>
    </UiDialog>

    <!-- Add staff -->
    <UiDialog :open="adding" title="Add staff" description="The person gets a temporary password and must change it at first sign-in." @close="adding = false">
      <form class="space-y-3" @submit.prevent="create">
        <div><label class="label" for="nu-name">Full name</label><input id="nu-name" v-model="nu.full_name" class="input" required /></div>
        <div><label class="label" for="nu-email">E-mail</label><input id="nu-email" v-model="nu.email" type="email" class="input" required /></div>
        <div><label class="label" for="nu-pos">Position</label><input id="nu-pos" v-model="nu.position_title" class="input" /></div>
        <fieldset><legend class="label">Role</legend>
          <div class="grid gap-1.5"><label v-for="r in ACTIVE_ROLES" :key="r" class="flex items-center gap-2 text-[13.5px]"><input v-model="nu.roles" type="checkbox" :value="r" /> {{ roleLabel(r) }}</label></div>
        </fieldset>
        <div v-if="nu.roles.some((r) => (AUTHORITY_ROLES as string[]).includes(r))"><label class="label" for="nu-basis">Designation basis</label><input id="nu-basis" v-model="nu.role_basis" class="input" /></div>
        <ErrorBox :error="error" />
        <button class="btn btn-primary" :disabled="busy || !nu.email || !nu.full_name || !nu.roles.length">Create account</button>
      </form>
    </UiDialog>
  </div>
</template>
