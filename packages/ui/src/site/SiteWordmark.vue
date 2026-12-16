<script setup lang="ts">
import { computed, ref } from 'vue';
import { providerLabel, usePublicInfo } from './usePublicInfo';

/*
 * Client logo (official file, unmodified; provenance in docs/BRAND-ASSETS.md). If the
 * file is missing or fails to load, the provider name from Settings is shown as a text wordmark;
 * nothing is redrawn or imitated.
 */
withDefaults(defineProps<{ light?: boolean; size?: 'sm' | 'md' }>(), { light: false, size: 'md' });
const LOGO = '/brand/client/bits-biomedical-logo.png';
const info = usePublicInfo();
const name = computed(() => providerLabel(info.value));
const logoOk = ref(true);
</script>

<template>
  <span class="flex min-w-0 items-center gap-3 leading-none">
    <span v-if="logoOk" class="shrink-0" :class="light ? 'bg-white px-3 py-2' : ''">
      <img :src="LOGO" alt="BITS Biomedical" width="300" height="174" class="w-auto" :class="size === 'sm' ? 'h-9' : 'h-11'" decoding="async" @error="logoOk = false" />
    </span>
    <span v-else class="flex min-w-0 flex-col">
      <span class="max-w-[58vw] truncate text-[17px] font-bold tracking-[-0.01em] sm:max-w-none sm:text-[18px]" :class="light ? 'text-white' : 'text-[var(--site-dark)]'">{{ name }}</span>
      <span class="mt-1.5 text-[10.5px] font-semibold tracking-[0.22em] uppercase" :class="light ? 'text-[var(--site-green-bright)]' : 'text-[var(--site-green)]'">Biomedical services</span>
    </span>
    <span v-if="logoOk" class="hidden border-l border-current/20 pl-3 text-[10.5px] font-semibold tracking-[0.2em] uppercase sm:inline" :class="light ? 'text-[var(--site-green-bright)]' : 'text-[var(--site-green)]'">Biomedical services</span>
  </span>
</template>
