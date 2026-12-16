<script setup lang="ts">
import PublicFrame from '../components/PublicFrame.vue';
</script>

<template>
  <PublicFrame eyebrow="Not found" title="Page not found" lead="This address does not exist on our website." :wide="false">
    <div class="p-6 sm:p-8" data-testid="public-not-found">
      <div class="flex flex-wrap gap-3">
        <RouterLink to="/" class="site-btn site-btn-primary">Back to home</RouterLink>
        <RouterLink to="/inquiry" class="site-btn site-btn-outline">Request a quote</RouterLink>
      </div>
    </div>
  </PublicFrame>
</template>
