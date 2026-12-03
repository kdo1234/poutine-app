/**
 * The owner of the app's long-lived helper children (IN6 reap, R11 faults, MB-4 idle).
 * Each child starts in its own process group (`detached`, `shell: false`, `windowsHide`),
 * and while it runs it is recorded as `{pid, startSeconds, kind}` in
 * `userData/supervised-children.json` (atomic write). A crash leaves the record behind:
 * the next launch kills that process group only when the recorded pid still runs the
 * process that started at the recorded time (electron/processStartTime.ts, no `ps`),
 * and drops every other record, so a reused pid is never signalled.
 *
 * A child with a lifetime policy (idle, hang, restart, or `onFault`) that exits on its
 * own is reported and, when `restartLimit` says so, started again. `stop` and an idle
 * timeout use `killTree`: POSIX signals the process group SIGTERM, then SIGKILL after
 * 5 s; win32 ends stdin, then `taskkill /T /F` (start time stays null there, same as
 * processStartSeconds). A task that is expected to exit has no lifetime policy and is
 * only recorded and forgotten. Short commands with a time limit stay with
 * electron/commandRunner.ts.
 */
import { execFileSync, spawn as nodeSpawn, spawnSync as nodeSpawnSync, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { writeFileAtomicSync } from './atomicWrite'
import { poutineElectronLogger } from './logger'
import { processesCarryingRunMarker } from './openFileHolders'
import { kernelProcessTable, pidAlive, processStartSeconds } from './processStartTime'
import { withTelemetryOff } from './telemetryOffEnv'
import { hostPlatform } from './platform/host'
import { taskkillTree } from './taskkillTree'

/** Start a program the user installed and leave it running after this process exits. */
export function startDetachedApp(file: string): void {
  const child = nodeSpawn(file, [], { detached: true, stdio: 'ignore', windowsHide: true, shell: false })
  child.unref()
}

export type SupervisedChildKind =
  | 'mlx-server'
  | 'speech-helper'
  | 'lan-sync-helper'
  | 'learn-kernel'
  | 'sandbox-run'
  | 'coding-agent'
  | 'codex'
  | 'sleep-proxy-browse'

export type SupervisedChildRecord = { pid: number; startSeconds: number; kind: SupervisedChildKind }

export const supervisedChildrenFileName = 'supervised-children.json'

/** SIGKILL follows SIGTERM by this long when a stop does not exit (MB-4). */
const supervisedKillGraceMs = 5_000

export type SupervisedFault = {
  kind: SupervisedChildKind
  pid: number
  reason: 'crashed' | 'hung' | 'restart-exhausted'
  exitCode: number | null
  signal: NodeJS.Signals | null
  restarts: number
}

/** Lifetime of one supervised child. Absent, the child is a task: its exit is not a fault. */
export type SupervisedChildPolicy = {
  /** Shut the child down this long after `markIdle` (the last completed request). Read again each time it is armed. */
  idleTimeoutMs?: number | (() => number)
  /** While `markBusy`, no completion for this long is a hang: kill, report, and maybe restart. */
  hangTimeoutMs?: number
  /** Starts the child again after a crash or a hang, this many times, then reports `restart-exhausted`. */
  restartLimit?: number
  onFault?: (fault: SupervisedFault) => void
  /** The replacement after a restart. The ChildProcess `spawn` returned has exited. */
  onRestart?: (child: ChildProcess) => void
}

export type SupervisedSpawnOptions = SpawnOptions & SupervisedChildPolicy

export type ProcessSupervisorDeps = {
  startSeconds?: (pid: number) => number | null
  /** Signals a process group (negative pid) or a process. */
  signal?: (pid: number, signal: NodeJS.Signals) => void
  read?: (path: string) => string
  write?: (path: string, text: string) => void
  alive?: (pid: number) => boolean
  platform?: NodeJS.Platform
  /** win32 tree kill. Default: `taskkill /PID n /T /F`. */
  taskkill?: (pid: number) => void
  killGraceMs?: number
  wait?: (ms: number) => Promise<void>
  schedule?: (fn: () => void, ms: number) => { cancel(): void }
  spawnProcess?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess
  log?: (level: 'info' | 'warn', event: string, details: Record<string, unknown>) => void
}

const kinds = new Set<string>(['mlx-server', 'speech-helper', 'lan-sync-helper', 'learn-kernel', 'sandbox-run', 'coding-agent', 'codex', 'sleep-proxy-browse'])

const policyKeys = ['idleTimeoutMs', 'hangTimeoutMs', 'restartLimit', 'onFault', 'onRestart'] as const

function parseRecords(text: string): SupervisedChildRecord[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // best-effort: a child registry that does not parse left nothing this pass can reap
    return []
  }
  const list = (parsed as { children?: unknown } | null)?.children
  if (!Array.isArray(list)) return []
  return list.filter((entry): entry is SupervisedChildRecord => {
    const record = entry as Partial<SupervisedChildRecord> | null
    return Number.isInteger(record?.pid) && (record?.pid ?? 0) > 0 && Number.isInteger(record?.startSeconds) && kinds.has(String(record?.kind))
  })
}

