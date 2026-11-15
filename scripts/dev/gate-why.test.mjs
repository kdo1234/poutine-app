import { splitLines } from '../lib/splitLines.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { batchLogsWhy, gateWhy, latestLogDir, swiftFailureLines } from './gate-why.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'gate-why.mjs')
const base = temp.make('gate-why-')
afterAll(() => rmSync(base, { recursive: true, force: true }))

function fixture(name) {
  const dir = join(base, `${name}-2026-10-24T10-00-00-000Z`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'mode.txt'), 'quick gate: 2 files\n')
  writeFileSync(join(dir, 'vitest.log'), [' ✓ fine.test.ts', ' FAIL  src/a.test.ts > thing > does it', 'AssertionError: expected 1 to be 2', ' Tests  1 failed | 4 passed'].join('\n'))
  writeFileSync(join(dir, 'swift-PoutineGitCore.log'), ['Test Case \'-[X testY]\' started', 'Test Case \'-[X testY]\' failed (0.1 seconds).', 'Tests/XTests.swift:9: error: -[X testY] : XCTAssertEqual failed'].join('\n'))
  writeFileSync(join(dir, 'tsc.log'), 'all good\n')
  return dir
}

describe('swiftFailureLines', () => {
  const lines = splitLines(readFileSync(join(import.meta.dirname, '../lib/fixtures/swift-log/swift-log.txt'), 'utf8'))
  it('names the failing tests and keeps only real failures, never started lines', () => {
    const out = swiftFailureLines(lines)
    expect(out[0]).toBe('failing tests: mergeKeepsNewest(), -[SyncTests testOrdering]')
    expect(out.some((l) => l.includes('Expectation failed'))).toBe(true)
    expect(out.some((l) => l.includes('XCTAssertEqual failed'))).toBe(true)
    expect(out.filter((l) => l.includes('started') || l.includes('passed'))).toEqual([])
    expect(out.join('\n')).not.toContain('failedLoginShowsError')
  })
  it('shows build errors and nothing for a clean log', () => {
    expect(swiftFailureLines(['/a/B.swift:3:1: error: cannot find x in scope'])).toEqual(['/a/B.swift:3:1: error: cannot find x in scope'])
    expect(swiftFailureLines(['◇ Test failed() started.', '✔ Test failed() passed after 0.1 seconds.'])).toEqual([])
  })
})

