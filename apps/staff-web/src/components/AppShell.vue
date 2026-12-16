<script setup lang="ts">
import { ROLE_LABEL, type ProviderRole } from '@bsp/shared';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { STAFF_LOGIN } from '../lib/signin';
import { canOpen, navGroups, navMode, type NavItem } from '../nav';
import { useSession } from '../stores/session';
import { usePageContext } from '../stores/pageContext';
import BrandMark from './BrandMark.vue';
import DemoBanner from './DemoBanner.vue';
import ProfileMenu from './ProfileMenu.vue';
import NotificationsMenu from './NotificationsMenu.vue';
import { useNotifications } from '../lib/notifications';
import { useToast } from '@bsp/ui/stores/toast';
import CommandPalette, { type PaletteItem } from './CommandPalette.vue';

/*
 * Staff workspace shell (docs/12-STAFF-REDESIGN.md).
 *  - Desktop: a light, compact sidebar (the person's destinations by group) and a top bar with the
 *    breadcrumb, the ONE "Go to" control (Ctrl/⌘ K), notifications and the account menu (docs/29 §12).
 *  - Mobile/tablet: a top bar (menu, brand, Go to, notifications) and a slide-in drawer with the
 *    same navigation. Technician-only accounts also get a 3-item bottom bar on their list pages (not on a job,
 *    where the work form owns the bottom edge). No floating launchers, so nothing covers page actions.
 * Navigation is a visual convenience only: the router guard and the server enforce access.
 */
const s = useSession();
const ctx = usePageContext();
const route = useRoute();
const router = useRouter();
const drawerOpen = ref(false);
const paletteOpen = ref(false);
const online = ref(navigator.onLine);
const { unread, load: loadNotices, onArrival } = useNotifications();
/* docs/31: a notification that arrives while the person works shows as a toast too (open it from there). */
const toast = useToast();
onArrival((fresh) => {
  if (fresh.length > 2) {
    toast.push(`${fresh.length} new notifications`, 'info', { title: 'New notifications', action: { label: 'See all', run: () => void router.push('/notifications') } });
    return;
  }
  for (const x of fresh) toast.push(x.title, 'info', { title: 'New notification', action: x.link ? { label: 'Open', run: () => void router.push(x.link) } : undefined });
});
/** Desktop sidebar: full, or a slim icon rail (remembered on this device). */
const NAV_KEY = 'staff.nav.collapsed';
const collapsed = ref(localStorage.getItem(NAV_KEY) === '1');
watch(collapsed, (c) => localStorage.setItem(NAV_KEY, c ? '1' : '0'));
const menuButton = ref<HTMLButtonElement | null>(null);
const drawer = ref<HTMLElement | null>(null);

const groups = computed(() => navGroups(s));
const roleLine = computed(() => (s.me?.roles ?? []).map((r) => ROLE_LABEL[r as ProviderRole] ?? r.replace(/_/g, ' ')).join(', ') || 'No role assigned');
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Items may carry a query (e.g. a jobs queue); match it exactly, otherwise match the path and below. */
function isActive(item: { to: string; exact?: boolean }) {
  const [path, query] = item.to.split('?') as [string, string | undefined];
  const onPath = item.exact ? route.path === path : route.path === path || route.path.startsWith(`${path}/`);
  return query ? onPath && route.fullPath.includes(query) : onPath;
}
/** The most specific active item wins (e.g. /settings/email over /settings). */
const activeTo = computed(() => {
  let best: NavItem | null = null;
  for (const g of groups.value) for (const i of g.items) if (isActive(i) && (!best || i.to.length > best.to.length)) best = i;
  return best?.to ?? null;
});

const paletteItems = computed<PaletteItem[]>(() => {
  const out: PaletteItem[] = [];
  if (s.can('requests.manage')) out.push({ to: '/requests/new', label: 'New service request', icon: 'plus', group: 'Actions', hint: 'create encode phone email' });
  for (const g of groups.value) for (const i of g.items) out.push({ to: i.to, label: i.label, icon: i.icon, group: g.name || 'Workspace' });
  out.push({ to: '/notifications', label: 'Notifications', icon: 'bell', group: 'Account' }, { to: '/change-password', label: 'Profile & password', icon: 'key', group: 'Account' });
  return out;
});

