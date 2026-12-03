import { spawn, spawnSync } from 'node:child_process'
import { bashBin, shBin, sleepBin } from '../lib/systemBins.mjs'
import { appendFileSync, chmodSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const win = hostPlatform() === 'win32'
const script = resolve(import.meta.dirname, win ? 'wait_for.py' : 'wait-for.sh')
const waiter = win ? ['python', '-u', script] : [bashBin, script]
const dir = temp.make('wait-for-')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (...args) => spawnSync(waiter[0], [...waiter.slice(1), ...args, '--step', '1'], { encoding: 'utf8' })

// Async, so this process can reap a child it started (a zombie still answers kill -0).
const runAsync = (...args) => new Promise((done) => {
  const p = spawn(waiter[0], [...waiter.slice(1), ...args, '--step', '1'])
  let stdout = ''
  p.stdout.on('data', (d) => { stdout += d })
  p.on('close', (status) => done({ status, stdout }))
})

describe.concurrent('wait-for.sh', () => {
  it('exits 0 once the process has exited', async () => {
    const child = spawn(sleepBin, ['1'], { stdio: 'ignore' })
    const r = await runAsync('--pid', String(child.pid), '--max', '20')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`process ${child.pid} exited`)
  })

  it('exits 0 when the line appears in the file', async () => {
    const file = join(dir, 'log.txt')
    writeFileSync(file, 'starting\n')
    setTimeout(() => appendFileSync(file, 'all DONE here\n'), 300)
    const r = await runAsync('--line', 'DONE', '--file', file, '--max', '20')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('appeared')
  })

  it('exits 1 at the time limit', () => {
    const r = run('--line', 'never-there', '--file', join(dir, 'missing.txt'), '--max', '1')
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('time limit 1s reached')
  })

  it('prints an elapsed line every --every seconds while it waits on a pid', async () => {
    const child = spawn(sleepBin, ['4'], { stdio: 'ignore' })
    const r = await runAsync('--pid', String(child.pid), '--max', '20', '--every', '1')
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/still waiting after [1-3]s \(limit 20s\): process \d+ exited/)
  })

  it('prints new matching lines as they are appended, not old ones or non-matching ones', async () => {
    const file = join(dir, 'gate.txt')
    writeFileSync(file, 'PASS old-line\n')
    setTimeout(() => appendFileSync(file, 'noise here\nPASS tsc 1s\nFAIL vitest\n'), 500)
    setTimeout(() => appendFileSync(file, 'custom marker\nrc=0\n'), 1700)
    const r = await runAsync('--line', 'rc=0', '--file', file, '--max', '20')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS tsc 1s')
    expect(r.stdout).toContain('FAIL vitest')
    expect(r.stdout).not.toContain('old-line')
    expect(r.stdout).not.toContain('noise here')
    expect(r.stdout.indexOf('PASS tsc')).toBeLessThan(r.stdout.indexOf('FAIL vitest'))
  })

  // Step n of the writer runs only after wait-for printed its n-th elapsed line (one per poll), which comes after it took its
  // start offset: a slow start under load cannot put the marker before the offset, and each step lands in a later poll.
  // The child exits only after the last step.
  const waitWithWriter = async (...steps) => {
    const file = join(dir, `pidlog-${Math.random().toString(36).slice(2)}.txt`)
    writeFileSync(file, '')
    const child = spawn(shBin, ['-c', 'read x'], { stdio: ['pipe', 'ignore', 'ignore'] })
    const p = spawn(waiter[0], [...waiter.slice(1), '--pid', String(child.pid), '--file', file, '--show', 'custom', '--max', '30', '--step', '1', '--every', '1'])
    let stdout = ''
    let next = 0
    const done = new Promise((resolveDone) => p.on('close', (status) => resolveDone({ status, stdout })))
    p.stdout.on('data', (d) => {
      stdout += d
      while (next < steps.length && stdout.split('still waiting').length - 1 > next) {
        steps[next++](file)
        if (next === steps.length) child.stdin.end('go\n')
      }
    })
    return done
  }

  it('--show replaces the default pattern, and --file with --pid tails while waiting on the process', async () => {
    const r = await waitWithWriter((file) => appendFileSync(file, 'PASS ignored\ncustom marker\n'))
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('custom marker')
    expect(r.stdout).not.toContain('PASS ignored')
  })

  it('a line split across two polls is matched whole, and an unfinished last line is printed when the process exits', async () => {
    const r = await waitWithWriter(
      (file) => appendFileSync(file, 'custom '),
      (file) => appendFileSync(file, 'marker\nno newline custom'),
    )
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('custom marker')
    expect(r.stdout).toContain('no newline custom')
  })

  it('follows a file that does not exist yet from its first byte', async () => {
    const file = join(dir, 'later.txt')
    setTimeout(() => writeFileSync(file, 'started job\nPASS first\n'), 700)
    const r = await runAsync('--line', 'PASS first', '--file', file, '--max', '20')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('started job')
  })

  it('prints lines that land between a poll and the check that ends the wait', async () => {
    // A grep that stalls its quiet (check) calls stands in for a loaded machine: the lines arrive while the check runs.
    const shim = temp.make('wait-for-shim-')
    writeFileSync(join(shim, 'grep'), '#!/bin/bash\n[ "$1" = -qE ] && sleep 1\nexec /usr/bin/grep "$@"\n')
    chmodSync(join(shim, 'grep'), 0o755)
    const file = join(dir, 'race.txt')
    writeFileSync(file, 'PASS old-line\n')
    setTimeout(() => appendFileSync(file, 'PASS tsc 1s\nrc=0\n'), 400)
    const r = await new Promise((done) => {
      const p = spawn(waiter[0], [...waiter.slice(1), '--line', 'rc=0', '--file', file, '--max', '20', '--step', '1'], { env: { ...process.env, PATH: `${shim}:${process.env.PATH}` } })
      let stdout = ''
      p.stdout.on('data', (d) => { stdout += d })
      p.on('close', (status) => done({ status, stdout }))
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS tsc 1s')
  })

  it('exits 64 without --max, with a bad pid, or with nothing to wait on', () => {
    expect(run('--pid', '1').status).toBe(64)
    expect(run('--pid', 'abc', '--max', '1').status).toBe(64)
    expect(run('--max', '1').status).toBe(64)
    expect(run('--bogus', '--max', '1').status).toBe(64)
  })
})
