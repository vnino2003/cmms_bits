<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import SiteFooter from '../components/site/SiteFooter.vue';
import SiteHeader from '../components/site/SiteHeader.vue';
import { providerLabel, usePublicInfo } from '@bsp/ui/site/usePublicInfo';

/*
 * Public landing page at `/`. Internal-first (docs/09): visitors request a quote, register for
 * training or contact the provider without an account. Copy describes only what the provider offers
 * and what this system verifiably does (docs/07 §4). No statistics, testimonials, client logos,
 * partner names, certification or accreditation claims, no photographs, and nothing from the staff
 * workspace. Accreditation is never attributed to this software.
 *
 * Layout: editorial and typographic (numbered rows, hairlines, light large headings) instead of
 * icon cards. Motion: masked hero lines, a one-time signal trace, staggered reveals on scroll; all
 * of it is off for reduced motion and content is visible without JavaScript.
 */
const info = usePublicInfo();
const name = computed(() => providerLabel(info.value));

interface Service { id: string; title: string; lead: string; points: string[] }
const services: Service[] = [
  {
    id: 'calibration',
    title: 'Calibration and testing',
    lead: 'Measured performance of each unit against reference instruments, with the results stated on a released certificate.',
    points: ['As-found and as-left readings recorded per unit', 'Reference instruments checked for a valid certificate on the service date', 'Measured readings for every unit, with a pass or fail statement only where a decision rule has been agreed with you'],
  },
  {
    id: 'repair',
    title: 'Repair',
    lead: 'Diagnosis first. You see the findings and the cost of parts and labour before the work goes ahead.',
    points: ['Fault findings written down before any quotation', 'Extra work discovered on the bench comes back to you as a variation', 'Functional and safety verification after the repair, reported with the parts used in the service report'],
  },
  {
    id: 'maintenance',
    title: 'Preventive maintenance',
    lead: 'Planned inspection, cleaning and functional checks that keep equipment ready between failures.',
    points: ['Checklist-based visits planned with your engineering team', 'Findings and recommendations recorded per unit', 'Functional and safety verification after every visit, reported in the service report; a calibration certificate is quoted as its own line when you need one'],
  },
  {
    id: 'electrical-safety',
    title: 'Electrical safety testing',
    lead: 'Ground resistance and leakage current measured on each unit, with the results issued in a test report.',
    points: ['Each measurement recorded with the limit it was compared against', 'Reference instruments checked for a valid certificate on the service date', 'Quoted as its own line, alone or alongside repair and maintenance'],
  },
  {
    id: 'support',
    title: 'Technical support',
    lead: 'Help beyond routine service: troubleshooting, installation and commissioning support, inspection and technical advice.',
    points: ['Describe the situation in an inquiry', 'Scope and cost agreed with you case by case', 'Outcome recorded against the equipment concerned'],
  },
  {
    id: 'training',
    title: 'Training',
    lead: 'Scheduled sessions for individuals and organizations, and customized training arranged with the provider.',
    points: ['See open sessions, dates and seats, and register without an account', 'Register yourself or several participants from your organization', 'A registration is reviewed and confirmed separately by the training team'],
  },
];

const steps = [
  { title: 'Request', text: 'Send a quotation request without an account, or call or e-mail us. Describe the units and the service each one needs; serial numbers can come later.' },
  { title: 'Scope and quotation', text: 'The provider clarifies anything unclear and issues a quotation. A revised quotation replaces the earlier one; nothing is changed silently.' },
  { title: 'Authorization', text: 'Your designated approver accepts the exact revision in writing (PO, signed quotation or written approval), declines, or asks for a revision. Work is scheduled only after that.' },
  { title: 'Service', text: 'A technician performs the work on site or in the laboratory and records findings and readings for each unit.' },
  { title: 'Review and release', text: 'A technical reviewer checks the recorded work. An authorized signatory then releases the report or certificate.' },
  { title: 'Completion and closure', text: 'Your representative signs a completion form listing the exact jobs, documents and returned units. The job closes after the provider reviews the signed scan.' },
];
const assurances = ['Revisioned quotations', 'Reviewed before release', 'No account needed to ask'];

