import { splitLines } from './splitLines.mjs'
// Hard wall-clock timeouts for long-running tool invocations (xcodebuild, simctl, npm).
//
// A hung xcodebuild/xctest/simctl used to stall a run for 25+ minutes with no output
// (xcodebuild waits for the app under test to go idle, forever). runWithTimeout starts the
// command in its own process group; when the deadline passes it prints what was running —
// the command and its whole process tree — then kills the group (SIGTERM, then SIGKILL)
// and reports the timeout, so a hang fails fast with a clear message.
//
// The group's leader is scripts/lib/groupLeader.mjs, whose stdin is a pipe from the process that
// called runWithTimeout: when that process dies without stopping the run (even killed outright), the
// pipe closes and the leader kills the whole group, so a run never outlives the script that started
// it. Run as a script (`node scripts/lib/runWithTimeout.mjs <command> [args...]`, heavy-run.sh's
// runner) it has no deadline and also ends the run when its own parent goes away.
import { execFileSync, spawn } from 'node:child_process'
import { hostPlatform } from '../../electron/platform/host.ts'
import { taskkillTree } from '../../electron/taskkillTree.ts'
import { psBin } from './systemBins.mjs'
import { commandsForPids, listDescendantsWithGroups } from './processListing.mjs'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

const groupLeader = fileURLToPath(new URL('./groupLeader.mjs', import.meta.url))

const minute = 60_000

/** Default wall-clock limits per step kind. POUTINE_HANG_TIMEOUT_SCALE (e.g. 2) stretches them all. */
export const stepTimeoutsMs = {
  mobileSync: 15 * minute,
  xcodebuildBuild: 30 * minute,
  xcodebuildTest: 40 * minute,
  simctlBoot: 3 * minute,
  simctlBootstatus: 5 * minute,
  simctlQuick: 2 * minute,
}

/**
 * XCUITest per-test limits: a test that hangs (e.g. waiting for app idle) fails instead of
 * stalling the run. No automatic diagnostics: on a failure xcodebuild otherwise runs
 * `simctl diagnose` (a sysdiagnose, up to ~10 min at 0% CPU) before returning; the
 * .xcresult already holds the failure screenshot and hierarchy.
 */
export const xctestTimeoutArgs = [
  '-test-timeouts-enabled', 'YES',
  '-default-test-execution-time-allowance', '300',
  '-maximum-test-execution-time-allowance', '600',
  '-collect-test-diagnostics', 'never',
]

export function scaledTimeoutMs(timeoutMs, env = process.env) {
  const scale = Number(env.POUTINE_HANG_TIMEOUT_SCALE ?? 1)
  return Math.round(timeoutMs * (Number.isFinite(scale) && scale > 0 ? scale : 1))
}