function defaultSchedule(fn: () => void, ms: number): { cancel(): void } {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return { cancel: () => clearTimeout(timer) }
}

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function defaultLog(level: 'info' | 'warn', event: string, details: Record<string, unknown>) {
  poutineElectronLogger[level](event, details)
}

function timeoutMs(value: number | (() => number) | undefined): number {
  if (value == null) return 0
  const ms = typeof value === 'function' ? value() : value
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

function watchesLifetime(policy: SupervisedChildPolicy): boolean {
  return policy.idleTimeoutMs != null || policy.hangTimeoutMs != null || (policy.restartLimit ?? 0) > 0 || policy.onFault != null
}

function spawnOptionsOnly(options: SupervisedSpawnOptions): SpawnOptions {
  const copy: SupervisedSpawnOptions = { ...options }
  for (const key of policyKeys) delete copy[key]
  return copy
}

function signalGroup(signal: (pid: number, signal: NodeJS.Signals) => void, pid: number, name: NodeJS.Signals) {
  try {
    signal(-pid, name)
  } catch {
    try { signal(pid, name) } catch {
      // best-effort: a process that is already gone needs no signal
    }
  }
}

function endChildStdin(child: ChildProcess) {
  const stdin = child.stdin
  if (!stdin || stdin.destroyed) return
  try { stdin.end() } catch {
    // best-effort: a closed pipe is already stopped
  }
}

/**
 * Stops `pid` and, on POSIX, its process group. SIGTERM, then SIGKILL after the grace
 * if it is still alive. win32 ends stdin (the graceful step; SIGTERM there is not) and
 * then `taskkill /T /F`. A pid that is already gone is left alone.
 */
export async function killTree(pid: number, deps: ProcessSupervisorDeps = {}, endStdin?: () => void): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return
  const platform = deps.platform ?? hostPlatform()
  const signal = deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) })
  const alive = deps.alive ?? pidAlive
  const wait = deps.wait ?? defaultWait
  const graceMs = deps.killGraceMs ?? supervisedKillGraceMs
  if (!alive(pid)) return
  if (platform === 'win32') {
    endStdin?.()
    await waitUntilGone(alive, pid, graceMs, wait)
    if (alive(pid)) (deps.taskkill ?? defaultTaskkill)(pid)
    return
  }
  signalGroup(signal, pid, 'SIGTERM')
  await waitUntilGone(alive, pid, graceMs, wait)
  if (alive(pid)) signalGroup(signal, pid, 'SIGKILL')
}

/**
 * Ends `pid` and, on POSIX, its process group at once with SIGKILL (win32: `taskkill /T /F`).
 * It is synchronous, for quit paths that call `app.exit` before a grace timer could fire.
 */
export function killNow(pid: number, deps: ProcessSupervisorDeps = {}): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  if ((deps.platform ?? hostPlatform()) === 'win32') {
    try { (deps.taskkill ?? defaultTaskkill)(pid) } catch {
      // best-effort: a process that is already gone needs no kill
    }
    return
  }
  signalGroup(deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) }), pid, 'SIGKILL')
}

/** One process-table row: a process, its parent and its process group. */
export type ProcessTableRow = { pid: number; ppid: number; pgid: number }

