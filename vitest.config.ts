import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { benchFiles, benchProject, slowPoolFiles, slowProject } from './scripts/lib/slowTests.mjs'
import { scanExcludeGlobs } from './scripts/lib/scanExcludes.mjs'
import platformManifest from './config/test-platforms.json'

/**
 * `extends: true` concatenates array options with the root config. An empty
 * `setupFiles` therefore keeps `src/test/setup.ts`, and repeating the path
 * loads it twice. This plugin writes the exact list after that merge.
 * `src/test/setup.ts` patches DOM prototypes, so the node projects must not load it.
 * Every project loads `src/test/logIsolation.ts` so a test cannot write ~/Library/Logs, and
 * `src/test/socketGuardSetup.ts` so a test cannot dial a server it did not start (NET-GUARD).
 * `src/test/childProcessLeakGuard.setup.ts` so a test cannot end with a child process still running,
 * and `src/test/installedBinaryGuard.setup.ts` so a test cannot write node_modules/.bin or a pinned binary.
 */
function exactSetupFiles(files: string[]): Plugin {
  return {
    name: 'poutine:exact-setup-files',
    enforce: 'post',
    configResolved(config) {
      const testConfig = (config as { test?: { setupFiles?: string[] } }).test
      if (testConfig) testConfig.setupFiles = files
    },
  }
}

/**
 * Files that must run in a forked process. Worker threads share `process.env`
 * and reject `process.umask`. None do either now: a test sets the time zone
 * through `setTimeZoneForTests`, and the control socket chmods its file
 * instead of calling `process.umask` on a worker. The count is the
 * `vitest-forks-only-files` ratchet.
 */
export const forksOnlyFiles = [] as string[]

/**
 * The slow test classes (chaos, kill, budget, e2e helper, capacity) come from ONE list the gate
 * owns, scripts/lib/slowTests.mjs. `slow-bench` (wall-clock targets) runs one file at a time; the
 * commit gate runs it after the parallel pool, so the targets are measured on an idle machine.
 * `slow` runs in the pool. The commit gate skips both unless asked (`--slow`); `npm test` runs them.
 */
export { benchFiles, benchProject, slowPoolFiles, slowProject }
const slowFiles = [...benchFiles, ...slowPoolFiles]

/**
 * The files the platform runner runs by themselves (`apart` in config/test-platforms.json; they take
 * several GB). They are a project of their own, so the shards can leave them out with
 * `--project=!apart`: vitest applies `--exclude` to the root config only, and every project here
 * has its own `exclude`.
 */
const apartFiles = platformManifest.suites.flatMap((suite) => suite.apart ?? [])

/**
 * Tests that read pages with the built Mac speech helper's real Apple Vision. Their project's
 * globalSetup, which vitest runs only when one of these files runs, prepares the helper's text
 * recognition first (scripts/lib/speechHelperGlobalSetup.mjs), so no test pays the one-time compile.
 */
const nativeVisionFiles = ['electron/pageOcrRealVision.test.ts']

/** electron, scripts, and DOM-free domain/services tests. No jsdom and no src/test/setup.ts. */
const nodeGlobs = [
  'electron/**/*.test.ts',
  'scripts/**/*.test.ts',
  'scripts/**/*.test.mjs',
  'src/domain/**/*.test.ts',
  'src/domain/**/*.test.tsx',
  'src/services/**/*.test.ts',
]

/**
 * These files use the DOM (window, document, DOMParser) or testing-library,
 * so they run on happy-dom with the UI setup. The globber drops `!` exceptions,
 * which is why they are their own project instead of a negated exclude.
 */