const documents = [
  { title: 'Quotations', text: 'Each revision kept, with the decision recorded against the exact version you saw.' },
  { title: 'Certificates, test reports and service reports', text: 'Released only after technical review and signatory approval. A correction is issued as an amendment that names the reason and supersedes the earlier version.' },
  { title: 'Intake and return slips', text: 'For units taken into the laboratory: when they left your site, and when they came back.' },
  { title: 'Completion and receipt forms', text: 'Which jobs, document revisions and returned units your representative signed for. Signing confirms receipt and completion of the listed items only; it is not a safety certification or clinical release.' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/* Scroll reveal: only when IntersectionObserver exists and motion is allowed; content is visible otherwise. */
const root = ref<HTMLElement | null>(null);
let io: IntersectionObserver | null = null;
let failsafe: ReturnType<typeof setTimeout> | null = null;
onMounted(async () => {
  if (typeof IntersectionObserver === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  await nextTick();
  const el = root.value;
  if (!el) return;
  io = new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          e.target.classList.add('is-in');
          io?.unobserve(e.target);
        }
    },
    { rootMargin: '0px 0px -10% 0px' },
  );
  const items = el.querySelectorAll('.reveal');
  // Anything already on screen is shown at once (no flash, no layout shift: only opacity/transform move).
  items.forEach((n) => {
    if (n.getBoundingClientRect().top < window.innerHeight * 0.9) n.classList.add('is-in');
    else io!.observe(n);
  });
  el.classList.add('site-reveal-ready');
  // Safety net: if the observer never fires (background tab, odd scroll container), show everything.
  failsafe = setTimeout(() => el.querySelectorAll('.reveal:not(.is-in)').forEach((n) => n.classList.add('is-in')), 6000);
});
onBeforeUnmount(() => {
  io?.disconnect();
  if (failsafe) clearTimeout(failsafe);
});
</script>

