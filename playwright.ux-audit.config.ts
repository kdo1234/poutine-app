import { defineConfig } from '@playwright/test'
import { withSocketGuard } from './tests/support/socketGuard'

// Opt-in Mac usability audit (tests/electron/ux-audit/*.audit.ts): walks every desktop
// surface of the built app (temp profile, fake home, seeded demo vault — the same harness
// as the Electron e2e) in light and dark mode at two window sizes, runs the layout lint
// (tests/support/layoutLint.ts) and saves screenshots + findings JSON to
// POUTINE_UX_AUDIT_OUT (default test-results/ux-audit). Run with `npm run ux:audit:mac`.
export default defineConfig(withSocketGuard({
  testDir: './tests/electron/ux-audit',
  testMatch: /.*\.audit\.ts/,
  globalSetup: ['./tests/electron/globalSetup.ts', './scripts/lib/runTempRootGlobalSetup.mjs'],
  globalTeardown: './tests/electron/globalTeardown.ts',
  globalTimeout: 45 * 60_000,
  workers: 1,
  fullyParallel: false,
  timeout: 20 * 60_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  outputDir: 'test-results/ux-audit-runner',
}))
