import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { run, runCommitGate, runWatchedPiece, stepStallMs } from '../gate.mjs'
import { expectNoLeftoverGroups, fixtureVitestPiece } from './fixtures/gateTestHelpers.mjs'
import { summarizeVitestJson } from './gate-summaries.mjs'
import { hostPlatform } from '../../electron/platform/host.ts'
import { describeExit, progressState, readProgressEvents, stallLimitMs, watchedReport } from './vitestWatch.mjs'
import { watchWorkerErrors } from './vitestProgressReporter.mjs'
import { Worker } from 'node:worker_threads'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const fixtureConfig = 'scripts/lib/fixtures/vitest-watch/vitest.config.mjs'
const dirs = []
const tempDir = () => {
  const dir = temp.make('poutine-gate-watch-')
  dirs.push(dir)
  return dir
}
// The watched runs below run side by side (each in its own dir, two stalls of seconds each), so the
// dirs and the fixture processes are checked once the file is done, not after each test.
afterEach(() => {
  vi.restoreAllMocks()
})
afterAll(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  // A fixture vitest (the hang fixture spins forever) must never outlive its test.
  await expectNoLeftoverGroups()
})

/** A watched vitest piece over the fixture files, built like the gate's own (withVitestWatch). */
function fixturePiece(dir, files) {
  return fixtureVitestPiece(dir, fixtureConfig, files, { summarize: summarizeVitestJson, rerunTail: ['--reporter=dot'] })
}

/** The files the watchdog's stall diagnostics wrote for the first run, and its parsed Node report. */
function stallDiagnostics(dir) {
  const stall = join(dir, 'vitest-stall')
  const pid = readProgressEvents(join(dir, 'vitest-progress.jsonl')).find((event) => event.event === 'plan').pid
  return { files: readdirSync(stall), report: JSON.parse(readFileSync(join(stall, `node-report-${pid}.json`), 'utf8')) }
}

/**
 * The time the watchdog's stall checks see: real time, moved `skew` ms ahead of it from the call after the one that
 * first saw `ready(state)` hold for that run's progress stream (the file the test waits on is running or importing).
 * The stall is then declared by the stream's own state, not by waiting out a limit, so these runs take as long as
 * the fixture needs to start. The watchdog reads the stream, then asks the clock, which reads it again: a clock that
 * skewed on its own read could declare a stall over the watchdog's older events (naming a file that had already
 * ended, or no file at all). The stream only grows, so the events read after the ready call hold everything it saw.
 */
const stallClock = (ready, skew = 120_000) => {
  const seen = new Set()
  return (progress) => {
    if (seen.has(progress)) return Date.now() + skew
    if (ready(progressState(readProgressEvents(progress)))) seen.add(progress)
    return Date.now()
  }
}
const running = (name) => (state) => state.unfinished.some((file) => file.endsWith(name))
/**
 * `name` is running and it is the only file of the run without a result: every other file has ended. Under load a
 * sibling (ok-a) can still be running or importing when the hang starts, and a stall declared then names it too, so
 * the clock waits for the stream to show the sibling's end instead of for any real time.
 */
const onlyRunning = (name) => (state) => running(name)(state) && state.unfinished.length === 1 && state.importing.length === 0 && state.unstarted.length === 0
const importing = (name) => (state) => state.importing.some((file) => file.endsWith(name))

const readStepLog = (dir) => readFileSync(join(dir, 'step.log'), 'utf8')
const rerunPlan = (dir) => readProgressEvents(join(dir, 'vitest-rerun-progress.jsonl')).find((event) => event.event === 'plan')?.files ?? []

