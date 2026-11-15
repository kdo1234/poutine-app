import { once } from 'node:events'
import { createRequire } from 'node:module'
import type { ChildProcess } from 'node:child_process'
import { withTimeout } from '../domain/errors'
import { workerState } from './workerState'

/**
 * A test that ends with a child process it started still running fails, naming the command.
 * Every spawn (spawn, exec, execFile, fork, simple-git, ...) goes through
 * `ChildProcess.prototype.spawn`, so one patch per worker thread sees them all. Each worker thread
 * has its own copy of the builtin, so tests running in other threads are never attributed here.
 * A child that exited, or was sent a kill signal (by `child.kill` or by pid), is not a leak. Synchronous spawns cannot leak.
 */

type Tracked = { child: ChildProcess; command: string; testSeq: number }

const PATCHED = Symbol.for('poutine.childProcessLeakGuard')
/** The esbuild service is a per-process singleton the tooling starts once and reuses. */
const toolingChildren: Array<string | RegExp> = [/--service=\d+\.\d+\.\d+ --ping/u]
const guard = workerState('childProcessLeakGuard', () => ({
  tracked: [] as Tracked[],
  /** The pids a test signalled with `process.kill`: gone, whenever a loaded machine gets to it. */
  signalled: new Set<number>(),
  allowed: [...toolingChildren],
  currentSeq: 0,
}))
const { tracked, signalled } = guard

type PatchedProto = { spawn: (...args: unknown[]) => unknown; [PATCHED]?: boolean }

export function installChildProcessTracking(): void {
  const require = createRequire(import.meta.url)
  const proto = (require('node:child_process') as { ChildProcess: { prototype: PatchedProto } }).ChildProcess.prototype
  if (proto[PATCHED]) return
  const original = proto.spawn
  proto.spawn = function patchedSpawn(this: ChildProcess, ...args: unknown[]) {
    const result = original.apply(this, args)
    tracked.push({ child: this, command: this.spawnargs.join(' '), testSeq: guard.currentSeq })
    return result
  }
  proto[PATCHED] = true
  const kill = process.kill.bind(process)
  process.kill = (pid, signal) => {
    if (signal !== 0) signalled.add(Math.abs(pid))
    return kill(pid, signal)
  }
}

/**
 * Opt in: a helper this file starts on purpose (a server, a daemon) and stops in its own teardown.
 * `match` is a substring or pattern of the command line. The allowance ends with the test file.
 */
export function allowLongLivedChild(match: string | RegExp): void {
  guard.allowed.push(match)
}

const isAllowed = (command: string): boolean =>
  guard.allowed.some((m) => (typeof m === 'string' ? command.includes(m) : m.test(command)))

const isRunning = (child: ChildProcess): boolean =>
  child.exitCode === null && child.signalCode === null && !child.killed && !signalled.has(child.pid ?? 0)

export function beginTest(): void {
  guard.currentSeq += 1
}

const pidAlive = (pid: number | undefined): boolean => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Only the leak verdict's limit: a child that ends by itself returns the moment its exit event fires; one still running at this limit is a leak. */
const EXIT_EVENT_WAIT_MS = 2_000

/** A child that ended by itself is gone, but its exit event arrives on a later loop turn: wait on that event (at most `EXIT_EVENT_WAIT_MS`). */
async function awaitExitEvents(sinceSeq: number): Promise<void> {
  const signal = withTimeout(undefined, EXIT_EVENT_WAIT_MS)
  const waiting = tracked.filter((e) => e.testSeq >= sinceSeq && isRunning(e.child) && pidAlive(e.child.pid) && !isAllowed(e.command))
  await Promise.all(waiting.map((e) => once(e.child, 'exit', { signal }).catch(() => undefined)))
}

function takeLeaks(sinceSeq: number): string[] {
  const leaks: string[] = []
  for (const entry of tracked.splice(0)) {
    if (!isRunning(entry.child) || !pidAlive(entry.child.pid)) continue
    if (entry.testSeq < sinceSeq || isAllowed(entry.command)) {
      tracked.push(entry)
      continue
    }
    leaks.push(`pid ${entry.child.pid}: ${entry.command}`)
    entry.child.kill('SIGKILL')
  }
  return leaks
}

function fail(scope: string, leaks: string[]): never {
  throw new Error(
    `${scope} left ${leaks.length} child process(es) running; close or kill them in teardown, or call allowLongLivedChild() for a helper stopped in afterAll:\n${leaks.join('\n')}`,
  )
}

/** After each test: children started during this test that still run. */
export async function checkAfterTest(): Promise<void> {
  await awaitExitEvents(guard.currentSeq)
  const leaks = takeLeaks(guard.currentSeq)
  if (leaks.length > 0) fail('The test', leaks)
}

/** After the file: every child still running, including those started in beforeAll. */
export async function checkAfterFile(): Promise<void> {
  await awaitExitEvents(0)
  const leaks = takeLeaks(0)
  guard.allowed = [...toolingChildren]
  tracked.length = 0
  if (leaks.length > 0) fail('The test file', leaks)
}