/** The process table from `ps`, or null when it cannot be read. */
export function readProcessTable(): ProcessTableRow[] | null {
  let listing: string
  try {
    listing = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 2000, maxBuffer: 4 * 1024 * 1024, env: withTelemetryOff(process.env) })
  } catch {
    // best-effort: a process table that cannot be read is null, which the caller treats as no table
    return null
  }
  const rows: ProcessTableRow[] = []
  for (const line of markdownTextLines(listing)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(line)
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]) })
  }
  return rows
}

/**
 * The process groups of a run whose child `root` was started in its own session and group
 * (spawnSupervised): root's group and the group of every process below it, followed through
 * parent pids, so a group a descendant started (the Seatbelt monitor puts the confined program
 * in its own) is found while its parent lives. A process can only join or start a group of its
 * own session, and every session below root was started by the run, so no group listed holds a
 * process outside the run. A running root that does not lead its own group lists nothing, and
 * neither pgid 0 or 1 nor the caller's own group is ever listed.
 *
 * `rootRunning` false (the child exited and was reaped): its pid may already be another
 * process's, so the walk starts only from the other members of root's group. While one of them
 * lives the group id, and so that pid, cannot be reused.
 */
function walkRunProcesses(root: number, table: readonly ProcessTableRow[], options: { rootRunning: boolean; ownPid?: number }): { pids: number[]; groups: number[] } {
  if (!Number.isInteger(root) || root <= 1) return { pids: [], groups: [] }
  if (options.rootRunning && table.find((row) => row.pid === root)?.pgid !== root) return { pids: [], groups: [] }
  const ownGroup = table.find((row) => row.pid === (options.ownPid ?? process.pid))?.pgid
  const children = new Map<number, ProcessTableRow[]>()
  for (const row of table) {
    const siblings = children.get(row.ppid)
    if (siblings) siblings.push(row)
    else children.set(row.ppid, [row])
  }
  const frontier = table.filter((row) => (options.rootRunning && row.pid === root) || (row.pgid === root && row.pid !== root))
  const seen = new Set<number>()
  const groups = new Set<number>()
  for (let row = frontier.pop(); row; row = frontier.pop()) {
    if (seen.has(row.pid)) continue
    seen.add(row.pid)
    groups.add(row.pgid)
    frontier.push(...(children.get(row.pid) ?? []))
  }
  return {
    pids: [...seen],
    groups: [...groups].filter((group) => group > 1 && group !== ownGroup),
  }
}

export function runProcessGroups(root: number, table: readonly ProcessTableRow[], options: { rootRunning: boolean; ownPid?: number }): number[] {
  return walkRunProcesses(root, table, options).groups
}

/** The kernel table, then `ps`. A slow or failed `ps` must not be the only view of the tree. */
function defaultProcessTable(): ProcessTableRow[] | null {
  const kernel = kernelProcessTable()
  if (kernel && kernel.length > 0) return kernel
  return readProcessTable()
}

/**
 * A run's kill deadline (electron/sandboxBroker.ts): SIGKILLs each of the run's process groups
 * (runProcessGroups), by group only, and returns them. With no readable process table only a
 * still-running root's own group is signalled.
 */
export function killRunProcessGroups(
  root: number,
  options: { rootRunning: boolean },
  deps: { table?: () => ProcessTableRow[] | null; signal?: (pid: number, signal: NodeJS.Signals) => void; ownPid?: number } = {},
): number[] {
  const signal = deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) })
  const table = (deps.table ?? defaultProcessTable)()
  const groups = table
    ? runProcessGroups(root, table, { rootRunning: options.rootRunning, ...(deps.ownPid ? { ownPid: deps.ownPid } : {}) })
    : options.rootRunning && Number.isInteger(root) && root > 1 ? [root] : []
  for (const group of groups) {
    try { signal(-group, 'SIGKILL') } catch {
      // best-effort: a process group that is already gone needs no signal
    }
  }
  return groups
}

export type MarkedProcess = { pid: number; startSeconds: number }

/**
 * Pids in the run's tree while `root` is still alive, each with its kernel start.
 * Taken before SIGTERM: a child that dies on the default action is reparented, and
 * the later group walk cannot see a session that child started.
 */
