/**
 * Child-process runners main uses for git and other CLI tools. Every `git`
 * spawn goes through the hardening in `./gitCommand` (SEC-6): a vault's or a
 * backup's repository config is not trusted to run code.
 */
import { spawn, type ChildProcessByStdio, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { Readable, Writable } from 'node:stream'
import { resolve } from 'node:path'
import { userCodingAgentCliEnv } from './codingAgentEnv'
import { hardenedGitArgs, hardenedGitEnv, isGitCommand } from './gitCommand'
import { killTree, spawnSupervised, type SupervisedChildKind } from './processSupervisor'
import { withTelemetryOff } from './telemetryOffEnv'
import { realpathOfNearestExisting } from './vaultPathTrust'
import { errorMessage } from '../src/domain/errors.ts'

export type CommandResult = { code: number; stdout: string; stderr: string }

/**
 * One UTF-8 decoder for a child stream (PF5). A character split across two reads stays whole.
 * A string part is already decoded (`setEncoding('utf8')`) and is returned as it is.
 */
export function utf8ChunkDecoder(): (part: Buffer | string) => string {
  const decoder = new StringDecoder('utf8')
  return (part) => (typeof part === 'string' ? part : decoder.write(part))
}

/** Append one decoded string from that decoder. The raw chunk is never concatenated. */
export function appendEncodedText(buffer: string, part: string): string {
  return buffer + part
}
export type RunCommandOptions = {
  allowFailure?: boolean
  env?: Record<string, string>
  /** `env` is the child's whole environment (telemetry off added); `process.env` is not merged in. */
  exactEnv?: boolean
  signal?: AbortSignal
  /** Stops the child after this many milliseconds; the result is then `code: 1`. */
  timeoutMs?: number
  /** How long a child that ignores the first stop gets after its time limit before the forced one; a test shortens it. */
  stopGraceMs?: number
  cwd?: string
  /**
   * A launch of the user's own coding-agent CLI (Codex, Copilot): this whole
   * environment as built for the run, through `userCodingAgentCliEnv`, in place
   * of `process.env` with telemetry off.
   */
  userCliEnv?: Record<string, string>
  /** git only: the repository folder the call runs in, allowed by its exact path as `runGit` allows its root. */
  gitRoot?: string
  /** One of the app's own system tools that never exits on its own (`dns-sd -B`; never git or a user CLI): started by the IN6 supervisor, in its own process group and recorded, so a crash inside its time limit leaves no orphan. */
  supervised?: SupervisedChildKind
}

/** `root` as written and resolved: the exact paths a git call in it is allowed by (`safe.directory`),
 *  so a vault in a folder another account owns still opens while every other path is checked. */
async function gitRootAllowance(root: string): Promise<string[]> {
  return [resolve(root), await realpathOfNearestExisting(root).catch(() => resolve(root))]
}

/** The time limit of a child that names none (W12a): no child hangs the app for ever. */
export const defaultCommandTimeoutMs = 5 * 60_000
/** The most bytes read from each of a child's stdout and stderr (W12a); a child past it is stopped. */
export const commandOutputCapBytes = 64_000_000

export type GitCallOptions = {
  /** Written to the child's stdin (a pathspec list for `--pathspec-from-file=-`, PF4); closed after. */
  input?: Buffer
  timeoutMs?: number
  signal?: AbortSignal
  /** Called once the child exists, before its output is read. */
  onStarted?: () => void
  /**
   * Extra environment for this git call. Hardening still wins (`GIT_CONFIG_GLOBAL`
   * stays the null device). A one-shot `http.extraheader` uses `GIT_CONFIG_COUNT`.
   */
  env?: Record<string, string>
}

const timedOutChildren = new WeakSet<object>()

type ChildOutput = { code: number | null; stdout: Buffer; stderr: Buffer; failure?: string }

/**
 * Reads a child to its close. Chunks are joined as bytes before any decoding (PF5), so a character
 * split across two reads stays whole; a stream past `commandOutputCapBytes` stops the child. A spawn
 * failure or a synchronous throw resolves, never rejects.
 */
function collectChild(start: () => ChildProcessByStdio<Writable | null, Readable, Readable>, overflow: AbortController, input?: Buffer): Promise<ChildOutput> {
  return new Promise((resolve) => {
    const out: Buffer[] = []
    const err: Buffer[] = []
    let child: ChildProcessByStdio<Writable | null, Readable, Readable>
    try {
      child = start()
    } catch (error) {
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), failure: errorMessage(error) })
      return
    }
    let failure: string | undefined
    const sizes = { out: 0, err: 0 }
    const keep = (chunks: Buffer[], key: 'out' | 'err') => (part: Buffer) => {
      sizes[key] += part.length
      if (sizes[key] > commandOutputCapBytes) {
        failure ??= 'The command wrote more output than the limit allows.'
        overflow.abort()
        return
      }
      chunks.push(part)
    }
    child.stdout.on('data', keep(out, 'out'))
    child.stderr.on('data', keep(err, 'err'))
    child.stdin?.on('error', () => undefined)
    if (input && child.stdin) child.stdin.end(input)
    const done = (code: number | null, error?: Error) => {
      if (timedOutChildren.has(child)) failure ??= 'The command timed out.'
            resolve({ code: error ? 1 : code, stdout: Buffer.concat(out), stderr: error ? Buffer.from(error.message) : Buffer.concat(err), ...(failure ? { failure } : {}) })
    }
    child.on('error', (error) => done(1, error))
    child.on('close', (code) => done(code))
  })
}

