<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';
import PublicFrame from '../components/PublicFrame.vue';
import { date } from '@bsp/ui/format';

/* Public training calendar: open and upcoming sessions with seats left (no participant data). */
interface Session { id: string; code: string; title: string; description: string; audience: string; starts_on: string; ends_on: string; schedule_text: string; venue: string; delivery_mode: string; seats_left: number; capacity: number; registration_deadline: string; registration_open: boolean; status: string }
const items = ref<Session[] | null>(null);
const failed = ref(false);
onMounted(async () => {
  try {
    items.value = (await api.get<{ items: Session[] }>('/public/training')).items;
  } catch {
    failed.value = true;
  }
});
const mode = (m: string) => ({ in_person: 'In person', online: 'Online', hybrid: 'In person and online' })[m] ?? m;
</script>
<template>
  <PublicFrame eyebrow="Training" title="Training sessions" lead="Scheduled sessions for healthcare professionals and organizations. Register yourself, or several participants from your organization; no account is needed.">
    <div class="px-6 py-6 sm:px-10 sm:py-8">
      <p v-if="failed" class="text-[14.5px]" role="alert">The session list could not be loaded. Please try again, or <RouterLink to="/contact" class="site-link">contact us</RouterLink>.</p>
      <p v-else-if="!items" class="text-[14.5px] text-[var(--site-muted)]" aria-live="polite">Loading sessions…</p>
      <div v-else-if="!items.length" class="text-[14.5px] leading-relaxed">
        <p class="font-semibold text-[var(--site-dark)]">No sessions are open for registration right now.</p>
        <p class="mt-2 text-[var(--site-muted)]">For upcoming dates or customized training for your organization, <RouterLink to="/contact" class="site-link">send us a message</RouterLink>.</p>
      </div>
      <ul v-else class="border-b border-[var(--site-line)]" data-testid="training-list">
        <li v-for="s in items" :key="s.id" class="site-row py-8 first:border-t-0 first:pt-2">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="text-[12px] font-semibold tracking-[0.12em] text-[var(--site-green)] uppercase">{{ s.code }} · {{ mode(s.delivery_mode) }}</p>
              <h2 class="mt-2 text-[22px] font-light tracking-[-0.015em] text-[var(--site-ink)]">{{ s.title }}</h2>
              <p class="mt-1 text-[14px] text-[var(--site-muted)]">
                {{ date(s.starts_on) }}<span v-if="s.ends_on !== s.starts_on"> – {{ date(s.ends_on) }}</span><span v-if="s.schedule_text"> · {{ s.schedule_text }}</span><span v-if="s.venue"> · {{ s.venue }}</span>
              </p>
            </div>
            <span class="site-label-caps px-3 py-1.5 text-[10.5px]!" :class="s.registration_open && s.seats_left > 0 ? 'bg-[var(--site-green-soft)] text-[var(--site-green)]' : 'bg-[var(--site-canvas)] text-[var(--site-muted)]'">
              {{ !s.registration_open ? 'Registration closed' : s.seats_left > 0 ? `${s.seats_left} of ${s.capacity} seats open` : 'Full: waitlist only' }}
            </span>
          </div>
          <p v-if="s.description" class="mt-3 line-clamp-3 text-[14.5px] leading-relaxed">{{ s.description }}</p>
          <div class="mt-4 flex flex-wrap items-center gap-3">
            <RouterLink :to="`/training/${s.id}`" class="site-btn site-btn-primary min-h-11!">{{ s.registration_open ? 'Details & register' : 'Details' }}</RouterLink>
            <span v-if="s.registration_open" class="text-[13px] text-[var(--site-muted)]">Register by {{ date(s.registration_deadline) }}</span>
          </div>
        </li>
      </ul>
    </div>
    <template #aside>
      <div class="border border-[var(--site-line)] bg-white p-7 text-[14px] leading-relaxed">
        <h2 class="text-[13px] font-bold tracking-[0.12em] text-[var(--site-dark)] uppercase">How registration works</h2>
        <ol class="mt-4 list-decimal space-y-2 pl-5">
          <li>You register and get a reference number.</li>
          <li>The training team reviews it and confirms your seat by e-mail, or puts you on the waitlist.</li>
          <li>Payment, attendance and any certificate of completion are handled separately.</li>
        </ol>
      </div>
    </template>
  </PublicFrame>
</template>
