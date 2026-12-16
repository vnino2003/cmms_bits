<script setup lang="ts">
import { computed } from 'vue';
import SiteWordmark from '@bsp/ui/site/SiteWordmark.vue';
import { publicSiteUrl, usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import '@bsp/ui/site/site.css';
import { useSession } from '../stores/session';
import { STAFF_LOGIN, WORKSPACE_HOME } from '../lib/signin';

/*
 * Staff app: unknown address, or a public-website address.
 * Links go to fixed paths on configured origins only; nothing from the address is reused.
 */
const props = defineProps<{ kind: 'not-found' | 'public-site' }>();
const s = useSession();
const info = usePublicInfo();
const site = computed(() => publicSiteUrl(info.value, '/'));
const copy = computed(() =>
  props.kind === 'public-site'
    ? { title: 'This page is on the public website', body: 'Quotation requests, contact and training registration are on the public website, not in the staff application.' }
    : { title: 'Page not found', body: 'This address does not exist in the staff application. Check the link, or go back to the workspace.' },
);
</script>

<template>
  <div class="site flex min-h-dvh flex-col">
    <header class="border-b border-[var(--site-line)] px-5 py-4 sm:px-8"><SiteWordmark /></header>
    <main class="flex flex-1 items-center justify-center px-5 py-12" :data-testid="`staff-${kind}`">
      <div class="page-enter w-full max-w-[480px]">
        <p class="site-kicker">Staff application</p>
        <h1 class="mt-3 text-[28px] leading-tight font-semibold tracking-[-0.03em] text-[var(--site-dark)]">{{ copy.title }}</h1>
        <p class="mt-3 text-[15px] leading-relaxed">{{ copy.body }}</p>
        <div class="mt-7 flex flex-wrap gap-3">
          <RouterLink :to="s.me ? WORKSPACE_HOME : STAFF_LOGIN" class="site-btn site-btn-primary">{{ s.me ? 'Go to workspace' : 'Staff sign-in' }}</RouterLink>
          <a v-if="site && kind !== 'not-found'" :href="site" class="site-btn site-btn-outline">Open the public website</a>
        </div>
      </div>
    </main>
  </div>
</template>
