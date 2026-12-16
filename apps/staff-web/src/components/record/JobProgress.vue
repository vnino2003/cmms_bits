<script setup lang="ts">
import { computed } from 'vue';
import { jobSteps, type JobFacts } from '../../lib/jobProgress';
import ProgressSteps from './ProgressSteps.vue';

/* The job's progress as steps (lib/jobProgress.ts decides each step's state from the job's records). */
const props = defineProps<JobFacts>();
const steps = computed(() => jobSteps(props));
</script>

<template>
  <ProgressSteps v-if="job.status !== 'cancelled'" :steps="steps" data-job-progress />
</template>
