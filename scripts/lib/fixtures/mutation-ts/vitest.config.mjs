// Fixture run for scripts/mutation-check.test.mjs: one guard test over limit.fixture.mjs. Not part of the suite (*.fixture.mjs).
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { root: import.meta.dirname, include: ['*.fixture.mjs'], pool: 'threads', maxWorkers: 1 },
})
