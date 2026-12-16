<script setup lang="ts">
import AssistantChat from './components/site/AssistantChat.vue';

/* Public website root: pages only (no shell, no session, no staff navigation), plus the display-only assistant chat. */
</script>

<template>
  <RouterView v-slot="{ Component, route: r }">
    <component :is="Component" :key="r.fullPath" class="page-enter" />
  </RouterView>
  <AssistantChat />
</template>
