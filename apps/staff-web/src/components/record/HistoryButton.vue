<script setup lang="ts">
/* A "History" button that opens the record's timeline in a dialog (for list rows without a detail page). */
import { ref } from 'vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import RecordHistory from './RecordHistory.vue';

defineProps<{ kind: string; id: string; title: string }>();
const open = ref(false);
</script>
<template>
  <button type="button" class="btn h-8! px-2.5! text-[13px]!" :aria-label="`History of ${title}`" @click="open = true">History</button>
  <UiDialog :open="open" :title="`History · ${title}`" wide @close="open = false">
    <RecordHistory v-if="open" :kind="kind" :id="id" :limit="50" />
  </UiDialog>
</template>