describe('the gate\'s vitest result stream, watchdog and rerun', () => {
  it.concurrent('reports a clean run from its JSON, as before', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['ok-a', 'ok-b']), undefined, { logDir: dir, fileStallMs: 20_000, pollMs: 200 })
    expect(outcome.result.code).toBe(0)
    expect(outcome.summary).toEqual(summarizeVitestJson(JSON.parse(readFileSync(join(dir, 'vitest.json'), 'utf8'))))
    expect(outcome.summary.counts).toBe('2 passed, 0 failed, 0 skipped')
    expect(existsSync(join(dir, 'vitest-rerun-progress.jsonl'))).toBe(false)
    // The stream has a result per file as it finished.
    expect([...progressState(readProgressEvents(join(dir, 'vitest-progress.jsonl'))).ended.keys()].sort()).toEqual([
      'scripts/lib/fixtures/vitest-watch/ok-a.fixture.mjs', 'scripts/lib/fixtures/vitest-watch/ok-b.fixture.mjs',
    ])
  })

  it.concurrent('keeps a failing run\'s failures in vitest-failures.json', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['fail']), undefined, { logDir: dir, fileStallMs: 20_000, pollMs: 200 })
    expect(outcome.result.code).not.toBe(0)
    const kept = JSON.parse(readFileSync(join(dir, 'vitest-failures.json'), 'utf8'))
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ file: 'scripts/lib/fixtures/vitest-watch/fail.fixture.mjs', name: 'fails on purpose', run: 'vitest' })
    expect(kept[0].message).toContain('expected 2 to be 3')
  })

  it.concurrent('stops a run in which no file finishes for the stall limit, names the running file, reruns it once and names it again', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['ok-a', 'hang']), undefined, { logDir: dir, fileStallMs: 60_000, pollMs: 200, clock: stallClock(onlyRunning('hang.fixture.mjs')) })
    expect(outcome.result.code).toBe(1)
    const report = outcome.summary.failures.join('\n')
    expect(report).toMatch(/vitest stalled: no file finished for [\d.]+ min; still running: scripts\/lib\/fixtures\/vitest-watch\/hang\.fixture\.mjs \(\d+ s\)/u)
    expect(report).toContain('reran the 1 file(s) without a result once: the rerun stalled')
    expect(report).toContain('✘ scripts/lib/fixtures/vitest-watch/hang.fixture.mjs (no result after the rerun')
    expect(outcome.summary.counts).toBe('1 passed, 0 failed, 0 skipped')
    expect(rerunPlan(dir)).toEqual(['scripts/lib/fixtures/vitest-watch/hang.fixture.mjs'])
    // The stall report holds the spinning worker thread's JS stack, down to the hung test.
    expect(stallDiagnostics(dir).report.workers.map((worker) => JSON.stringify(worker.javascriptStack)).join('\n')).toContain('hang.fixture.mjs')
  })

  // The only file in the run: a sibling file still importing under load would be named in the stall message too.
  it.concurrent('names a file stuck in import and, before stopping the stalled run, writes a Node report with every thread\'s JS stack and a sample of vitest', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['stuck-import']), undefined, { logDir: dir, fileStallMs: 60_000, pollMs: 200, clock: stallClock(importing('stuck-import.fixture.mjs')) })
    const report = outcome.summary.failures.join('\n')
    expect(report).toMatch(/still running: none started; still importing: scripts\/lib\/fixtures\/vitest-watch\/stuck-import\.fixture\.mjs \(\d+ s\) \(stacks and samples: \S+vitest-stall\)/u)
    const { files, report: nodeReport } = stallDiagnostics(dir)
    expect(nodeReport.javascriptStack).toBeDefined()
    expect(nodeReport.workers.length).toBeGreaterThan(0)
    if (process.platform === 'darwin') expect(files.filter((file) => /^sample-\d+\.txt$/u.test(file))).not.toEqual([])
  })

  it.concurrent('before stopping a run that writes nothing for its output limit, writes the same Node report and samples and names their folder', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['ok-a', 'hang']), undefined, { logDir: dir, fileStallMs: 600_000, outputStallMs: 60_000, pollMs: 200, clock: stallClock(onlyRunning('hang.fixture.mjs')) })
    expect(outcome.summary.failures.join('\n')).toMatch(/stalled after [\d.]+ min without output; .*\(stacks and samples: \S+vitest-stall\)/u)
    expect(stallDiagnostics(dir).report.workers.map((worker) => JSON.stringify(worker.javascriptStack)).join('\n')).toContain('hang.fixture.mjs')
  })

  it.concurrent('after a crash keeps the finished files\' results, reruns only the files without one, and names the file that crashes again', async () => {
    const dir = tempDir()
    const outcome = await runWatchedPiece(fixturePiece(dir, ['ok-a', 'crash']), undefined, { logDir: dir, fileStallMs: 20_000, pollMs: 200 })
    expect(outcome.result.code).toBe(1)
    const report = outcome.summary.failures.join('\n')
    // Windows TerminateProcess reports code 1 and no signal. macOS reports SIGKILL (PORT-1).
    const crashWords = describeExit(hostPlatform() === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' })
    expect(report).toContain(`vitest ${crashWords} without a result`)
    expect(report).toContain(`the rerun ${crashWords} without a result`)
    expect(report).toContain('✘ scripts/lib/fixtures/vitest-watch/crash.fixture.mjs (no result after the rerun')
    expect(outcome.summary.counts).toBe('1 passed, 0 failed, 0 skipped')
    expect(rerunPlan(dir)).toEqual(['scripts/lib/fixtures/vitest-watch/crash.fixture.mjs'])
  })

  it('fails a run whose rerun gave every remaining file a passing result, and says the rerun passed', () => {
    const end = (file, failed = 0) => ({ event: 'end', file, state: failed ? 'failed' : 'passed', passed: failed ? 0 : 1, failed, skipped: 0, at: 1 })
    const first = progressState([{ event: 'plan', files: ['a', 'b', 'c'] }, { event: 'start', file: 'a', at: 0 }, end('a'), { event: 'start', file: 'b', at: 0 }])
    const rerun = progressState([{ event: 'plan', files: ['b', 'c'] }, end('b'), end('c')])
    const ok = watchedReport({ first, reason: 'was killed by SIGKILL without a result', rerun, rerunFiles: ['b', 'c'] })
    expect(ok.ok).toBe(false)
    expect(ok.counts).toBe('3 passed, 0 failed, 0 skipped')
    expect(ok.failures.join('\n')).toContain('the rerun passed, but a run that stalled or crashed fails the gate')
    const failing = watchedReport({ first, reason: 'x', rerun: progressState([end('b'), end('c', 1)]), rerunFiles: ['b', 'c'] })
    expect(failing.ok).toBe(false)
    expect(failing.failures).toContain('  ✘ c')
    expect(watchedReport({ first, reason: 'x' }).ok).toBe(false)
  })

  it('names the error of a test thread that died, which vitest reports only as "Worker exited unexpectedly"', () => {
    const death = { event: 'worker-error', code: 'ERR_WORKER_OUT_OF_MEMORY', message: 'Worker terminated due to reaching memory limit: JS heap out of memory', at: 1 }
    const first = progressState([{ event: 'plan', files: ['a'] }, { event: 'start', file: 'a', at: 0 }, death])
    expect(first.workerErrors).toEqual([death])
    expect(watchedReport({ first, reason: 'exited with code 1 without a result' }).failures).toContain(
      '  a test thread died: ERR_WORKER_OUT_OF_MEMORY Worker terminated due to reaching memory limit: JS heap out of memory',
    )
  })

  it('records a worker thread\'s error event before the worker\'s own listeners, and leaves the event unchanged', async () => {
    const deaths = []
    const unwatch = watchWorkerErrors((death) => deaths.push(death))
    try {
      const worker = new Worker('throw Object.assign(new Error("planted worker death"), { code: "E_PLANTED" })', { eval: true })
      const seen = await new Promise((resolveError) => worker.once('error', resolveError))
      expect(seen.message).toBe('planted worker death')
      expect(deaths).toEqual([{ code: 'E_PLANTED', message: 'planted worker death' }])
    } finally {
      unwatch()
    }
    expect(Object.prototype.hasOwnProperty.call(Worker.prototype, 'emit')).toBe(false)
  })

  it('reads the stall limits from the environment', () => {
    expect(stallLimitMs({})).toBe(5 * 60_000)
    expect(stallLimitMs({ POUTINE_GATE_STALL_MS: '1500' })).toBe(1_500)
    expect(stepStallMs('swift', {})).toBe(20 * 60_000)
    expect(stepStallMs('lint:typechecked', { POUTINE_GATE_STALL_LINT_TYPECHECKED_MIN: '2' })).toBe(2 * 60_000)
    expect(stepStallMs('unknown-step', {})).toBe(15 * 60_000)
  })
})

