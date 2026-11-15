import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { gateLogDirName, pruneGateLogs } from './gateLogs.mjs'

const temp = useTempDirs('gate-logs-')
let root
beforeEach(() => {
  root = temp.make()
})

const run = (worktree, minute) => gateLogDirName(worktree, new Date(Date.UTC(2026, 9, 25, 4, minute, 0)))

describe('gate log retention (GH11)', () => {
  it('keeps the last 10 runs of this worktree and touches nothing else', () => {
    const own = Array.from({ length: 14 }, (_, minute) => run('wt-i', minute))
    const others = [run('wt-a', 0), run('wt-i-extra', 0), 'wt-i-notes', 'unrelated']
    for (const name of [...own, ...others]) mkdirSync(join(root, name))
    writeFileSync(join(root, run('wt-i', 30)), 'a file, not a log dir')
    const removed = pruneGateLogs(root, 'wt-i')
    // 9 stay, so with the run about to start there are 10.
    expect(removed).toEqual(own.slice(0, 5))
    expect(readdirSync(root).filter((name) => own.includes(name))).toEqual(own.slice(5))
    for (const name of others) expect(existsSync(join(root, name))).toBe(true)
    expect(existsSync(join(root, run('wt-i', 30)))).toBe(true)
  })

  it('keeps the last 5 runs that hold a stall or a dead test thread besides the last 10', () => {
    const own = Array.from({ length: 20 }, (_, minute) => run('wt-i', minute))
    for (const name of own) mkdirSync(join(root, name))
    // Six old runs with evidence: five stall folders and one dead thread; only the newest five stay.
    for (const minute of [0, 1, 2, 3]) mkdirSync(join(root, own[minute], 'vitest-stall'))
    writeFileSync(join(root, own[4], 'vitest-progress.jsonl'), '{"event":"worker-error","code":"ERR_WORKER_OUT_OF_MEMORY","message":"heap","at":1}\n')
    writeFileSync(join(root, own[5], 'vitest-progress.jsonl'), '{"event":"end","file":"a.test.ts","at":1}\n')
    mkdirSync(join(root, own[6], 'swift-stall'))
    const removed = pruneGateLogs(root, 'wt-i')
    const kept = readdirSync(root).filter((name) => own.includes(name))
    expect(kept).toEqual([own[1], own[2], own[3], own[4], own[6], ...own.slice(11)])
    expect(removed).toEqual([own[0], own[5], ...own.slice(7, 11)])
  })

  it('does nothing when the log root does not exist yet', () => {
    expect(pruneGateLogs(join(root, 'missing'), 'wt-i')).toEqual([])
  })
})
