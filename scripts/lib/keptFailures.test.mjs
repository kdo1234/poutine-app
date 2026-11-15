import { splitLines } from './splitLines.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gateWhy } from '../dev/gate-why.mjs'
import { appendFlakeLog, failedTestsOfReport, flakeCandidates, flakeSectionOfLogDir, keepFirstFailures, keptFailuresName, readKeptFailures } from './keptFailures.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const report = (failed) => ({
  testResults: [
    { name: '/r/src/a.test.ts', status: failed ? 'failed' : 'passed', assertionResults: [{ status: failed ? 'failed' : 'passed', fullName: 'a saves', failureMessages: failed ? ['AssertionError: boom\n    at f1 (a.ts:1)\n    at f2\n    at f3\n    at f4\n    at f5'] : [] }] },
  ],
})
const progress = (file, state) => `${JSON.stringify({ event: 'end', file, state, at: 1 })}\n`

describe('keptFailures', () => {
  it('extracts name, file, message and the first stack frames', () => {
    const [f] = failedTestsOfReport(report(true), '/r')
    expect(f).toMatchObject({ file: 'src/a.test.ts', name: 'a saves', message: 'AssertionError: boom' })
    expect(f.stack).toEqual(['at f1 (a.ts:1)', 'at f2', 'at f3', 'at f4'])
    expect(failedTestsOfReport(report(false), '/r')).toEqual([])
  })

  it('writes the first failing run and a rerun never overwrites it', () => {
    const dir = temp.make()
    writeFileSync(join(dir, 'vitest.json'), JSON.stringify(report(true)))
    writeFileSync(join(dir, 'rerun.json'), JSON.stringify(report(false)))
    expect(keepFirstFailures(dir, join(dir, 'vitest.json'), { root: '/r', run: 'test' })).toBe(true)
    expect(keepFirstFailures(dir, join(dir, 'rerun.json'), { root: '/r', run: 'test-rerun' })).toBe(false)
    writeFileSync(join(dir, 'other.json'), JSON.stringify({ testResults: [{ name: '/r/b.test.ts', status: 'failed', message: 'later', assertionResults: [] }] }))
    expect(keepFirstFailures(dir, join(dir, 'other.json'), { root: '/r', run: 'test-rerun' })).toBe(false)
    expect(readKeptFailures(dir).map((f) => f.name)).toEqual(['a saves'])
  })

  it('writes nothing for a passing run or a missing report', () => {
    const dir = temp.make()
    writeFileSync(join(dir, 'vitest.json'), JSON.stringify(report(false)))
    expect(keepFirstFailures(dir, join(dir, 'vitest.json'), { root: '/r' })).toBe(false)
    expect(keepFirstFailures(dir, join(dir, 'none.json'), { root: '/r' })).toBe(false)
    expect(existsSync(join(dir, keptFailuresName))).toBe(false)
  })

  it('names a test that passed on rerun as a flake and logs one line per test', () => {
    const kept = [{ file: 'src/a.test.ts', name: 'a saves', message: 'boom\nmore', stack: [], run: 'test' }, { file: 'src/b.test.ts', name: 'b', message: 'x', stack: [], run: 'test' }]
    const flakes = flakeCandidates(kept, new Set(['src/a.test.ts']))
    expect(flakes.map((f) => f.name)).toEqual(['a saves'])
    const log = join(temp.make(), 'flakes.log')
    expect(appendFlakeLog(log, flakes, { worktree: '/w', time: new Date(0) })).toBe(1)
    appendFlakeLog(log, flakes, { worktree: '/w' })
    const lines = splitLines(readFileSync(log, 'utf8').trim()).map((l) => JSON.parse(l))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toEqual({ time: '1970-01-01T00:00:00.000Z', worktree: '/w', file: 'src/a.test.ts', test: 'a saves', message: 'boom' })
    expect(appendFlakeLog(log, [], { worktree: '/w' })).toBe(0)
  })

  it('gate-why prints the section only when the rerun passed the file', () => {
    const dir = temp.make()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, keptFailuresName), JSON.stringify([{ file: 'src/a.test.ts', name: 'a saves', message: 'boom', stack: ['at f1'], run: 'test' }]))
    writeFileSync(join(dir, 'test-progress.jsonl'), progress('src/a.test.ts', 'failed'))
    expect(flakeSectionOfLogDir(dir)).toEqual([])
    writeFileSync(join(dir, 'test-rerun-progress.jsonl'), progress('src/a.test.ts', 'passed'))
    expect(flakeSectionOfLogDir(dir)[0]).toBe('FLAKE candidate: src/a.test.ts > a saves')
    expect(gateWhy(dir)).toContain('failed first, passed on rerun')
  })

  it('cuts each shown flake message line to 200 characters and shows at most three lines', () => {
    const dir = temp.make()
    mkdirSync(dir, { recursive: true })
    const message = [`first ${'x'.repeat(300)}`, 'second', 'third', 'fourth'].join('\n')
    writeFileSync(join(dir, keptFailuresName), JSON.stringify([{ file: 'src/a.test.ts', name: 'a saves', message, stack: [], run: 'test' }]))
    writeFileSync(join(dir, 'test-progress.jsonl'), progress('src/a.test.ts', 'failed'))
    writeFileSync(join(dir, 'test-rerun-progress.jsonl'), progress('src/a.test.ts', 'passed'))
    const section = flakeSectionOfLogDir(dir)
    expect(section).toHaveLength(4)
    expect(section[1]).toBe(`    ${`first ${'x'.repeat(300)}`.slice(0, 200)}`)
    expect(section[3]).toBe('    third')
  })
})
