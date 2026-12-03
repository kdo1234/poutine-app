// The timed user journeys (PERF-1): tests/journeys/*.e2e.ts, run one at a time against the built
// app, with the Electron suite's build and clean-up. `npm run test:journeys`.
import { defineConfig } from '@playwright/test'
import electron from './playwright.electron.config'

export default defineConfig({
  ...electron,
  testDir: './tests/journeys',
  globalTimeout: 20 * 60_000,
  retries: 0,
  outputDir: 'test-results/journeys',
})
