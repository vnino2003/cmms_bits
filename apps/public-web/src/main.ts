import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router';
import './main.css';

// Public website: no session is loaded and no unauthorized handler is installed (there is nothing to sign in to).
const app = createApp(App).use(router);
void router.isReady().then(() => app.mount('#app'));
