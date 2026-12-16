import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { setUnauthorizedHandler } from '@bsp/ui/api';
import { onActionFeedback } from '@bsp/ui/components/useAsync';
import { useToast } from '@bsp/ui/stores/toast';
import { STAFF_LOGIN } from './lib/signin';
import { vStack } from './lib/stack';
import { router } from './router';
import { useSession } from './stores/session';
import './main.css';

const app = createApp(App).use(createPinia()).use(router);
// v-stack: tables that become labelled cards on phones (lib/stack.ts, styles/records.css).
app.directive('stack', vStack);
// Session expired or revoked: back to the staff sign-in, keeping the page (validated again after sign-in).
// A failed sign-in or the session probe itself is not an expiry; public calls never need a session.
setUnauthorizedHandler((path) => {
  if (path.startsWith('/auth/login') || path === '/me' || path.startsWith('/public/')) return;
  const s = useSession();
  s.me = null;
  if (!router.currentRoute.value.meta.public) void router.push({ path: STAFF_LOGIN, query: { next: router.currentRoute.value.fullPath } });
});
// Every action's success message and error also show as a toast (docs/29 §15); the inline text stays for context.
onActionFeedback((tone, text) => useToast().push(text, tone));
// Mount after the first navigation resolves, so a public page never briefly renders the signed-in shell.
void router.isReady().then(() => app.mount('#app'));
