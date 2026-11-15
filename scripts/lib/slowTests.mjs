// The slow test classes, in ONE list the gate owns: chaos, soak, kill, stress, latency/budget,
// end-to-end helper process and capacity/performance tests, in vitest and in Swift. The commit
// gate (scripts/gate.mjs on the hook snapshot, and `npm run gate` by hand) skips them; a run with
// `--slow`, `POUTINE_GATE_SLOW=1` or `POUTINE_GATE_FULL=1` (a merge batch or a tier end) runs
// them all. `npm test` and `npm run swift:test` always run them. vitest.config.ts builds the
// `slow` and `slow-bench` projects from `slowVitestFiles`; scripts/run-swift-tests.mjs turns
// `slowSwiftTests` into `swift test --skip` filters. docs/testing-strategy.md has the rule.

/** Why a test is slow; every entry names one. */
export const slowTestKinds = {
  chaos: 'injects faults (kill -9, a dropping network, crash residue, clock skew) at seeded points',
  soak: 'runs long over many rounds',
  kill: 'kills a real process and checks what it left',
  stress: 'drives a component under sustained or randomized load',
  budget: 'asserts a latency or rebuild budget: CPU time (src/test/cpuTime.ts) when it means work, wall time only when it means waiting on disk or a network',
  e2e: 'drives real helper processes end to end',
  capacity: 'measures a large seeded vault or input against a capacity or performance target',
}

/**
 * Slow vitest files (all DOM-free: they run on the node environment without src/test/setup.ts).
 * `serial: true` files assert a wall-clock target, so they are the `slow-bench` project and run
 * one file at a time after the parallel pool; the others are the `slow` project.
 */
export const slowVitestFiles = [
  { file: 'scripts/mutation-check-swift.test.mjs', kind: 'e2e' },
  { file: 'electron/ollamaPageOcrLive.test.ts', kind: 'e2e' },
  { file: 'src/services/scaleVault.perf.test.ts', kind: 'capacity', serial: true },
  { file: 'src/app/personResolverParity.test.ts', kind: 'budget', serial: true },
  { file: 'src/services/readModel/trigramSearchParity.test.ts', kind: 'budget', serial: true },
  { file: 'src/services/readModel/embeddingQueue.load.test.ts', kind: 'budget', serial: true },
  { file: 'src/services/readModel/fileLinks.load.test.ts', kind: 'budget', serial: true },
  { file: 'src/domain/markdownTables.load.test.ts', kind: 'budget', serial: true },
  { file: 'src/domain/tomlReader.load.test.ts', kind: 'budget', serial: true },
  { file: 'src/components/markdownUndoHistory.load.test.ts', kind: 'budget', serial: true },
  { file: 'src/services/deviceIndex/indexWriter.load.test.ts', kind: 'capacity' },
  { file: 'electron/indexService/indexService.load.test.ts', kind: 'stress' },
  { file: 'electron/agentRunKill.chaos.test.ts', kind: 'kill' },
  { file: 'electron/rendererCrash.chaos.test.ts', kind: 'kill' },
  { file: 'electron/vaultDurableWrite.chaos.test.ts', kind: 'kill' },
  { file: 'electron/lanSyncSleepWake.chaos.test.ts', kind: 'chaos' },
  { file: 'electron/gitIndexLockRecovery.test.ts', kind: 'chaos' },
  { file: 'electron/sandboxSidecar.test.ts', kind: 'e2e' },
  { file: 'scripts/dev/swiftrefs.slow.test.mjs', kind: 'e2e' },
  { file: 'src/domain/cardSchedulingClockSkew.chaos.test.ts', kind: 'chaos' },
  { file: 'src/domain/objectMergeClockSkew.chaos.test.ts', kind: 'chaos' },
  { file: 'src/services/routineClockSkew.chaos.test.ts', kind: 'chaos' },
  { file: 'src/services/trackerMirror/trackerMirrorClockSkew.chaos.test.ts', kind: 'chaos' },
]

/**
 * Slow Swift tests: `suite` is the XCTestCase class or swift-testing suite type, `test` one test
 * function in it (no `suite`: a free `@Test` function). `package` is a tested package dir. An
 * entry with `commitGateEnv` is not skipped: the commit gate runs it with that environment (a
 * smaller fixed seed set of the same property), and a slow run uses the test's own defaults.
 */
