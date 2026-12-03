import { rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shBin } from './systemBins.mjs'
import { defaultRunDir, refreshStatusPage, statusPageRunDir } from './statusPageRefresh.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function runDir(layout) {
  const dir = temp.make('poutine-status-refresh-')
  dirs.push(dir)
  if (layout !== null) writeFileSync(join(dir, 'LAYOUT'), layout)
  return dir
}

function fakeSpawn() {
  const child = { on: vi.fn(), unref: vi.fn() }
  return { child, spawn: vi.fn(() => child) }
}

describe('refreshStatusPage', () => {
  it('starts a detached, unref\'d child that waits about 3 s and then runs the run dir\'s plan-status.py', () => {
    const dir = runDir('2\n')
    const { child, spawn } = fakeSpawn()
    expect(refreshStatusPage({ POUTINE_RUN_DIR: dir }, { spawn })).toBe(true)
    const [command, args, options] = spawn.mock.calls[0]
    expect(command).toBe(shBin)
    expect(args[1]).toMatch(/^sleep 3; exec python3/u)
    expect(args.at(-1)).toBe(join(dir, 'tools/scripts/run/plan-status.py'))
    expect(options).toMatchObject({ detached: true, stdio: 'ignore' })
    expect(child.unref).toHaveBeenCalledTimes(1)
  })

  it.each([['no LAYOUT file', null], ['a LAYOUT other than 2', '1\n']])('starts nothing for %s', (_name, layout) => {
    const dir = runDir(layout)
    const { spawn } = fakeSpawn()
    expect(statusPageRunDir({ POUTINE_RUN_DIR: dir })).toBe('')
    expect(refreshStatusPage({ POUTINE_RUN_DIR: dir }, { spawn })).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('derives the default run dir from the main checkout: the repo, a slot worktree, and the run folder copy', () => {
    const none = () => false
    const runDir = `${resolve('/w/poutine')}-run`
    expect(defaultRunDir('/w/poutine', undefined, none)).toBe(runDir)
    expect(defaultRunDir('/w/poutine-run/tools', undefined, none)).toBe(runDir)
    expect(defaultRunDir('/w/poutine-slot-a', () => 'gitdir: /w/poutine/.git/worktrees/poutine-slot-a\n', () => true)).toBe(runDir)
    expect(defaultRunDir('/w/poutine', () => { throw new Error('missing') }, () => true)).toBe(runDir)
  })

  it('never throws when the child cannot start', () => {
    const dir = runDir('2\n')
    const spawn = vi.fn(() => { throw new Error('spawn failed') })
    expect(refreshStatusPage({ POUTINE_RUN_DIR: dir }, { spawn })).toBe(false)
  })
})
