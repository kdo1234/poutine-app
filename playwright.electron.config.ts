import { register } from 'node:module'
import { defineConfig } from '@playwright/test'
import { withSocketGuard } from './tests/support/socketGuard'

// Vite `?raw` imports are the file's text. Playwright strips the query and parses the file
// as JavaScript (`task-list.yaml`'s `new:` stops collection). Loader and worker processes
// import this config after Playwright's loader and before the specs, so register here.
// scripts/dev/playwrightRawLoader.mjs serves the import from a non-file URL: a `file:` URL
// with `?raw` is still parsed as JavaScript.
register(new URL('./scripts/dev/playwrightRawLoader.mjs', import.meta.url))

// Windows open on a non-primary display unless the caller says otherwise, so a run never covers
// the screen the owner is using (electron/windowPlacement.ts; "primary" is not a value, set a
// display label to pick one). Inherited by the test apps through the harness.
process.env.POUTINE_WINDOW_DISPLAY ??= 'secondary'

// Desktop-app E2E over the Electron DevTools protocol (tests/electron/*.e2e.ts).
// Each spec launches the built app against a temp profile, temp vault and fake home
// (tests/electron/electronHarness.ts). Run with `npm run test:e2e:electron`.
export default defineConfig(withSocketGuard({
  testDir: './tests/electron',
  testMatch: /.*\.e2e\.ts/,
  globalSetup: ['./tests/electron/globalSetup.ts', './scripts/lib/runTempRootGlobalSetup.mjs'],
  // Kills any test app this run leaves registered (tests/electron/appRegistry.ts).
  globalTeardown: './tests/electron/globalTeardown.ts',
  // A hang fails the run instead of stalling it: the whole suite (build included) takes
  // ~15 min; per test 120 s.
  globalTimeout: 45 * 60_000,
  // One Electron app at a time: the specs are heavy and share the build output.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // N8: a flake fails the run. Retries hide it, so this stays 0 on CI too.
  retries: 0,
  // The stall reporter fails the run, naming the spec, when no test finishes for 10 minutes (L890).
  reporter: process.env.CI ? [['list'], ['./scripts/lib/stallReporter.mjs'], ['html', { open: 'never', outputFolder: 'playwright-report/electron' }]] : [['list'], ['./scripts/lib/stallReporter.mjs']],
  outputDir: 'test-results/electron',
}))
