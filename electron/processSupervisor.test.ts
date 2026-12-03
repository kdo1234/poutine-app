import { readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { armExitWatchdog, commandStarts, quitOnTerminationSignal, terminationQuitSignals, createProcessSupervisor, exitWatchdogScript, killNow, killRunProcessGroups, markRunProcesses, processExists, reapMarkedProcesses, reapRunMarkedProcesses, runProcessGroups, runProcessSync, supervisedChildrenFileName, type SupervisedChildRecord, type SupervisedFault } from './processSupervisor'
import { hostPlatform } from './platform/host'
import { kernelProcessTable, pidAlive, processStartSeconds } from './processStartTime'
import { describeOnOs, itOnOs } from '../src/test/skipPolicy'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const dirs: string[] = []
const started: number[] = []
function userData() {
  const dir = temp.make('poutine-supervised-')
  dirs.push(dir)
  return dir
}
function recorded(dir: string): SupervisedChildRecord[] {
  return (JSON.parse(readFileSync(join(dir, supervisedChildrenFileName), 'utf8')) as { children: SupervisedChildRecord[] }).children
}
async function gone(pid: number) {
  for (let tries = 0; tries < 100 && pidAlive(pid); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  return !pidAlive(pid)
}

afterEach(() => {
  for (const pid of started.splice(0)) {
    try { process.kill(-pid, 'SIGKILL') } catch { /* already gone */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describeOnOs(['darwin', 'linux'], 'process groups and kernel start times are POSIX')('IN6 process supervisor', () => {
  it('starts a child as the leader of its own process group, records it while it runs and forgets it when it exits', async () => {
    const dir = userData()
    const supervisor = createProcessSupervisor()
    supervisor.start(dir)
    const child = supervisor.spawn('mlx-server', '/bin/sleep', ['30'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    started.push(pid)

    // Signal 0 to the group whose id is the child's pid: the group exists, so the child leads it.
    expect(() => process.kill(-pid, 0)).not.toThrow()
    expect(recorded(dir)).toEqual([{ pid, startSeconds: processStartSeconds(pid), kind: 'mlx-server' }])

    child.kill('SIGTERM')
    await once(child, 'exit')
    expect(recorded(dir)).toEqual([])
  })

  it('a launch after a crash kills the whole group a recorded child left behind, grandchildren too', async () => {
    const dir = userData()
    const crashed = createProcessSupervisor()
    crashed.start(dir)
    const child = crashed.spawn('learn-kernel', '/bin/sh', ['-c', '/bin/sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] })
    const pid = child.pid ?? 0
    started.push(pid)
    const [line] = (await once(child.stdout!, 'data')) as [Buffer]
    const grandchild = Number(line.toString('utf8').trim())
    child.removeAllListeners('exit')
    const startSeconds = processStartSeconds(pid)

    const next = createProcessSupervisor()
    expect(next.start(dir)).toEqual([{ pid, startSeconds, kind: 'learn-kernel' }])
    expect(await gone(pid)).toBe(true)
    expect(await gone(grandchild)).toBe(true)
    expect(recorded(dir)).toEqual([])
  })

  it('kills a recorded pid only when its start time matches; a reused pid, an unreadable start and a malformed record are dropped unsignalled', () => {
    const dir = userData()
    writeFileSync(join(dir, supervisedChildrenFileName), JSON.stringify({
      children: [
        { pid: 101, startSeconds: 1_700_000_000, kind: 'mlx-server' },
        { pid: 102, startSeconds: 1_700_000_000, kind: 'speech-helper' },
        { pid: 103, startSeconds: 1_700_000_000, kind: 'codex' },
        { pid: 104, startSeconds: 1_700_000_000, kind: 'not-a-kind' },
        { pid: -5, startSeconds: 1_700_000_000, kind: 'sandbox-run' },
      ],
    }))
    const signals: Array<[number, string]> = []
    const starts: Record<number, number | null> = { 101: 1_700_000_000, 102: 1_700_000_999, 103: null, 104: 1_700_000_000 }
    const supervisor = createProcessSupervisor({ startSeconds: (pid) => starts[pid] ?? null, signal: (pid, name) => { signals.push([pid, name]) } })

    expect(supervisor.start(dir).map((record) => record.pid)).toEqual([101])
    expect(signals).toEqual([[-101, 'SIGKILL']])
    expect(recorded(dir)).toEqual([])
  })

  it('a missing or unreadable file reaps nothing, and a child whose start cannot be read is not recorded', () => {
    const dir = userData()
    writeFileSync(join(dir, supervisedChildrenFileName), '{not json')
    const supervisor = createProcessSupervisor({ startSeconds: () => null, signal: () => { throw new Error('never signalled') } })
    expect(supervisor.start(dir)).toEqual([])
    supervisor.note('codex', 4242)
    expect(supervisor.records()).toEqual([])
    expect(createProcessSupervisor().start(userData())).toEqual([])
  })

  it('stops an idle child after idleTimeoutMs and does not report that stop as a crash', async () => {
    const dir = userData()
    const faults: string[] = []
    const supervisor = createProcessSupervisor({ log: () => {} })
    supervisor.start(dir)
    const child = supervisor.spawn('mlx-server', '/bin/sleep', ['30'], {
      stdio: 'ignore',
      idleTimeoutMs: 80,
      restartLimit: 2,
      onFault: (fault) => faults.push(fault.reason),
    })
    const pid = child.pid ?? 0
    started.push(pid)
    supervisor.markIdle(pid)
    await once(child, 'exit')
    expect(faults).toEqual([])
    expect(await gone(pid)).toBe(true)
    expect(recorded(dir)).toEqual([])
  })
})

function fakeProcess(pid: number): ChildProcess {
  const child = new EventEmitter() as ChildProcess
  Object.defineProperty(child, 'pid', { value: pid })
  return child
}

async function flushMicrotasks() {
  await new Promise((resolve) => { setImmediate(resolve) })
}

describe('R11 supervisor faults', () => {
  function harness(platform: NodeJS.Platform = 'linux') {
    const signals: Array<[number, string]> = []
    const killed: number[] = []
    const ended: number[] = []
    const logs: string[] = []
    const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
    let nextPid = 40
    const supervisor = createProcessSupervisor({
      platform,
      startSeconds: () => 1_700_000_000,
      signal: (pid, name) => { signals.push([pid, name]) },
      alive: () => true,
      killGraceMs: 50,
      wait: () => Promise.resolve(),
      taskkill: (pid) => { killed.push(pid) },
      schedule: (fn, ms) => {
        const item = { fn, ms, cancelled: false }
        scheduled.push(item)
        return { cancel() { item.cancelled = true } }
      },
      spawnProcess: () => {
        const child = fakeProcess(nextPid)
        nextPid += 1
        Object.assign(child, { stdin: { destroyed: false, end: () => { ended.push(child.pid ?? 0) } } })
        return child
      },
      log: (level, event) => { logs.push(`${level}:${event}`) },
    })
    supervisor.start(userData())
    return { supervisor, signals, killed, ended, logs, scheduled }
  }

  it('reports a crash and restarts up to the limit, then reports that restarts are exhausted', () => {
    const { supervisor } = harness()
    const faults: SupervisedFault['reason'][] = []
    const replacements: ChildProcess[] = []
    const child = supervisor.spawn('lan-sync-helper', 'helper', ['--serve'], {
      restartLimit: 1,
      onFault: (fault) => faults.push(fault.reason),
      onRestart: (next) => replacements.push(next),
    })
    child.emit('exit', 1, null)
    expect(faults).toEqual(['crashed'])
    expect(replacements.map((next) => next.pid)).toEqual([41])
    expect(supervisor.records().map((record) => record.pid)).toEqual([41])
    at(replacements, 0).emit('exit', 1, null)
    expect(faults).toEqual(['crashed', 'restart-exhausted'])
    expect(supervisor.records()).toEqual([])
  })

  it('a task that exits is not a fault', () => {
    const { supervisor, logs } = harness()
    const child = supervisor.spawn('codex', 'codex', [])
    child.emit('exit', 0, null)
    expect(logs).toEqual([])
    expect(supervisor.records()).toEqual([])
  })

  it('a hang is reported and then SIGTERM followed by SIGKILL', async () => {
    const { supervisor, signals, scheduled } = harness()
    const faults: string[] = []
    const child = supervisor.spawn('speech-helper', 'speech', [], {
      hangTimeoutMs: 1_000,
      onFault: (fault) => faults.push(fault.reason),
    })
    const pid = child.pid ?? 0
    supervisor.markBusy(pid)
    expect(scheduled.map((item) => item.ms)).toEqual([1_000])
    at(scheduled, 0).fn()
    await flushMicrotasks()
    expect(faults).toEqual(['hung'])
    expect(signals).toEqual([[-pid, 'SIGTERM'], [-pid, 'SIGKILL']])
  })

  it('re-arms the idle timeout per completed request, and that stop is not a crash or a restart', async () => {
    const { supervisor, signals, scheduled, logs } = harness()
    const faults: string[] = []
    const child = supervisor.spawn('mlx-server', 'python', ['-m', 'mlx_lm.server'], {
      idleTimeoutMs: () => 1_234,
      restartLimit: 3,
      onFault: (fault) => faults.push(fault.reason),
    })
    const pid = child.pid ?? 0
    supervisor.markIdle(pid)
    expect(at(scheduled, 0).ms).toBe(1_234)
    supervisor.markBusy(pid)
    expect(at(scheduled, 0).cancelled).toBe(true)
    supervisor.markIdle(pid)
    expect(scheduled[1]?.ms).toBe(1_234)
    expect(scheduled[1]?.cancelled).toBe(false)
    at(scheduled, 1).fn()
    await flushMicrotasks()
    expect(logs).toContain('info:supervised.idle_stop')
    expect(signals[0]).toEqual([-pid, 'SIGTERM'])
    child.emit('exit', null, 'SIGTERM')
    expect(faults).toEqual([])
    expect(supervisor.records()).toEqual([])
  })

  it('on win32, a stop ends stdin and then taskkill, with no POSIX signal', async () => {
    const { supervisor, signals, killed, ended, scheduled } = harness('win32')
    const child = supervisor.spawn('mlx-server', 'python', [], { idleTimeoutMs: 10 })
    supervisor.markIdle(child.pid)
    at(scheduled, 0).fn()
    await flushMicrotasks()
    expect(ended).toEqual([child.pid])
    expect(killed).toEqual([child.pid])
    expect(signals).toEqual([])
  })
})

describeOnOs(['darwin', 'linux'], 'the exit watchdog is a POSIX shell')('exit watchdog (QUIT-HANG)', () => {
  it('SIGKILLs the process that armed it when that process is still running at the time limit', async () => {
    // The parent arms the watchdog for itself, as main does at Electron's quit, and then hangs.
    const parent = spawn(process.execPath, ['-e', [
      "const { spawn } = require('node:child_process')",
      "spawn('/bin/sh', ['-c', process.env.WATCHDOG.replaceAll('999999999', String(process.pid))], { detached: true, stdio: 'ignore' }).unref()",
      'setInterval(() => {}, 1000)',
    ].join(';')], { env: { ...process.env, WATCHDOG: exitWatchdogScript(999_999_999, 0.3) }, stdio: 'ignore' })
    const [code, signal] = await once(parent, 'exit')
    expect({ code, signal }).toEqual({ code: null, signal: 'SIGKILL' })
  })

  it('never signals a pid that is not its parent (the parent exited and the pid was reused)', async () => {
    const stranger = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    try {
      const watchdog = spawn('/bin/sh', ['-c', exitWatchdogScript(stranger.pid!, 0.2)], { stdio: 'ignore' })
      await once(watchdog, 'exit')
      expect(pidAlive(stranger.pid!)).toBe(true)
    } finally {
      stranger.kill('SIGKILL')
    }
  })

  it('starts the shell detached and unreferenced', () => {
    const calls: unknown[][] = []
    const unref = { count: 0 }
    const fakeSpawn = ((...args: unknown[]) => { calls.push(args); return { unref: () => { unref.count += 1 } } }) as unknown as typeof spawn
    expect(armExitWatchdog(4242, 3_000, { spawn: fakeSpawn, platform: 'darwin' })).toBe(true)
    expect(calls).toEqual([['/bin/sh', ['-c', exitWatchdogScript(4242, 3)], { detached: true, stdio: 'ignore', shell: false, windowsHide: true }]])
    expect(unref.count).toBe(1)
    expect(calls).toHaveLength(1)
  })
})

describeOnOs(['win32'], 'the Windows exit watchdog is PowerShell')('exit watchdog on Windows (QUIT-HANG)', () => {
  it('ends a process that is still running at the time limit', async () => {
    const hung = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const exited = once(hung, 'exit')
    try {
      expect(armExitWatchdog(hung.pid!, 300)).toBe(true)
      await exited
      expect(pidAlive(hung.pid!)).toBe(false)
    } finally {
      hung.kill()
    }
  })

  it('starts PowerShell attached and unreferenced: with no console it would run nothing', () => {
    const calls: unknown[][] = []
    const unref = { count: 0 }
    const fakeSpawn = ((...args: unknown[]) => { calls.push(args); return { unref: () => { unref.count += 1 } } }) as unknown as typeof spawn
    expect(armExitWatchdog(4242, 3_000, { spawn: fakeSpawn, platform: 'win32' })).toBe(true)
    expect(calls[0]![0]).toContain('powershell.exe')
    expect(calls[0]![2]).toMatchObject({ detached: false, shell: false })
    expect(unref.count).toBe(1)
  })
})

describe('a sandbox run\'s kill deadline signals only the run\'s own process groups (SANDBOX-GAPS)', () => {
  // The app is pid 10 in group 10. The run's child 100 leads its own group; 101 stays in it;
  // 102 (the monitor's confined program) started group 102, and 103 below it started 103.
  // 200 is another app child, 300 an unrelated session leader whose parent is launchd.
  const table = [
    { pid: 10, ppid: 1, pgid: 10 },
    { pid: 100, ppid: 10, pgid: 100 },
    { pid: 101, ppid: 100, pgid: 100 },
    { pid: 102, ppid: 100, pgid: 102 },
    { pid: 103, ppid: 102, pgid: 103 },
    { pid: 104, ppid: 103, pgid: 103 },
    { pid: 200, ppid: 10, pgid: 200 },
    { pid: 300, ppid: 1, pgid: 300 },
  ]

  it.each([
    ['a running child: its group and every group below it', 100, table, true, [100, 102, 103]],
    ['a running child that does not lead its own group: nothing', 100, table.map((row) => (row.pid === 100 ? { ...row, pgid: 10 } : row)), true, []],
    ['a descendant in the app\'s own group is never a reason to signal it', 100, table.map((row) => (row.pid === 101 ? { ...row, pgid: 10 } : row)), true, [100, 102, 103]],
    ['an exited child: from the members of its group that outlived it', 100, table.filter((row) => row.pid !== 100).map((row) => (row.ppid === 100 ? { ...row, ppid: 1 } : row)), false, [100]],
    ['an exited child whose pid now leads an unrelated session: nothing', 300, table, false, []],
    ['pid 1 or 0: nothing', 1, table, true, []],
  ])('%s', (_name, root, rows, rootRunning, groups) => {
    expect(runProcessGroups(root, rows, { rootRunning, ownPid: 10 }).sort((a, b) => a - b)).toEqual(groups)
  })

  it('SIGKILLs each group by its negative id, and with no process table only a running child\'s own group', () => {
    const signals: Array<[number, NodeJS.Signals]> = []
    const signal = (pid: number, name: NodeJS.Signals) => { signals.push([pid, name]) }
    expect(killRunProcessGroups(100, { rootRunning: true }, { table: () => table, signal, ownPid: 10 }).sort((a, b) => a - b)).toEqual([100, 102, 103])
    expect(signals.map(([pid]) => pid).sort((a, b) => a - b)).toEqual([-103, -102, -100])
    expect(new Set(signals.map(([, name]) => name))).toEqual(new Set(['SIGKILL']))
    signals.length = 0
    expect(killRunProcessGroups(100, { rootRunning: true }, { table: () => null, signal })).toEqual([100])
    expect(killRunProcessGroups(100, { rootRunning: false }, { table: () => null, signal })).toEqual([])
    expect(signals).toEqual([[-100, 'SIGKILL']])
  })

  it('marks the live tree and SIGKILLs only a marked pid whose start time still matches', () => {
    const starts = new Map([[100, 5], [101, 6], [102, 7], [103, 8], [104, 9]])
    const marked = markRunProcesses(100, { table: () => table, startSeconds: (pid) => starts.get(pid) ?? null, ownPid: 10 })
    expect(marked.map((mark) => mark.pid).sort((left, right) => left - right)).toEqual([100, 101, 102, 103, 104])
    const signals: Array<[number, NodeJS.Signals]> = []
    const current = new Map([[102, 7], [103, 99]])
    expect(reapMarkedProcesses(marked, {
      startSeconds: (pid) => current.get(pid) ?? null,
      signal: (pid, name) => { signals.push([pid, name]) },
    })).toEqual([102])
    expect(signals).toEqual([[102, 'SIGKILL']])
  })

  it('SIGKILLs every process the walk finds carrying the run marker and no other', () => {
    const signals: Array<[number, NodeJS.Signals]> = []
    const asked: string[] = []
    expect(reapRunMarkedProcesses('run-1', {
      find: (runId) => { asked.push(runId); return [201, 202] },
      signal: (pid, name) => { if (pid === 201) throw new Error('gone'); signals.push([pid, name]) },
    })).toEqual([202])
    expect(asked).toEqual(['run-1'])
    expect(signals).toEqual([[202, 'SIGKILL']])
  })

  it('runs one foreground command and reports whether a pid exists', () => {
    expect(processExists(process.pid)).toBe(true)
    expect(processExists(0)).toBe(false)
    const result = runProcessSync(process.execPath, ['-e', 'process.stderr.write("ok")'])
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('ok')
  })

  itOnOs(['darwin', 'linux'], 'the kernel process table is read on macOS and Linux')('reads pid, ppid and pgid from the kernel, not ps', () => {
    const rows = kernelProcessTable()
    const self = rows?.find((row) => row.pid === process.pid)
    expect(self).toMatchObject({ pid: process.pid, ppid: process.ppid })
    if (hostPlatform() === 'darwin') {
      const pgid = Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim())
      expect(self?.pgid).toBe(pgid)
    }
  })
})

describeOnOs(['darwin', 'linux'], 'process groups are POSIX')('killNow', () => {
  it('SIGKILLs a SIGTERM-ignoring child and its grandchild at once, without a grace', async () => {
    const supervisor = createProcessSupervisor({ log: () => {} })
    const child = supervisor.spawn('mlx-server', '/bin/sh', ['-c', "trap '' TERM; /bin/sh -c \"trap '' TERM; sleep 30\" & echo $!; wait"], { stdio: ['ignore', 'pipe', 'ignore'] })
    const pid = child.pid ?? 0
    started.push(pid)
    const [line] = await once(child.stdout!, 'data')
    const grandchild = Number(String(line).trim())
    expect(pidAlive(grandchild)).toBe(true)
    killNow(pid)
    expect(await gone(pid)).toBe(true)
    expect(await gone(grandchild)).toBe(true)
  })

  it('leaves a pid that is not a process alone', () => {
    const child = createProcessSupervisor({ log: () => {} }).spawn('mlx-server', '/bin/sleep', ['30'], { stdio: 'ignore' })
    started.push(child.pid ?? 0)
    killNow(0)
    killNow(-5)
    expect(pidAlive(child.pid ?? 0)).toBe(true)
  })
})

describe('commandStarts', () => {
  it('is true for a program that runs and false for one that is not there', () => {
    expect([commandStarts(process.execPath, ['--version']), commandStarts('/nonexistent/poutine-probe', ['--version'])]).toEqual([true, false])
  })
})

describe('quitOnTerminationSignal', () => {
  it('quits once on SIGTERM or SIGHUP and arms the exit watchdog first', () => {
    const handlers = new Map<string, () => void>()
    const target = { pid: 77, on: (event: string, handler: () => void) => { handlers.set(event, handler); return target } } as unknown as NodeJS.Process
    const calls: string[] = []
    quitOnTerminationSignal({ quit: () => calls.push('quit'), graceMs: 9_000, target, platform: 'darwin', arm: (pid, ms) => { calls.push(`arm ${pid} ${ms}`); return true } })
    expect([...handlers.keys()].sort()).toEqual(['SIGHUP', 'SIGTERM'])
    handlers.get('SIGTERM')?.()
    handlers.get('SIGHUP')?.()
    expect(calls).toEqual(['arm 77 9000', 'quit'])
  })

  it('does not quit a Windows app when the launcher console closes', () => {
    expect(terminationQuitSignals('win32')).toEqual(['SIGTERM'])
    expect(terminationQuitSignals('darwin')).toEqual(['SIGTERM', 'SIGHUP'])
  })
})
