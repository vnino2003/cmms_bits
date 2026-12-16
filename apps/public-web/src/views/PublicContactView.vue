<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import PublicFrame from '../components/PublicFrame.vue';
import { usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Public contact message (no account). It becomes one "general" record in the same internal inbox as
 * quotation requests (docs/09 §2), with the same server checks (timing, honeypot, rate limit, idempotency).
 */
const router = useRouter();
const info = usePublicInfo();
const { busy, error, run } = useAction();
const startedAt = ref(Date.now());
const idempotencyKey = crypto.randomUUID();
const topics = ['A quotation or a job in progress', 'Documents or certificates', 'Training', 'Something else'];
const f = reactive({ organization_name: '', contact_name: '', contact_position: '', contact_email: '', contact_phone: '', topic: topics[0]!, message: '', website: '' });
const consent = ref(false);
const contactLine = computed(() => [info.value?.provider_contact, info.value?.provider_address].filter(Boolean));
onMounted(async () => {
  try {
    startedAt.value = (await api.get('/public/info')).server_time;
  } catch {
    /* keep the local time */
  }
});
async function submit() {
  let reference = '';
  const ok = await run(async () => {
    reference = (
      await api.post('/public/inquiries', {
        kind: 'general',
        organization_name: f.organization_name,
        contact_name: f.contact_name,
        contact_position: f.contact_position,
        contact_email: f.contact_email,
        contact_phone: f.contact_phone,
        message: `[${f.topic}] ${f.message}`,
        lines: [],
        website: f.website,
        idempotency_key: idempotencyKey,
        form_started_at: startedAt.value,
      })
    ).reference;
  });
  if (ok) await router.replace({ name: 'public-submitted', query: { ref: reference, kind: 'message' } });
}
</script>
<template>
  <PublicFrame eyebrow="Contact us" title="Send us a message" lead="Questions about a quotation, a job, documents or training. No account is needed; we reply by e-mail or phone.">
    <form class="grid gap-5 px-6 py-8 sm:px-10 md:grid-cols-2" novalidate :aria-busy="busy" @submit.prevent="($event.target as HTMLFormElement).reportValidity() && consent && submit()">
      <div class="md:col-span-2"><label class="site-label" for="c-org">Organization</label><input id="c-org" v-model="f.organization_name" class="site-input" required maxlength="200" autocomplete="organization" placeholder="Hospital, clinic or company, or “Individual”" /></div>
      <div><label class="site-label" for="c-name">Your name</label><input id="c-name" v-model="f.contact_name" class="site-input" required maxlength="200" autocomplete="name" /></div>
      <div><label class="site-label" for="c-pos">Position <span class="opt">(optional)</span></label><input id="c-pos" v-model="f.contact_position" class="site-input" maxlength="200" autocomplete="organization-title" /></div>
      <div><label class="site-label" for="c-email">E-mail</label><input id="c-email" v-model="f.contact_email" class="site-input" type="email" required maxlength="200" autocomplete="email" /></div>
      <div><label class="site-label" for="c-phone">Phone <span class="opt">(optional)</span></label><input id="c-phone" v-model="f.contact_phone" class="site-input" maxlength="50" autocomplete="tel" inputmode="tel" /></div>
      <fieldset class="md:col-span-2">
        <legend class="site-label">What is it about?</legend>
        <div class="grid gap-2.5 sm:grid-cols-2">
          <label v-for="t in topics" :key="t" class="site-choice"><input v-model="f.topic" type="radio" name="topic" :value="t" /><span class="text-[14px]">{{ t }}</span></label>
        </div>
      </fieldset>
      <div class="md:col-span-2">
        <label class="site-label" for="c-msg">Message</label>
        <textarea id="c-msg" v-model="f.message" class="site-input" rows="5" required minlength="5" maxlength="3900" />
        <p class="site-help">If it concerns a job or document, include its number. Do not include patient information.</p>
      </div>
      <div aria-hidden="true" style="position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden">
        <label for="c-website">Website</label><input id="c-website" v-model="f.website" tabindex="-1" autocomplete="off" />
      </div>
      <label class="site-choice md:col-span-2"><input v-model="consent" type="checkbox" required /><span class="text-[14px]">I agree that the provider may use these details to reply to this message.</span></label>
      <p v-if="error" class="border border-[#b42318]/25 bg-[#fdecea] px-3.5 py-2.5 text-[13.5px] text-[#8a1c12] md:col-span-2" role="alert">{{ error }}</p>
      <div class="md:col-span-2"><button type="submit" class="site-btn site-btn-primary min-h-12!" :disabled="busy || !consent">{{ busy ? 'Sending…' : 'Send message' }}</button></div>
    </form>
    <template #aside>
      <div class="border border-[var(--site-line)] bg-white p-7">
        <h2 class="text-[13px] font-bold tracking-[0.12em] text-[var(--site-dark)] uppercase">Other ways</h2>
        <ul class="mt-4 space-y-3 text-[14px] leading-relaxed">
          <li><RouterLink to="/inquiry" class="site-link">Request a quote</RouterLink> for equipment service.</li>
          <li><RouterLink to="/training" class="site-link">Register for training</RouterLink>.</li>
          <li v-for="l in contactLine" :key="l" class="text-[var(--site-muted)]">{{ l }}</li>
        </ul>
      </div>
    </template>
  </PublicFrame>
</template>
