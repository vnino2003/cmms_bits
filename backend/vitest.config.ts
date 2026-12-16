import { defineConfig } from 'vitest/config';

// Each test world migrates and seeds its own embedded database; under parallel files the
// setup hook can exceed vitest's 10 s default on a slower machine, so it gets more time.
export default defineConfig({ test: { hookTimeout: 60_000 } });
