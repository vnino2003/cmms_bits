<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';

/*
 * Account menu in the top bar (docs/29 §12): the person's avatar opens their name and role,
 * profile and password, notifications and sign out. Closes on Escape, outside click or navigation.
 */
const props = defineProps<{ name: string; initials: string; roleLine: string; unread: number; compact?: boolean }>();
const emit = defineEmits<{ signOut: [] }>();
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const route = useRoute();
watch(() => route.fullPath, () => (open.value = false));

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
const first = (props.name ?? '').split(/\s+/)[0];
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      class="flex h-9 items-center gap-2 rounded-full border border-transparent py-1 pr-1.5 pl-1 text-left transition-colors hover:border-line hover:bg-surface"
      :class="{ 'border-line bg-surface': open }"
      aria-label="Account menu"
      aria-haspopup="true"
      :aria-expanded="open"
      data-account-menu
      @click="open = !open"
    >
      <span class="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[11.5px] font-semibold text-accent-ink" aria-hidden="true">{{ initials }}</span>
      <span v-if="!compact" class="hidden max-w-36 truncate text-[13px] font-medium text-ink xl:block">{{ first }}</span>
      <NavIcon v-if="!compact" name="chevron" :size="14" class="rotate-90 text-ink-3" />
    </button>
    <Transition name="drop">
      <div v-if="open" class="absolute top-[calc(100%+6px)] right-0 z-50 w-64 rounded-xl border border-line bg-surface p-1.5 shadow-pop" data-account-panel>
        <div class="flex items-center gap-3 px-2.5 pt-2 pb-3">
          <span class="grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft text-[12.5px] font-semibold text-accent-ink" aria-hidden="true">{{ initials }}</span>
          <span class="min-w-0">
            <span class="block truncate text-[13.5px] font-medium text-ink">{{ name }}</span>
            <span class="block truncate text-[12px] text-ink-3">{{ roleLine }}</span>
          </span>
        </div>
        <div class="border-t border-line pt-1.5">
          <RouterLink to="/change-password" class="acct-item"><NavIcon name="key" :size="16" />Profile &amp; password</RouterLink>
          <RouterLink to="/notifications" class="acct-item"><NavIcon name="bell" :size="16" /><span class="flex-1">Notifications</span><span v-if="unread" class="text-[12px] text-ink-3 tnum">{{ unread }} unread</span></RouterLink>
        </div>
        <div class="mt-1.5 border-t border-line pt-1.5">
          <button type="button" class="acct-item w-full text-left" @click="emit('signOut')"><NavIcon name="signout" :size="16" />Sign out</button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.acct-item {
  display: flex;
  min-height: 2.25rem;
  align-items: center;
  gap: 0.625rem;
  border-radius: 0.5rem;
  padding: 0 0.625rem;
  font-size: 13.5px;
  color: var(--color-ink-2);
}
.acct-item:hover { background: var(--color-sunken); color: var(--color-ink); }
.acct-item :deep(svg) { color: var(--color-ink-3); }
</style>
