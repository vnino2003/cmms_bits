<script setup lang="ts">
import SiteFooter from './site/SiteFooter.vue';
import SiteHeader from './site/SiteHeader.vue';
import '@bsp/ui/site/site.css';

/*
 * Frame for the public pages (quotation request / inquiry, contact message, training, confirmation),
 * in the landing page's language: the same header and footer, a charcoal title band with a light large
 * heading, then the form on a square white panel that overlaps the band, with an optional side column.
 */
withDefaults(defineProps<{ title: string; lead?: string; eyebrow?: string; wide?: boolean }>(), { wide: true });
</script>
<template>
  <div class="site flex min-h-dvh flex-col bg-[var(--site-canvas)]">
    <a href="#public-main" class="skip-link">Skip to content</a>
    <SiteHeader :sections="false" />

    <div class="on-dark site-pegboard relative isolate overflow-hidden text-white">
      <div class="site-glow -z-10" aria-hidden="true" />
      <div class="mx-auto max-w-7xl px-5 pt-14 pb-32 sm:px-8 sm:pt-20">
        <p class="site-kicker site-fade" style="--d: 0.05s">{{ eyebrow ?? 'Service desk' }}</p>
        <h1 id="public-title" class="mt-6 max-w-3xl text-[34px] leading-[1.08] font-light tracking-[-0.02em] sm:text-[48px]">
          <span class="site-rise"><span style="--d: 0.12s">{{ title }}</span></span>
        </h1>
        <p v-if="lead" class="site-lead site-fade mt-6 max-w-2xl text-white/72" style="--d: 0.35s">{{ lead }}</p>
      </div>
    </div>

    <main id="public-main" class="-mt-20 flex-1 px-4 pb-20 sm:px-8" aria-labelledby="public-title" tabindex="-1">
      <div class="mx-auto grid max-w-7xl gap-8" :class="$slots.aside ? 'lg:grid-cols-[minmax(0,1fr)_320px]' : ''">
        <div class="site-fade min-w-0 overflow-hidden border-t-2 border-[var(--site-green)] bg-white shadow-[0_40px_80px_-48px_rgb(17_22_19/0.45)]" style="--d: 0.3s" :class="wide ? '' : 'mx-auto w-full max-w-xl'">
          <slot />
        </div>
        <aside v-if="$slots.aside" class="site-fade space-y-6 lg:pt-24" style="--d: 0.45s" aria-label="About this form">
          <slot name="aside" />
        </aside>
      </div>
    </main>
    <SiteFooter />
  </div>
</template>