const jsdomInNodeTrees = [
  'electron/rendererCsp.test.ts',
  'src/domain/markdownHtmlImage.test.ts',
  'src/domain/readableHtml.test.ts',
  'src/domain/teamValidation.test.ts',
  'src/services/aiAnthropic.test.ts',
  'src/services/chatMessageStore.test.ts',
  'src/services/chatVault.test.ts',
  'src/services/deviceIndexService.test.ts',
  'src/services/engines/ollamaLlmEngine.test.ts',
  'src/services/localSaveConflictInbox.test.ts',
  'src/services/peopleDirectory.test.ts',
  'src/services/readModel/partialRowRecords.test.ts',
  'src/services/referenceIntegrityVault.test.ts',
  'src/services/runtimeDiagnostics.test.ts',
  'src/services/sandboxBridge.test.ts',
  'src/services/routineRunLease.test.ts',
  'src/services/routineService.test.ts',
  'src/services/sqliteIndex.test.ts',
  'src/services/taskExtractorConfig.test.ts',
  'src/services/missingRequiredFieldVault.test.ts',
  'src/services/vault.test.ts',
  'src/services/vaultFileRead.test.ts',
  'src/services/vaultIdentityService.test.ts',
  'src/services/vaultMembers.test.ts',
  'src/services/vaultObjectPatch.test.ts',
  'src/services/vaultSaveBoundary.prop.test.ts',
  'src/services/vaultSaveBoundary.test.ts',
  'src/services/vaultSettings.test.ts',
  'src/services/vaultWriteCoordinator.test.ts',
]

/**
 * Files that pass only on jsdom, with the reason. Every other DOM test runs on happy-dom, which
 * sets up in about a third of jsdom's time (S13: environment 113 s on jsdom, 40 s on happy-dom,
 * over the same 721 files). A file moves here only for a difference it depends on, never with
 * a weakened test; the `ui-jsdom` project runs these on jsdom.
 */
export const jsdomOnlyFiles: Record<string, string> = {
  'src/app/deviceClass.test.ts': 'the screen-size heuristic test relies on jsdom\'s screen being narrower than 768 px (happy-dom reports a tablet-wide screen)',
  'src/components/MarkdownBodyEditorChecklist.test.tsx': 'happy-dom fires selectionchange inside setBaseAndExtent; Lexical then assigns format on a frozen RangeSelection. jsdom queues that event, as browsers do',
  'src/components/MarkdownBodyEditorObjectLinks.test.tsx': 'drag-and-drop: happy-dom leaves DataTransfer.dropEffect at none where jsdom keeps the copy the handler set',
  'src/components/MarkdownBodyEditorToolbar.test.tsx': 'assigns navigator.clipboard, which happy-dom defines as a getter-only property',
  'src/components/WorkspaceTabs.test.tsx': 'tab drag-and-drop: the drop-position classes depend on jsdom\'s drag event coordinates and boxes',
  'src/tests/app-shell-tabs.test.tsx': 'tab drag-and-drop preview (data-drop-preview) depends on jsdom\'s drag event coordinates and boxes',
  'src/tests/object-workflows-tasks.test.tsx': 'reads getComputedStyle for an unset background colour, which jsdom reports as rgba(0, 0, 0, 0) and happy-dom as an empty string',
}
const jsdomFiles = Object.keys(jsdomOnlyFiles)

const forksOnNode = forksOnlyFiles.filter((file) => file.startsWith('electron/') || file.startsWith('src/domain/') || file.startsWith('src/services/'))
const forksOnUi = forksOnlyFiles.filter((file) => !forksOnNode.includes(file))
/** Files run in a random order; tests inside a file keep their order. A `--sequence.seed` flag replays one order. */
export const shuffleSequence = { shuffle: { files: true, tests: false } }

