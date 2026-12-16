<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import PublicFrame from '../components/PublicFrame.vue';
import FormWizard, { type WizardStep } from '../components/site/FormWizard.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date } from '@bsp/ui/format';

/*
 * Training registration (no account), in three steps. An individual registers one participant; an
 * organization can register several. Server checks: consent, honeypot, fill time, idempotency, rate
 * limit, one live seat per e-mail per session. Submitting is NOT a confirmed seat, payment,
 * attendance or certificate; the confirmation page and e-mail say so.
 */
const route = useRoute();
const router = useRouter();
const id = String(route.params.id);
const { busy, error, run } = useAction();
const session = ref<any | null>(null);
const missing = ref(false);
const startedAt = ref(Date.now());
const idempotencyKey = crypto.randomUUID();
const blank = () => ({ full_name: '', email: '', profession: '' });
const f = reactive({ booking_type: 'individual' as 'individual' | 'organization', organization_name: '', contact_name: '', contact_email: '', contact_phone: '', notes: '', website: '', participants: [blank()] });
const consent = ref(false);
const wizard = ref<InstanceType<typeof FormWizard> | null>(null);

onMounted(async () => {
  try {
    const r = await api.get(`/public/training/${id}`);
    session.value = r.session;
    startedAt.value = r.server_time;
  } catch {
    missing.value = true;
  }
});
const steps: WizardStep[] = [
  { key: 'who', label: 'Who is registering', title: 'Who is registering?', hint: 'Yourself, or participants from your organization. We send updates to the contact e-mail.' },
  { key: 'people', label: 'Participants', title: 'Participants', hint: 'Each participant needs their own e-mail address; it identifies their seat.' },
  { key: 'review', label: 'Review & send', title: 'Check and send', hint: 'Sending registers your interest. The training team confirms seats separately.' },
];
const mode = (m: string) => ({ in_person: 'In person', online: 'Online', hybrid: 'In person and online' })[m] ?? m;
const tooMany = computed(() => session.value && f.participants.length > session.value.seats_left);
function setType(t: 'individual' | 'organization') {
  f.booking_type = t;
  if (t === 'individual') f.participants.splice(1);
}
function validate(key: string): string | null {
  if (key === 'people') {
    const emails = f.participants.map((p) => p.email.trim().toLowerCase());
    if (new Set(emails).size !== emails.length) return 'Each participant needs their own e-mail address.';
  }
  return null;
}
async function submit() {
  let out: { reference: string; status: string } | null = null;
  const ok = await run(async () => {
    const people = f.booking_type === 'individual' ? [{ ...f.participants[0]!, full_name: f.participants[0]!.full_name || f.contact_name, email: f.participants[0]!.email || f.contact_email }] : f.participants;
    out = await api.post(`/public/training/${id}/register`, { ...f, participants: people, idempotency_key: idempotencyKey, form_started_at: startedAt.value, consent: consent.value });
  });
  if (ok && out) await router.replace({ name: 'public-submitted', query: { ref: (out as any).reference, kind: 'training', status: (out as any).status } });
}
</script>

