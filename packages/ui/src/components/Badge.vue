<script setup lang="ts">
import { computed } from 'vue';
import { label } from '../format';
import StatusBadge from './ui/StatusBadge.vue';
import type { Tone } from './ui/tone';

/* Provider states on the CMMS StatusBadge. Commercial, technical and receipt states stay separate
 * values; tone only reinforces the text label. */
const props = defineProps<{ value: string | null | undefined }>();
const TONES: [Tone, string[]][] = [
  ['ok', ['pass', 'accepted', 'acknowledged', 'issued', 'closed', 'reviewed', 'completed', 'paid', 'in_service', 'active', 'resolved', 'authorized', 'done', 'approved', 'converted', 'in_your_scope']],
  ['bad', ['fail', 'declined', 'cancelled', 'withdrawn', 'invalidated', 'expired', 'concern_raised', 'disputed', 'retired', 'rejected', 'revoked', 'overdue', 'affected']],
  ['warn', ['on_hold', 'needs_clarification', 'clarification', 'returned_for_correction', 'revision_requested', 'pending', 'pending_internal_approval', 'closed_with_exception', 'closed_without_receipt', 'pass_with_limitation', 'out_for_calibration', 'pending_review', 'suspended', 'pending_verification', 'your_own_work', 'ready_to_return', 'due_soon', 'late', 'needs_reassignment']],
  ['violet', ['awaiting_review', 'submitted', 'new']],
  ['neutral', ['superseded', 'draft', 'not_invoiced', 'used', 'outside_your_scope', 'your_upload']],
];
const tone = computed<Tone>(() => TONES.find(([, vs]) => vs.includes(props.value ?? ''))?.[0] ?? 'info');
</script>
<template>
  <StatusBadge :tone="tone" :label="label(value)" />
</template>