export const slowSwiftTests = [
  { package: 'swift/PoutineGitCore', suite: 'MergeWorkingTreeChaosTests', kind: 'chaos' },
  { package: 'swift/PoutineGitCore', suite: 'RemoteRelayChaosTests', kind: 'chaos' },
  { package: 'swift/PoutineGitCore', suite: 'LanFaultInjectionSuite', kind: 'chaos' },
  { package: 'swift/PoutineGitCore', suite: 'ConvergenceFuzzSuite', kind: 'stress', commitGateEnv: { POUTINE_FUZZ_SEEDS: '5' } },
  { package: 'swift/PoutineGitCore', suite: 'MergeContractTests', test: 'testFiveHundredFilesMergeInSeconds', kind: 'capacity' },
  // Real waits that no injected clock removes: the stalled-remote test needs libgit2's own 1 s socket timeout, the sync-ended one holds a wait open.
  { package: 'swift/PoutineGitCore', suite: 'RemoteRelayHttpFailureTests', test: 'testStalledRemoteTimesOut', kind: 'budget' },
  { package: 'swift/PoutineSyncCore', suite: 'LanSyncEndedTests', test: 'aSignedNoticeFromThePeerEndsTheWait', kind: 'budget' },
  { package: 'swift/PoutineIndexCore', suite: 'DeviceIndexServiceSuite', test: 'rebuildsASeededVaultAndPagesItsListWithinTheTargets', kind: 'capacity' },
  { package: 'swift/PoutineIndexCore', suite: 'DeviceIndexServiceSuite', test: 'keepsTheWalBoundedUnderAContinuousReadLoad', kind: 'stress' },
  { package: 'ios/PoutineMobileCore', test: 'captureProcessingKilledAtSeededPointsDrainsTheOutboxOnceWithNothingLost', kind: 'kill' },
  { package: 'ios/PoutineMobileCore', test: 'freeformDrawingChangeOn2kStrokesIsIncremental', kind: 'capacity' },
  { package: 'ios/PoutineMobileCore', test: 'freeformAutosaveOn2kStrokesIsCompactAndCached', kind: 'capacity' },
  { package: 'ios/PoutineMobileCore', test: 'saveToOutboxStaysWithinTheLatencyBudget', kind: 'budget' },
  { package: 'ios/PoutineWatchCore', test: 'savingToTheOutboxAfterStopIsWithinTheLatencyBudget', kind: 'budget' },
  { package: 'mac/BluetoothSyncHelper', suite: 'HelperProcessE2ETests', kind: 'e2e' },
  { package: 'mac/BluetoothSyncHelper', suite: 'HelperMultiVaultE2ETests', kind: 'e2e' },
  { package: 'mac/BluetoothSyncHelper', suite: 'HelperSyncLatencyE2ETests', kind: 'budget' },
  { package: 'mac/BluetoothSyncHelper', suite: 'HelperChaosE2ETests', kind: 'chaos' },
  { package: 'mac/BluetoothSyncHelper', suite: 'SpeechHelperProcessTests', kind: 'e2e' },
]

/** The vitest project of the parallel slow files, and of the serial wall-clock files. */
export const slowProject = 'slow'
export const benchProject = 'slow-bench'

/** Vitest files of the `slow-bench` project (serial) and of the `slow` project (pool). */
export const benchFiles = slowVitestFiles.filter((entry) => entry.serial).map((entry) => entry.file)
export const slowPoolFiles = slowVitestFiles.filter((entry) => !entry.serial).map((entry) => entry.file)

/**
 * Whether a gate run includes the slow tests: `--slow`, `POUTINE_GATE_SLOW=1` or
 * `POUTINE_GATE_FULL=1`, with the reason for the gate's mode line.
 */
export function slowTestsRequested({ flag = false, env = process.env } = {}) {
  if (flag) return { slow: true, reason: '--slow' }
  if (env.POUTINE_GATE_SLOW === '1') return { slow: true, reason: 'POUTINE_GATE_SLOW=1' }
  if (env.POUTINE_GATE_FULL === '1') return { slow: true, reason: 'POUTINE_GATE_FULL=1' }
  return { slow: false, reason: 'skipped (run them with --slow or POUTINE_GATE_SLOW=1)' }
}

/**
 * The `swift test --skip` regular expression of one entry. Test ids are `Module.Suite/test`
 * (XCTest), `Module.Suite/test()` (swift-testing) or `Module.test()` (a free `@Test` function;
 * a `/` before a free function's name never matched, so the commit gate ran those).
 */
export function swiftSkipPattern(entry) {
  if (!entry.test) return `\\.${entry.suite}/`
  return entry.suite ? `\\.${entry.suite}/${entry.test}\\b` : `[./]${entry.test}\\b`
}

/** `swift test` arguments that skip `packageDir`'s slow tests ([] when it has none). */
export function swiftSkipArgs(packageDir) {
  return slowSwiftTests.filter((entry) => entry.package === packageDir && !entry.commitGateEnv).flatMap((entry) => ['--skip', swiftSkipPattern(entry)])
}

/** `NAME=value` assignments the commit gate sets for `packageDir`'s reduced slow tests. */
export function swiftCommitGateEnv(packageDir) {
  return slowSwiftTests.filter((entry) => entry.package === packageDir && entry.commitGateEnv)
    .flatMap((entry) => Object.entries(entry.commitGateEnv).map(([name, value]) => `${name}=${value}`))
}

/** The gate's mode line for the slow tests. */
export function slowModeLine({ slow, reason }) {
  const reduced = slowSwiftTests.filter((entry) => entry.commitGateEnv).length
  const counts = `${slowVitestFiles.length} vitest files, ${slowSwiftTests.length - reduced} Swift suites or tests`
  return slow ? `slow tests: run (${reason}; ${counts}, ${reduced} reduced)` : `slow tests: ${counts} ${reason}; ${reduced} Swift suite runs a reduced seed set`
}
