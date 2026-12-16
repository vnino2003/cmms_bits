<script setup lang="ts">
import { useRoute } from 'vue-router';
import AppShell from './components/AppShell.vue';
import ToastHost from '@bsp/ui/components/ui/ToastHost.vue';
const route = useRoute();
</script>

<template>
  <RouterView v-if="route.meta.public" v-slot="{ Component, route: r }">
    <component :is="Component" :key="r.fullPath" class="page-enter" />
  </RouterView>
  <AppShell v-else />
  <ToastHost />
</template>