<template>
  <div ref="root" class="site min-h-dvh">
    <a href="#main" class="skip-link">Skip to content</a>
    <SiteHeader />

    <main id="main" tabindex="-1">
      <!-- Hero -->
      <section class="on-dark site-pegboard relative isolate overflow-hidden text-white" aria-labelledby="hero-title">
        <div class="site-glow -z-10" aria-hidden="true" />
        <div class="relative mx-auto grid min-h-[min(860px,calc(100dvh-84px))] max-w-7xl content-center gap-14 px-5 pt-20 pb-36 sm:px-8 lg:grid-cols-[1fr_300px] lg:items-end lg:pt-28">
          <div>
            <p class="site-kicker site-fade" style="--d: 0.1s">{{ name }}</p>
            <h1 id="hero-title" class="site-display mt-8 max-w-4xl">
              <span class="site-rise"><span style="--d: 0.2s">Biomedical equipment service, </span></span>
              <span class="site-rise"><span style="--d: 0.32s">from request to </span></span>
              <span class="site-rise"><span style="--d: 0.44s"><strong class="text-[var(--site-green-bright)]">released report</strong></span></span>
            </h1>
            <p class="site-lead site-fade mt-8 max-w-xl text-white/75" style="--d: 0.7s">Calibration, testing, repair and preventive maintenance for hospital medical equipment, with quotations, reports and certificates sent to you directly.</p>
            <div class="site-fade mt-11 flex flex-col gap-3 sm:flex-row" style="--d: 0.85s">
              <RouterLink to="/inquiry" class="site-btn site-btn-primary">
                Request a quote
                <svg class="arr" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
              </RouterLink>
              <RouterLink to="/training" class="site-btn site-btn-outline-light">Training &amp; registration</RouterLink>
            </div>
            <p class="site-fade mt-7 text-[14px] text-white/65" style="--d: 1s">A question first? <RouterLink to="/contact" class="site-link">Contact us</RouterLink>. No account is needed.</p>
          </div>

          <!-- What every request goes through (the Process section below states the same steps) -->
          <ol class="site-fade hidden border-l border-white/15 lg:block" style="--d: 1.1s" aria-label="Service lifecycle">
            <li v-for="(st, i) in steps" :key="st.title" class="flex items-baseline gap-4 py-2.5 pl-6 text-[13px] text-white/70">
              <span class="text-[11px] font-semibold tracking-[0.18em] text-[var(--site-green-bright)] tnum">{{ pad(i + 1) }}</span>{{ st.title }}
            </li>
          </ol>
        </div>

        <!-- Decorative signal trace along the bottom of the hero -->
        <svg class="site-trace pointer-events-none absolute inset-x-0 bottom-20 h-24 w-full text-[var(--site-green-bright)]" viewBox="0 0 1200 100" preserveAspectRatio="none" aria-hidden="true">
          <path pathLength="1" d="M0 60 H380 l18 0 l10 -34 l14 66 l12 -52 l9 20 H700 l14 0 l10 -26 l12 46 l10 -20 H1200" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.2" vector-effect="non-scaling-stroke" />
          <path class="pulse" pathLength="1" d="M0 60 H380 l18 0 l10 -34 l14 66 l12 -52 l9 20 H700 l14 0 l10 -26 l12 46 l10 -20 H1200" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke" />
        </svg>

        <div class="absolute inset-x-0 bottom-0 border-t border-white/10">
          <ul class="mx-auto grid max-w-7xl grid-cols-1 px-5 text-[11.5px] font-semibold tracking-[0.16em] text-white/70 uppercase sm:grid-cols-3 sm:px-8">
            <li v-for="(a, i) in assurances" :key="a" class="flex items-center gap-3 py-5" :class="i ? 'hidden sm:flex sm:border-l sm:border-white/10 sm:pl-8' : ''">
              <span class="size-1.5 bg-[var(--site-green-bright)]" aria-hidden="true" />{{ a }}
            </li>
          </ul>
        </div>
      </section>

      <!-- Services -->
      <section id="services" class="scroll-mt-20 bg-white py-24 sm:py-32" aria-labelledby="services-title">
        <div class="mx-auto max-w-7xl px-5 sm:px-8">
          <div class="reveal grid gap-8 lg:grid-cols-[1fr_1fr] lg:items-end">
            <div>
              <p class="site-kicker">Services</p>
              <h2 id="services-title" class="site-title mt-6">Our biomedical <strong>equipment services</strong></h2>
            </div>
            <p class="site-lead max-w-xl lg:justify-self-end">Each unit and each service is its own line, so a quotation, a result and a document always point to one piece of equipment.</p>
          </div>

          <div class="mt-16 border-b border-[var(--site-line-strong)]">
            <article
              v-for="(sv, i) in services"
              :id="sv.id"
              :key="sv.id"
              class="site-row reveal group grid scroll-mt-28 gap-6 py-10 md:grid-cols-[90px_minmax(0,1fr)_minmax(0,1fr)] md:gap-10 lg:py-12"
              :style="{ '--i': 0 }"
              :aria-labelledby="`${sv.id}-title`"
            >
              <span class="num text-[13px] font-semibold tracking-[0.18em] text-[var(--site-muted)] tnum" aria-hidden="true">{{ pad(i + 1) }}</span>
              <div>
                <h3 :id="`${sv.id}-title`" class="text-[26px] leading-tight font-light tracking-[-0.015em] text-[var(--site-ink)] sm:text-[30px]">{{ sv.title }}</h3>
                <p class="mt-4 max-w-md text-[15.5px] leading-[1.75]">{{ sv.lead }}</p>
              </div>
              <ul class="space-y-3.5 text-[14.5px] leading-relaxed text-[var(--site-muted)] md:pt-2">
                <li v-for="p in sv.points" :key="p" class="flex gap-4"><span class="site-dash" aria-hidden="true" />{{ p }}</li>
              </ul>
            </article>
          </div>

          <div class="reveal mt-12 flex flex-col gap-6 bg-[var(--site-canvas)] px-7 py-9 sm:flex-row sm:items-center sm:justify-between sm:px-10">
            <div>
              <h3 class="text-[20px] font-normal tracking-[-0.01em] text-[var(--site-ink)]">Not sure which service?</h3>
              <p class="mt-2 max-w-xl text-[15px] leading-relaxed">Describe the equipment and the problem. The provider confirms the right service before quoting.</p>
            </div>
            <RouterLink to="/inquiry" class="site-btn site-btn-outline shrink-0">
              Send an inquiry
              <svg class="arr" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
            </RouterLink>
          </div>
        </div>
      </section>

      <!-- On-site vs laboratory -->
      <section class="on-dark site-charcoal py-24 text-white sm:py-32" aria-labelledby="where-title">
        <div class="mx-auto max-w-7xl px-5 sm:px-8">
          <div class="reveal text-center">
            <p class="site-kicker">Service location</p>
            <h2 id="where-title" class="site-title center mt-6">On site or <strong>in the laboratory</strong></h2>
            <span class="site-rule center mt-8" aria-hidden="true" />
          </div>
          <div class="mt-16 grid md:grid-cols-2">
            <div class="reveal border-t border-white/15 py-10 md:border-t-0 md:border-r md:py-4 md:pr-14">
              <p class="site-label-caps text-[var(--site-green-bright)]">At your hospital</p>
              <h3 class="mt-4 text-[28px] font-light tracking-[-0.015em]">On-site service</h3>
              <p class="mt-5 text-[15.5px] leading-[1.8] text-white/70">A technician comes on an agreed date and works through the planned units. Equipment stays in your building, and the visit date is agreed with you beforehand.</p>
            </div>
            <div class="reveal border-t border-white/15 py-10 md:border-t-0 md:py-4 md:pl-14" style="--i: 1">
              <p class="site-label-caps text-[var(--site-green-bright)]">At the provider</p>
              <h3 class="mt-4 text-[28px] font-light tracking-[-0.015em]">In-laboratory service</h3>
              <p class="mt-5 text-[15.5px] leading-[1.8] text-white/70">Units travel with an intake slip and are held in recorded custody. Each comes back with a return slip, and your representative signs for it on the completion form.</p>
            </div>
          </div>
          <p class="mt-12 text-center text-[13.5px] text-white/50">Which location suits a unit depends on the equipment and the service. The quotation states it for every line.</p>
        </div>
      </section>

      <!-- Process -->
      <section id="process" class="scroll-mt-20 bg-white py-24 sm:py-32" aria-labelledby="process-title">
        <div class="mx-auto max-w-7xl px-5 sm:px-8">
          <div class="reveal grid gap-8 lg:grid-cols-[1fr_1fr] lg:items-end">
            <div>
              <p class="site-kicker">Process</p>
              <h2 id="process-title" class="site-title mt-6">How service <strong>works</strong></h2>
            </div>
            <p class="site-lead max-w-xl lg:justify-self-end">Every request follows the same six steps. Each step has a named owner, and nothing moves forward silently.</p>
          </div>
          <ol class="mt-16 grid gap-x-12 gap-y-14 sm:grid-cols-2 lg:grid-cols-3">
            <li v-for="(st, i) in steps" :key="st.title" class="site-step reveal" :style="{ '--i': i % 3 }">
              <span class="block text-[44px] leading-none font-extralight tracking-[-0.03em] text-[var(--site-green)] tnum" aria-hidden="true">{{ pad(i + 1) }}</span>
              <h3 class="mt-5 text-[19px] font-medium tracking-[-0.01em] text-[var(--site-ink)]"><span class="sr-only">Step {{ i + 1 }}: </span>{{ st.title }}</h3>
              <p class="mt-3 text-[14.5px] leading-[1.75]">{{ st.text }}</p>
            </li>
          </ol>
        </div>
      </section>

      <!-- Documents -->
      <section id="documents" class="scroll-mt-20 bg-[var(--site-canvas)] py-24 sm:py-32" aria-labelledby="documents-title">
        <div class="mx-auto grid max-w-7xl gap-14 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr] lg:items-start">
          <div class="reveal lg:sticky lg:top-28">
            <p class="site-kicker">Records</p>
            <h2 id="documents-title" class="site-title mt-6">Documents <strong>and reports</strong></h2>
            <p class="site-lead mt-7">Released documents are sent to your organization's contacts by the provider, by e-mail from the company address or on paper.</p>
            <p class="mt-4 text-[14.5px] leading-relaxed text-[var(--site-muted)]">Only documents that were reviewed and released are ever sent; drafts and internal notes stay internal.</p>
          </div>
          <dl class="border-b border-[var(--site-line-strong)]">
            <div v-for="(d, i) in documents" :key="d.title" class="site-row reveal grid gap-3 py-8 sm:grid-cols-[56px_minmax(0,1fr)] sm:gap-6">
              <span class="num text-[13px] font-semibold tracking-[0.18em] text-[var(--site-muted)] tnum" aria-hidden="true">{{ pad(i + 1) }}</span>
              <div>
                <dt class="text-[20px] font-normal tracking-[-0.01em] text-[var(--site-ink)]">{{ d.title }}</dt>
                <dd class="mt-3 text-[14.5px] leading-[1.75]">{{ d.text }}</dd>
              </div>
            </div>
          </dl>
        </div>
      </section>

      <!-- About -->
      <section id="about" class="scroll-mt-20 bg-white py-24 sm:py-32" aria-labelledby="about-title">
        <div class="mx-auto grid max-w-7xl gap-12 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr]">
          <div class="reveal">
            <p class="site-kicker">About</p>
            <h2 id="about-title" class="site-title mt-6">About this <strong>service desk</strong></h2>
          </div>
          <div class="reveal" style="--i: 1">
            <p class="text-[20px] leading-[1.6] font-light text-[var(--site-ink)] sm:text-[23px]">This is the service desk of {{ name }}. Hospitals, clinics and individuals use it to request quotations, register for training and contact us; the provider's staff handle each request in a separate internal application to quote, schedule, perform, review and release the work.</p>
            <div class="mt-10 grid gap-8 border-t border-[var(--site-line)] pt-8 sm:grid-cols-2">
              <p class="text-[14.5px] leading-[1.75] text-[var(--site-muted)]">
                Accreditation and other company credentials apply to the provider's laboratory activities as stated by the provider, not to this software.
                <template v-if="info?.corporate_site_url"> For company background, see the <a class="site-link" :href="info.corporate_site_url" rel="noopener">company website</a>.</template>
              </p>
              <p class="text-[14.5px] leading-[1.75] text-[var(--site-muted)]">Clients do not need an account. A request or registration is linked to your organization only after our team verifies it with you.</p>
            </div>
          </div>
        </div>
      </section>

      <!-- Contact CTA -->
      <section id="contact" class="on-dark site-on-green scroll-mt-20 bg-[var(--site-green)] text-white" aria-labelledby="contact-title">
        <div class="reveal mx-auto flex max-w-7xl flex-col gap-10 px-5 py-20 sm:px-8 md:flex-row md:items-end md:justify-between lg:py-24">
          <div class="max-w-2xl">
            <h2 id="contact-title" class="text-[32px] leading-[1.1] font-light tracking-[-0.02em] sm:text-[44px]">Get a quote for <strong class="font-semibold">your equipment</strong></h2>
            <p class="mt-5 text-[16px] leading-relaxed text-white/85">List the units and the service each one needs. No account is needed, and the provider replies through the contact details you give.</p>
            <p v-if="info?.provider_contact || info?.provider_address" class="mt-4 text-[14px] text-white/75">
              <span v-if="info?.provider_contact">{{ info.provider_contact }}</span><span v-if="info?.provider_contact && info?.provider_address"> · </span><span v-if="info?.provider_address">{{ info.provider_address }}</span>
            </p>
          </div>
          <div class="flex flex-col gap-3 sm:flex-row md:shrink-0">
            <RouterLink to="/inquiry" class="site-btn site-btn-white">
              Request a quote
              <svg class="arr" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
            </RouterLink>
            <RouterLink to="/contact" class="site-btn site-btn-outline-light">Contact us</RouterLink>
          </div>
        </div>
      </section>
    </main>

    <SiteFooter />
  </div>
</template>
