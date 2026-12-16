<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import { ROLE_LABEL, type ProviderRole } from '@bsp/shared';
import { useSession } from '../stores/session';

const s = useSession();
const router = useRouter();
const current = ref('');
const next = ref('');
const confirm = ref('');
const { busy, error, run } = useAction();
const initials = computed(() => (s.me?.full_name ?? '').split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase()).join(''));
const roles = computed(() => (s.me?.roles ?? []).map((r) => ROLE_LABEL[r as ProviderRole] ?? r.replace(/_/g, ' ')));
const longEnough = computed(() => next.value.length >= 10);
const matches = computed(() => !!confirm.value && next.value === confirm.value);
async function submit() {
  if (next.value !== confirm.value) {
    error.value = 'The new passwords do not match';
    return;
  }
  if (await run(() => api.post('/change-password', { current_password: current.value, new_password: next.value }))) {
    await s.load();
    await router.push('/app');
  }
}
</script>
<template>
  <div class="mx-auto max-w-4xl">
    <PageHeader title="Profile & password" />
    <section class="pf-card mb-5" aria-label="Your profile">
      <div class="flex flex-wrap items-center gap-4 px-5 py-5 sm:px-6">
        <span class="grid size-14 shrink-0 place-items-center rounded-full bg-accent-soft text-[18px] font-semibold text-accent-ink" aria-hidden="true">{{ initials }}</span>
        <div class="min-w-0 flex-1">
          <p class="text-[17px] font-semibold text-ink">{{ s.me?.full_name }}</p>
          <p class="text-[13px] break-all text-ink-3">{{ s.me?.email }}</p>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <span v-for="r in roles" :key="r" class="tag">{{ r }}</span>
        </div>
      </div>
      <dl class="grid border-t border-line sm:grid-cols-2">
        <div class="px-5 py-3.5 sm:px-6"><dt class="text-[12px] text-ink-3">Name</dt><dd class="text-[13.5px] text-ink">{{ s.me?.full_name }}</dd></div>
        <div class="border-t border-line px-5 py-3.5 sm:border-t-0 sm:border-l sm:px-6"><dt class="text-[12px] text-ink-3">Sign-in e-mail</dt><dd class="text-[13.5px] break-all text-ink">{{ s.me?.email }}</dd></div>
      </dl>
    </section>

    <form class="pf-card grid md:grid-cols-[16rem_minmax(0,1fr)]" @submit.prevent="submit">
      <div class="border-b border-line px-5 py-5 sm:px-6 md:border-r md:border-b-0">
        <span class="mb-3 grid size-9 place-items-center rounded-[0.625rem] bg-accent-soft text-accent-ink"><NavIcon name="key" :size="17" /></span>
        <h2 class="text-[15px] font-semibold text-ink">Change password</h2>
        <p class="mt-1 text-[13px] text-ink-3">Choose one you do not use for any other account.</p>
        <ul class="mt-4 space-y-1.5 text-[12.5px]">
          <li class="flex items-center gap-2" :class="longEnough ? 'text-ok' : 'text-ink-3'"><NavIcon :name="longEnough ? 'check' : 'info'" :size="14" />At least 10 characters</li>
          <li class="flex items-center gap-2" :class="matches ? 'text-ok' : 'text-ink-3'"><NavIcon :name="matches ? 'check' : 'info'" :size="14" />Both new entries match</li>
        </ul>
      </div>
      <div class="space-y-4 px-5 py-5 sm:px-6">
        <p v-if="s.me?.must_change_password" class="callout callout-warn">You signed in with a temporary password. Choose your own password to continue.</p>
        <div><label class="label" for="pw-current">Current password</label><input id="pw-current" v-model="current" type="password" class="input" autocomplete="current-password" required /></div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div><label class="label" for="pw-new">New password (at least 10 characters)</label><input id="pw-new" v-model="next" type="password" class="input" autocomplete="new-password" required minlength="10" /></div>
          <div><label class="label" for="pw-repeat">Repeat new password</label><input id="pw-repeat" v-model="confirm" type="password" class="input" autocomplete="new-password" required /></div>
        </div>
        <ErrorBox :error="error" />
        <div class="flex justify-end border-t border-line pt-4">
          <button class="btn btn-primary" :disabled="busy">Save password</button>
        </div>
      </div>
    </form>
  </div>
</template>

<style scoped>
.pf-card { overflow: hidden; border-radius: 0.75rem; border: 1px solid var(--color-line); background: var(--color-surface); box-shadow: var(--shadow-card); }
</style>
