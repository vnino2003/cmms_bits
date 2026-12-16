import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts', 'src/scripts/migrate.ts', 'src/scripts/bootstrap-admin.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  splitting: true,
  // The shared workspace package is bundled; npm dependencies stay external.
  noExternal: ['@bsp/shared'],
});
