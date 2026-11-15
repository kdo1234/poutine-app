import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { quietLoadLimit, quietWaitMs, waitForQuietCpu } from './timingTests.mjs'

describe('waitForQuietCpu', () => {
  it('returns at once on a quiet CPU and waits, reporting once a minute, on a busy one', async () => {
    const logs = []
    expect((await waitForQuietCpu({ readLoad: () => 1, cores: 10, log: (line) => logs.push(line) })).waitedMs).toBe(0)
    expect(logs).toEqual([])
    let clock = 0
    const loads = [9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 5]
    const result = await waitForQuietCpu({
      readLoad: () => loads.shift() ?? 5, cores: 10, log: (line) => logs.push(line), now: () => clock, sleep: async (ms) => { clock += ms }, pollMs: 5_000, reportMs: 60_000, maxMs: 10 * 60_000,
    })
    expect(result.timedOut).toBe(false)
    expect(logs.length).toBe(2)
    // The message names the limit (60% of the cores), not the core count: "9.0/10" read as under the limit.
    expect(logs[0]).toBe('waiting for a quiet CPU (load 9.0, quiet under 6.0 on 10 cores)')
  })

  it('waits at most a minute by default, then runs anyway', async () => {
    const logs = []
    let clock = 0
    const result = await waitForQuietCpu({ readLoad: () => 20, cores: 10, log: (line) => logs.push(line), now: () => clock, sleep: async (ms) => { clock += ms }, label: 'the retry' })
    expect(quietWaitMs).toBe(60_000)
    expect(result.timedOut).toBe(true)
    expect(result.waitedMs).toBe(60_000)
    expect(logs.at(-1)).toBe('gate: CPU still busy after 60 s (load 20.0, quiet under 6.0); running the retry anyway')
  })

  it('runs anyway after the limit and says so', async () => {
    const logs = []
    let clock = 0
    const result = await waitForQuietCpu({ readLoad: () => 20, cores: 10, log: (line) => logs.push(line), now: () => clock, sleep: async (ms) => { clock += ms }, maxMs: 120_000, label: 'bench' })
    expect(result.timedOut).toBe(true)
    expect(logs.at(-1)).toContain('running bench anyway')
    expect(quietLoadLimit(10)).toBe(6)
  })
})

describe('no quiet retry (2026-10-31)', () => {
  it('never reruns a failed Swift test: a retried pass exiting 0 hid real failures (SWIFT-RETRY)', () => {
    const runner = readFileSync(new URL('../run-swift-tests.mjs', import.meta.url), 'utf8')
    expect(runner).not.toMatch(/waitForQuietCpu|quietRetry|swiftRetry|timingTests/u)
    // the exit code is the step outcomes alone
    expect(runner).toMatch(/process\.exit\(outcomes\.every\(\(outcome\) => outcome\.ok\) \? 0 : 1\)/u)
    expect(runner).toMatch(/ok: !result\.error && result\.status === 0/u)
  })

  it('never reruns a failed vitest file: a quiet retry passed indexService.load.test.ts and hid its failure under load (VITEST-RETRY)', () => {
    const gate = readFileSync(new URL('../gate.mjs', import.meta.url), 'utf8')
    const timing = readFileSync(new URL('./timingTests.mjs', import.meta.url), 'utf8')
    expect(gate).not.toMatch(/retryTimingFiles|quietRetry|retryableVitestFiles|timingRetries|firstRunBarrier|PASS after a quiet retry/u)
    expect(timing).not.toMatch(/export (async )?function (quietRetry|retryableVitestFiles|appendRetryRecord|readRetryRecords|retrySummaryLine)/u)
    // the only quiet-CPU use left is the up-front wait of the bench step
    expect(gate.match(/waitForQuietCpu/gu)).toHaveLength(2)
  })
})
