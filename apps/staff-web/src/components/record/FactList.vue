<script setup lang="ts">
/*
 * Key facts of a record as a definition list. A fact with no value shows "—"; `to` makes the value a
 * link; `hidden` drops the fact (e.g. not relevant to this record or this reader).
 */
export interface Fact { label: string; value?: string | number | null; to?: string | null; sub?: string | null; hidden?: boolean; mono?: boolean; tone?: 'warn' | 'bad' }
defineProps<{ facts: Fact[]; stacked?: boolean }>();
</script>
<template>
  <dl :class="['factlist', stacked ? 'stacked' : '']">
    <div v-for="f in facts.filter((x) => !x.hidden)" :key="f.label">
      <dt>{{ f.label }}</dt>
      <dd :class="[f.mono ? 'font-mono text-[13px]' : '', f.tone === 'warn' ? 'text-warn' : f.tone === 'bad' ? 'text-bad' : '']">
        <RouterLink v-if="f.to && f.value" class="link" :to="f.to">{{ f.value }}</RouterLink>
        <template v-else>{{ f.value === '' || f.value == null ? '—' : f.value }}</template>
        <span v-if="f.sub" class="sub">{{ f.sub }}</span>
      </dd>
    </div>
    <slot />
  </dl>
</template>
