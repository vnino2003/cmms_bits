<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

/** Loading, error and empty states in one place so every page treats them the same way. */
const props = defineProps<{ loading?: boolean; refreshing?: boolean; error?: string | null; empty?: boolean; emptyTitle?: string; emptyText?: string; lines?: number }>();
defineEmits<{ retry: [] }>();

const showSkeleton = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => props.loading,
  (loading) => {
    if (timer) clearTimeout(timer);
    if (!loading) showSkeleton.value = false;
    else timer = setTimeout(() => (showSkeleton.value = true), 150);
  },
  { immediate: true },
);
onBeforeUnmount(() => timer && clearTimeout(timer));
</script>

<template>
  <div v-if="loading" aria-busy="true" aria-label="Loading">
    <div v-if="showSkeleton" class="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
      <div v-for="i in Math.min(lines ?? 3, 8)" :key="i" class="flex items-center gap-4 px-4 py-3.5">
        <div class="min-w-0 flex-1 space-y-2">
          <div class="skeleton h-3.5 rounded" :style="{ width: `${68 - ((i * 13) % 30)}%` }" />
          <div class="skeleton h-3 rounded" :style="{ width: `${42 - ((i * 7) % 18)}%` }" />
        </div>
        <div class="skeleton hidden h-6 w-20 rounded-full sm:block" />
      </div>
    </div>
  </div>
  <div v-else-if="error" class="enter-fade flex items-start gap-3 rounded-lg border border-bad/25 bg-bad-soft px-4 py-3 text-[14px] text-bad" role="alert">
    <svg class="mt-0.5 size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8v4.5M12 16h.01" /></svg>
    <div>
      <p>{{ error }}</p>
      <button class="mt-1 font-medium underline underline-offset-2" @click="$emit('retry')">Try again</button>
    </div>
  </div>
  <div v-else-if="empty" class="enter-fade rounded-lg border border-line bg-surface px-5 py-9 text-center">
    <span class="mx-auto mb-2.5 flex size-9 items-center justify-center rounded-lg bg-sunken text-ink-3" aria-hidden="true">
      <svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13h4l1.5 3h5L16 13h4" /><path d="M5.5 6.5 4 13v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5l-1.5-6.5a1 1 0 0 0-1-.8h-11a1 1 0 0 0-1 .8Z" /></svg>
    </span>
    <p class="text-[14px] font-medium text-ink">{{ emptyTitle ?? 'Nothing here yet' }}</p>
    <p v-if="emptyText" class="mx-auto mt-1 max-w-sm text-[13px] text-ink-3">{{ emptyText }}</p>
    <div v-if="$slots.action" class="mt-4"><slot name="action" /></div>
  </div>
  <div v-else class="enter-fade" :aria-busy="refreshing || undefined">
    <slot />
  </div>
</template>
