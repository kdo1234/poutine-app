// StrykerJS config for `npm run test:mutation` (scripts/mutation-test.mjs), one module at a
// time: POUTINE_MUTATION_MODULE picks the files to mutate, the tests to run and the
// break threshold from scripts/mutation/modules.mjs. See docs/testing-strategy.md.
import { mutationModule } from './scripts/mutation/modules.mjs'

const moduleId = process.env.POUTINE_MUTATION_MODULE
if (!moduleId) throw new Error('stryker.config.mjs needs POUTINE_MUTATION_MODULE (run it through `npm run test:mutation`).')
const module = mutationModule(moduleId)
const reportDir = `reports/mutation/${module.id}`

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: module.mutate,
  coverageAnalysis: 'perTest',
  // Only the unit-test inputs go into the sandbox copy (native, docs and assets stay out).
  ignorePatterns: ['/android', '/ios', '/mac', '/swift', '/spikes', '/python', '/sandbox', '/docs', '/assets', '/release', '/out', '/dist', '/reports', '/test-results', '/.claude', '/.codex'],
  tempDirName: `.stryker-tmp/${module.id}`,
  cleanTempDir: 'always',
  incremental: true,
  incrementalFile: `${reportDir}/incremental.json`,
  reporters: ['clear-text', 'progress', 'json', 'html'],
  jsonReporter: { fileName: `${reportDir}/mutation.json` },
  htmlReporter: { fileName: `${reportDir}/mutation.html` },
  clearTextReporter: { allowColor: false, logTests: false, reportScoreTable: true, reportMutants: true },
  thresholds: { high: 90, low: module.threshold, break: module.threshold },
  // Two test-runner processes by default: the run shares the machine (owner request).
  concurrency: Number(process.env.POUTINE_MUTATION_CONCURRENCY ?? 2),
  timeoutMS: 20_000,
  timeoutFactor: 2,
  // Checked by the TypeScript compiler instead: a mutant that does not type-check is not a test gap.
  disableTypeChecks: 'src/**/*.{ts,tsx}',
}
