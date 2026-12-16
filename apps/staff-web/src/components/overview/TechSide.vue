<script setup lang="ts">
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import type { QueueItem } from './types';

/*
 * The technician's paperwork beside the day (docs/28, docs/29): service sheets to get signed and
 * pickups/deliveries. Rendered after "Next up" on phones and in a side column on wide screens.
 */
defineProps<{ signatures: QueueItem[]; moves: QueueItem[] }>();
const sheetTag = (b: string | null) => (b === 'returned' ? { t: 'Returned', c: 'bg-bad-soft text-bad' } : b === 'form_to_prepare' ? { t: 'Office to prepare', c: 'bg-sunken text-ink-2' } : { t: 'To sign', c: 'bg-info-soft text-info' });
</script>

<template>
  <section v-if="signatures.length" class="panel overflow-hidden" aria-labelledby="sig-h" data-my-completion>
    <div class="panel-head flex-nowrap items-center">
      <div>
        <h2 id="sig-h" class="panel-title">Service sheets to get signed</h2>
        <p class="panel-desc">The office printed them: have each signed on site, then upload it in the job.</p>
      </div>
    </div>
    <ul class="rows">
      <li v-for="m in signatures" :key="m.id">
        <RouterLink :to="m.to" class="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-canvas">
          <span class="shrink-0 rounded-md px-2 py-0.5 text-[12px] font-semibold" :class="sheetTag(m.badge).c">{{ sheetTag(m.badge).t }}</span>
          <span class="min-w-0 flex-1"><span class="block truncate font-mono text-[14px] font-medium">{{ m.title.replace(/ · .*$/, '') }}</span><span class="block truncate text-[12.5px] text-ink-3">{{ m.sub }}</span></span>
          <NavIcon name="chevron" :size="16" class="text-ink-3" />
        </RouterLink>
      </li>
    </ul>
    <details class="about border-t border-line px-5 py-2.5">
      <summary>About signed sheets</summary>
      <p>The office prints the sheet before the visit. Have the client representative sign it on site, then upload the complete page in the job’s “Signed service sheet” step. You do not need to wait for the review or the report.</p>
    </details>
  </section>

  <section v-if="moves.length" class="panel overflow-hidden" aria-labelledby="moves-h" data-my-movements>
    <div class="panel-head">
      <div>
        <h2 id="moves-h" class="panel-title">Pickups and deliveries</h2>
        <p class="panel-desc">Logistics only: record what you collected or handed over.</p>
      </div>
    </div>
    <ul class="rows">
      <li v-for="m in moves" :key="m.id">
        <RouterLink :to="m.to" class="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-canvas">
          <span class="shrink-0 rounded-md bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent-ink">{{ m.title.startsWith('Pickup') ? 'Pickup' : 'Delivery' }}</span>
          <span class="min-w-0 flex-1">
            <span class="block truncate font-mono text-[14px] font-medium">{{ m.title.replace(/^(Pickup|Delivery) /, '') }}</span>
            <span class="block truncate text-[12.5px] text-ink-3">{{ m.title.startsWith('Pickup') ? 'Collect from the client' : m.badge === 'dispatched' ? 'Deliver to the client' : m.badge === 'returning' ? 'Bring it back to the workshop' : 'Take it from the workshop first' }} · {{ m.sub }}</span>
          </span>
          <NavIcon name="chevron" :size="16" class="text-ink-3" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
