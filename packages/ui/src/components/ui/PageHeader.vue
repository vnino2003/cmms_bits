<script setup lang="ts">
/*
 * Page header for the staff workspace: a small context line, the page title, an optional one-line
 * description, and the page's own actions on the right. Record actions belong inside the page body.
 */
defineProps<{ title: string; eyebrow?: string; description?: string }>();
</script>

<template>
  <header class="page-header flex flex-col sm:flex-row sm:items-end sm:justify-between">
    <div class="min-w-0">
      <p v-if="eyebrow" class="page-eyebrow">{{ eyebrow }}</p>
      <h1>{{ title }}</h1>
      <p v-if="description" class="page-desc">{{ description }}</p>
      <slot name="meta" />
    </div>
    <div v-if="$slots.default" class="no-print flex shrink-0 flex-wrap gap-2"><slot /></div>
  </header>
</template>
