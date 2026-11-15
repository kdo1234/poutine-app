import { describe, expect, it } from 'vitest'
import { fixedTimeWaitSites } from './testFixedWaits.mjs'

const kinds = (text, rel = 'src/a.test.ts') => fixedTimeWaitSites(text, rel).map((site) => site.kind)

describe('fixedTimeWaitSites (test-fixed-waits)', () => {
  it.each([
    ['an awaited sleep helper', 'await sleep(50)', ['sleep']],
    ['an awaited delay through an object', 'await clock.delay(ms)', ['sleep']],
    ['an awaited timers/promises setTimeout', "import { setTimeout } from 'node:timers/promises'\nawait setTimeout(100)", ['sleep']],
    ['an awaited promise around a timer', 'await new Promise((resolve) => setTimeout(resolve, 20))', ['promise-timer']],
    ['a timer of a named delay', 'const ms = 5\nawait new Promise((resolve) => setTimeout(resolve, ms))', ['promise-timer']],
    ['a test timeout above the default', "it('x', async () => {\n  await run()\n}, 60_000)", ['raised-timeout']],
    ['a suite option above the default', "describe('x', { timeout: 2 * 60_000 }, () => {})", ['raised-timeout']],
    ['a hook timeout through a const', "const slow = 120_000\nbeforeAll(async () => start(), slow)", ['raised-timeout']],
    ['an it.each timeout', "it.each([1])('x %s', async () => {}, 45_000)", ['raised-timeout']],
    ['a raised config timeout', 'vi.setConfig({ testTimeout: 90_000 })', ['raised-timeout']],
    ['a zero-delay yield', 'await new Promise((resolve) => setTimeout(resolve, 0))\nawait new Promise((resolve) => setTimeout(resolve))\nawait sleep(0)', []],
    ['a timeout at or under the default', "it('x', async () => {}, 30_000)\nit('y', async () => {}, 10_000)", []],
    ['a fake-timer move and an event wait', "vi.advanceTimersByTime(1000)\nawait vi.waitFor(() => expect(x).toBe(1), { timeout: 60_000 })\nawait waitForLine(log, /ready/u)", []],
    ['a sleep helper defined, not awaited', 'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))', []],
  ])('%s', (_name, text, expected) => {
    expect(kinds(text)).toEqual(expected)
  })

  it('counts only test files, and a Swift test line that sleeps unless it is a comment', () => {
    expect(kinds('await sleep(50)', 'src/a.ts')).toEqual([])
    const swift = 'try await Task.sleep(nanoseconds: 1_000)\nThread.sleep(forTimeInterval: 0.1)\nusleep(500)\nDispatchQueue.main.asyncAfter(deadline: .now() + 1) {}\n// Task.sleep is not used here\nlet sleepCount = 1\n'
    expect(fixedTimeWaitSites(swift, 'swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/ATests.swift').map((site) => site.line)).toEqual([1, 2, 3, 4])
    expect(kinds(swift, 'swift/PoutineSyncCore/Sources/PoutineSyncCore/A.swift')).toEqual([])
  })

  it('counts a clock\'s sleep as a Swift wait, and exempts only the body of withDeadline', () => {
    const path = 'swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/ATests.swift'
    const clocks = 'try? await ContinuousClock().sleep(for: .seconds(20))\ntry await SuspendingClock().sleep(until: .now)\ntry await clock.sleep(for: .seconds(1))\n'
    expect(fixedTimeWaitSites(clocks, path).map((site) => site.line)).toEqual([1, 2, 3])
    const helper = 'func withDeadline<T: Sendable>(seconds: Double, _ work: @escaping @Sendable () async -> T) async -> T? {\n  Task.detached {\n    try? await ContinuousClock().sleep(for: .seconds(seconds))\n  }\n}\n'
    expect(fixedTimeWaitSites(helper, path)).toEqual([])
    // A caller that spells the watchdog out itself, or sleeps after the helper, is still a wait.
    expect(fixedTimeWaitSites(`${helper}let x = await withDeadline(seconds: 5) { 1 }\ntry? await ContinuousClock().sleep(for: .seconds(20))\n`, path).map((site) => site.line)).toEqual([7])
  })
})
