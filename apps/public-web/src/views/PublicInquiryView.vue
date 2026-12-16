<script setup lang="ts">
import { SERVICE_TYPES, SERVICE_TYPE_LABEL } from '@bsp/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import PublicFrame from '../components/PublicFrame.vue';
import FormWizard, { type WizardStep } from '../components/site/FormWizard.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/* Public quotation request / service inquiry, in four steps. No account needed; it becomes ONE record
 * in the provider's internal inbox (docs/09), with an acknowledgment e-mail when company e-mail is set up. Nothing is shown back except a reference number. The payload and the server checks
 * (timing, honeypot, rate limit, idempotency) are unchanged. */
const router = useRouter();
const { busy, error, run } = useAction();
const startedAt = ref(Date.now());
const idempotencyKey = crypto.randomUUID(); // same key on a double click or retry → one record
const blankLine = () => ({ service_type: 'calibration', equipment_description: '', manufacturer: '', model: '', serial_no: '', qty: 1, problem: '' });
const f = reactive({
  organization_name: '',
  site_name: '',
  address: '',
  contact_name: '',
  contact_position: '',
  contact_email: '',
  contact_phone: '',
  preferred_location: 'either',
  preferred_schedule: '',
  message: '',
  website: '',
  lines: [blankLine()],
});
const files = ref<File[]>([]);
const consent = ref(false);
onMounted(async () => {
  try {
    startedAt.value = (await api.get('/public/info')).server_time;
  } catch {
    /* keep the local time */
  }
});
const pick = (e: Event) => (files.value = Array.from((e.target as HTMLInputElement).files ?? []).slice(0, 3));

const steps: WizardStep[] = [
  { key: 'org', label: 'Your organization', title: 'Who is asking?', hint: 'Your hospital, clinic or company and how we can reach you. Our team verifies these details with you before anything is scheduled.' },
  { key: 'equipment', label: 'Equipment', title: 'Which equipment needs service?', hint: 'One line per kind of equipment and service. Serial numbers are not needed for a preliminary quotation; we ask for them later if needed.' },
  { key: 'details', label: 'Location & schedule', title: 'Where and when?', hint: 'Tell us your preferences. The quotation states the agreed location for every line.' },
  { key: 'review', label: 'Review & send', title: 'Check and send', hint: 'A quotation request is not an order. Nothing is charged or scheduled until your organization authorizes a quotation in writing.' },
];
const locations = [
  { value: 'on_site', title: 'At our hospital', text: 'A technician visits on an agreed date.' },
  { value: 'provider_workshop', title: 'At the provider’s laboratory', text: 'Units travel with an intake slip and come back with a return slip.' },
  { value: 'either', title: 'Either / not sure', text: 'Let the provider recommend.' },
];
const locationLabel = computed(() => locations.find((l) => l.value === f.preferred_location)?.title ?? '');
const wizard = ref<InstanceType<typeof FormWizard> | null>(null);
const totalUnits = computed(() => f.lines.reduce((n, l) => n + (Number(l.qty) || 0), 0));
function removeLine(i: number) {
  f.lines.splice(i, 1);
}

async function submit() {
  let reference = '';
  const ok = await run(async () => {
    const fd = new FormData();
    fd.set('payload', JSON.stringify({ ...f, lines: f.lines.map((l) => ({ ...l, qty: Number(l.qty) })), idempotency_key: idempotencyKey, form_started_at: startedAt.value }));
    for (const x of files.value) fd.append('files', x);
    reference = (await api.postForm('/public/inquiries', fd)).reference;
  });
  if (ok) await router.replace({ name: 'public-submitted', query: { ref: reference, kind: 'inquiry' } });
}
</script>