describe('every gate step', () => {
  it('streams its output to its log while it runs', async () => {
    const dir = tempDir()
    const log = join(dir, 'step.log')
    const pending = run(process.execPath, ['-e', "console.log('first'); setTimeout(() => console.log('second'), 1500)"], log)
    await vi.waitFor(() => expect(existsSync(log) && readStepLog(dir)).toContain('first'), { timeout: 5_000, interval: 50 })
    expect(readStepLog(dir)).not.toContain('second')
    const result = await pending
    expect(readStepLog(dir)).toBe('first\nsecond\n')
    expect(result.text).toBe('first\nsecond\n')
  })

  it('stops a step that writes nothing for its stall limit and reports it with its last lines', async () => {
    const dir = tempDir()
    const lines = []
    vi.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)) })
    // The step never exits by itself: the gate returning at all proves the watchdog stopped it (a hang ends in
    // the test's own timeout), so no wall-clock bound is asserted.
    const failed = await runCommitGate(dir, [{
      id: 'quiet',
      stallMs: 800,
      command: process.execPath,
      args: ['-e', "console.log('last words'); setInterval(() => {}, 1000)"],
      summarize: () => ({ counts: 'ok', failures: [] }),
    }])
    expect(failed).toBe(1)
    const out = lines.join('\n')
    expect(out).toContain('started quiet')
    expect(out).toMatch(/FAIL quiet +stalled after [\d.]+ min without output \(samples: \S+quiet-stall\)/u)
    expect(out).toContain('last words')
    // Before the stop, every process in the quiet step's group was sampled.
    const samples = readdirSync(join(dir, 'quiet-stall'))
    expect(samples).toContain('requested.txt')
    if (process.platform === 'darwin') expect(samples.filter((file) => /^sample-\d+\.txt$/u.test(file)).length).toBeGreaterThanOrEqual(2)
  })

  it('leaves the output written so far in the log when the gate itself is killed', async () => {
    const dir = tempDir()
    const log = join(dir, 'step.log')
    const script = `import { run } from ${JSON.stringify(new URL('../gate.mjs', import.meta.url).href)}\nawait run(process.execPath, ['-e', "console.log('partial'); setTimeout(() => console.log('never'), 3000)"], ${JSON.stringify(log)})`
    const gate = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' })
    await vi.waitFor(() => expect(existsSync(log) && readStepLog(dir)).toContain('partial'), { timeout: 10_000, interval: 50 })
    gate.kill('SIGKILL')
    await new Promise((resolve) => gate.once('exit', resolve))
    expect(readStepLog(dir)).toBe('partial\n')
  }, 20_000)
})
