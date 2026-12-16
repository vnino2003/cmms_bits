<script setup lang="ts">
import { ref } from 'vue';

/*
 * Workspace brand: the client's official logo file, unmodified (provenance in
 * docs/BRAND-ASSETS.md), with the product word "Service". If the file is absent or fails
 * to load, the earlier Biomed app symbol is shown instead; no logo is redrawn or imitated.
 */
withDefaults(defineProps<{ size?: number; showName?: boolean }>(), { size: 28, showName: true });
const logoOk = ref(true);
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap" :role="showName ? undefined : 'img'" :aria-label="showName ? undefined : 'BITS Biomedical Service'">
    <template v-if="logoOk">
      <img src="/brand/client/bits-biomedical-logo.png" :height="Math.round(size * 1.3)" :width="Math.round(size * 1.3 * (300 / 174))" class="shrink-0" alt="BITS Biomedical" decoding="async" @error="logoOk = false" />
      <span v-if="showName" class="border-l border-line pl-2.5 text-[11px] leading-none font-semibold tracking-[0.16em] text-accent">SERVICE</span>
    </template>
    <template v-else>
      <img src="/brand/biomed-symbol.svg" :width="size" :height="size" class="shrink-0" alt="" aria-hidden="true" />
      <span v-if="showName" class="flex flex-col text-[15px] leading-[1.05] font-bold tracking-[-0.035em]">
        <span class="text-ink">Biomed</span>
        <span class="mt-0.5 text-[11px] leading-none font-semibold tracking-[0.1em] text-accent">SERVICE</span>
      </span>
    </template>
  </span>
</template>
