<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import PublicFrame from '../components/PublicFrame.vue';

/* Confirmation after a public form. Honest about what happened: received, not decided. */
const route = useRoute();
const reference = computed(() => (typeof route.query.ref === 'string' ? route.query.ref : ''));
const kind = computed(() => (route.query.kind === 'message' ? 'message' : route.query.kind === 'training' ? 'training' : 'inquiry'));
const waitlisted = computed(() => route.query.status === 'waitlisted');
const title = computed(() => ({ inquiry: 'Request received', message: 'Message received', training: 'Registration received' })[kind.value]);
const eyebrow = computed(() => ({ inquiry: 'Request a quote', message: 'Contact us', training: 'Training' })[kind.value]);
</script>
<template>
  <PublicFrame :eyebrow="eyebrow" :title="title" :wide="false">
    <div class="px-6 py-8 sm:px-10">
      <span class="pop flex size-14 items-center justify-center rounded-full bg-[var(--site-green)] text-white ring-8 ring-[var(--site-green-soft)]" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>
      </span>
      <p class="mt-6 text-[14px] text-[var(--site-muted)]">Your reference number</p>
      <p class="mt-1.5 inline-block border border-dashed border-[#c8d0cb] bg-[var(--site-canvas)] px-4 py-2 font-mono text-[26px] font-semibold tracking-wide text-[var(--site-dark)]" data-testid="reference">{{ reference || '—' }}</p>
      <p class="mt-5 text-[14.5px] leading-relaxed">
        Keep this number and quote it when we contact you. This page does not show what you submitted. If company e-mail is set up, an acknowledgment is also sent to the address you gave; your reference stays valid either way.
      </p>
      <p v-if="kind === 'inquiry'" class="mt-3 text-[14.5px] leading-relaxed text-[var(--site-muted)]">
        Our team reviews the details and may ask questions before preparing a quotation. A request is not an order: no work is scheduled or charged until your organization authorizes a quotation or contract.
      </p>
      <p v-else-if="kind === 'message'" class="mt-3 text-[14.5px] leading-relaxed text-[var(--site-muted)]">Our team reads every message and replies by e-mail or phone.</p>
      <p v-else class="mt-3 text-[14.5px] leading-relaxed text-[var(--site-muted)]">
        <template v-if="waitlisted">The session had fewer open seats than the participants you registered, so this registration is on the <strong>waitlist</strong>. We will tell you if seats open.</template>
        <template v-else>Your seat is <strong>not yet confirmed</strong>. The training team reviews each registration and sends a separate confirmation.</template>
        Payment, attendance and any certificate of completion are handled separately.
      </p>
      <div class="mt-8 flex flex-col gap-3 sm:flex-row">
        <RouterLink class="site-btn site-btn-primary" to="/">Back to home</RouterLink>
        <RouterLink v-if="kind === 'training'" class="site-btn site-btn-outline" to="/training">Other sessions</RouterLink>
        <RouterLink v-else class="site-btn site-btn-outline" to="/inquiry">New request</RouterLink>
      </div>
    </div>
  </PublicFrame>
</template>
