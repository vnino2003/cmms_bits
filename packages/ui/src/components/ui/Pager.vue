<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ page: number; pageSize: number; total: number }>();
const emit = defineEmits<{ 'update:page': [number] }>();
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
const from = computed(() => (props.total ? (props.page - 1) * props.pageSize + 1 : 0));
const to = computed(() => Math.min(props.total, props.page * props.pageSize));
</script>

<template>
  <nav class="no-print flex items-center justify-between gap-3 px-1 pt-3 text-[13px] text-ink-3" aria-label="Pages">
    <span class="tnum">{{ from }}–{{ to }} of {{ total }}</span>
    <span v-if="pages > 1" class="flex gap-2">
      <button class="btn h-8! px-3! text-[13px]! disabled:opacity-40" :disabled="page <= 1" aria-label="Previous page" @click="emit('update:page', page - 1)">Previous</button>
      <button class="btn h-8! px-3! text-[13px]! disabled:opacity-40" :disabled="page >= pages" aria-label="Next page" @click="emit('update:page', page + 1)">Next</button>
    </span>
  </nav>
</template>
