<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { staffAppUrl, usePublicInfo } from '@bsp/ui/site/usePublicInfo';
import SiteWordmark from '@bsp/ui/site/SiteWordmark.vue';
import '@bsp/ui/site/site.css';

/*
 * Public header: wordmark, section navigation (Services, Training, Contact) and Request a quote. The
 * public website has no sign-in and no session (docs/10). A quiet "Staff access" link appears only when
 * the server enables it, and then points to the configured STAFF origin. On small screens a menu button
 * opens a panel: focus moves into it, Tab stays inside, Escape / outside click / choosing a link closes
 * it and focus returns to the button.
 */
const props = withDefaults(defineProps<{ sections?: boolean }>(), { sections: true });
const info = usePublicInfo();
const staffLink = computed(() => (info.value?.show_staff_link ? staffAppUrl(info.value, '/staff/login') : undefined));
const route = useRoute();
const open = ref(false);
/** The header tightens and gains a hairline shadow once the page scrolls. */
const scrolled = ref(false);
const onScroll = () => (scrolled.value = window.scrollY > 8);
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}
const button = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);

const links = computed(() =>
  props.sections
    ? [
        { href: '#services', label: 'Services' },
        { href: '#process', label: 'How it works' },
        { href: '/training', label: 'Training' },
        { href: '#about', label: 'About' },
        { href: '/contact', label: 'Contact' },
      ]
    : [
        { href: '/training', label: 'Training' },
        { href: '/contact', label: 'Contact' },
      ],
);
const sectionTo = (href: string) => (href.startsWith('#') ? { path: '/', hash: href } : href);

function close(returnFocus = true) {
  if (!open.value) return;
  open.value = false;
  if (returnFocus) void nextTick(() => button.value?.focus());
}
function onKey(e: KeyboardEvent) {
  if (!open.value) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== 'Tab' || !panel.value) return;
  const items = [button.value, ...panel.value.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')].filter(Boolean) as HTMLElement[];
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}
function onPointer(e: PointerEvent) {
  const t = e.target as Node;
  if (open.value && !panel.value?.contains(t) && !button.value?.contains(t)) close(false);
}
watch(open, async (v) => {
  if (v) {
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    await nextTick();
    panel.value?.querySelector<HTMLElement>('a[href]')?.focus();
  } else {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onPointer);
  }
});
watch(() => route.fullPath, () => close(false));
const mq = typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)') : null;
const onWide = () => mq?.matches && close(false);
mq?.addEventListener('change', onWide);
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('pointerdown', onPointer);
  mq?.removeEventListener('change', onWide);
  window.removeEventListener('scroll', onScroll);
});
</script>

<template>
  <header class="site-header sticky top-0 z-40 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85" :class="{ scrolled: scrolled || open }">
    <div class="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 transition-[height] duration-500 sm:px-8" :class="scrolled ? 'h-[66px]' : 'h-[84px]'">
      <RouterLink to="/" class="shrink-0" aria-label="Home"><SiteWordmark /></RouterLink>

      <nav class="hidden items-center gap-8 whitespace-nowrap lg:flex xl:gap-10" aria-label="Site">
        <RouterLink v-for="l in links" :key="l.href" :to="sectionTo(l.href)" class="site-nav-link text-[11.5px] font-semibold tracking-[0.16em] text-[var(--site-ink)] uppercase">{{ l.label }}</RouterLink>
      </nav>

      <div class="hidden items-center gap-5 lg:flex">
        <a v-if="staffLink" :href="staffLink" class="site-nav-link text-[11.5px] font-semibold tracking-[0.16em] text-[var(--site-muted)] uppercase hover:text-[var(--site-ink)]">Staff access</a>
        <RouterLink to="/inquiry" class="site-btn site-btn-primary site-btn-sm">Request a quote</RouterLink>
      </div>

      <button
        ref="button"
        type="button"
        class="inline-flex h-11 items-center gap-3 px-1 text-[11.5px] font-semibold tracking-[0.16em] text-[var(--site-ink)] uppercase lg:hidden"
        aria-controls="site-menu"
        :aria-expanded="open"
        @click="open = !open"
      >
        <span>{{ open ? 'Close' : 'Menu' }}</span>
        <span class="relative block h-3 w-6" aria-hidden="true">
          <span class="absolute left-0 h-px w-6 bg-current transition-transform duration-500" :class="open ? 'top-1.5 rotate-45' : 'top-0'" />
          <span class="absolute right-0 h-px bg-current transition-all duration-500" :class="open ? 'top-1.5 w-6 -rotate-45' : 'top-3 w-4'" />
        </span>
      </button>
    </div>

    <Transition name="site-menu">
      <nav v-if="open" id="site-menu" ref="panel" class="absolute inset-x-0 top-full max-h-[calc(100dvh-66px)] overflow-y-auto border-t border-[var(--site-line)] bg-white px-5 pt-2 pb-8 shadow-[0_24px_40px_-24px_rgb(0_0_0/0.45)] lg:hidden" aria-label="Site">
        <ul>
          <li v-for="(l, i) in links" :key="l.href" class="site-fade border-b border-[var(--site-line)]" :style="{ '--d': `${0.05 * i}s` }">
            <RouterLink :to="sectionTo(l.href)" class="flex items-center justify-between py-4 text-[20px] font-light tracking-[-0.01em] text-[var(--site-ink)]" @click="close(false)">
              {{ l.label }}
              <svg class="text-[var(--site-green)]" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5" /></svg>
            </RouterLink>
          </li>
        </ul>
        <div class="mt-6 grid gap-3">
          <RouterLink to="/inquiry" class="site-btn site-btn-primary">Request a quote</RouterLink>
          <RouterLink to="/training" class="site-btn site-btn-outline">Training &amp; registration</RouterLink>
          <a v-if="staffLink" :href="staffLink" class="py-2 text-center text-[11.5px] font-semibold tracking-[0.16em] text-[var(--site-muted)] uppercase">Staff access</a>
        </div>
      </nav>
    </Transition>
  </header>
</template>