export function markRunProcesses(
  root: number,
  deps: { table?: () => ProcessTableRow[] | null; startSeconds?: (pid: number) => number | null; ownPid?: number } = {},
): MarkedProcess[] {
  const table = (deps.table ?? defaultProcessTable)()
  if (!table) return []
  const startSeconds = deps.startSeconds ?? processStartSeconds
  const marked: MarkedProcess[] = []
  for (const pid of walkRunProcesses(root, table, { rootRunning: true, ...(deps.ownPid ? { ownPid: deps.ownPid } : {}) }).pids) {
    const start = startSeconds(pid)
    if (start === null) continue
    marked.push({ pid, startSeconds: start })
  }
  return marked
}

/** True when `pid` is running. A permission error still means the pid exists. A missing pid is false. */
export function processExists(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === 'EPERM'
  }
}

/** SIGKILL each marked pid that is still the same process. A reused pid's start no longer matches. */
export function reapMarkedProcesses(
  marked: readonly MarkedProcess[],
  deps: { startSeconds?: (pid: number) => number | null; signal?: (pid: number, signal: NodeJS.Signals) => void } = {},
): number[] {
  const startSeconds = deps.startSeconds ?? processStartSeconds
  const signal = deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) })
  const killed: number[] = []
  for (const mark of marked) {
    if (startSeconds(mark.pid) !== mark.startSeconds) continue
    try {
      signal(mark.pid, 'SIGKILL')
      killed.push(mark.pid)
    } catch {
      // best-effort: a marked process that has already gone
    }
  }
  return killed
}

/**
 * SIGKILL every process that carries run `runId`'s marker (openFileHolders.ts): the run's
 * descendants that started their own session and were reparented before the kill deadline,
 * which neither the group walk nor the pid marks reach, also after the Seatbelt monitor was
 * SIGKILLed. A process without the marker is never signalled. Returns the pids signalled.
 */
export function reapRunMarkedProcesses(
  runId: string,
  deps: { find?: (runId: string) => number[]; signal?: (pid: number, signal: NodeJS.Signals) => void } = {},
): number[] {
  const signal = deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) })
  const killed: number[] = []
  for (const pid of (deps.find ?? processesCarryingRunMarker)(runId)) {
    try {
      signal(pid, 'SIGKILL')
      killed.push(pid)
    } catch {
      // best-effort: a marked process that has already gone
    }
  }
  return killed
}

/**
 * The watchdog's shell: after `seconds`, SIGKILL `pid` only while it is still the shell's
 * parent. A parent that exited hands the shell to launchd, so a reused pid is never signalled.
 */
export function exitWatchdogScript(pid: number, seconds: number) {
  return `sleep ${seconds.toFixed(3)}; [ "$(ps -o ppid= -p $$ | tr -d ' ')" = "${pid}" ] && kill -KILL ${pid}; exit 0`
}