/** Once a record header scrolls away: the record, its state and its step, shown in the top bar (docs/29 §14). */
const peek = computed(() => {
  if (ctx.path !== route.path || !ctx.headerHidden || !ctx.record) return null;
  const p = ctx.progress;
  return { label: ctx.record.label, state: ctx.record.state ?? null, step: p ? (p.done === p.total ? `${p.total}/${p.total} done` : `Step ${Math.min(p.done + 1, p.total)}/${p.total}${p.current ? ` · ${p.current}` : ''}`) : null };
});
/*
 * docs/31: phones and tablets get a bottom bar with the person's most frequent places (by role, at most four) and
 * "More", which opens the full menu. The technician's bar has Scan in the middle. A page with its own sticky bottom
 * actions (the work form) keeps the bottom edge: the bar steps aside there. Desktop keeps the sidebar only.
 */
type DockItem = { to: string; label: string; icon: string; primary?: boolean };
const DOCK_BY_ROLE: { when: () => boolean; items: DockItem[] }[] = [
  { when: () => navMode(s) === 'technician', items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/jobs', label: 'My jobs', icon: 'tasks' }, { to: '/scan', label: 'Scan', icon: 'scan', primary: true }] },
  { when: () => (s.me?.roles ?? []).includes('coordinator'), items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/requests', label: 'Requests', icon: 'requests' }, { to: '/visits', label: 'Schedule', icon: 'calendar' }, { to: '/jobs', label: 'Jobs', icon: 'workorders' }] },
  { when: () => (s.me?.roles ?? []).includes('service_manager'), items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/jobs', label: 'Jobs', icon: 'workorders' }, { to: '/jobs?queue=completion', label: 'Sign-off', icon: 'receipts' }, { to: '/quotations?status=pending_internal_approval', label: 'Approvals', icon: 'approvals' }] },
  { when: () => s.can('jobs.review'), items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/jobs?queue=review', label: 'Review', icon: 'review' }, { to: '/procedures', label: 'Checklists', icon: 'checklists' }] },
  { when: () => s.can('documents.issue'), items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/jobs?queue=issuance', label: 'Issue', icon: 'signature' }, { to: '/documents', label: 'Documents', icon: 'documents' }] },
  { when: () => (s.me?.roles ?? []).includes('asset_officer'), items: [{ to: '/app', label: 'Today', icon: 'today' }, { to: '/inventory', label: 'Inventory', icon: 'catalog' }, { to: '/instruments', label: 'Instruments', icon: 'instruments' }] },
  { when: () => navMode(s) === 'access', items: [{ to: '/app', label: 'Today', icon: 'home' }, { to: '/users', label: 'Staff', icon: 'users' }, { to: '/settings', label: 'Settings', icon: 'settings' }, { to: '/audit', label: 'Audit', icon: 'audit' }] },
];
const dockItems = computed<DockItem[]>(() => (DOCK_BY_ROLE.find((d) => d.when())?.items ?? [{ to: '/app', label: 'Today', icon: 'today' }]).filter((x) => canOpen(s, x.to)));
const showDock = computed(() => Boolean(s.me) && !ctx.ownsBottom);
/** A dock item is current when its path matches and, if it carries a query, the query too. */
const dockActive = (x: DockItem) => { const [p, qy] = x.to.split('?') as [string, string | undefined]; const on = p === '/app' ? route.path === '/app' : route.path === p || route.path.startsWith(p + '/'); return qy ? on && route.fullPath.includes(qy) : on && !(dockItems.value.some((o) => o !== x && o.to.startsWith(p + '?') && route.fullPath.includes(o.to.split('?')[1]!))); };
/** Breadcrumb: navigation group › destination (› record, on detail pages). */
const crumbs = computed(() => {
  for (const g of groups.value)
    for (const item of g.items)
      if (item.to === activeTo.value) {
        const out: { label: string; to?: string }[] = [];
        if (g.name) out.push({ label: g.name });
        const base = item.to.split('?')[0]!;
        const deeper = !item.exact && route.path !== base && route.path.startsWith(`${base}/`);
        out.push({ label: item.label, to: deeper ? base : undefined });
        // The open record by its number or name (registered by the record page), so the bar keeps
        // naming it after the page header scrolls away.
        if (deeper) out.push({ label: route.path.endsWith('/new') ? 'New' : ctx.path === route.path && ctx.record ? ctx.record.label : 'Record' });
        return out;
      }
  if (route.path === '/notifications') return [{ label: 'Account' }, { label: 'Notifications' }];
  if (route.path === '/change-password') return [{ label: 'Account' }, { label: 'Profile & password' }];
  return [{ label: 'Workspace' }];
});

async function refreshUnread() {
  await loadNotices(); // keeps the last value on error
}
watch(
  () => route.fullPath,
  () => {
    drawerOpen.value = false;
    void refreshUnread();
  },
);
watch(drawerOpen, async (o) => {
  document.body.style.overflow = o ? 'hidden' : '';
  if (o) {
    await nextTick();
    drawer.value?.querySelector<HTMLElement>('a, button')?.focus();
  } else menuButton.value?.focus({ preventScroll: true });
});
function openPalette() {
  drawerOpen.value = false;
  paletteOpen.value = true;
}
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && drawerOpen.value) drawerOpen.value = false;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (paletteOpen.value) paletteOpen.value = false;
    else openPalette();
  }
  // Keep keyboard focus inside the open drawer.
  if (e.key === 'Tab' && drawerOpen.value && drawer.value) {
    const list = [...drawer.value.querySelectorAll<HTMLElement>('a, button')];
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      last?.focus();
      e.preventDefault();
    } else if (!e.shiftKey && document.activeElement === last) {
      first?.focus();
      e.preventDefault();
    }
  }
};
const setOnline = () => (online.value = navigator.onLine);
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  document.addEventListener('keydown', onKey);
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  void refreshUnread();
  timer = setInterval(() => document.visibilityState === 'visible' && void refreshUnread(), 30_000);
});
onUnmounted(() => {
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('online', setOnline);
  window.removeEventListener('offline', setOnline);
  document.body.style.overflow = '';
  if (timer) clearInterval(timer);
});

