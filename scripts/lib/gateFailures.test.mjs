import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runVitestPiece, selectedTestFiles } from '../gate.mjs'
import { expectNoLeftoverGroups, fixtureVitestPiece } from './fixtures/gateTestHelpers.mjs'
import { summarizeVitestRun } from './gate-summaries.mjs'
import { failureStore, failuresFirstPlan, recordFailedFiles, sumCounts } from './gateFailures.mjs'
import { readProgressEvents } from './vitestWatch.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const fixtureDir = 'scripts/lib/fixtures/gate-failures-first'
const fixtureConfig = `${fixtureDir}/vitest.config.mjs`
const [flaky, okA, okB, unhandled] = ['flaky', 'ok-a', 'ok-b', 'unhandled'].map((name) => `${fixtureDir}/${name}.fixture.mjs`)
let dir
beforeEach(() => {
  dir = temp.make('poutine-gate-failures-')
})
afterEach(async () => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
  await expectNoLeftoverGroups()
})

/** A failures-first vitest piece over the three fixture files, built like the gate's own. */
function fixturePiece(fail, filters = ['ok-a', 'ok-b', 'flaky']) {
  return fixtureVitestPiece(dir, fixtureConfig, filters, {
    failuresFirst: true,
    env: { POUTINE_FIXTURE_FAIL: fail ? '1' : '0' },
    summarize: (report, result) => summarizeVitestRun(report, result.text),
  })
}

const planned = (name) => readProgressEvents(join(dir, `${name}-progress.jsonl`)).find((event) => event.event === 'plan')?.files ?? []

async function gateRun(failures, fail, filters) {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return runVitestPiece(fixturePiece(fail, filters), undefined, { logDir: dir, failures })
}

describe('failures first on a retry', () => {
  it('splits a selection into the previously failing files it still selects and the rest', () => {
    expect(failuresFirstPlan(['b.test.ts', 'gone.test.ts'], ['a.test.ts', 'b.test.ts', 'c.test.ts'])).toEqual({ first: ['b.test.ts'], rest: ['a.test.ts', 'c.test.ts'] })
    expect(failuresFirstPlan(['gone.test.ts'], ['a.test.ts'])).toBeNull()
    expect(failuresFirstPlan([], ['a.test.ts'])).toBeNull()
    expect(sumCounts('3 passed, 1 failed, 0 skipped', '10 passed, 0 failed, 2 skipped')).toBe('13 passed, 1 failed, 2 skipped')
    expect(sumCounts('stalled', '1 passed, 0 failed, 0 skipped')).toBe('stalled; 1 passed, 0 failed, 0 skipped')
  })

  it('reads [] from a missing or unreadable record and keeps what it recorded', () => {
    const store = failureStore(dir)
    expect(store.read('vitest')).toEqual([])
    expect(store.record('vitest', ['b', 'a', 'b'])).toBe(true)
    expect(store.read('vitest')).toEqual(['a', 'b'])
    writeFileSync(join(dir, 'vitest.json'), '{not json')
    expect(store.read('vitest')).toEqual([])
    expect(recordFailedFiles(join(dir, 'vitest.json'), 'vitest', ['a'])).toBe(false)
  })

  it('selects the files a piece would run, relative to the checkout', async () => {
    expect((await selectedTestFiles(fixturePiece(false))).sort()).toEqual([flaky, okA, okB])
  })

  it('records the failing files of a run with no record, after running the whole selection', async () => {
    const failures = failureStore(join(dir, 'failures'))
    const outcome = await gateRun(failures, true)
    expect(outcome.result.code).not.toBe(0)
    expect(planned('vitest').sort()).toEqual([flaky, okA, okB])
    expect(failures.read('vitest')).toEqual([flaky])
  })

  it('records the file an unhandled error is blamed on, though all its tests passed', async () => {
    const failures = failureStore(join(dir, 'failures'))
    const outcome = await gateRun(failures, false, ['ok-a', 'unhandled'])
    expect(outcome.result.code).not.toBe(0)
    expect(outcome.summary.counts).toBe('2 passed, 0 failed, 0 skipped, 1 unhandled error')
    expect(failures.read('vitest')).toEqual([unhandled])
  })

  it('stops after the failed-first run when a file that failed last time still fails, and runs nothing else', async () => {
    const failures = failureStore(join(dir, 'failures'))
    failures.record('vitest', [flaky])
    const outcome = await gateRun(failures, true)
    expect(outcome.result.code).not.toBe(0)
    expect(outcome.summary.counts).toBe('0 passed, 1 failed, 0 skipped in the files that failed last time; the other 2 not run')
    expect(planned('vitest-failed-first')).toEqual([flaky])
    expect(existsSync(join(dir, 'vitest-progress.jsonl'))).toBe(false)
    expect(failures.read('vitest')).toEqual([flaky])
  })

  it('runs the rest without the files it ran first once those pass, and clears the record', async () => {
    const failures = failureStore(join(dir, 'failures'))
    failures.record('vitest', [flaky])
    const outcome = await gateRun(failures, false)
    expect(outcome.result.code).toBe(0)
    expect(outcome.summary.counts).toBe('3 passed, 0 failed, 0 skipped (1 failed last time, run first)')
    expect(planned('vitest-failed-first')).toEqual([flaky])
    expect(planned('vitest').sort()).toEqual([okA, okB])
    expect(failures.read('vitest')).toEqual([])
  })
})
