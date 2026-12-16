<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { staffAppUrl, usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import PublicFrame from '../components/PublicFrame.vue';

/*
 * A former staff address on the public website. The staff application now has its own address.
 * The link uses the CONFIGURED staff origin and only the matched path (no query, no host from the
 * address); there is no automatic redirect. The internal application is never rendered here.
 */
const route = useRoute();
const info = usePublicInfo();
const target = computed(() => staffAppUrl(info.value, route.path));
</script>

<template>
  <PublicFrame eyebrow="Staff application" title="The staff application has moved" lead="This website is now the public website only. Provider staff use the staff application at its own address." :wide="false">
    <div class="p-6 sm:p-8" data-testid="staff-moved">
      <p class="text-[15px] leading-relaxed">Update your bookmark. Your account, records and documents are unchanged.</p>
      <a v-if="target" :href="target" class="site-btn site-btn-primary mt-6">Open the staff application</a>
      <p v-else class="mt-4 text-[14px] text-[var(--site-muted)]">Ask your administrator for the staff application address.</p>
      <p class="mt-6 border-t border-[var(--site-line)] pt-5 text-[13.5px] text-[var(--site-muted)]">Hospitals, clinics and training participants do not need an account: <RouterLink to="/inquiry" class="site-link">request a quote</RouterLink>, <RouterLink to="/training" class="site-link">register for training</RouterLink> or <RouterLink to="/contact" class="site-link">contact us</RouterLink>.</p>
    </div>
  </PublicFrame>
</template>
