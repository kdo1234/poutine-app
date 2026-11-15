// Fixture runs for scripts/lib/vitestWatch.test.mjs (fixtures dir: skipped by the concern scan): a file that passes, one that hangs, one that never finishes importing, one
// that kills the vitest process. Not part of the suite (the files are *.fixture.mjs).
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['*.fixture.mjs'],
    pool: 'threads',
    maxWorkers: 2,
    testTimeout: 60_000,
  },
})