/** `git <args>` in `root`, hardened, with a time limit and an output cap. Never rejects: a spawn failure is `code: 1`. */
export async function runGit(root: string, args: string[], options: GitCallOptions = {}): Promise<CommandResult> {
  const result = await runGitBytes(root, args, options)
  return { ...result, stdout: result.stdout.toString('utf8') }
}

/** `runGit` with stdout as its bytes, for a file's content (a binary file is never decoded). */
export async function runGitBytes(root: string, args: string[], options: GitCallOptions = {}) {
  const vaultRoot = await gitRootAllowance(root)
  const overflow = new AbortController()
  const result = await collectChild(
    () => launchChild('git', args, vaultRoot, { cwd: root, ...options, overflow: overflow.signal }, options.input ? 'pipe' : 'ignore'),
    overflow,
    options.input,
  )
  return finishGit(result)
}

function finishGit(result: ChildOutput) {
  const timedOut = result.failure !== undefined
  return { code: timedOut ? 1 : (result.code ?? 1), stdout: result.stdout, stderr: result.failure ?? result.stderr.toString('utf8') }
}

/**
 * The one launch of every non-`runGitBytes` child: git hardened, a user CLI
 * with its run environment, anything else with telemetry off. The child is
 * stopped when `signal` aborts or its time limit (`timeoutMs`, else
 * `defaultCommandTimeoutMs`) passes. The time limit stops it through `killTree`.
 * A caller's abort still signals the child.
 */
function launchChild(command: string, args: string[], allowed: string[], options: RunCommandOptions & GitCallOptions & { overflow?: AbortSignal }, stdin: 'ignore' | 'pipe') {
  const git = !options.userCliEnv && isGitCommand(command)
  const timeout = AbortSignal.timeout(options.timeoutMs ?? defaultCommandTimeoutMs)
  const signal = AbortSignal.any([timeout, ...(options.signal ? [options.signal] : []), ...(options.overflow ? [options.overflow] : [])])
  const argv = git ? hardenedGitArgs(args, allowed) : args
  const ambientEnv = options.exactEnv ? {} : process.env
  // windowsHide: a console program (manage-bde, git) started from this GUI process
  // otherwise stalls the window for the child's whole life (PORT-1). The child
  // still runs off this thread; the flag only stops Windows from allocating it a console.
  const spawnOptions: SpawnOptions = { stdio: [stdin, 'pipe', 'pipe'], windowsHide: true, ...(options.cwd === undefined ? {} : { cwd: options.cwd }) }
  // A supervised child is one of the app's own system tools (never git or a user CLI): telemetry off.
  const child = options.supervised
    ? spawnSupervised(options.supervised, command, argv, { ...spawnOptions, env: withTelemetryOff({ ...ambientEnv, ...options.env }) })
    : spawn(command, argv, {
      ...spawnOptions,
      env: git ? hardenedGitEnv(process.env, options.env) : options.userCliEnv ? userCodingAgentCliEnv(options.userCliEnv) : withTelemetryOff({ ...ambientEnv, ...options.env }),
    })
  options.onStarted?.()
  const abort = () => {
    if (timeout.aborted) timedOutChildren.add(child)
    const pid = child.pid
    if (pid == null || pid <= 0) return
    // win32's graceful step is ending stdin; POSIX signals the group inside killTree.
    void killTree(pid, options.stopGraceMs === undefined ? {} : { killGraceMs: options.stopGraceMs }, () => {
      const input = child.stdin
      if (input == null || input.destroyed) return
      try { input.end() } catch {
        // best-effort: a closed pipe is already stopped
      }
    })
  }
  if (signal.aborted) abort()
  signal.addEventListener('abort', abort, { once: true })
  const release = () => signal.removeEventListener('abort', abort)
  child.once('error', release)
  child.once('close', release)
  // stdout and stderr are always piped; stdin only when asked.
  return child as ChildProcessByStdio<Writable | null, Readable, Readable>
}

/** A one-shot child with stdin, stdout and stderr piped. Stopped by `options.signal` or its time limit. */
export function openPipedCommand(command: string, args: string[], options: RunCommandOptions = {}) {
  const overflow = new AbortController()
  return launchChild(command, args, [], { ...options, overflow: overflow.signal }, 'pipe') as ChildProcessByStdio<Writable, Readable, Readable>
}

/** Run `command` (hardened when it is git), cancellable through `options.signal` and stopped at its time limit. Never rejects. */
export async function runCommand(command: string, args: string[], options: RunCommandOptions & Pick<GitCallOptions, 'input' | 'onStarted'> = {}): Promise<CommandResult> {
  const allowed = !options.userCliEnv && isGitCommand(command) && options.gitRoot ? await gitRootAllowance(options.gitRoot) : []
  const overflow = new AbortController()
  const result = await collectChild(() => launchChild(command, args, allowed, { ...options, overflow: overflow.signal }, options.input ? 'pipe' : 'ignore'), overflow, options.input)
  const stopped = result.failure !== undefined || (result.code === null && !options.allowFailure)
  const text = result.stdout.toString('utf8')
  if (result.failure !== undefined) return { code: 1, stdout: text, stderr: result.failure }
  return { code: result.code ?? (stopped ? 1 : 0), stdout: text, stderr: result.stderr.toString('utf8') }
}

/**
 * Starts a long-running program the user configured for their coding-agent
 * runs (an added MCP server), with its stdin, stdout and stderr piped and the
 * run's environment as is. It stops when `signal` aborts.
 */
export function startUserCli(command: string, args: string[], options: { cwd: string; userCliEnv: Record<string, string>; signal: AbortSignal }) {
  return launchChild(command, args, [], options, 'pipe') as ChildProcessWithoutNullStreams
}
