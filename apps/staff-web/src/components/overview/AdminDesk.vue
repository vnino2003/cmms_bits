<script setup lang="ts">
import { ROLE_LABEL, type ProviderRole } from '@bsp/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { dateTime } from '@bsp/ui/format';
import { actionLabel } from '../../lib/history';

/*
 * System admin overview (docs/29 §3.6): access and system tasks, not service work. Everything is read
 * from the admin endpoints the Staff and Audit pages already use; nothing is estimated.
 */
const users = ref<any[] | null>(null);
const audit = ref<any[] | null>(null);
const error = ref<string | null>(null);
onMounted(async () => {
  try {
    const [u, a] = await Promise.all([api.get<any>('/admin/users'), api.get<any>('/admin/audit?page_size=10&page=1').catch(() => null)]);
    users.value = u.items;
    audit.value = a?.items ?? null;
  } catch (e) {
    error.value = (e as Error).message;
  }
});
const staff = computed(() => (users.value ?? []).filter((u) => u.kind === 'provider'));
const active = computed(() => staff.value.filter((u) => u.is_active));
const firstPassword = computed(() => active.value.filter((u) => u.must_change_password));
const noRole = computed(() => active.value.filter((u) => !(u.roles ?? []).length));
const retired = computed(() => active.value.filter((u) => (u.roles ?? []).some((r: any) => !['provider_admin', 'coordinator', 'service_manager', 'technician', 'reviewer', 'signatory'].includes(r.role))));
const byRole = computed(() => {
  const order: ProviderRole[] = ['coordinator', 'service_manager', 'technician', 'reviewer', 'signatory', 'provider_admin'];
  return order.map((r) => ({ role: r, label: ROLE_LABEL[r], n: active.value.filter((u) => (u.roles ?? []).some((x: any) => x.role === r)).length }));
});
const tasks = computed(() => [
  { n: firstPassword.value.length, label: 'Accounts that still have to set their own password', to: '/users' },
  { n: noRole.value.length, label: 'Active accounts without a role', to: '/users' },
  { n: retired.value.length, label: 'Accounts on a retired role, to move to one of the six roles', to: '/users' },
]);
</script>

<template>
  <div class="grid items-start gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]" data-admin-desk>
    <section class="panel overflow-hidden" aria-labelledby="acc-h">
      <header class="panel-head items-center">
        <div><h2 id="acc-h" class="panel-title">Staff and access</h2><p class="panel-desc">Accounts that need an administrator.</p></div>
        <RouterLink to="/users" class="btn btn-sm">Open Staff and access</RouterLink>
      </header>
      <p v-if="error" class="px-5 py-3 text-[13.5px] text-bad" role="alert">{{ error }}</p>
      <div v-else-if="!users" class="space-y-2 px-5 py-4"><div class="skeleton h-4 w-2/3 rounded" /><div class="skeleton h-4 w-1/2 rounded" /></div>
      <template v-else>
        <ul class="divide-y divide-line">
          <li v-for="t in tasks" :key="t.label">
            <RouterLink :to="t.to" class="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-canvas">
              <span class="inline-grid min-w-8 place-items-center rounded-md px-1.5 py-0.5 text-[13px] font-semibold tnum" :class="t.n ? 'bg-warn-soft text-warn' : 'bg-sunken text-ink-3'">{{ t.n }}</span>
              <span class="flex-1 text-[13.5px]" :class="t.n ? 'text-ink' : 'text-ink-3'">{{ t.label }}</span>
              <NavIcon name="chevron" :size="15" class="text-ink-3/70" />
            </RouterLink>
          </li>
        </ul>
        <div class="border-t border-line px-5 py-4">
          <p class="mb-2 text-[12px] font-medium text-ink-3">{{ active.length }} active staff accounts, by role</p>
          <dl class="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[13.5px] sm:grid-cols-3">
            <div v-for="r in byRole" :key="r.role" class="flex items-baseline justify-between gap-2"><dt class="text-ink-2">{{ r.label }}</dt><dd class="font-semibold tnum">{{ r.n }}</dd></div>
          </dl>
        </div>
      </template>
    </section>

    <section v-if="audit" class="panel overflow-hidden" aria-labelledby="aud-h">
      <header class="panel-head items-center">
        <div><h2 id="aud-h" class="panel-title">Latest audit entries</h2><p class="panel-desc">Who changed what, most recent first.</p></div>
        <RouterLink to="/audit" class="link text-[13px]">Audit log</RouterLink>
      </header>
      <ol class="divide-y divide-line">
        <li v-for="a in audit.slice(0, 8)" :key="a.id" class="px-5 py-2.5">
          <p class="flex items-baseline justify-between gap-2 text-[12px] text-ink-3"><span class="truncate font-medium text-ink-2">{{ a.actor ?? 'System' }}</span><span class="shrink-0 tnum">{{ dateTime(a.at) }}</span></p>
          <p class="truncate text-[13px] text-ink">{{ actionLabel(a.action) }}<span v-if="a.record_ref" class="font-mono text-ink-3"> · {{ a.record_ref }}</span></p>
        </li>
      </ol>
    </section>
  </div>
</template>
