<script setup lang="ts">
import DemoBanner from '../components/DemoBanner.vue';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SiteWordmark from '@bsp/ui/site/SiteWordmark.vue';
import { providerLabel, publicSiteUrl, usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import '@bsp/ui/site/site.css';
import { safeNext } from '../lib/signin';
import { useSession } from '../stores/session';

/*
 * Staff sign-in: the only login. Any other account is refused by the server exactly like a wrong
 * password. The return URL is validated by safeNext() before use.
 */
const s = useSession();
const route = useRoute();
const router = useRouter();
const info = usePublicInfo();
const name = computed(() => providerLabel(info.value));
/** Public website pages live on the public origin (a separate app); links are built from server config only. */
const pub = (path: string) => publicSiteUrl(info.value, path);
/** False when this deployment has no public website (client demo): its links are not shown. */
const hasPublic = computed(() => !!pub('/'));
/* What the workspace actually does (no claims beyond the system's own behaviour). */
const features = ['Inquiries, quotations and correspondence in one inbox', 'Technical review before signatory release', 'Signed service sheets reviewed before closure', 'Training sessions, registrations and attendance'];

const email = ref('');
const password = ref('');
const showPassword = ref(false);
const error = ref<string | null>(null);
const busy = ref(false);
const emailInput = ref<HTMLInputElement | null>(null);

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    await s.login(email.value, password.value);
    // Forced password change is handled by the router guard on the next navigation.
    await router.replace(s.me?.must_change_password ? { name: 'change-password' } : safeNext(route.query.next));
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => emailInput.value?.focus());
</script>

<template>
  <DemoBanner />
  <div class="site grid min-h-dvh bg-white lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
    <!-- Brand panel (decorative copy only; hidden on small screens to keep the form first) -->
    <aside class="on-dark site-pegboard relative isolate hidden flex-col justify-between gap-12 overflow-hidden p-12 text-white lg:flex xl:p-16" aria-label="About this sign-in">
      <div class="site-glow -z-10" aria-hidden="true" />
      <a :href="pub('/')" class="site-fade self-start" aria-label="Home"><SiteWordmark light /></a>
      <div class="max-w-lg">
        <p class="site-kicker site-fade" style="--d: 0.1s">Internal workspace</p>
        <p class="mt-7 text-[34px] leading-[1.15] font-light tracking-[-0.02em] xl:text-[40px]">
          <span class="site-rise" :class="{ invisible: !info }"><span style="--d: 0.18s">Operations, technical work, review and issuance for <strong class="font-semibold text-[var(--site-green-bright)]">{{ name }}</strong> staff.</span></span>
        </p>
        <p class="site-fade mt-7 text-[15px] leading-[1.8] text-white/65" style="--d: 0.6s">
          What you see depends on the responsibilities assigned to your account. One sign-in; your roles decide the rest.
        </p>
        <ol class="site-fade mt-10 border-t border-white/12" style="--d: 0.75s">
          <li v-for="(f, i) in features" :key="f" class="flex items-baseline gap-5 border-b border-white/12 py-3.5 text-[14px] text-white/80">
            <span class="text-[11px] font-semibold tracking-[0.18em] text-[var(--site-green-bright)] tnum" aria-hidden="true">{{ String(i + 1).padStart(2, '0') }}</span>{{ f }}
          </li>
        </ol>
      </div>
      <p class="site-fade text-[11.5px] font-semibold tracking-[0.16em] text-white/45 uppercase" style="--d: 0.9s">Do not enter patient information in this system.</p>
    </aside>

    <div class="flex min-h-dvh flex-col">
      <header class="flex items-center justify-between gap-4 border-b border-[var(--site-line)] px-5 py-4 sm:px-10 lg:border-0 lg:py-8">
        <a :href="pub('/')" class="lg:invisible" aria-label="Home"><SiteWordmark /></a>
        <a v-if="hasPublic" :href="pub('/')" class="site-arrow-link group text-[var(--site-muted)]! hover:text-[var(--site-ink)]!">
          <svg class="arr rotate-180" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
          Public website
        </a>
      </header>

      <main class="flex flex-1 items-center justify-center px-5 py-12 sm:px-10" aria-labelledby="staff-login-title">
        <div class="site-fade w-full max-w-[420px]" style="--d: 0.15s">
          <p class="site-kicker">Provider staff</p>
          <h1 id="staff-login-title" class="mt-5 text-[38px] leading-tight font-light tracking-[-0.02em] text-[var(--site-ink)]">Staff sign-in</h1>
          <!-- The company name, never a placeholder: hidden (space kept) until the public info has loaded. -->
          <p class="mt-3 text-[15px] leading-relaxed text-[var(--site-muted)]" :class="{ invisible: !info }">
            For {{ name }} personnel only.
          </p>

          <form class="mt-10 flex flex-col gap-6" novalidate :aria-busy="busy" @submit.prevent="submit">
            <div>
              <label for="staff-email" class="site-label">Email</label>
              <input id="staff-email" ref="emailInput" v-model="email" class="site-input" type="email" autocomplete="username" inputmode="email" autocapitalize="none" :spellcheck="false" required />
            </div>
            <div>
              <label for="staff-password" class="site-label">Password</label>
              <div class="relative">
                <input id="staff-password" v-model="password" class="site-input pr-20" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" required />
                <button type="button" class="absolute inset-y-1.5 right-1.5 px-3 text-[11px] font-semibold tracking-[0.14em] text-[var(--site-muted)] uppercase transition-colors hover:text-[var(--site-ink)]" :aria-pressed="showPassword" @click="showPassword = !showPassword">
                  {{ showPassword ? 'Hide' : 'Show' }}
                </button>
              </div>
            </div>

            <div v-if="error" class="border-l-2 border-[#b42318] bg-[#fdecea] px-4 py-3 text-[13.5px] text-[#8a1c12]" role="alert">
              <p>{{ error }}</p>
            </div>

            <button type="submit" class="site-btn site-btn-primary mt-1 w-full" :disabled="busy" :aria-busy="busy || undefined">
              {{ busy ? 'Signing in…' : 'Sign in' }}
              <svg v-if="!busy" class="arr" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
            </button>
          </form>

          <div class="mt-10 space-y-3 border-t border-[var(--site-line)] pt-6 text-[13.5px] leading-[1.75]">
            <p class="text-[var(--site-ink)]">Staff accounts are created by the provider administrator. There is no self-registration.</p>
            <p class="text-[var(--site-muted)]">Forgot your password or locked out? Ask your administrator. They can set a temporary password, which you change when you next sign in. There is no e-mail reset.</p>
            <p v-if="hasPublic" class="text-[var(--site-muted)]">Clients and training participants do not sign in. <a class="site-link font-medium!" :href="pub('/inquiry')">Request a quote</a>, <a class="site-link font-medium!" :href="pub('/training')">register for training</a> or <a class="site-link font-medium!" :href="pub('/contact')">contact us</a>.</p>
          </div>
        </div>
      </main>
    </div>
  </div>
</template>
