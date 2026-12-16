<script setup lang="ts">
import { computed } from 'vue';
import { providerLabel, staffAppUrl, usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import SiteWordmark from '@bsp/ui/site/SiteWordmark.vue';

/* Charcoal footer: logo, two link columns, contact details from Settings. Links only; no client data. */
const info = usePublicInfo();
const name = computed(() => providerLabel(info.value));
const year = new Date().getFullYear();
/** Only when the server enables it, and only to the configured staff origin (docs/10). */
const staffLink = computed(() => (info.value?.show_staff_link ? staffAppUrl(info.value, '/staff/login') : undefined));
const linkClass = 'site-nav-link text-white/70 hover:text-white transition-colors';
</script>

<template>
  <footer class="on-dark bg-[var(--site-darker)] text-white/60">
    <div class="mx-auto grid max-w-7xl gap-12 px-5 py-16 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr] lg:py-20">
      <div>
        <SiteWordmark light />
        <p class="mt-7 max-w-sm text-[14px] leading-[1.8]">Calibration, testing, repair, maintenance and training for hospital biomedical equipment. Ask for a quotation or register for training without an account.</p>
        <p v-if="info?.provider_address" class="mt-5 text-[13.5px] leading-relaxed">{{ info.provider_address }}</p>
        <p v-if="info?.provider_contact" class="mt-1 text-[13.5px]">{{ info.provider_contact }}</p>
      </div>
      <nav aria-label="Services">
        <h2 class="site-label-caps text-white">Services</h2>
        <span class="mt-4 block h-px w-8 bg-[var(--site-green)]" aria-hidden="true" />
        <ul class="mt-6 space-y-3 text-[14px]">
          <li><RouterLink :class="linkClass" :to="{ path: '/', hash: '#calibration' }">Calibration and testing</RouterLink></li>
          <li><RouterLink :class="linkClass" :to="{ path: '/', hash: '#repair' }">Repair</RouterLink></li>
          <li><RouterLink :class="linkClass" :to="{ path: '/', hash: '#maintenance' }">Preventive maintenance</RouterLink></li>
          <li><RouterLink :class="linkClass" :to="{ path: '/', hash: '#electrical-safety' }">Electrical safety testing</RouterLink></li>
          <li><RouterLink :class="linkClass" :to="{ path: '/', hash: '#support' }">Technical support</RouterLink></li>
          <li><RouterLink :class="linkClass" to="/training">Training sessions</RouterLink></li>
        </ul>
      </nav>
      <nav aria-label="Get in touch">
        <h2 class="site-label-caps text-white">Get in touch</h2>
        <span class="mt-4 block h-px w-8 bg-[var(--site-green)]" aria-hidden="true" />
        <ul class="mt-6 space-y-3 text-[14px]">
          <li><RouterLink :class="linkClass" to="/inquiry">Request a quote</RouterLink></li>
          <li><RouterLink :class="linkClass" to="/training">Register for training</RouterLink></li>
          <li><RouterLink :class="linkClass" to="/contact">Contact us</RouterLink></li>
          <li v-if="info?.corporate_site_url"><a :class="linkClass" :href="info.corporate_site_url" rel="noopener">Company website</a></li>
        </ul>
      </nav>
    </div>
    <div class="border-t border-white/10">
      <div class="mx-auto flex max-w-7xl flex-col gap-2 px-5 py-6 text-[12px] tracking-[0.02em] sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <p>© {{ year }} {{ name }}</p>
        <p class="flex flex-wrap items-center gap-x-5 gap-y-1">
          <span>Do not send patient information through these forms.</span>
          <a v-if="staffLink" :href="staffLink" class="text-white/50 hover:text-white">Staff access</a>
        </p>
      </div>
    </div>
  </footer>
</template>
