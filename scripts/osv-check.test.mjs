import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { infrastructureExitCode } from './lib/infraFailure.mjs'
import { osvCheck } from './osv-check.mjs'

const temp = useTempDirs('osv-check-')

describe('osv-check', () => {
  it('fails an offline sca step naming the step and the cause, without starting the scanner', async () => {
    const logged = []
    let started = false
    const code = await osvCheck(['scan'], { probe: async () => 'cannot resolve api.osv.dev: ENOTFOUND', run: async () => { started = true; return { status: 0 } }, log: (line) => logged.push(line) })
    expect(code).toBe(infrastructureExitCode)
    expect(started).toBe(false)
    expect(logged.join('\n')).toMatch(/the sca step \(osv-scanner\) needs api\.osv\.dev and has no network \(cannot resolve api\.osv\.dev: ENOTFOUND\)/u)
  })

  it('never scans the filesystem root or a tree without a lockfile, and scans the worktree root as an absolute path', async () => {
    const seen = []
    const run = async (args) => { seen.push(args); return { status: 0 } }
    const logged = []
    const log = (line) => logged.push(line)
    expect(await osvCheck(['scan', '--recursive', '.'], { probe: async () => null, run, log, cwd: '/' })).toBe(1)
    expect(await osvCheck(['scan', '--recursive', '/'], { probe: async () => null, run, log, cwd: tmpdir() })).toBe(1)
    const tree = temp.make('osv-tree-')
    expect(await osvCheck(['scan', '--recursive', '.'], { probe: async () => null, run, log, cwd: tree })).toBe(1)
    expect(seen).toEqual([])
    expect(logged.join('\n')).toMatch(/filesystem root[\s\S]*outside the tree under test[\s\S]*no package-lock\.json/u)
    writeFileSync(join(tree, 'package-lock.json'), '{}')
    expect(await osvCheck(['scan', '--recursive', '.'], { probe: async () => null, run, log, cwd: tree })).toBe(0)
    expect(seen).toEqual([['scan', '--recursive', tree]])
  })

  it('passes the scanner its arguments and its own exit code when online', async () => {
    const seen = []
    expect(await osvCheck(['scan', '-L', 'a.lock'], { probe: async () => null, run: async (args) => { seen.push(args); return { status: 1 } } })).toBe(1)
    expect(seen).toEqual([['scan', '-L', 'a.lock']])
  })
})
