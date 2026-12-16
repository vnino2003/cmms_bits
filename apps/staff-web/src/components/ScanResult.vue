<script setup lang="ts">
import { computed } from 'vue';

/*
 * docs/31: what a scan found. One unit: its identity, then the open jobs the viewer may open (one → a clear "Open job";
 * several → each told apart by service, request, date and technician). In a job: match or mismatch, never silently
 * switched. Nothing here starts a job or records anything.
 */
const props = defineProps<{ result: any; inJob?: boolean }>();
const emit = defineEmits<{ again: []; pick: [string] }>();
const r = computed(() => props.result);
const one = computed(() => (r.value?.jobs?.length === 1 ? r.value.jobs[0] : null));
</script>

<template>
  <section class="space-y-3" data-scan-result :data-result="r.result" :data-match="r.match === null ? undefined : String(r.match)">
    <!-- In a job: identity check -->
    <div v-if="inJob && r.match === true" class="rounded-xl border border-ok/30 bg-ok-soft/60 p-3" role="status" data-scan-match>
      <p class="font-semibold text-ok">Correct unit</p>
      <p class="text-[13.5px] text-ink-2">This is the unit of {{ r.expected?.number }} (SN {{ r.expected?.serial_no }}). Nothing was started or changed.</p>
    </div>
    <div v-else-if="inJob && r.expected" class="rounded-xl border border-bad/30 bg-bad-soft/60 p-3" role="alert" data-scan-mismatch>
      <p class="font-semibold text-bad">Not this job’s unit</p>
      <p class="text-[13.5px] text-ink-2">{{ r.expected.number }} is for {{ r.expected.model }} · SN <span class="font-mono">{{ r.expected.serial_no }}</span>.<template v-if="r.unit"> You scanned SN <span class="font-mono">{{ r.unit.serial_no }}</span>.</template> Do not record work on this unit under this job.</p>
    </div>

    <div v-if="r.result === 'none'" class="rounded-xl border border-line bg-canvas p-3 text-[14px]" data-scan-none>
      <p class="font-medium">No unit found</p>
      <p class="text-ink-2">{{ r.message }}</p>
    </div>

    <div v-else-if="r.result === 'several'" class="space-y-2">
      <p class="text-[14px] text-ink-2">{{ r.message }}</p>
      <button v-for="u in r.units" :key="u.id" type="button" class="w-full rounded-xl border border-line bg-surface p-3 text-left hover:border-line-strong" @click="emit('pick', u.serial_no)">
        <span class="block font-medium">{{ u.model }}</span><span class="block font-mono text-[13px]">SN {{ u.serial_no }}</span><span class="block text-[12.5px] text-ink-3">{{ u.client_name }} · {{ u.site_name }}</span>
      </button>
    </div>

    <template v-else-if="r.result === 'unit'">
      <div class="rounded-xl border border-line bg-surface p-3" data-scan-unit>
        <p class="text-[12px] font-medium text-ink-3">{{ r.unit.code ?? 'Unit' }} · {{ r.how === 'external' ? 'client label (mapped)' : r.how === 'serial_or_tag' ? 'found by serial / tag' : 'BITS label' }}</p>
        <p class="text-[16px] leading-snug font-semibold break-words">{{ r.unit.model }}</p>
        <p class="font-mono text-[14px] break-all">SN {{ r.unit.serial_no }}<template v-if="r.unit.asset_tag"> · {{ r.unit.asset_tag }}</template></p>
        <p class="text-[13px] text-ink-3">{{ r.unit.client_name }} · {{ r.unit.site_name }}<template v-if="r.unit.department_name"> · {{ r.unit.department_name }}</template></p>
        <p v-if="r.unit.status !== 'active'" class="mt-1 text-[13px] text-warn">This unit is {{ r.unit.status.replace('_', ' ') }}.</p>
      </div>
      <template v-if="!inJob">
        <RouterLink v-if="one" :to="`/jobs/${one.id}`" class="btn btn-primary btn-xl w-full justify-center" data-open-job>Open {{ one.number }} · {{ one.service }}</RouterLink>
        <ul v-else-if="r.jobs.length" class="space-y-2" aria-label="Open jobs on this unit">
          <li v-for="j in r.jobs" :key="j.id">
            <RouterLink :to="`/jobs/${j.id}`" class="block rounded-xl border border-line bg-surface p-3 hover:border-accent/40" data-scan-job>
              <span class="flex flex-wrap items-baseline justify-between gap-2"><span class="font-mono font-semibold">{{ j.number }}</span><span class="text-[12.5px] text-ink-3">{{ j.request_number }}</span></span>
              <span class="block text-[14.5px] font-medium">{{ j.service }} · {{ j.service_location === 'on_site' ? 'On site' : 'Workshop' }}</span>
              <span class="block text-[13px] text-ink-2">{{ j.lifecycle }}<template v-if="j.planned_date"> · visit {{ j.planned_date }}</template><template v-if="j.assignee_name && !j.mine"> · {{ j.assignee_name }}</template></span>
            </RouterLink>
          </li>
        </ul>
        <p v-else class="rounded-xl border border-line bg-canvas p-3 text-[14px] text-ink-2" data-scan-no-jobs>{{ r.message }}</p>
        <RouterLink v-if="r.unit && !r.jobs.length" :to="`/equipment/${r.unit.id}`" class="link text-[13.5px]">Open the unit’s record</RouterLink>
      </template>
    </template>
    <button type="button" class="btn w-full sm:w-auto" data-scan-again @click="emit('again')">Scan another</button>
  </section>
</template>
