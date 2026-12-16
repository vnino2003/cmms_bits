<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '@bsp/ui/api';

/* This week's visits, pickups and deliveries from the schedule (/schedule), next 7 days. */
interface Item { kind: string; id: string; number: string; date: string | null; time: string | null; status: string; client_name: string; site_name: string; people: { name: string }[]; jobs: { id: string; number: string }[] }
const items = ref<Item[] | null>(null);
const today = ref('');
onMounted(async () => {
  try {
    const r = await api.get<{ today: string; items: Item[] }>('/schedule?view=upcoming');
    today.value = r.today;
    items.value = r.items;
  } catch {
    items.value = [];
  }
});
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const days = computed(() => {
  if (!items.value) return [];
  const end = addDays(today.value, 6);
  const by = new Map<string, Item[]>();
  for (const i of items.value) if (i.date && i.date >= today.value && i.date <= end) by.set(i.date, [...(by.get(i.date) ?? []), i]);
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, list]) => ({ date, list }));
});
const count = computed(() => days.value.reduce((n, d) => n + d.list.length, 0));
function dayLabel(d: string) {
  if (d === today.value) return 'Today';
  if (d === addDays(today.value, 1)) return 'Tomorrow';
  return new Intl.DateTimeFormat('en-PH', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
}
const KIND: Record<string, string> = { visit: 'Visit', pickup: 'Pickup', delivery: 'Delivery' };
const DONE = ['completed', 'delivered', 'collected', 'done', 'cancelled'];
const link = (i: Item) => (i.kind === 'visit' ? (i.jobs[0] ? `/jobs/${i.jobs[0].id}` : '/visits') : `/movements/${i.id}`);
</script>

<template>
  <section class="panel overflow-hidden" aria-labelledby="week-h" data-week>
    <div class="panel-head flex-nowrap items-start">
      <div>
        <h2 id="week-h" class="panel-title">This week</h2>
        <p class="panel-desc">{{ items ? `${count} visit${count === 1 ? '' : 's'}, pickups and deliveries in the next 7 days` : 'Loading the schedule' }}</p>
      </div>
      <RouterLink to="/visits" class="btn btn-ghost h-8 px-2.5 text-[13px]">Schedule</RouterLink>
    </div>
    <p v-if="items && !count" class="px-5 py-6 text-[13.5px] text-ink-3">Nothing is planned for the next 7 days.</p>
    <div v-for="d in days" :key="d.date">
      <p class="border-b border-line bg-canvas/60 px-5 py-1.5 text-[12px] font-medium text-ink-3">{{ dayLabel(d.date) }}</p>
      <ul class="rows">
        <li v-for="i in d.list.slice(0, 5)" :key="i.id">
          <RouterLink :to="link(i)" class="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-3 px-5 py-2.5 transition-colors hover:bg-canvas" :class="{ 'opacity-60': DONE.includes(i.status) }">
            <span class="tnum pt-px text-[13px] font-medium text-ink-2">{{ i.time ?? '—' }}</span>
            <span class="min-w-0">
              <span class="block truncate text-[13.5px] text-ink"><span class="text-ink-3">{{ KIND[i.kind] ?? i.kind }}</span> · {{ i.client_name }}</span>
              <span class="block truncate text-[12px] text-ink-3">{{ i.site_name }}<template v-if="i.people.length"> · {{ i.people.map((p) => p.name).join(', ') }}</template><template v-if="DONE.includes(i.status)"> · done</template></span>
            </span>
          </RouterLink>
        </li>
        <li v-if="d.list.length > 5" class="px-5 py-2 text-[12.5px] text-ink-3">and {{ d.list.length - 5 }} more</li>
      </ul>
    </div>
  </section>
</template>
