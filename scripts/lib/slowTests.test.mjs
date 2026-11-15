import { splitLines } from './splitLines.mjs'
import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import vitestConfig from '../../vitest.config.ts'
import { benchFiles, benchProject, slowModeLine, slowPoolFiles, slowProject, slowSwiftTests, slowTestKinds, slowTestsRequested, slowVitestFiles, swiftCommitGateEnv, swiftSkipArgs, swiftSkipPattern } from './slowTests.mjs'
import { testedSwiftPackages } from './swiftSelection.mjs'

const root = resolve(import.meta.dirname, '../..')
const gitFiles = (...specs) => splitLines(execFileSync(gitBin, ['ls-files', '--', ...specs], { cwd: root, encoding: 'utf8' })).filter(Boolean)

/** A vitest file name that marks a slow class; such a file must be in the list. */
const slowVitestName = /\.(chaos|load|soak|stress)\.test\.[cm]?[jt]sx?$/u
/** A Swift test file name that marks a slow class; every test in it must be in the list. */
const slowSwiftFileName = /(Chaos|E2E|Perf|Soak|Stress|Kill9|Latency)\w*Tests\.swift$/u

/**
 * The tests of one Swift test file: `{ suite, test }` per XCTest `func test…` and per
 * swift-testing `@Test` function. `suite` is the enclosing top-level type or extension
 * (undefined for a free `@Test` function).
 */
function swiftTestsInFile(text) {
  const tests = []
  let suite
  let pendingTest = false
  for (const line of splitLines(text)) {
    const type = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|fileprivate|internal|final)\s+)*(?:class|struct|enum|actor|extension)\s+(\w+)/u.exec(line)
    if (type) suite = type[1]
    const attribute = /^\s*@Test\b/u.test(line)
    const fn = /\bfunc\s+(\w+)\s*[(<]/u.exec(line)
    const free = /^\S/u.test(line)
    if (fn) {
      if (attribute || pendingTest) tests.push({ suite: free ? undefined : suite, test: fn[1] })
      else if (!free && /^test\w/u.test(fn[1])) tests.push({ suite, test: fn[1] })
      pendingTest = false
    } else if (attribute) pendingTest = true
  }
  return tests
}

const covered = (packageDir, { suite, test }) => slowSwiftTests.some((entry) => entry.package === packageDir
  && (entry.test ? entry.test === test && (entry.suite ?? undefined) === suite : entry.suite === suite))

