<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { ago, noticeKind, useNotifications } from '../lib/notifications';

/*
 * The bell in the top bar (docs/29 §13): opens the latest notifications first, with
 * "See all notifications" at the foot. Closes on Escape, outside click or navigation.
 */
defineProps<{ compact?: boolean }>();
const { recent, unread, loaded, loading, error, load, readAll } = useNotifications();
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const route = useRoute();
watch(() => route.fullPath, () => (open.value = false));
watch(open, (o) => o && void load());

function onDoc(e: MouseEvent) {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (open.value && e.key === 'Escape') {
    open.value = false;
    void nextTick(() => trigger.value?.focus());
  }
}
onMounted(() => {
  document.addEventListener('mousedown', onDoc);
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDoc);
  document.removeEventListener('keydown', onKey);
});
const badge = (n: number) => (n > 99 ? '99+' : String(n));
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      class="relative grid place-items-center text-ink-2 hover:bg-sunken hover:text-ink"
      :class="[compact ? 'size-10 rounded-md' : 'size-9 rounded-full', { 'bg-sunken text-ink': open }]"
      :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'"
      aria-haspopup="true"
      :aria-expanded="open"
      data-notifications-menu
      @click="open = !open"
    >
      <NavIcon name="bell" :size="compact ? 20 : 18" />
      <span v-if="unread" class="absolute min-w-[18px] rounded-full border-2 border-surface bg-accent px-1 text-center text-[10px] leading-[14px] font-semibold text-white tnum" :class="compact ? 'top-1 right-0.5' : '-top-0.5 -right-0.5'" aria-hidden="true">{{ badge(unread) }}</span>
    </button>

    <Transition name="drop">
      <div v-if="open" class="notif-panel" role="dialog" aria-label="Recent notifications" data-notifications-panel>
        <div class="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <p class="text-[14px] font-semibold text-ink">Notifications</p>
            <p class="text-[12px] text-ink-3">{{ unread ? `${unread} unread` : 'You are all caught up' }}</p>
          </div>
          <button v-if="unread" type="button" class="text-[12.5px] font-medium text-accent-ink hover:underline" @click="readAll">Mark all read</button>
        </div>

        <div class="max-h-[min(26rem,60dvh)] overflow-y-auto">
          <p v-if="!loaded && loading" class="px-4 py-6 text-center text-[13px] text-ink-3">Loading…</p>
          <p v-else-if="error && !loaded" class="px-4 py-6 text-center text-[13px] text-bad">{{ error }}</p>
          <div v-else-if="!recent.length" class="grid place-items-center gap-2 px-4 py-8 text-center">
            <span class="grid size-10 place-items-center rounded-full bg-sunken text-ink-3"><NavIcon name="bell" :size="18" /></span>
            <p class="text-[13.5px] font-medium text-ink">No notifications yet</p>
            <p class="max-w-56 text-[12.5px] text-ink-3">Assignments, reviews and steps that need you will show up here.</p>
          </div>
          <ul v-else class="py-1">
            <li v-for="n in recent" :key="n.id">
              <RouterLink :to="n.link || '/app'" class="notif-row" :data-unread="!n.read_at || undefined">
                <span class="notif-icon"><NavIcon :name="noticeKind(n.record_kind).icon" :size="15" /></span>
                <span class="min-w-0 flex-1">
                  <span class="line-clamp-2 text-[13px] leading-snug" :class="n.read_at ? 'text-ink-2' : 'font-medium text-ink'"><span v-if="!n.read_at" class="sr-only">Unread: </span>{{ n.title }}</span>
                  <span class="mt-0.5 block text-[11.5px] text-ink-3">{{ noticeKind(n.record_kind).label }} · {{ ago(n.created_at) }}</span>
                </span>
                <span v-if="!n.read_at" class="mt-1.5 size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </div>

        <RouterLink to="/notifications" class="flex h-11 items-center justify-center gap-1.5 border-t border-line text-[13px] font-medium text-accent-ink hover:bg-canvas" data-see-all>
          See all notifications <NavIcon name="arrow" :size="14" />
        </RouterLink>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.notif-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 50;
  width: min(23rem, calc(100vw - 1rem));
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  box-shadow: var(--shadow-pop);
}
@media (max-width: 1023px) {
  .notif-panel { position: fixed; top: 3.75rem; right: 0.5rem; }
}
.notif-row {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.625rem 1rem;
}
.notif-row:hover { background: var(--color-canvas); }
.notif-row[data-unread] { background: color-mix(in srgb, var(--color-accent-soft) 45%, transparent); }
.notif-row[data-unread]:hover { background: var(--color-accent-soft); }
.notif-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 2rem;
  height: 2rem;
  border-radius: 0.5rem;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-ink-2);
}
</style>
