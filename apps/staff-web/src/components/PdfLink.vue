<script setup lang="ts">
import { apiUrl, fileUrl } from '@bsp/ui/api';
import { computed } from 'vue';

/**
 * One way to open a stored or generated document (docs/33): a real link that opens in a new tab, where the
 * browser's own viewer views, prints and downloads it. The server checks access on every open.
 * Give `fileId` for a stored file, or `path` (API path) for a generated printout.
 */
const props = withDefaults(defineProps<{ fileId?: string | null; path?: string | null; label?: string; doc?: string; size?: 'sm' | 'md'; variant?: 'button' | 'link' }>(), {
  fileId: null,
  path: null,
  label: 'View / Print',
  doc: '',
  size: 'sm',
  variant: 'button',
});
const href = computed(() => (props.fileId ? fileUrl(props.fileId) : props.path ? apiUrl(props.path) : ''));
</script>

<template>
  <a
    v-if="href"
    :href="href"
    target="_blank"
    rel="noopener"
    :class="variant === 'link' ? 'link inline-flex items-center gap-1' : ['btn', size === 'sm' ? 'btn-sm' : '', 'inline-flex items-center gap-1.5']"
    :aria-label="`${label}${doc ? ' ' + doc : ''} (PDF, opens in a new tab)`"
    data-pdf-link
  >
    <svg class="size-4 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
      <path d="M5.5 7V3.5h9V7M5.5 14H4a1.5 1.5 0 0 1-1.5-1.5v-4A1.5 1.5 0 0 1 4 7h12a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 16 14h-1.5" />
      <path d="M5.5 11.5h9v5h-9z" />
    </svg>
    <span>{{ label }}</span>
  </a>
</template>