describe('gate-why', () => {
  it('prints the failing vitest file and Swift test and nothing for passing logs', () => {
    const dir = fixture('wt')
    const text = gateWhy(dir)
    expect(text).toContain('mode: quick gate: 2 files')
    expect(text).toContain('=== vitest')
    expect(text).toContain('FAIL  src/a.test.ts > thing > does it')
    expect(text).toContain('=== swift-PoutineGitCore')
    expect(text).toContain('XCTAssertEqual failed')
    expect(text).not.toContain('=== tsc')
  })

  it("prints the fail-fast stage's failing checks with their fixes, and nothing for a passing stage", () => {
    const dir = fixture('ff')
    writeFileSync(join(dir, 'fail-fast.log'), ['FAIL fail-fast: generated (4s)', '  npm run index-bundle:check: out of date', '  fix: run `npm run index-bundle:generate` and stage the regenerated files', 'gate: the fail-fast stage failed (generated) in 4s'].join('\n'))
    const text = gateWhy(dir)
    expect(text).toContain('=== fail-fast')
    expect(text).toContain('  fix: run `npm run index-bundle:generate` and stage the regenerated files')
    writeFileSync(join(dir, 'fail-fast.log'), 'PASS fail-fast         11 checks: trailers (14s)\n')
    expect(gateWhy(dir)).not.toContain('=== fail-fast')
  })

  it('says a guard test timed out, with its name and duration, instead of its file\'s generic fix (TEST-WAITS)', () => {
    const dir = fixture('timeout')
    const file = 'src/tests/principleRatchets.test.ts'
    const name = 'RAT-1 pins the measured bans and fails when one moves'
    const generic = `  fix: ${file}: a strict principle ratchet rose: fix the code that raised it, never a pin; rerun with \`npx vitest run ${file}\``
    writeFileSync(join(dir, 'fail-fast.log'), ['FAIL fail-fast: guard-tests (52s)', `  ✘ ${file} > ${name}`, '  Error: Test timed out in 30000ms.', generic, 'gate: the fail-fast stage failed (guard-tests) in 52s'].join('\n'))
    const report = (tests) => JSON.stringify({ testResults: [{ name: `/tmp/gate-wt/slot-1/${file}`, status: 'failed', assertionResults: tests }] })
    const timedOut = { status: 'failed', fullName: name, duration: 49_213, failureMessages: ['Error: Test timed out in 30000ms.\nIf this is a long-running test, pass a timeout value'] }
    writeFileSync(join(dir, 'fail-fast-vitest.json'), report([timedOut, { status: 'passed', fullName: 'ok', duration: 3 }]))
    const text = gateWhy(dir)
    expect(text).toContain(`=== timed out (a slow test, not a failed check)\n${file} > ${name} timed out after 49.2 s (timeout 30 s)`)
    expect(text).toContain(`  fix: ${file} > ${name} timed out after 49.2 s`)
    expect(text).not.toContain('a strict principle ratchet rose')
    writeFileSync(join(dir, 'fail-fast-vitest.json'), report([timedOut, { status: 'failed', fullName: 'RAT-1 pins import cycles', duration: 40, failureMessages: ['AssertionError: expected [ \'import-cycles rose 20 -> 21\' ] to deeply equal []'] }]))
    const mixed = gateWhy(dir)
    expect(mixed).toContain(`  fix: ${file} > ${name} timed out after 49.2 s`)
    expect(mixed).toContain('a strict principle ratchet rose')
  })

  it('names each unhandled error in a vitest log with its file and test', () => {
    const dir = fixture('unhandled')
    writeFileSync(join(dir, 'vitest.log'), ['⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯', 'Error: down', ' ❯ src/app/useLatestAsync.test.ts:15:66', '', 'This error originated in "src/app/useLatestAsync.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.', 'The latest test that might\'ve caused the error is "applies only the latest load". It might mean one of the following:', '⎯⎯⎯⎯⎯⎯⎯⎯', '      Tests  9925 passed | 1 skipped (9926)', '     Errors  1 error'].join('\n'))
    expect(gateWhy(dir)).toContain('=== vitest\n1 unhandled rejection in src/app/useLatestAsync.test.ts (applies only the latest load): Error: down')
  })

  it('keeps the shuffle seed line of a failing vitest log, so the run replays with --sequence.seed', () => {
    const dir = fixture('seed')
    writeFileSync(join(dir, 'vitest.log'), [' RUN  v4', ' Running tests with seed "1762000000000"', ' FAIL  src/a.test.ts > thing > does it', 'AssertionError: expected 1 to be 2'].join('\n'))
    expect(gateWhy(dir)).toContain('Running tests with seed "1762000000000"')
  })

  it('prints abnormal esbuild service exits and not clean ones', () => {
    const dir = fixture('esb')
    writeFileSync(join(dir, 'esbuild-exits.txt'), [
      '2026-10-31T03:39:10.000Z esbuild wrapper pid=1 child pid=2 exit code=0 signal=none',
      '2026-10-31T03:39:11.000Z esbuild wrapper pid=3 child pid=4 exit code=null signal=SIGKILL'.replace('null', 'none'),
    ].join('\n'))
    const text = gateWhy(dir)
    expect(text).toContain('=== esbuild service exits')
    expect(text).toContain('signal=SIGKILL')
    expect(text).not.toContain('pid=2 exit code=0')
    expect(gateWhy(fixture('noesb'))).not.toContain('esbuild service exits')
  })

  it('leads a stopped step\'s report with the gate\'s stop note', () => {
    const dir = fixture('stopped')
    writeFileSync(join(dir, 'vitest.log'), 'Error: The service was stopped: write EPIPE\n[gate] stopped by the gate (an earlier step failed or the gate was aborted): errors above this line may be the stop, not the cause\n')
    expect(gateWhy(dir)).toContain('=== vitest\n[gate] stopped by the gate')
  })

  it('finds the newest log dir of a worktree name and reports a missing one', () => {
    const dir = fixture('findme')
    expect(latestLogDir('findme', base)).toBe(dir)
    expect(latestLogDir('other', base)).toBeNull()
  })

  it('runs from the command line with an explicit log dir', () => {
    const r = spawnSync(process.execPath, [script, 'wt', fixture('cli')], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('=== vitest')
  })

  it("reads a merge batch's separate swift, e2e and mobile step logs and names the failing tests", () => {
    const tmp = join(base, 'merge-tmp')
    mkdirSync(tmp, { recursive: true })
    writeFileSync(join(tmp, 'm9-swift.log'), ["Test Case '-[X testY]' failed (0.1 seconds).", 'Tests/XTests.swift:9: error: -[X testY] : XCTAssertEqual failed'].join('\n'))
    writeFileSync(join(tmp, 'm9-e2e-a.log'), ['  ✘  3 [chromium] › a.spec.ts:5:1 › opens the panel (2.0s)', '  1 failed'].join('\n'))
    writeFileSync(join(tmp, 'm9-mobile.log'), '  ✘  1 [webkit] › b.spec.ts:7:1 › taps the tab (1.0s)\n')
    writeFileSync(join(tmp, 'm9-gate.log'), 'Error: not a step log\n')
    writeFileSync(join(tmp, 'm10-swift.log'), 'error: other batch\n')
    const text = batchLogsWhy('batch/m9', tmp)
    expect(text).toContain('=== m9-swift')
    expect(text).toContain('=== m9-e2e-a')
    expect(text).toContain('XCTAssertEqual failed')
    expect(text).toContain('opens the panel')
    expect(text).toContain('=== m9-mobile')
    expect(text).toContain('taps the tab')
    expect(text).not.toContain('not a step log')
    expect(text).not.toContain('other batch')
    expect(batchLogsWhy('m11', tmp)).toContain('no swift, e2e or mobile log for m11')
  })
})
