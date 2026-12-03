import { execFileSync, spawn } from 'node:child_process'
import { rmSync, symlinkSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { itOnOs } from '../../src/test/skipPolicy.ts'
import { expectGroupEndsWithKilledParent, expectNoLeftoverGroups, groupTracker, stubbornScript } from './fixtures/gateTestHelpers.mjs'
import { formatDuration, groupAlive, runWithTimeout, scaledTimeoutMs, stopProcess } from './runWithTimeout.mjs'
import { psBin, shBin } from './systemBins.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const runWithTimeoutUrl = new URL('./runWithTimeout.mjs', import.meta.url).href
const groups = groupTracker()
afterEach(() => expectNoLeftoverGroups(groups, 'a run'))

/** Command lines in one process group. The hung command is that group's leader, so this never lists the whole system. */
function commandsInGroup(pgid) {
  try {
    return execFileSync(psBin, ['-o', 'pid=,command=', '-g', String(pgid)], { encoding: 'utf8' })
  } catch {
    return ''
  }
}

const posixGroup = itOnOs(['darwin', 'linux'], 'process groups are POSIX')

describe('runWithTimeout', () => {
  it('passes a command that finishes in time through, with its exit status', async () => {
    const ok = await runWithTimeout(shBin, ['-c', 'exit 0'], { timeoutMs: 5_000, stdio: 'ignore' })
    expect(ok).toMatchObject({ status: 0, timedOut: false })
    const failed = await runWithTimeout(shBin, ['-c', 'exit 3'], { timeoutMs: 5_000, stdio: 'ignore' })
    expect(failed).toMatchObject({ status: 3, timedOut: false })
  })

  posixGroup('kills the whole process tree of a hung command and says what was running', async () => {
    const logs = []
    // A unique sleep duration marks the grandchild (like xctest under a waiting xcodebuild).
    const sleepSeconds = `600.${process.pid}${Date.now() % 1000}`
    const result = await runWithTimeout(shBin, ['-c', `sleep ${sleepSeconds}; echo never`], {
      timeoutMs: 700,
      graceMs: 500,
      stdio: 'ignore',
      label: 'hung step',
      log: (line) => logs.push(line),
    })
    expect(result.timedOut).toBe(true)
    expect(result.durationMs).toBeLessThan(5_000)
    expect(logs.join('\n')).toMatch(/\[hang\] hung step exceeded 1 s — killing its process tree/u)
    expect(logs.join('\n')).toContain(`sleep ${sleepSeconds}`)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200))
    expect(commandsInGroup(result.pgid)).not.toContain(`sleep ${sleepSeconds}`)
  })

  it('names what was still running in the hang report, on every platform', async () => {
    const logs = []
    const marker = `hung-marker-${process.pid}-${Date.now()}`
    const result = await runWithTimeout(process.execPath, ['-e', 'setInterval(() => {}, 1000)', marker], {
      timeoutMs: 3_000, graceMs: 500, stdio: 'ignore', label: 'hung node', log: (line) => logs.push(line),
    })
    expect(result.timedOut).toBe(true)
    expect(logs.join('\n')).toMatch(new RegExp(`still running:[\\s\\S]*\\d+.*${marker}`, 'u'))
  })

  posixGroup('kills children a finished command left running in its group', async () => {
    const sleepSeconds = `601.${process.pid}${Date.now() % 1000}`
    const result = await runWithTimeout(shBin, ['-c', `sleep ${sleepSeconds} & exit 0`], { timeoutMs: 5_000, stdio: 'ignore' })
    expect(result).toMatchObject({ status: 0, timedOut: false })
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200))
    expect(commandsInGroup(result.pgid)).not.toContain(`sleep ${sleepSeconds}`)
  })

  posixGroup('ends the run\'s whole group when the script that started it is SIGKILLed: a grandchild that ignores SIGTERM', async () => {
    const script = `import { runWithTimeout } from ${JSON.stringify(runWithTimeoutUrl)}\nawait runWithTimeout(process.execPath, ['-e', ${JSON.stringify(stubbornScript)}], { timeoutMs: 600_000 })`
    const pgid = await expectGroupEndsWithKilledParent(process.execPath, ['--input-type=module', '-e', script], { groups })
    expect(pgid).toBeGreaterThan(1)
    expect(groupAlive(pgid)).toBe(false)
  }, 30_000)

  it('runs without a deadline as a script, also through a symlinked path, and passes the exit status through', () => {
    const script = fileURLToPath(new URL('./runWithTimeout.mjs', import.meta.url))
    // Windows URL.pathname is /D:/..., which node cannot execute, and creating the symlink needs extra privilege.
    if (process.platform !== 'win32') {
      const link = join(temp.make('timeout-link-'), 'runWithTimeout.mjs')
      symlinkSync(script, link)
      expect(() => execFileSync(process.execPath, [link, shBin, '-c', 'exit 4'], { stdio: 'ignore' })).toThrow(expect.objectContaining({ status: 4 }))
      rmSync(dirname(link), { recursive: true, force: true })
    }
    expect(execFileSync(process.execPath, [script, shBin, '-c', 'echo ok'], { encoding: 'utf8' }).replace(/\r\n/gu, '\n')).toBe('ok\n')
  })

  it('scales timeouts and formats durations for the message', () => {
    expect(scaledTimeoutMs(60_000, { POUTINE_HANG_TIMEOUT_SCALE: '2' })).toBe(120_000)
    expect(scaledTimeoutMs(60_000, { POUTINE_HANG_TIMEOUT_SCALE: 'nope' })).toBe(60_000)
    expect(formatDuration(30_000)).toBe('30 s')
    expect(formatDuration(1_800_000)).toBe('30 min')
  })
})

describe('stopProcess', () => {
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  const ignoringTerm = () => spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1e6)"], { stdio: ['ignore', 'pipe', 'ignore'] })
  const ready = (child) => new Promise((resolve) => { child.stdout.once('data', resolve) })

  it('SIGTERMs, then SIGKILLs a process that ignores SIGTERM after the grace', async () => {
    const child = ignoringTerm()
    await ready(child)
    expect(await stopProcess(child.pid, { graceMs: 200, pollMs: 10 })).toBe(true)
    await new Promise((resolve) => { child.once('exit', resolve) })
    // Windows reports the death as an exit, with no signal name.
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGKILL')
  })

  it('leaves a process that ends on SIGTERM to SIGTERM, and reports a gone pid as false', async () => {
    const child = spawn(process.execPath, ['-e', "console.log('up'); setInterval(() => {}, 1e6)"], { stdio: ['ignore', 'pipe', 'ignore'] })
    await ready(child)
    expect(await stopProcess(child.pid, { graceMs: 2_000, pollMs: 10 })).toBe(true)
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGTERM')
    expect([alive(child.pid), await stopProcess(child.pid), await stopProcess(0)]).toEqual([false, false, false])
  })
})
