<script setup lang="ts">
defineProps<{ error: string | null }>();
</script>
<template>
  <p v-if="error" role="alert" class="enter-fade my-2 rounded-lg border border-bad/20 bg-bad-soft px-3 py-2.5 text-[13px] text-bad">{{ error }}</p>
</template>