<template>
  <PublicFrame eyebrow="Request a quote" title="Service inquiry and quotation request" lead="Tell us which equipment needs calibration, testing, repair or maintenance. No account is needed, and a quotation request does not authorize chargeable work.">
    <FormWizard ref="wizard" :steps="steps" :busy="busy" submit-label="Send inquiry" :can-submit="consent" @submit="submit">
      <!-- 1. Organization and contact -->
      <template #org>
        <div class="grid gap-5 md:grid-cols-2">
          <div class="md:col-span-2"><label class="site-label" for="org">Hospital, clinic or organization</label><input id="org" v-model="f.organization_name" class="site-input" required maxlength="200" autocomplete="organization" /></div>
          <div><label class="site-label" for="site">Site / building <span class="opt">(optional)</span></label><input id="site" v-model="f.site_name" class="site-input" maxlength="200" /></div>
          <div><label class="site-label" for="addr">Address <span class="opt">(optional)</span></label><input id="addr" v-model="f.address" class="site-input" maxlength="500" autocomplete="street-address" /></div>
          <div><label class="site-label" for="cn">Your name</label><input id="cn" v-model="f.contact_name" class="site-input" required maxlength="200" autocomplete="name" /></div>
          <div><label class="site-label" for="cp">Position <span class="opt">(optional)</span></label><input id="cp" v-model="f.contact_position" class="site-input" maxlength="200" autocomplete="organization-title" /></div>
          <div><label class="site-label" for="ce">Work e-mail</label><input id="ce" v-model="f.contact_email" class="site-input" type="email" required maxlength="200" autocomplete="email" /></div>
          <div><label class="site-label" for="ph">Phone <span class="opt">(optional)</span></label><input id="ph" v-model="f.contact_phone" class="site-input" maxlength="50" autocomplete="tel" inputmode="tel" /></div>
        </div>
      </template>

      <!-- 2. Equipment lines -->
      <template #equipment>
        <ol class="space-y-4">
          <li v-for="(l, i) in f.lines" :key="i" class="overflow-hidden border border-[var(--site-line)] bg-[var(--site-canvas)]">
            <div class="flex items-center justify-between gap-3 border-b border-[var(--site-line)] px-4 py-2.5">
              <p class="text-[13px] font-bold tracking-[0.08em] text-[var(--site-dark)] uppercase">Line {{ i + 1 }}</p>
              <button v-if="f.lines.length > 1" type="button" class="text-[13px] font-semibold text-[#b42318] hover:underline" @click="removeLine(i)">Remove<span class="sr-only"> line {{ i + 1 }}</span></button>
            </div>
            <div class="grid gap-4 p-4 sm:grid-cols-6">
              <div class="sm:col-span-2"><label class="site-label" :for="`svc-${i}`">Service</label><select :id="`svc-${i}`" v-model="l.service_type" class="site-input" :aria-label="`Service for line ${i + 1}`"><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t] }}</option></select></div>
              <div class="sm:col-span-3"><label class="site-label" :for="`eq-${i}`">Equipment</label><input :id="`eq-${i}`" v-model="l.equipment_description" class="site-input" required maxlength="300" placeholder="e.g. Infusion pump" :aria-label="`Equipment for line ${i + 1}`" /></div>
              <div class="sm:col-span-1"><label class="site-label" :for="`qty-${i}`">Quantity</label><input :id="`qty-${i}`" v-model.number="l.qty" class="site-input" type="number" min="1" max="200" required inputmode="numeric" :aria-label="`Quantity for line ${i + 1}`" /></div>
              <div class="sm:col-span-2"><label class="site-label" :for="`br-${i}`">Brand <span class="opt">(optional)</span></label><input :id="`br-${i}`" v-model="l.manufacturer" class="site-input" maxlength="200" :aria-label="`Brand for line ${i + 1}`" /></div>
              <div class="sm:col-span-2"><label class="site-label" :for="`md-${i}`">Model <span class="opt">(optional)</span></label><input :id="`md-${i}`" v-model="l.model" class="site-input" maxlength="200" :aria-label="`Model for line ${i + 1}`" /></div>
              <div class="sm:col-span-2"><label class="site-label" :for="`sn-${i}`">Serial no. <span class="opt">(optional)</span></label><input :id="`sn-${i}`" v-model="l.serial_no" class="site-input" maxlength="100" :aria-label="`Serial for line ${i + 1}`" /></div>
              <div class="sm:col-span-6"><label class="site-label" :for="`pb-${i}`">Problem or notes <span class="opt">(optional)</span></label><input :id="`pb-${i}`" v-model="l.problem" class="site-input" maxlength="1000" placeholder="e.g. Occlusion alarm keeps sounding" :aria-label="`Problem for line ${i + 1}`" /></div>
            </div>
          </li>
        </ol>
        <button type="button" class="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 border border-dashed border-[var(--site-green)]/60 px-4 text-[13.5px] font-semibold text-[var(--site-green)] hover:bg-[var(--site-green-soft)] disabled:opacity-50" :disabled="f.lines.length >= 50" @click="f.lines.push(blankLine())">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Add equipment line
        </button>
      </template>

      <!-- 3. Location, schedule, notes, attachments -->
      <template #details>
        <fieldset>
          <legend class="site-label">Where should the work be done?</legend>
          <div class="grid gap-3 md:grid-cols-3">
            <label v-for="l in locations" :key="l.value" class="site-choice">
              <input v-model="f.preferred_location" type="radio" name="loc" :value="l.value" />
              <span><span class="block text-[14.5px] font-semibold text-[var(--site-dark)]">{{ l.title }}</span><span class="mt-0.5 block text-[13px] text-[var(--site-muted)]">{{ l.text }}</span></span>
            </label>
          </div>
        </fieldset>
        <div class="mt-6 grid gap-5 md:grid-cols-2">
          <div><label class="site-label" for="sch">Preferred schedule <span class="opt">(optional)</span></label><input id="sch" v-model="f.preferred_schedule" class="site-input" maxlength="500" placeholder="e.g. Weekdays in March" /></div>
          <div>
            <label class="site-label" for="files">Attachments <span class="opt">(optional)</span></label>
            <input id="files" type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp" class="site-file" @change="pick" />
            <p class="site-help">Up to 3 PDF or image files, 10 MB each.</p>
          </div>
          <div class="md:col-span-2"><label class="site-label" for="msg">Message <span class="opt">(optional)</span></label><textarea id="msg" v-model="f.message" class="site-input" rows="3" maxlength="4000" /></div>
        </div>
      </template>

      <!-- 4. Review -->
      <template #review>
        <div class="grid gap-px overflow-hidden border border-[var(--site-line)] bg-[var(--site-line)] md:grid-cols-2">
          <section class="bg-white p-5" aria-labelledby="rv-org">
            <div class="flex items-baseline justify-between"><h3 id="rv-org" class="text-[13px] font-bold tracking-[0.08em] uppercase">Hospital and contact</h3><button type="button" class="site-link text-[13px]" @click="wizard?.go(0)">Edit</button></div>
            <p class="mt-2 text-[15px] font-semibold text-[var(--site-dark)]">{{ f.organization_name }}</p>
            <p v-if="f.site_name || f.address" class="text-[14px] text-[var(--site-muted)]">{{ [f.site_name, f.address].filter(Boolean).join(' · ') }}</p>
            <p class="mt-2 text-[14px]">{{ f.contact_name }}<span v-if="f.contact_position" class="text-[var(--site-muted)]"> · {{ f.contact_position }}</span></p>
            <p class="text-[14px] text-[var(--site-muted)]">{{ f.contact_email }}<span v-if="f.contact_phone"> · {{ f.contact_phone }}</span></p>
          </section>
          <section class="bg-white p-5" aria-labelledby="rv-loc">
            <div class="flex items-baseline justify-between"><h3 id="rv-loc" class="text-[13px] font-bold tracking-[0.08em] uppercase">Location and schedule</h3><button type="button" class="site-link text-[13px]" @click="wizard?.go(2)">Edit</button></div>
            <p class="mt-2 text-[14.5px]">{{ locationLabel }}</p>
            <p v-if="f.preferred_schedule" class="text-[14px] text-[var(--site-muted)]">{{ f.preferred_schedule }}</p>
            <p v-if="files.length" class="mt-1 text-[13.5px] text-[var(--site-muted)]">{{ files.length }} attachment(s)</p>
          </section>
          <section class="bg-white p-5 md:col-span-2" aria-labelledby="rv-eq">
            <div class="flex items-baseline justify-between"><h3 id="rv-eq" class="text-[13px] font-bold tracking-[0.08em] uppercase">Equipment · {{ f.lines.length }} line(s), {{ totalUnits }} unit(s)</h3><button type="button" class="site-link text-[13px]" @click="wizard?.go(1)">Edit</button></div>
            <ul class="mt-2 divide-y divide-[var(--site-line)]">
              <li v-for="(l, i) in f.lines" :key="i" class="flex flex-wrap items-baseline justify-between gap-2 py-2 text-[14px]">
                <span><span class="font-semibold text-[var(--site-dark)]">{{ l.equipment_description }}</span><span class="text-[var(--site-muted)]"> {{ [l.manufacturer, l.model].filter(Boolean).join(' ') }}</span></span>
                <span class="text-[var(--site-muted)]">{{ SERVICE_TYPE_LABEL[l.service_type as keyof typeof SERVICE_TYPE_LABEL] }} × {{ l.qty }}</span>
              </li>
            </ul>
          </section>
        </div>
        <!-- Honeypot: hidden from people and assistive tech; bots tend to fill it. -->
        <div aria-hidden="true" style="position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden">
          <label for="website">Website</label><input id="website" v-model="f.website" tabindex="-1" autocomplete="off" />
        </div>
        <label class="site-choice mt-6">
          <input v-model="consent" type="checkbox" required />
          <span class="text-[14px]">I agree that the provider may use these details to contact me about this inquiry.</span>
        </label>
      </template>

      <template #after>
        <p v-if="error" class="mb-4 border border-[#b42318]/25 bg-[#fdecea] px-3.5 py-2.5 text-[13.5px] text-[#8a1c12]" role="alert">{{ error }}</p>
      </template>
    </FormWizard>

    <template #aside>
      <div class="border border-[var(--site-line)] bg-white p-7 shadow-[0_1px_2px_rgb(16_27_21/0.04)]">
        <h2 class="text-[13px] font-bold tracking-[0.12em] text-[var(--site-dark)] uppercase">What happens next</h2>
        <ol class="mt-4 space-y-4 text-[14px] leading-relaxed">
          <li class="flex gap-3"><span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--site-green-soft)] text-[12px] font-bold text-[var(--site-green)] ring-1 ring-[var(--site-green)]/25">1</span>You get a reference number straight away.</li>
          <li class="flex gap-3"><span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--site-green-soft)] text-[12px] font-bold text-[var(--site-green)] ring-1 ring-[var(--site-green)]/25">2</span>Our team reviews it and may ask questions by e-mail or phone.</li>
          <li class="flex gap-3"><span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--site-green-soft)] text-[12px] font-bold text-[var(--site-green)] ring-1 ring-[var(--site-green)]/25">3</span>You receive a quotation by e-mail. Your approver accepts it in writing (PO, signed quotation or written approval), declines it or asks for a revision.</li>
        </ol>
      </div>
      <div class="on-dark site-pegboard p-6 text-white">
        <p class="text-[14.5px] font-semibold">Just a question?</p>
        <p class="mt-1 text-[13.5px] text-white/75">For anything that is not a quotation request, send us a message instead.</p>
        <RouterLink to="/contact" class="site-link mt-3 inline-block text-[14px]">Contact us</RouterLink>
      </div>
    </template>
  </PublicFrame>
</template>
