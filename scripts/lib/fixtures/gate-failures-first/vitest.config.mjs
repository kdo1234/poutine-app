// Fixture runs for scripts/lib/gateFailures.test.mjs (fixtures dir: skipped by the concern scan): two files
// that pass and one that fails while POUTINE_FIXTURE_FAIL=1. Not part of the suite (the files are *.fixture.mjs).
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['*.fixture.mjs'],
    pool: 'threads',
    maxWorkers: 2,
  },
})
