import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { surfaceConfig } from '../../packages/ui/vite-surface.ts';

// Staff app: its own origin and port (default 5175); API on 8788 through a same-origin proxy.
export default defineConfig(surfaceConfig('staff', fileURLToPath(new URL('.', import.meta.url))));
