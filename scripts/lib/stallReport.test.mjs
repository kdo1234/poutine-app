import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { gateWhy } from '../dev/gate-why.mjs'
import { activeHandles, holdsStallEvidence, sampleTopLines, stallReportLines } from './stallReport.mjs'

const temp = useTempDirs('stall-report-')
const t0 = Date.UTC(2026, 9, 29, 12, 0, 0)
const line = (event) => `${JSON.stringify(event)}\n`

/** A gate log dir whose vitest run stalled in one file and lost a test thread before that. */
function stalledRun() {
  const dir = temp.make()
  writeFileSync(join(dir, 'vitest-progress.jsonl'), [
    { event: 'plan', pid: 41, files: ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'], at: t0 },
    { event: 'start', file: 'a.test.ts', at: t0 + 1_000 },
    { event: 'start', file: 'b.test.ts', at: t0 + 1_000 },
    { event: 'end', file: 'a.test.ts', state: 'passed', passed: 3, heap: 812, at: t0 + 5_000 },
    { event: 'start', file: 'c.test.ts', at: t0 + 6_000 },
    { event: 'worker-error', code: 'ERR_WORKER_OUT_OF_MEMORY', message: 'JS heap out of memory', at: t0 + 7_000 },
    { event: 'end', file: 'c.test.ts', state: 'failed', failed: 1, heap: 3_900, at: t0 + 8_000 },
  ].map(line).join(''))
  const stall = join(dir, 'vitest-stall')
  mkdirSync(stall)
  writeFileSync(join(stall, 'requested.txt'), `${new Date(t0 + 308_000).toISOString()}\n`)
  writeFileSync(join(stall, 'node-report-41.json'), JSON.stringify({
    header: { processId: 41 },
    javascriptStack: { message: 'No stack.', stack: ['Unavailable.'] },
    libuv: [{ type: 'loop', is_active: true }, { type: 'timer', is_active: true, is_referenced: true }, { type: 'timer', is_active: false, is_referenced: true }],
    workers: [{
      header: { threadId: 3 },
      javascriptStack: { message: 'Error [ERR_SYNTHETIC]: JavaScript Callstack', stack: ['at spawnSync (node:child_process:900:17)', 'at waitForHelper (/repo/src/b.test.ts:42:5)', 'at /repo/node_modules/vitest/dist/x.js:1:1'] },
      libuv: [{ type: 'process', is_active: true, is_referenced: true, pid: 977 }, { type: 'tcp', is_active: true, is_referenced: false }],
    }],
  }))
  writeFileSync(join(stall, 'sample-41.txt'), ['Call graph:', '    2000 Thread_1', '', 'Sort by top of stack, same collapsed (when >= 5):', '        __psynch_cvwait  (in libsystem_kernel.dylib)        2400', '        kevent  (in libsystem_kernel.dylib)        1200', ''].join('\n'))
  return dir
}

describe('stall report (gate-why lines for a stalled or crashed vitest run)', () => {
  it('names the stuck file, each thread\'s open handles and own frames, the samples, and the files running when a thread died', () => {
    const lines = stallReportLines(stalledRun())
    expect(lines).toContain('vitest: a test thread died: ERR_WORKER_OUT_OF_MEMORY JS heap out of memory; running then: b.test.ts, c.test.ts')
    expect(lines).toContain('vitest: stalled: no file finished for 5 min; still running: b.test.ts (307 s) (folder vitest-stall/)')
    expect(lines).toContain('  main thread (pid 41): No stack.; open handles: timer×1')
    expect(lines).toContain('  test thread 3: Error [ERR_SYNTHETIC]: JavaScript Callstack; open handles: process×1 (child pid 977)')
    expect(lines).toContain('      at waitForHelper (/repo/src/b.test.ts:42:5)')
    expect(lines.some((each) => each.includes('node_modules'))).toBe(false)
    expect(lines).toContain('  sample-41 top of stack: __psynch_cvwait  (in libsystem_kernel.dylib)        2400 | kevent  (in libsystem_kernel.dylib)        1200')
    expect(lines).toContain('vitest: largest test-thread heaps after a file: c.test.ts 3900 MB, a.test.ts 812 MB')
  })

  it('is empty for a clean run and puts the stall first in gate-why', () => {
    const clean = temp.make()
    writeFileSync(join(clean, 'vitest-progress.jsonl'), line({ event: 'end', file: 'a.test.ts', state: 'passed', heap: 900, at: t0 }))
    expect(stallReportLines(clean)).toEqual([])
    expect(holdsStallEvidence(clean)).toBe(false)
    const stalled = stalledRun()
    expect(holdsStallEvidence(stalled)).toBe(true)
    expect(gateWhy(stalled)).toMatch(/=== stalls and dead test threads\nvitest: a test thread died/u)
  })

  it('reports a step that stalled without output by its samples', () => {
    const dir = temp.make()
    mkdirSync(join(dir, 'swift-stall'))
    writeFileSync(join(dir, 'swift-stall', 'sample-7.txt'), 'no sections\n')
    expect(stallReportLines(dir)).toEqual(['swift: stalled without output (folder swift-stall/)', '  sample-7 top of stack: none (the sample ended early)'])
  })

  it('counts only active, referenced handles', () => {
    expect(activeHandles([{ type: 'timer', is_active: true, is_referenced: false }, { type: 'fs_event', is_active: true, is_referenced: true }])).toBe('fs_event×1')
    expect(sampleTopLines('Sort by top of stack\n a 3\n b 2\n c 1\n d 0\n', 2)).toEqual(['a 3', 'b 2'])
  })
})