<template>
  <PublicFrame eyebrow="Training registration" :title="session ? session.title : missing ? 'Session not found' : 'Training session'" :lead="session ? `${date(session.starts_on)}${session.ends_on !== session.starts_on ? ' – ' + date(session.ends_on) : ''} · ${mode(session.delivery_mode)}${session.venue ? ' · ' + session.venue : ''}` : undefined">
    <div v-if="missing" class="px-6 py-8 sm:px-10">
      <p class="text-[14.5px]">This session is not available. <RouterLink to="/training" class="site-link">See open sessions</RouterLink>.</p>
    </div>
    <div v-else-if="!session" class="px-6 py-8 text-[14.5px] text-[var(--site-muted)] sm:px-10" aria-live="polite">Loading…</div>
    <div v-else-if="!session.registration_open" class="px-6 py-8 sm:px-10">
      <p class="text-[15px] font-semibold text-[var(--site-dark)]">Registration for this session is closed.</p>
      <p class="mt-2 text-[14.5px] text-[var(--site-muted)]"><RouterLink to="/training" class="site-link">See other sessions</RouterLink> or <RouterLink to="/contact" class="site-link">contact us</RouterLink>.</p>
    </div>
    <FormWizard v-else ref="wizard" :steps="steps" :busy="busy" submit-label="Send registration" :can-submit="consent" :validate="validate" @submit="submit">
      <template #who>
        <fieldset>
          <legend class="sr-only">Registration type</legend>
          <div class="grid gap-3 md:grid-cols-2">
            <label class="site-choice"><input type="radio" name="btype" :checked="f.booking_type === 'individual'" @change="setType('individual')" /><span><span class="block text-[14.5px] font-semibold text-[var(--site-dark)]">Myself</span><span class="block text-[13px] text-[var(--site-muted)]">An individual professional, one seat.</span></span></label>
            <label class="site-choice"><input type="radio" name="btype" :checked="f.booking_type === 'organization'" @change="setType('organization')" /><span><span class="block text-[14.5px] font-semibold text-[var(--site-dark)]">My organization</span><span class="block text-[13px] text-[var(--site-muted)]">Several participants from one hospital, clinic or company.</span></span></label>
          </div>
        </fieldset>
        <div class="mt-6 grid gap-5 md:grid-cols-2">
          <div v-if="f.booking_type === 'organization'" class="md:col-span-2"><label class="site-label" for="t-org">Organization</label><input id="t-org" v-model="f.organization_name" class="site-input" required maxlength="200" autocomplete="organization" /></div>
          <div><label class="site-label" for="t-cn">{{ f.booking_type === 'organization' ? 'Contact person' : 'Your name' }}</label><input id="t-cn" v-model="f.contact_name" class="site-input" required maxlength="200" autocomplete="name" /></div>
          <div><label class="site-label" for="t-ce">E-mail</label><input id="t-ce" v-model="f.contact_email" class="site-input" type="email" required maxlength="200" autocomplete="email" /></div>
          <div><label class="site-label" for="t-ph">Phone <span class="opt">(optional)</span></label><input id="t-ph" v-model="f.contact_phone" class="site-input" maxlength="50" autocomplete="tel" inputmode="tel" /></div>
        </div>
      </template>

      <template #people>
        <ol class="space-y-4">
          <li v-for="(p, i) in f.participants" :key="i" class="border border-[var(--site-line)] bg-[var(--site-canvas)] p-4">
            <div class="flex items-center justify-between">
              <p class="text-[13px] font-bold tracking-[0.08em] text-[var(--site-dark)] uppercase">Participant {{ i + 1 }}</p>
              <button v-if="f.participants.length > 1" type="button" class="text-[13px] font-semibold text-[#b42318] hover:underline" @click="f.participants.splice(i, 1)">Remove<span class="sr-only"> participant {{ i + 1 }}</span></button>
            </div>
            <div class="mt-3 grid gap-4 sm:grid-cols-3">
              <div><label class="site-label" :for="`p-n-${i}`">Full name</label><input :id="`p-n-${i}`" v-model="p.full_name" class="site-input" :required="f.booking_type === 'organization'" maxlength="200" :placeholder="f.booking_type === 'individual' ? f.contact_name : ''" /></div>
              <div><label class="site-label" :for="`p-e-${i}`">E-mail</label><input :id="`p-e-${i}`" v-model="p.email" class="site-input" type="email" :required="f.booking_type === 'organization'" maxlength="200" :placeholder="f.booking_type === 'individual' ? f.contact_email : ''" /></div>
              <div><label class="site-label" :for="`p-p-${i}`">Profession <span class="opt">(optional)</span></label><input :id="`p-p-${i}`" v-model="p.profession" class="site-input" maxlength="200" placeholder="e.g. Biomedical engineer" /></div>
            </div>
          </li>
        </ol>
        <button v-if="f.booking_type === 'organization'" type="button" class="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 border border-dashed border-[var(--site-green)]/60 px-4 text-[13.5px] font-semibold text-[var(--site-green)] hover:bg-[var(--site-green-soft)] disabled:opacity-50" :disabled="f.participants.length >= 50" @click="f.participants.push(blank())">Add participant</button>
        <p v-if="tooMany" class="mt-4 bg-[#fff6e0] px-3.5 py-2.5 text-[13.5px] text-[#7a4b00]" role="status">Only {{ session.seats_left }} seat(s) are open. You can still send this registration; it will go on the waitlist.</p>
      </template>

      <template #review>
        <dl class="grid gap-px overflow-hidden border border-[var(--site-line)] bg-[var(--site-line)] text-[14px] sm:grid-cols-2">
          <div class="bg-white p-4"><dt class="text-[12px] font-bold tracking-[0.08em] uppercase">Session</dt><dd class="mt-1">{{ session.title }} · {{ date(session.starts_on) }}</dd></div>
          <div class="bg-white p-4"><dt class="text-[12px] font-bold tracking-[0.08em] uppercase">Contact</dt><dd class="mt-1">{{ f.contact_name }} · {{ f.contact_email }}<span v-if="f.organization_name"> · {{ f.organization_name }}</span></dd></div>
          <div class="bg-white p-4 sm:col-span-2"><dt class="text-[12px] font-bold tracking-[0.08em] uppercase">Participants</dt><dd class="mt-1">{{ f.participants.map((p) => p.full_name || f.contact_name).join(', ') }}</dd></div>
        </dl>
        <p v-if="session.fee_text" class="mt-4 text-[14px]"><strong>Fees:</strong> {{ session.fee_text }}</p>
        <div><label class="site-label mt-5" for="t-notes">Notes <span class="opt">(optional)</span></label><textarea id="t-notes" v-model="f.notes" class="site-input" rows="2" maxlength="2000" /></div>
        <div aria-hidden="true" style="position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden"><label for="t-website">Website</label><input id="t-website" v-model="f.website" tabindex="-1" autocomplete="off" /></div>
        <label class="site-choice mt-5"><input v-model="consent" type="checkbox" required /><span class="text-[14px]">I agree that the provider may use these details for this registration and contact the participants about it.</span></label>
      </template>

      <template #after>
        <p v-if="error" class="mb-4 border border-[#b42318]/25 bg-[#fdecea] px-3.5 py-2.5 text-[13.5px] text-[#8a1c12]" role="alert">{{ error }}</p>
      </template>
    </FormWizard>

    <template v-if="session" #aside>
      <div class="border border-[var(--site-line)] bg-white p-7 text-[14px] leading-relaxed">
        <h2 class="text-[13px] font-bold tracking-[0.12em] text-[var(--site-dark)] uppercase">About this session</h2>
        <p v-if="session.description" class="mt-3">{{ session.description }}</p>
        <p v-if="session.audience" class="mt-3"><strong>For:</strong> {{ session.audience }}</p>
        <p v-if="session.prerequisites" class="mt-2"><strong>Before you come:</strong> {{ session.prerequisites }}</p>
        <p class="mt-3 text-[var(--site-muted)]">{{ session.seats_left }} of {{ session.capacity }} seats open · register by {{ date(session.registration_deadline) }}</p>
      </div>
    </template>
  </PublicFrame>
</template>