export function formatDuration(ms) {
  if (ms < minute) return `${Math.round(ms / 1000)} s`
  const minutes = ms / minute
  return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)} min`
}

/**
 * What is still running in one process group, a line each, or '' when none remain: `ps` rows (pid,
 * ppid, elapsed, %cpu, command), and where `ps` cannot list a group (Windows), the pid and command
 * line of the leader and of each descendant.
 */
export function processGroupSummary(pgid) {
  const rows = psGroupRows(pgid) || commandsForPids([pgid, ...listDescendantsWithGroups(pgid).pids])
  return splitLines(rows).filter(Boolean).map((line) => `    ${line.trim().slice(0, 220)}`).join('\n')
}

function psGroupRows(pgid) {
  try {
    return execFileSync(psBin, ['-o', 'pid=,ppid=,etime=,%cpu=,command=', '-g', String(pgid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    // best-effort: a process group that cannot be listed has no summary
    return ''
  }
}

/** Sends `signal` to process group `pgid` (0 only probes it); false when no process of the group is there. */
export function signalProcessGroup(pgid, signal) {
  // Windows has no kill of a negative pid. taskkill /T /F is the tree kill killNow uses; signal 0 only probes.
  if (hostPlatform() === 'win32') {
    if (!Number.isInteger(pgid) || pgid <= 0) return false
    if (signal === 0) {
      try {
        process.kill(pgid, 0)
        return true
      } catch {
        // best-effort: a group that cannot be probed is gone
        return false
      }
    }
    try {
      taskkillTree(pgid)
      return true
    } catch {
      // best-effort: a tree that cannot be ended is already gone
      return false
    }
  }
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    // best-effort: a process group that has already exited is not signalled
    return false
  }
}

/** True while any process of group `pgid` is alive. */
export function groupAlive(pgid) {
  return signalProcessGroup(pgid, 0)
}

/** Kills a whole process group now. */
export function killProcessGroup(pgid) {
  return signalProcessGroup(pgid, 'SIGKILL')
}

/** Ends a process group: SIGTERM now, a SIGKILL after `graceMs` if it is still there. Returns a cancel for the SIGKILL. */
export function stopProcessGroup(pgid, graceMs = 5_000) {
  signalProcessGroup(pgid, 'SIGTERM')
  const timer = setTimeout(() => killProcessGroup(pgid), graceMs)
  timer.unref()
  return () => clearTimeout(timer)
}

function signalOne(pid, signal, group) {
  if (group && signalProcessGroup(pid, signal)) return true
  try {
    process.kill(pid, signal)
    return true
  } catch (error) {
    // EPERM: the process is there but not ours to signal, so it counts as present
    return error?.code === 'EPERM'
  }
}

/**
 * Ends one process: SIGTERM, then SIGKILL if it is still there after `graceMs`. With `group` the
 * process's own group is signalled when it leads one, else the process alone. Resolves true when
 * it was signalled, false when it was already gone. A child of this process is reaped by node, so
 * it reads as gone once it exits.
 */
export async function stopProcess(pid, { group = false, graceMs = 5_000, pollMs = 25 } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (!signalOne(pid, 'SIGTERM', group)) return false
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    if (!signalOne(pid, 0, false)) return true
    await new Promise((resolve) => { setTimeout(resolve, pollMs) })
  }
  if (signalOne(pid, 0, false)) signalOne(pid, 'SIGKILL', group)
  return true
}

/** Calls `handler(signal)` once when this process gets SIGINT or SIGTERM. Returns the remover. */
export function onInterrupt(handler) {
  const signals = ['SIGINT', 'SIGTERM']
  for (const signal of signals) process.once(signal, handler)
  return () => { for (const signal of signals) process.removeListener(signal, handler) }
}

/**
 * Runs `command args` (stdout/stderr inherited, never stdin — the command runs in its own process
 * group under groupLeader.mjs, off the terminal) with a hard wall-clock timeout (`timeoutMs:
 * Infinity` sets none). `endWithParent` also stops the run once this process's parent is gone.
 * Resolves `{ status, signal, timedOut, durationMs, pgid }`; never rejects for a non-zero exit.
 * `captureStdout` collects stdout instead and adds it as `stdout`.
 */
export function runWithTimeout(command, args, { timeoutMs, label, cwd, env, stdio = ['ignore', 'inherit', 'inherit'], graceMs = 10_000, log = console.error, endWithParent = false, captureStdout = false } = {}) {
  const limitMs = scaledTimeoutMs(timeoutMs ?? 30 * minute, env ?? process.env)
  const commandLine = [command, ...args].join(' ')
  const name = label ?? commandLine
  const startedAt = Date.now()
  const [, stdout, stderr] = typeof stdio === 'string' ? [stdio, stdio, stdio] : stdio
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [groupLeader, command, ...args], { cwd, env: env ?? process.env, stdio: ['pipe', captureStdout ? 'pipe' : stdout, stderr], detached: true, shell: false })
    const captured = []
    if (captureStdout) child.stdout.on('data', (chunk) => captured.push(chunk))
    child.stdin.on('error', () => {})
    let timedOut = false
    let cancelKill = () => {}
    const parentAtStart = process.ppid
    const parentWatch = endWithParent ? setInterval(() => {
      if (process.ppid === parentAtStart) return
      clearInterval(parentWatch)
      log(`[hang] the process that started ${name} is gone: stopping it`)
      cancelKill = stopProcessGroup(child.pid, 2_000)
    }, 500) : null
    const removeInterrupt = onInterrupt((signal) => {
      stopProcessGroup(child.pid, 2_000)
      process.exitCode = 130
      log(`[hang] ${signal}: stopped ${name}`)
    })
    const deadline = Number.isFinite(limitMs) ? setTimeout(() => {
      timedOut = true
      const tree = processGroupSummary(child.pid)
      log([
        `[hang] ${name} exceeded ${formatDuration(limitMs)} — killing its process tree (pgid ${child.pid}).`,
        `  command: ${commandLine}`,
        tree ? `  still running:\n${tree}` : '  (no processes left in the group)',
      ].join('\n'))
      cancelKill = stopProcessGroup(child.pid, graceMs)
    }, limitMs) : null
    const finish = (status, signal) => {
      clearTimeout(deadline)
      clearInterval(parentWatch)
      cancelKill()
      // Leave nothing behind: the command may have exited while children it spawned live on.
      killProcessGroup(child.pid)
      child.stdin.destroy()
      removeInterrupt()
      // The chunks are decoded together: a character split across two reads stays whole.
      resolveRun({ status, signal, timedOut, durationMs: Date.now() - startedAt, pgid: child.pid, ...(captureStdout ? { stdout: Buffer.concat(captured).toString('utf8') } : {}) })
    }
    child.once('error', (error) => {
      log(`[hang] ${name} could not start: ${error.message}`)
      finish(127, null)
    })
    // Captured output is complete only once the pipe has closed, which can be after the exit.
    child.once(captureStdout ? 'close' : 'exit', (status, signal) => finish(status, signal))
  })
}

/** runWithTimeout, exiting the process (with a clear message) on failure or timeout. */
export async function runOrExit(command, args, options = {}) {
  const result = await runWithTimeout(command, args, options)
  if (result.timedOut) {
    console.error(`[hang] ${options.label ?? command} timed out after ${formatDuration(result.durationMs)}.`)
    process.exit(124)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result
}

// heavy-run.sh's runner: no deadline, and the run ends with heavy-run (a SIGKILLed heavy-run once
// left its command running outside the slot it had freed). Exits with the command's status.
if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2)
  if (!command) {
    console.error('runWithTimeout: usage: runWithTimeout.mjs <command> [args...]')
    process.exit(64)
  }
  const result = await runWithTimeout(command, args, { timeoutMs: Infinity, endWithParent: true })
  process.exit(result.status ?? 128 + (constants.signals[result.signal] ?? 1))
}