function windowsPowerShellPath(): string {
  return `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

/**
 * Takes a handle on `pid` first, so the id cannot pass to another process while it waits; then ends
 * that process if it has not exited in `timeoutMs`. Both numbers are integers made here.
 */
function windowsExitWatchdogScript(pid: number, timeoutMs: number): string {
  return `$p = Get-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue; if ($p -and -not $p.WaitForExit(${Math.max(0, Math.trunc(timeoutMs))})) { $p.Kill() }`
}

/**
 * Bounds the native teardown after the app's `quit` event (electron/appShutdown.ts): when
 * `pid` (this process) still runs `timeoutMs` later, a detached child ends it: `/bin/sh` with
 * SIGKILL, or PowerShell on Windows. Every write is flushed before `quit`; what Chromium does after
 * it (a shutdown-blocking task stuck in a Keychain read no one answers) kept the app alive for good.
 */
export function armExitWatchdog(pid: number, timeoutMs: number, deps: { spawn?: typeof nodeSpawn; platform?: NodeJS.Platform } = {}): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const windows = (deps.platform ?? hostPlatform()) === 'win32'
  const [program, args] = windows
    ? [windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', windowsExitWatchdogScript(pid, timeoutMs)]]
    : ['/bin/sh', ['-c', exitWatchdogScript(pid, timeoutMs / 1000)]]
  // Not detached on Windows: PowerShell with no console exits before running anything. There an
  // attached child ends with the app, which is right: it is only needed while the app still runs.
  const watchdog = (deps.spawn ?? nodeSpawn)(program, args, { detached: !windows, stdio: 'ignore', shell: false, windowsHide: true })
  watchdog.unref()
  return true
}

/**
 * A SIGTERM or SIGHUP (an agent or script ending a throwaway `dev:temp` app by pid) starts the
 * normal quit and arms the exit watchdog, so a quit held by an unanswered question or a stuck
 * flush still ends within `graceMs` instead of needing SIGKILL. The first signal acts; later ones are ignored.
 */
/** Signals that quit the app. Windows uses SIGHUP for launcher-console close, so a window stays up after the starter exits. */
export function terminationQuitSignals(platform: NodeJS.Platform = hostPlatform()): NodeJS.Signals[] {
  return platform === 'win32' ? ['SIGTERM'] : ['SIGTERM', 'SIGHUP']
}

export function quitOnTerminationSignal(options: { quit: () => void; graceMs: number; target?: Pick<NodeJS.Process, 'on' | 'pid'>; arm?: (pid: number, timeoutMs: number) => boolean; platform?: NodeJS.Platform }) {
  const target = options.target ?? process
  let signalled = false
  const onSignal = () => {
    if (signalled) return
    signalled = true
    ;(options.arm ?? armExitWatchdog)(target.pid, options.graceMs)
    options.quit()
  }
  for (const signal of terminationQuitSignals(options.platform)) target.on(signal, onSignal)
}

async function waitUntilGone(alive: (pid: number) => boolean, pid: number, graceMs: number, wait: (ms: number) => Promise<void>) {
  const step = Math.min(50, graceMs)
  let waited = 0
  while (waited < graceMs && alive(pid)) {
    await wait(step)
    waited += step
  }
}

function defaultTaskkill(pid: number) {
  taskkillTree(pid)
}

type LiveChild = {
  kind: SupervisedChildKind
  pid: number
  child: ChildProcess
  file: string
  args: readonly string[]
  spawnOptions: SpawnOptions
  policy: SupervisedChildPolicy
  busy: boolean
  stopRequested: boolean
  faultReason: SupervisedFault['reason'] | null
  restarts: number
  idleTimer: { cancel(): void } | null
  hangTimer: { cancel(): void } | null
}

export function createProcessSupervisor(deps: ProcessSupervisorDeps = {}) {
  const startSeconds = deps.startSeconds ?? processStartSeconds
  const signal = deps.signal ?? ((target: number, name: NodeJS.Signals) => { process.kill(target, name) })
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'))
  const write = deps.write ?? ((path: string, text: string) => writeFileAtomicSync(path, text, { fsync: false }))
  const schedule = deps.schedule ?? defaultSchedule
  const spawnProcess = deps.spawnProcess ?? ((file: string, args: readonly string[], options: SpawnOptions) => nodeSpawn(file, args, options))
  const log = deps.log ?? defaultLog
  const killDeps: ProcessSupervisorDeps = { ...deps, signal }
  const registry = new Map<number, SupervisedChildRecord>()
  const tracked = new Map<number, LiveChild>()
  let registryPath: string | null = null

  function save() {
    if (!registryPath) return
    try {
      write(registryPath, `${JSON.stringify({ children: [...registry.values()] }, null, 2)}\n`)
    } catch {
      // best-effort: the record is a crash-time aid: a failed write never stops the child or the app.
    }
  }

  /** Records `pid` (already in its own process group) until `forget(pid)` or its exit. A pid whose start can't be read is not recorded: it could never be matched safely. */
  function note(kind: SupervisedChildKind, pid: number | undefined) {
    if (!pid || pid <= 0) return
    const started = startSeconds(pid)
    if (started === null) return
    registry.set(pid, { pid, startSeconds: started, kind })
    save()
  }

  function forget(pid: number | undefined) {
    if (!pid || !registry.delete(pid)) return
    save()
  }

  /**
   * Starts at launch, once the single-instance lock is held: kills the process group of every
   * child a crashed run left behind that still runs (its start time matches), drops every other
   * record, and records this run's children from now on. Returns the groups it killed.
   */
  function start(userDataDir: string): SupervisedChildRecord[] {
    registryPath = join(userDataDir, supervisedChildrenFileName)
    let text = ''
    try {
      text = read(registryPath)
    } catch {
      // best-effort: no file: nothing was left behind.
    }
    const reaped: SupervisedChildRecord[] = []
    for (const record of parseRecords(text)) {
      if (registry.has(record.pid) || startSeconds(record.pid) !== record.startSeconds) continue
      try {
        signal(-record.pid, 'SIGKILL')
      } catch {
        try { signal(record.pid, 'SIGKILL') } catch {
          // best-effort: a process that is already gone is not reaped again
          continue
        }
      }
      reaped.push(record)
    }
    save()
    return reaped
  }

  function clearTimers(live: LiveChild) {
    live.idleTimer?.cancel()
    live.hangTimer?.cancel()
    live.idleTimer = null
    live.hangTimer = null
  }

  function armHang(live: LiveChild) {
    live.hangTimer?.cancel()
    live.hangTimer = null
    if (!live.busy || live.stopRequested || live.faultReason) return
    const ms = timeoutMs(live.policy.hangTimeoutMs)
    if (!ms) return
    live.hangTimer = schedule(() => { void hangStop(live) }, ms)
  }

  function armIdle(live: LiveChild) {
    live.idleTimer?.cancel()
    live.idleTimer = null
    if (live.busy || live.stopRequested || live.faultReason) return
    const ms = timeoutMs(live.policy.idleTimeoutMs)
    if (!ms) return
    live.idleTimer = schedule(() => { void idleStop(live) }, ms)
  }

  function report(live: LiveChild, reason: SupervisedFault['reason'], exitCode: number | null, exitSignal: NodeJS.Signals | null) {
    const fault: SupervisedFault = { kind: live.kind, pid: live.pid, reason, exitCode, signal: exitSignal, restarts: live.restarts }
    if (live.policy.onFault) live.policy.onFault(fault)
    else log('warn', 'supervised.fault', { kind: fault.kind, reasonCode: fault.reason, exitCode: fault.exitCode, restarts: fault.restarts, pid: fault.pid })
  }

  function treeKill(live: LiveChild) {
    const endStdin = killDeps.platform === 'win32' ? () => endChildStdin(live.child) : undefined
    return killTree(live.pid, killDeps, endStdin)
  }

  async function idleStop(live: LiveChild) {
    if (live.stopRequested || live.busy || tracked.get(live.pid) !== live) return
    live.stopRequested = true
    clearTimers(live)
    log('info', 'supervised.idle_stop', { kind: live.kind, pid: live.pid })
    await treeKill(live)
  }

  async function hangStop(live: LiveChild) {
    if (live.stopRequested || live.faultReason || !live.busy || tracked.get(live.pid) !== live) return
    live.faultReason = 'hung'
    clearTimers(live)
    report(live, 'hung', null, null)
    await treeKill(live)
  }

  function restart(live: LiveChild) {
    const limit = live.policy.restartLimit ?? 0
    if (live.restarts >= limit) return
    try {
      const child = launch(live.kind, live.file, live.args, live.spawnOptions, live.policy, live.restarts + 1, live.busy)
      live.policy.onRestart?.(child)
    } catch {
      log('warn', 'supervised.restart_failed', { kind: live.kind, pid: live.pid })
    }
  }

  function finish(live: LiveChild, exitCode: number | null, exitSignal: NodeJS.Signals | null) {
    if (tracked.get(live.pid) !== live) return
    clearTimers(live)
    tracked.delete(live.pid)
    forget(live.pid)
    const hung = live.faultReason === 'hung'
    if ((live.stopRequested && !hung) || !watchesLifetime(live.policy)) return
    if (!hung) {
      const limit = live.policy.restartLimit ?? 0
      report(live, limit > 0 && live.restarts >= limit ? 'restart-exhausted' : 'crashed', exitCode, exitSignal)
    }
    restart(live)
  }

  function launch(kind: SupervisedChildKind, file: string, args: readonly string[], spawnOptions: SpawnOptions, policy: SupervisedChildPolicy, restarts: number, busy: boolean): ChildProcess {
    const child = spawnProcess(file, args, {
      ...spawnOptions,
      detached: true,
      shell: false,
      windowsHide: true,
      env: withTelemetryOff(spawnOptions.env ?? process.env),
    })
    const pid = child.pid ?? 0
    note(kind, pid)
    if (pid <= 0) return child
    const live: LiveChild = {
      kind, pid, child, file, args, spawnOptions, policy, busy, stopRequested: false, faultReason: null, restarts,
      idleTimer: null, hangTimer: null,
    }
    tracked.set(pid, live)
    if (busy) armHang(live)
    let closed = false
    const done = (code: number | null, exitSignal: NodeJS.Signals | null) => {
      if (closed) return
      closed = true
      finish(live, code, exitSignal)
    }
    child.once('exit', done)
    child.once('error', () => done(null, null))
    return child
  }

  function spawnSupervised(kind: SupervisedChildKind, file: string, args: readonly string[], options?: SpawnOptionsWithoutStdio & SupervisedChildPolicy): ChildProcessWithoutNullStreams
  function spawnSupervised(kind: SupervisedChildKind, file: string, args: readonly string[], options: SpawnOptions & SupervisedChildPolicy): ChildProcess
  /** Starts `file` in its own process group and records it while it runs. */
  function spawnSupervised(kind: SupervisedChildKind, file: string, args: readonly string[], options: SupervisedSpawnOptions = {}): ChildProcess {
    const { idleTimeoutMs, hangTimeoutMs, restartLimit, onFault, onRestart } = options
    return launch(kind, file, args, spawnOptionsOnly(options), { idleTimeoutMs, hangTimeoutMs, restartLimit, onFault, onRestart }, 0, false)
  }

  /** A request is in flight: the idle timer stays off, and a hang timer runs when the policy has one. */
  function markBusy(pid: number | undefined) {
    if (!pid) return
    const live = tracked.get(pid)
    if (!live || live.stopRequested || live.faultReason) return
    live.busy = true
    live.idleTimer?.cancel()
    live.idleTimer = null
    armHang(live)
  }

  /** The last request finished. Arms the idle timeout from now. */
  function markIdle(pid: number | undefined) {
    if (!pid) return
    const live = tracked.get(pid)
    if (!live || live.stopRequested || live.faultReason) return
    live.busy = false
    live.hangTimer?.cancel()
    live.hangTimer = null
    armIdle(live)
  }

  /** An intentional stop: kill the tree, and do not report or restart when it exits. */
  function stop(pid: number | undefined) {
    if (!pid) return
    const live = tracked.get(pid)
    if (!live || live.stopRequested) return
    live.stopRequested = true
    clearTimers(live)
    void treeKill(live)
  }

  return { start, spawn: spawnSupervised, note, forget, records: () => [...registry.values()], markBusy, markIdle, stop }
}

/** The app's supervisor: main.ts starts it with the profile's userData folder. */
export const processSupervisor = createProcessSupervisor()
export const spawnSupervised = processSupervisor.spawn

/** One foreground command. `stderr` is text. The caller writes it. */
export function runProcessSync(
  file: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv } = {},
): { status: number; stderr: string } {
  const result = nodeSpawnSync(file, [...args], {
    env: options.env,
    encoding: 'utf8',
    stdio: ['inherit', 'inherit', 'pipe'],
    shell: false,
    windowsHide: true,
  })
  const stderr = typeof result.stderr === 'string' ? result.stderr : ''
  return { status: result.status ?? 1, stderr }
}

/** True when `file` starts at all (an `--version` style probe). Output is discarded; the exit code is not read. */
export function commandStarts(file: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv } = {}): boolean {
  return nodeSpawnSync(file, [...args], { env: options.env, stdio: 'ignore', shell: false, windowsHide: true }).error === undefined
}

/**
 * A one-shot child that must outlive this process (the managed dev app restarting itself).
 * It is not recorded: the parent is about to exit, and a recorded child would be reaped
 * on the next launch (IN6).
 */
export function spawnDetached(file: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = nodeSpawn(file, args, {
    ...options,
    detached: true,
    shell: false,
    windowsHide: true,
  })
  child.unref()
  return child
}
