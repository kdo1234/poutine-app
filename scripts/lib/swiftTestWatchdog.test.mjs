import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'
import { descendantsWithGroups } from './processListing.mjs'
import { groupAlive } from './runWithTimeout.mjs'
import { runningSwiftTests, waitingTaskFrames, runWatchedStep, stopStalledSwiftStep, swiftTestStallMs, watchSwiftStep, xctestWorkerTests } from './swiftTestWatchdog.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-swift-watch-', { until: 'all' })

describe('runningSwiftTests', () => {
  it('lists XCTest and swift-testing tests that started and did not finish', () => {
    const text = [
      "Test Case '-[PoutineTests.AlphaTests testOne]' started.",
      "Test Case '-[PoutineTests.AlphaTests testOne]' passed (0.1 seconds).",
      "\u001b[1mTest Case '-[PoutineTests.BetaTests testHang]' started.\u001b[0m",
      'Test slow(count: 3) started.',
      'Test quick() started.',
      'Test quick() passed after 0.001 seconds.',
    ].join('\n')
    expect(runningSwiftTests(text)).toEqual(['BetaTests.testHang', 'slow(count: 3)'])
  })
})

describe('xctestWorkerTests', () => {
  it('reads the test of each parallel xctest worker', () => {
    const commands = new Map([
      [10, '/usr/bin/xctest -XCTest PoutineTests.GammaTests/testStuck /x/Foo.xctest'],
      [11, '/usr/bin/swift-test --parallel'],
    ])
    expect(xctestWorkerTests(commands)).toEqual([{ pid: 10, test: 'PoutineTests.GammaTests/testStuck' }])
    const windows = new Map([[12, 'C:\\build\\HangTests-test-runner.exe HangTests.HangTests/testPlantedHang']])
    expect(xctestWorkerTests(windows)).toEqual([{ pid: 12, test: 'HangTests.HangTests/testPlantedHang' }])
  })
})

describe('descendantsWithGroups and the stall limit', () => {
  it('walks children before grandchildren and lists their groups', () => {
    expect(descendantsWithGroups(1, '2 1 2\n3 1 1\n4 2 4\n9 8 9\n')).toEqual({ pids: [2, 3, 4], groups: [2, 1, 4] })
  })
  it('defaults to 10 minutes, below the gate swift stall, and takes an override', () => {
    expect(swiftTestStallMs({})).toBe(600_000)
    expect(swiftTestStallMs({ POUTINE_SWIFT_TEST_STALL_MIN: '2' })).toBe(120_000)
  })
})

describe('watchSwiftStep', () => {
  it('fires once after the silence, and output resets the clock', () => {
    let clock = 0
    let tick
    const stalls = []
    const watch = watchSwiftStep({ stallMs: 100, now: () => clock, every: (fn) => { tick = fn; return 1 }, cancel: () => {}, onStall: (s) => stalls.push(s) })
    clock = 90; tick()
    watch.observe()
    clock = 180; tick()
    expect(stalls).toEqual([])
    clock = 200; tick(); tick()
    expect(stalls).toEqual([{ silentMs: 110 }])
  })
})

describe('stopStalledSwiftStep', () => {
  it('names the tests, samples the runners and kills each worker group, then the step group', async () => {
    const kills = []
    const sampled = []
    const logs = []
    const result = await stopStalledSwiftStep({
      pgid: 77, label: 'swift test x', silentMs: 600_000, dir: temp.make(),
      text: "Test Case '-[M.AlphaTests testHang]' started.",
      listTree: () => ({ pids: [2, 3], groups: [3, 77] }),
      listCommands: () => new Map([[2, 'swift-build'], [3, '/usr/bin/xctest -XCTest M.AlphaTests/testHang /x.xctest']]),
      sample: async (pid) => { sampled.push(pid) },
      inspect: (pid) => `Task 1 waiting on continuation\n  frame A${pid}\nunrelated`,
      kill: (pgid) => kills.push(pgid),
      log: (line) => logs.push(line),
    })
    expect(result.running).toEqual(['AlphaTests.testHang', 'M.AlphaTests/testHang'])
    expect(sampled).toEqual([3])
    expect(kills).toEqual([3, 77])
    expect(logs[0]).toContain('wrote nothing for 10 min')
    expect(logs[0]).toContain('may include tests that already finished')
    expect(result.dumps).toHaveLength(1)
    expect(logs.join('\n')).toContain('Task 1 waiting on continuation')
  })
  it('says so when swift-inspect gives nothing, and caps a long dump', async () => {
    const logs = []
    const result = await stopStalledSwiftStep({
      pgid: 77, label: 'x', silentMs: 60_000, dir: temp.make(), text: '',
      listTree: () => ({ pids: [3], groups: [77] }), listCommands: () => new Map([[3, '/usr/bin/xctest /x.xctest']]),
      sample: async () => {}, inspect: () => null, kill: () => {}, log: (line) => logs.push(line),
    })
    expect(result.dumps).toEqual([])
    expect(logs.join('\n')).toContain('no swift-inspect dump-concurrency output')
    expect(waitingTaskFrames('task waiting\n'.repeat(1000), 100).length).toBeLessThan(140)
  })
})

describe('runWatchedStep with a planted hanging Swift test', () => {
  it('names the hung test, samples it and stops the package', async () => {
    const pkg = temp.make()
    mkdirSync(join(pkg, 'Tests/HangTests'), { recursive: true })
    writeFileSync(join(pkg, 'Package.swift'), '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Hang", targets: [.testTarget(name: "HangTests")])\n')
    writeFileSync(join(pkg, 'Tests/HangTests/HangTests.swift'), 'import Foundation\nimport XCTest\nfinal class HangTests: XCTestCase {\n  func testPlantedHang() { Thread.sleep(forTimeInterval: 600) }\n}\n')
    // On Linux the toolchain starts through its wrapper (scripts/linux/setup.sh), as the Swift runner starts it.
    const [command, ...before] = process.env.POUTINE_SWIFT_WRAPPER ? [process.env.POUTINE_SWIFT_WRAPPER, 'swift'] : ['swift']
    // Build first, outside the watchdog: a silent compile under load must not read as a hung test.
    const built = spawnSync(command, [...before, 'build', '--build-tests', '--package-path', pkg], { encoding: 'utf8', timeout: 400_000 })
    expect(built.status, built.stderr).toBe(0)
    const dir = temp.make()
    const logs = []
    const result = await runWatchedStep(command, [...before, 'test', '--parallel', '--package-path', pkg], process.env, 'swift test Hang', { stallMs: 15_000, pollMs: 1_000, stop: { dir, log: (line) => logs.push(line) } })
    expect(result.status).toBe(1)
    expect(result.stopped).toContain('HangTests.HangTests/testPlantedHang')
    if (hostPlatform() === 'darwin') expect(readdirSync(dir).some((file) => file.startsWith('sample-'))).toBe(true)
    // Where swift-inspect attaches it leaves a dump; where it cannot, the log says so instead.
    const dumped = readdirSync(dir).some((file) => file.startsWith('concurrency-'))
    const said = logs.join('\n')
    expect(said).toContain('may include tests that already finished')
    expect(dumped ? said.includes('waiting tasks of process') : said.includes('no swift-inspect dump-concurrency output')).toBe(true)
    // Nothing of the package's process group is left.
    expect(groupAlive(result.pgid)).toBe(false)
  }, 480_000)
})
