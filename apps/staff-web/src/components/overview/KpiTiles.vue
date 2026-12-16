<script setup lang="ts">
/*
 * The few numbers that matter to the signed-in person (docs/29 §10). Every value is the server's;
 * each tile opens the list behind it. A tile with work in a warning or blocking state is tinted.
 */
export interface Kpi { key: string; label: string; value: number; to: string; hint?: string; tone?: 'warn' | 'bad' }
defineProps<{ tiles: Kpi[] }>();
const fmt = (n: number) => new Intl.NumberFormat('en-PH').format(n);
</script>

<template>
  <ul class="kpis" data-kpis>
    <li v-for="t in tiles" :key="t.key">
      <RouterLink :to="t.to" class="kpi" :class="t.value > 0 && t.tone ? `kpi--${t.tone}` : ''" :data-kpi="t.key">
        <span class="kpi-label">{{ t.label }}</span>
        <span class="kpi-value">{{ fmt(t.value) }}</span>
        <span v-if="t.hint" class="kpi-hint">{{ t.hint }}</span>
      </RouterLink>
    </li>
  </ul>
</template>