const initials = computed(() =>
  (s.me?.full_name ?? '')
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join(''),
);
async function signOut() {
  await s.logout();
  await router.replace(STAFF_LOGIN);
}
const itemClass = (active: boolean) =>
  active ? 'bg-accent-soft font-medium text-accent-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink';
</script>

<template>
  <div class="app-shell min-h-dvh">
    <a href="#workspace-main" class="skip-link" :inert="drawerOpen">Skip to content</a>
    <div v-if="!online" class="no-print sticky top-0 z-40 bg-warn px-4 py-1.5 text-center text-[13px] font-medium text-white" role="status">
      You are offline. Nothing is saved until the connection returns.
    </div>

    <!-- Mobile / tablet top bar -->
    <header :inert="drawerOpen" class="app-topbar sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-line bg-surface/95 px-2 backdrop-blur lg:hidden">
      <button ref="menuButton" type="button" class="grid size-10 place-items-center rounded-md text-ink-2 hover:bg-sunken" aria-label="Open navigation" aria-controls="nav-drawer" :aria-expanded="drawerOpen" @click="drawerOpen = true">
        <NavIcon name="menu" />
      </button>
      <span v-if="peek" class="ml-1 flex min-w-0 flex-1 flex-col leading-tight" data-record-peek>
        <span class="truncate font-mono text-[13.5px] font-semibold text-ink">{{ peek.label }}</span>
        <span class="truncate text-[11.5px] text-ink-3">{{ [peek.state, peek.step].filter(Boolean).join(' · ') }}</span>
      </span>
      <template v-else>
        <RouterLink to="/app" aria-label="Overview" class="ml-1 flex items-center"><BrandMark :size="18" :show-name="false" /></RouterLink>
        <span class="ml-auto" />
      </template>
      <button type="button" class="grid size-10 place-items-center rounded-md text-ink-2 hover:bg-sunken" aria-label="Go to a page" aria-keyshortcuts="Control+K Meta+K" @click="openPalette"><NavIcon name="search" /></button>
      <NotificationsMenu compact />
      <ProfileMenu class="ml-1" compact :name="s.me?.full_name ?? ''" :initials="initials" :role-line="roleLine" :unread="unread" @sign-out="signOut" />
    </header>

    <!-- Mobile / tablet navigation drawer -->
    <Transition name="drawer">
      <div v-if="drawerOpen" class="fixed inset-0 z-40 lg:hidden">
        <div class="absolute inset-0 bg-ink/30" aria-hidden="true" @click="drawerOpen = false" />
        <nav id="nav-drawer" ref="drawer" class="drawer-panel absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col overflow-y-auto border-r border-line bg-surface shadow-pop" aria-label="Main">
          <div class="flex h-14 shrink-0 items-center justify-between border-b border-line pr-2 pl-4">
            <BrandMark :size="18" />
            <button type="button" class="grid size-10 place-items-center rounded-md text-ink-2 hover:bg-sunken" aria-label="Close navigation" @click="drawerOpen = false"><NavIcon name="close" /></button>
          </div>
          <div class="flex-1 px-2 py-2">
            <template v-for="g in groups" :key="g.name">
              <p v-if="g.name" class="px-2.5 pt-3 pb-1 text-[11.5px] font-medium text-ink-3">{{ g.name }}</p>
              <RouterLink v-for="item in g.items" :key="item.to" :to="item.to" class="flex min-h-10 items-center gap-3 rounded-md px-2.5 text-[14.5px]" :class="itemClass(item.to === activeTo)" :aria-current="item.to === activeTo ? 'page' : undefined">
                <NavIcon :name="item.icon" :size="18" />{{ item.label }}
              </RouterLink>
            </template>
          </div>
        </nav>
      </div>
    </Transition>

    <div class="flex">
      <!-- Desktop sidebar -->
      <aside class="workspace-sidebar sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r border-line bg-surface lg:flex" :class="collapsed ? 'w-[64px]' : 'w-[232px]'" :data-collapsed="collapsed || undefined">
        <div class="flex h-14 shrink-0 items-center" :class="collapsed ? 'justify-center px-2' : 'px-4'">
          <RouterLink to="/app" aria-label="Overview" class="inline-flex rounded-md"><BrandMark :size="19" :show-name="!collapsed" /></RouterLink>
        </div>
        <nav class="flex-1 px-2 pb-3" aria-label="Main">
          <div v-for="(g, gi) in groups" :key="g.name" :class="{ 'mt-4': gi > 0 }">
            <p v-if="g.name && !collapsed" class="px-2.5 pb-1 text-[11.5px] font-medium text-ink-3">{{ g.name }}</p>
            <hr v-else-if="g.name" class="mx-3 mb-2 border-line" />
            <div class="space-y-px">
              <RouterLink
                v-for="item in g.items"
                :key="item.to"
                :to="item.to"
                class="flex h-8 items-center gap-2.5 rounded-md text-[13.5px]"
                :class="[itemClass(item.to === activeTo), collapsed ? 'mx-auto w-10 justify-center' : 'px-2.5']"
                :title="collapsed ? item.label : undefined"
                :aria-current="item.to === activeTo ? 'page' : undefined"
              >
                <span :class="item.to === activeTo ? 'text-accent' : 'text-ink-3'"><NavIcon :name="item.icon" :size="17" /></span>
                <span :class="collapsed ? 'sr-only' : 'truncate'">{{ item.label }}</span>
              </RouterLink>
            </div>
          </div>
        </nav>
      </aside>

      <div class="min-w-0 flex-1" :inert="drawerOpen">
        <!-- Desktop top bar: where you are, and the one Go-to control -->
        <div class="desk-topbar no-print sticky top-0 z-20 hidden h-14 items-center justify-between gap-4 border-b border-line bg-surface/85 px-6 backdrop-blur-md lg:flex xl:px-8">
          <div class="flex min-w-0 items-center gap-3">
          <button type="button" class="-ml-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-sunken hover:text-ink" :aria-label="collapsed ? 'Expand side menu' : 'Collapse side menu'" :aria-expanded="!collapsed" data-nav-toggle @click="collapsed = !collapsed"><NavIcon name="menu" :size="19" /></button>
          <nav aria-label="Breadcrumb" class="min-w-0 shrink-0">
            <ol class="flex items-center gap-1.5 text-[13px]">
              <li v-for="(c, ci) in crumbs" :key="c.label + ci" class="flex min-w-0 items-center gap-1.5">
                <span v-if="ci > 0" class="text-ink-3/60"><NavIcon name="chevron" :size="14" /></span>
                <RouterLink v-if="c.to" :to="c.to" class="truncate text-ink-3 hover:text-ink">{{ c.label }}</RouterLink>
                <span v-else class="truncate" :class="ci === crumbs.length - 1 ? 'font-medium text-ink' : 'text-ink-3'" :aria-current="ci === crumbs.length - 1 ? 'page' : undefined">{{ c.label }}</span>
              </li>
            </ol>
          </nav>
          <Transition name="peek">
            <p v-if="peek && (peek.state || peek.step)" class="topbar-peek" aria-live="off" data-record-peek>
              <span v-if="peek.state" class="tag max-w-[15rem] truncate">{{ peek.state }}</span>
              <span v-if="peek.step" class="truncate">{{ peek.step }}</span>
            </p>
          </Transition>
          </div>
          <div class="flex shrink-0 items-center gap-2">
          <button type="button" class="flex h-8 w-64 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-left text-[13px] text-ink-3 hover:border-line-strong hover:text-ink-2 xl:w-72" aria-keyshortcuts="Control+K Meta+K" @click="openPalette">
            <NavIcon name="search" :size="15" />
            <span class="flex-1">Go to…</span>
            <kbd class="rounded border border-line bg-canvas px-1.5 text-[11px] font-medium text-ink-3">{{ isMac ? '⌘K' : 'Ctrl K' }}</kbd>
          </button>
          <span class="h-6 w-px bg-line" aria-hidden="true" />
          <NotificationsMenu />
          <ProfileMenu :name="s.me?.full_name ?? ''" :initials="initials" :role-line="roleLine" :unread="unread" @sign-out="signOut" />
          </div>
        </div>

        <DemoBanner />
        <main id="workspace-main" tabindex="-1" class="workspace-main min-w-0 px-4 pt-6 outline-none sm:px-6 lg:pt-8 lg:pb-16 xl:px-10" :class="{ 'has-dock': showDock }">
          <div class="mx-auto max-w-[1320px]">
            <RouterView v-slot="{ Component, route: r }">
              <component :is="Component" :key="r.meta.keepOnQuery ? r.path : r.fullPath" class="page-enter" />
            </RouterView>
          </div>
        </main>
      </div>
    </div>

    <nav v-if="showDock" class="tech-dock no-print lg:hidden" :style="{ gridTemplateColumns: `repeat(${dockItems.length + 1}, minmax(0, 1fr))` }" aria-label="Quick navigation" :inert="drawerOpen" data-tech-dock data-mobile-nav>
      <RouterLink v-for="x in dockItems" :key="x.to" :to="x.to" class="tech-dock-item" :class="{ 'is-primary': x.primary }" :aria-current="dockActive(x) ? 'page' : undefined">
        <span class="tech-dock-icon"><NavIcon :name="x.icon" :size="21" /></span><span>{{ x.label }}</span>
      </RouterLink>
      <button type="button" class="tech-dock-item" :aria-expanded="drawerOpen" aria-controls="nav-drawer" data-dock-more @click="drawerOpen = true">
        <span class="tech-dock-icon"><NavIcon name="more" :size="21" /></span><span>More</span>
      </button>
    </nav>

    <CommandPalette :open="paletteOpen" :items="paletteItems" @close="paletteOpen = false" />
  </div>
</template>