export default defineConfig({
  plugins: [react()],
  cacheDir: 'node_modules/.cache/poutine-gate/vite',
  test: {
    environment: 'happy-dom',
    // GH8: vitest's defaults plus the shared scan excludes (scripts/lib/scanExcludes.mjs).
    exclude: [
      ...configDefaults.exclude,
      ...scanExcludeGlobs,
      'tests/playwright/**',
      '**/*.perf.test.ts',
      // Live gates (real services in throwaway containers): vitest.live.config.ts.
      '**/*.live.test.ts',
    ],
    globals: true,
    // FU-TEMP-LEAKS: TMPDIR is a folder removed at the end of the run.
    globalSetup: ['./scripts/lib/runTempRootGlobalSetup.mjs'],
    setupFiles: ['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts', './src/test/setup.ts'],
    // Whole-app UI tests routinely take 3–8 s alone and 2–3x that under a full parallel run.
    testTimeout: 30000,
    pool: 'threads',
    // SHUFFLE-RUN: every run orders test files at random. The seed is vitest's `Running tests with seed "N"` line;
    // replay a failure with `npx vitest run --sequence.seed=N`. Isolation stays as each project sets it.
    sequence: shuffleSequence,
    projects: [
      {
        extends: true,
        plugins: [exactSetupFiles(['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts'])],
        test: {
          name: 'node',
          environment: 'node',
          pool: 'threads',
          // Files in one worker reuse loaded modules (isolation stays off; the shuffle finds order dependence instead).
          isolate: false,
          include: nodeGlobs,
          exclude: [...jsdomInNodeTrees, ...forksOnlyFiles, ...slowFiles, ...apartFiles, ...nativeVisionFiles],
        },
      },
      {
        // The 'node' project's setup, plus the speech helper's preparation before the run (nativeVisionFiles).
        extends: true,
        plugins: [exactSetupFiles(['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts'])],
        test: {
          name: 'native-vision',
          environment: 'node',
          pool: 'threads',
          include: nativeVisionFiles,
          globalSetup: ['./scripts/lib/speechHelperGlobalSetup.mjs'],
        },
      },
      {
        // Negated exclude patterns are dropped by the globber, so the DOM files
        // in the node trees are a project of their own instead of a `!` exception.
        extends: true,
        test: {
          name: 'ui',
          environment: 'happy-dom',
          pool: 'threads',
          exclude: [...nodeGlobs, ...forksOnlyFiles, ...slowFiles, ...jsdomFiles, ...apartFiles],
        },
      },
      {
        // The same environment as 'ui'.
        extends: true,
        test: {
          name: 'apart',
          environment: 'happy-dom',
          pool: 'threads',
          include: apartFiles,
        },
      },
      {
        extends: true,
        test: {
          name: 'ui-jsdom',
          environment: 'jsdom',
          pool: 'threads',
          include: jsdomFiles,
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'happy-dom',
          pool: 'threads',
          include: jsdomInNodeTrees,
        },
      },
      {
        extends: true,
        plugins: [exactSetupFiles(['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts'])],
        test: {
          name: 'forks-node',
          environment: 'node',
          pool: 'forks',
          include: forksOnNode,
        },
      },
      {
        extends: true,
        plugins: [exactSetupFiles(['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts'])],
        test: {
          name: benchProject,
          // The 50,000-object scale test builds its index in about 25 s; its budgets, not the default timeout, bound it.
          testTimeout: 600_000,
          hookTimeout: 600_000,
          environment: 'node',
          pool: 'threads',
          include: benchFiles,
          fileParallelism: false,
          sequence: { groupOrder: 2 },
        },
      },
      {
        extends: true,
        plugins: [exactSetupFiles(['./src/test/logIsolation.ts', './src/test/socketGuardSetup.ts', './src/test/childProcessLeakGuard.setup.ts', './src/test/installedBinaryGuard.setup.ts', './src/test/electronInstall.setup.ts'])],
        test: {
          name: slowProject,
          // Above the longest child limit a slow test sets (scripts/mutation-check-swift.test.mjs): a first Swift build
          // alone passed the 30 s default on Windows.
          testTimeout: 300_000,
          environment: 'node',
          pool: 'threads',
          include: slowPoolFiles,
          // After the fast pool, not beside it: a real-thread test (the index service load test) starves in one run with
          // thousands of fast files and misses its 10 s hook; the gate's own steps already run it apart.
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'forks-ui',
          environment: 'happy-dom',
          pool: 'forks',
          include: forksOnUi,
        },
      },
    ],
  },
})
