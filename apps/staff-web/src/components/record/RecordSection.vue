<script setup lang="ts">
/*
 * A titled section of a record page. `flush` removes body padding for tables; `action` highlights
 * the section where the current step is done; `id` makes it a link target.
 */
defineProps<{ title: string; count?: number | null; description?: string; flush?: boolean; action?: boolean; id?: string }>();
</script>
<template>
  <section :id="id" :class="['rsection', action ? 'rsection-tone-action' : '']" :aria-labelledby="id ? `${id}-title` : undefined">
    <div class="rsection-head">
      <div class="min-w-0">
        <h2 :id="id ? `${id}-title` : undefined" class="rsection-title">{{ title }}<span v-if="count != null" class="rsection-count">{{ count }}</span><slot name="badges" /></h2>
        <p v-if="description" class="rsection-desc">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="flex flex-wrap gap-2"><slot name="actions" /></div>
    </div>
    <div :class="['rsection-body', flush ? 'flush' : '']"><slot /></div>
  </section>
</template>
