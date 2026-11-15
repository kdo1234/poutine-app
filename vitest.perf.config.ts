import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// `npm run test:perf`: performance budgets.
// - `src/**/*.perf.test.ts`: in-process budgets under jsdom (large vault, lists).
// - `tests/perf/**/*.perf.test.ts`: budgets that build the app or drive the real Electron app;
//   they run in Node (esbuild/Vite and child processes do not work under jsdom).
export default defineConfig({
  plugins: [react()],
  test: {
    testTimeout: 600_000,
    hookTimeout: 600_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'perf-dom',
          environment: 'jsdom',
          include: ['src/**/*.perf.test.ts'],
          globals: true,
          setupFiles: './src/test/setup.ts',
        },
      },
      {
        extends: true,
        test: {
          name: 'perf-node',
          environment: 'node',
          include: ['tests/perf/**/*.perf.test.ts'],
          // Builds and app launches must not compete for CPU with each other.
          fileParallelism: false,
          // These launch the real Electron app: the same window-surface guard as the Playwright runs (TEST-2).
          globalSetup: ['./tests/support/surfaceGuardSetup.ts', './scripts/lib/runTempRootGlobalSetup.mjs'],
        },
      },
    ],
  },
})
