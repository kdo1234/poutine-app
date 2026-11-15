import { defineConfig, mergeConfig } from 'vitest/config'
import baseConfig, { forksOnlyFiles } from './vitest.config'
import { mutationModule } from './scripts/mutation/modules.mjs'
import { narrowProjects } from './scripts/mutation/narrowProjects.mjs'

// Vitest config for `npm run test:mutation` (StrykerJS): the normal unit config, limited to
// the test files that guard the module being mutated (POUTINE_MUTATION_MODULE).
const moduleId = process.env.POUTINE_MUTATION_MODULE
if (!moduleId) throw new Error('vitest.mutation.config.ts needs POUTINE_MUTATION_MODULE (run it through `npm run test:mutation`).')

const tests = mutationModule(moduleId).tests
const needsForks = tests.some((testFile) => forksOnlyFiles.some((forksFile) => testFile === forksFile || testFile.endsWith(`/${forksFile}`)))
const merged = mergeConfig(baseConfig, defineConfig({
  // Stryker's sandbox symlinks node_modules to the checkout's. Keep module paths inside the
  // sandbox so Vite serves them (a `?url` or `?raw` import resolves under the cwd).
  resolve: { preserveSymlinks: true },
  test: {
    include: tests,
    pool: needsForks ? 'forks' : 'threads',
  },
}))
// The base config's projects would run the whole suite. Keep them, narrowed to the module's tests, so
// each test runs in its own project's environment (node tests under node, not the root happy-dom).
const testConfig = merged.test as { projects?: Array<{ test?: Record<string, unknown> }>; exclude?: string[] } | undefined
if (testConfig?.projects) testConfig.projects = narrowProjects(testConfig.projects, tests, testConfig.exclude ?? [])
export default merged