describe('the slow test list (scripts/lib/slowTests.mjs)', () => {
  it('names existing vitest files, each once, with a known kind', () => {
    const files = slowVitestFiles.map((entry) => entry.file)
    expect(new Set(files).size).toBe(files.length)
    for (const entry of slowVitestFiles) {
      expect(existsSync(join(root, entry.file)), entry.file).toBe(true)
      expect(Object.keys(slowTestKinds), entry.file).toContain(entry.kind)
    }
    expect([...benchFiles, ...slowPoolFiles].sort()).toEqual([...files].sort())
  })

  it('lists every vitest file whose name marks a slow class', () => {
    const named = gitFiles(':(glob)**/*.test.*').filter((file) => slowVitestName.test(file) && !file.startsWith('.claude/'))
    expect(named.length).toBeGreaterThan(0)
    for (const file of named) expect(slowVitestFiles.map((entry) => entry.file), file).toContain(file)
  })

  it('builds the slow and slow-bench projects from the list, on node, and out of every other project', () => {
    const projects = vitestConfig.test.projects
    const slow = projects.find((project) => project.test.name === slowProject)
    const bench = projects.find((project) => project.test.name === benchProject)
    expect(slow.test.include).toEqual(slowPoolFiles)
    expect(bench.test.include).toEqual(benchFiles)
    expect(bench.test.fileParallelism).toBe(false)
    for (const project of [slow, bench]) expect(project.test.environment).toBe('node')
    // The gate leaves both out with one `--project=!slow*` filter, so no other project may start with `slow`.
    for (const project of projects.filter((candidate) => ![slowProject, benchProject].includes(candidate.test.name))) {
      expect(project.test.name.startsWith('slow'), project.test.name).toBe(false)
      for (const file of [...benchFiles, ...slowPoolFiles]) {
        expect(project.test.include ?? [], `${project.test.name} includes ${file}`).not.toContain(file)
        if (project.test.name === 'node' || project.test.name === 'ui') expect(project.test.exclude, `${project.test.name} excludes ${file}`).toContain(file)
      }
    }
  })

  it('names Swift suites and tests that exist in a tested package', () => {
    for (const entry of slowSwiftTests) {
      const label = `${entry.package} ${entry.suite ?? ''}/${entry.test ?? ''}`
      expect(testedSwiftPackages, label).toContain(entry.package)
      expect(Object.keys(slowTestKinds), label).toContain(entry.kind)
      const found = gitFiles(`:(glob)${entry.package}/Tests/**/*.swift`)
        .flatMap((file) => swiftTestsInFile(readFileSync(join(root, file), 'utf8')))
        .filter((test) => (entry.suite === undefined || test.suite === entry.suite) && (entry.test === undefined || test.test === entry.test))
      expect(found.length, label).toBeGreaterThan(0)
    }
  })

  it('covers every test in a Swift test file whose name marks a slow class', () => {
    const files = testedSwiftPackages.flatMap((dir) => gitFiles(`:(glob)${dir}/Tests/**/*.swift`).map((file) => ({ dir, file })))
    const marked = files.filter(({ file }) => slowSwiftFileName.test(file))
    expect(marked.length).toBeGreaterThan(0)
    for (const { dir, file } of marked) {
      const tests = swiftTestsInFile(readFileSync(join(root, file), 'utf8'))
      expect(tests.length, file).toBeGreaterThan(0)
      for (const test of tests) expect(covered(dir, test), `${file} ${test.suite ?? ''}/${test.test}`).toBe(true)
    }
  })

  it('finds XCTest methods, suite tests and free @Test functions in a Swift file', () => {
    const text = [
      'final class AChaosTests: XCTestCase {',
      '  func testKill() throws {}',
      '  func helper() {}',
      '}',
      '@Suite(.serialized) struct BSuite {',
      '  @Test(arguments: [1, 2])',
      '  func runs(_ value: Int) {}',
      '}',
      'extension BSuite {',
      '  @Test func alsoRuns() {}',
      '}',
      '@Test(.timeLimit(.minutes(10)))',
      'func freeOne() throws {}',
      '@Test func freeTwo() {}',
    ].join('\n')
    expect(swiftTestsInFile(text)).toEqual([
      { suite: 'AChaosTests', test: 'testKill' },
      { suite: 'BSuite', test: 'runs' },
      { suite: 'BSuite', test: 'alsoRuns' },
      { suite: undefined, test: 'freeOne' },
      { suite: undefined, test: 'freeTwo' },
    ])
  })

  it('turns each entry into a swift test --skip filter that matches only its own ids', () => {
    const matches = (entry, id) => new RegExp(swiftSkipPattern(entry), 'u').test(id)
    const suite = { suite: 'HelperChaosE2ETests' }
    expect(matches(suite, 'PoutineBluetoothSyncHelperTests.HelperChaosE2ETests/testKill9')).toBe(true)
    expect(matches(suite, 'PoutineBluetoothSyncHelperTests.NotHelperChaosE2ETests/testKill9')).toBe(false)
    const member = { suite: 'DeviceIndexServiceSuite', test: 'keepsTheWalBounded' }
    expect(matches(member, 'PoutineIndexEngineTests.DeviceIndexServiceSuite/keepsTheWalBounded()')).toBe(true)
    expect(matches(member, 'PoutineIndexEngineTests.DeviceIndexServiceSuite/keepsTheWalBoundedLonger()')).toBe(false)
    expect(matches(member, 'PoutineIndexEngineTests.DeviceIndexServiceSuite/other()')).toBe(false)
    const free = { test: 'saveToOutboxStaysWithinTheLatencyBudget' }
    expect(matches(free, 'PoutineCaptureTests.saveToOutboxStaysWithinTheLatencyBudget()')).toBe(true)
    expect(matches(free, 'PoutineCaptureTests/saveToOutboxStaysWithinTheLatencyBudget()')).toBe(true)
    expect(matches(free, 'PoutineCaptureTests.notsaveToOutboxStaysWithinTheLatencyBudget()')).toBe(false)
    expect(swiftSkipArgs('mac/BluetoothSyncHelper').filter((arg) => arg === '--skip')).toHaveLength(slowSwiftTests.filter((entry) => entry.package === 'mac/BluetoothSyncHelper').length)
    expect(swiftSkipArgs('mac/SandboxHelper')).toEqual([])
    // ConvergenceFuzzSuite runs a smaller fixed seed set in the commit gate instead of being skipped.
    expect(swiftSkipArgs('swift/PoutineGitCore').join(' ')).not.toContain('ConvergenceFuzzSuite')
    expect(swiftCommitGateEnv('swift/PoutineGitCore')).toEqual(['POUTINE_FUZZ_SEEDS=5'])
    expect(swiftCommitGateEnv('mac/SandboxHelper')).toEqual([])
  })

  it('runs the slow tests only with --slow, POUTINE_GATE_SLOW=1 or POUTINE_GATE_FULL=1', () => {
    expect(slowTestsRequested({ env: {} }).slow).toBe(false)
    expect(slowTestsRequested({ env: { POUTINE_GATE_SLOW: '0', POUTINE_GATE_FULL: '0' } }).slow).toBe(false)
    expect(slowTestsRequested({ flag: true, env: {} })).toEqual({ slow: true, reason: '--slow' })
    expect(slowTestsRequested({ env: { POUTINE_GATE_SLOW: '1' } })).toEqual({ slow: true, reason: 'POUTINE_GATE_SLOW=1' })
    expect(slowTestsRequested({ env: { POUTINE_GATE_FULL: '1' } })).toEqual({ slow: true, reason: 'POUTINE_GATE_FULL=1' })
    expect(slowModeLine(slowTestsRequested({ env: {} }))).toMatch(/^slow tests: \d+ vitest files, \d+ Swift suites or tests skipped .*; 1 Swift suite runs a reduced seed set$/u)
    expect(slowModeLine(slowTestsRequested({ flag: true, env: {} }))).toMatch(/^slow tests: run \(--slow; /u)
  })
})
