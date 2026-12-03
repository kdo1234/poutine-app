/**
 * Sandbox agent broker: per-run sidecar lifecycle + the bridge channel.
 * The security design is docs/sandboxed-agents-design.md (D1/D2).
 *
 * Production runs are always launched through PoutineSandboxHelper
 * (mac/SandboxHelper, built by scripts/build-sandbox-helper.mjs), which
 * execs the pinned CPython (electron/components/pythonRuntime.ts) inside a
 * deny-by-default Seatbelt profile:
 *   - the only writable path is a fresh per-run scratch dir (also cwd/HOME)
 *   - reads: the runtime, the read-only sidecar package dir, a few system
 *     files; NOT the home dir, the vault, or the app's profile
 *   - no network at all, no Mach service lookups, no exec outside the runtime
 *   - CPU / memory / wall-time / process / file-size limits
 *   - an environment built from scratch (sandboxChildEnv) — nothing from the
 *     app's environment, so no API keys or tokens
 * Vault access and model calls exist only as bridge methods: newline-
 * delimited JSON frames over the socket the sidecar inherits on fd 3. Every
 * frame is token-checked and method-allowlisted here, then served by the
 * caller's handler (Electron main routes them to the renderer, where the
 * SQLite read model and the provider clients live).
 *
 * A caller that sets `bridge: 'tcp'` (Windows, no Seatbelt helper) gets the
 * same frames over one loopback connection. Mac never sets that option.
 */
import type { ChildProcess } from 'node:child_process'
import { appendEncodedText } from './commandRunner'
import { killNow, killRunProcessGroups, markRunProcesses, readProcessTable, reapMarkedProcesses, reapRunMarkedProcesses, spawnSupervised } from './processSupervisor'
import { runMarkerEnvKey } from './openFileHolders'
import { withTelemetryOff } from './telemetryOffEnv'
import { randomBytes } from 'node:crypto'
import { secretsMatch } from './secretCompare'
import { missingHelperMessage } from './missingHelper'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { ensurePrivateDirectory, removeTree } from './atomicWrite'
import { loopbackIpv4 } from '../src/domain/loopbackUrl'
import { assertCredentialsNotInArgv, secretEnvFileArgs } from './secretEnv'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { agentScratchPrefix, sandboxAgentScratchPrefix } from './agentScratchSweep'
import { join } from 'node:path'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'
import {
  encodeSandboxBridgeResponse,
  isSandboxBridgeMethod,
  parseSandboxBridgeRequestLine,
  sandboxAgentStartRefusals,
  type SandboxBridgeResponseFrame,
  type SandboxTaskSpec,
} from '../src/services/sandboxAgentProtocol'
import { errorMessageOr } from '../src/domain/errors.ts'
import { hostPlatform } from './platform/host'
import { nowMs } from '../src/domain/dateKeys'

export type SandboxLimits = {
  cpuSeconds: number
  memoryMb: number
  wallSeconds: number
  maxProcesses: number
  maxFileMb: number
}

/**
 * Per-run limits. Wall time is generous: legitimate long runs (many model
 * turns, pandas over a big export) must not be killed; runaway ones are.
 */
export const sandboxDefaultLimits: SandboxLimits = {
  cpuSeconds: 15 * 60,
  memoryMb: 2048,
  wallSeconds: 30 * 60,
  maxProcesses: 32,
  maxFileMb: 1024,
}

const sandboxDefaultTimeoutMs = sandboxDefaultLimits.wallSeconds * 1000
/** Total stdout (stream-json events) per run. */
export const sandboxMaxOutputBytes = 64 * 1024 * 1024
/** One bridge frame (a run_model history, a read_object result, …). */
export const sandboxMaxBridgeFrameBytes = 64 * 1024 * 1024
const defaultKillGraceMs = 5_000
/**
 * After the kill, how long the child gets to close its pipes. A killed child whose
 * stdout a descendant still holds never closes, so its run ends without the close.
 */
const defaultSettleGraceMs = 2_000
/**
 * The runtime's first output (the sidecar's init event, on stdout, or a bridge frame) must
 * arrive this soon. CPython links CoreFoundation, whose init can block forever under the
 * deny-default profile when macOS is in a bad state; without this the run waits for the wall limit.
 */
const sandboxStartupTimeoutMs = 10_000
/** Exit code and text for a runtime that never said hello. Not a helper code (121-125). */
export const sandboxRuntimeDidNotStartCode = 124
export const sandboxRuntimeDidNotStartMessage = 'The sandboxed Python runtime did not start (macOS blocked it during startup).'
const cappedMonitors = new WeakSet<object>()

/** Windows cannot catch SIGTERM from another process. taskkill /T /F ends the tree a Seatbelt monitor would. */
function endWindowsRunTree(child: ChildProcess): void {
  const pid = child.pid
  if (typeof pid !== 'number' || pid <= 0) return
  try { killNow(pid) } catch {
    // best-effort: killing a process that has already gone
  }
}

function signalRunChild(child: ChildProcess): void {
  if (hostPlatform() === 'win32') {
    endWindowsRunTree(child)
    return
  }
  try { child.kill('SIGTERM') } catch {
    // best-effort: killing a process that has already gone
  }
}

/**
 * The process Electron spawned is the Seatbelt monitor. It owns the confined
 * process group. SIGKILL cannot be caught, so the monitor never signals that
 * group. SIGTERM lets it SIGKILL the group. SIGKILL the monitor only once
 * nothing it spawned is still alive.
 */
export function stopOutputCappedMonitor(child: ChildProcess): void {
  if (cappedMonitors.has(child)) return
  cappedMonitors.add(child)
  const pid = child.pid
  signalRunChild(child)
  if (hostPlatform() === 'win32') return
  if (typeof pid !== 'number' || pid <= 0) return
  // Two empty snapshots: the monitor's own reap can exit it before we SIGKILL.
  // A monitor that stays up after the group is gone (the output-cap stub) is SIGKILLed.
  let emptyPolls = 0
  const started = nowMs()
  const timer = setInterval(() => {
    const descendants = monitorStillHasDescendants(pid)
    if (descendants && nowMs() - started < defaultKillGraceMs) {
      emptyPolls = 0
      return
    }
    if (!descendants) {
      emptyPolls += 1
      if (emptyPolls < 2) return
    }
    clearInterval(timer)
    try { process.kill(pid, 'SIGKILL') } catch {
      // best-effort: killing a process that has already gone
    }
  }, 20)
  timer.unref()
  child.once('exit', () => clearInterval(timer))
}

function monitorStillHasDescendants(root: number): boolean {
  // Seatbelt process groups exist on macOS. Other platforms have no monitor tree to wait for.
  if (hostPlatform() !== 'darwin') return false
  // An unread process tree is not proof the group is gone.
  return readProcessTable()?.some((row) => row.ppid === root) ?? true
}

/** Everything a sandboxed launch needs; resolved by resolveSandboxLauncher. */
export type SandboxLauncher = {
  helper: string
  pythonDir: string
  python: string
  /** Directory containing the poutine_sandbox_agent package (read-only). */
  agentDir: string
}

export type SandboxLauncherResolution =
  | { ok: true; launcher: SandboxLauncher }
  | { ok: false; reason: 'helper-missing' | 'runtime-missing'; message: string }

export function resolveSandboxLauncher(options: {
  helper: string
  agentDir: string
  runtime: { pythonDir: string; python: string } | null
  exists?: (path: string) => boolean
}): SandboxLauncherResolution {
  const exists = options.exists ?? existsSync
  if (!options.runtime || !exists(options.runtime.python)) {
    return { ok: false, reason: 'runtime-missing', message: sandboxAgentStartRefusals['runtime-missing'] }
  }
  if (!exists(options.helper)) {
    return { ok: false, reason: 'helper-missing', message: missingHelperMessage('sandbox', options.helper) }
  }
  return {
    ok: true,
    launcher: { helper: options.helper, pythonDir: options.runtime.pythonDir, python: options.runtime.python, agentDir: options.agentDir },
  }
}

/**
 * The COMPLETE environment of the sandboxed process. Built from constants and
 * run values only — the app's environment is not an input, so provider keys,
 * tokens, SSH agent sockets and proxies can never leak in.
 */
export function sandboxChildEnv(options: { scratchDir: string; agentDir: string; token: string; timeZone?: string; cfUserTextEncoding?: string; bridgePort?: number }): Record<string, string> {
  return {
    ...(options.cfUserTextEncoding ? { __CF_USER_TEXT_ENCODING: options.cfUserTextEncoding } : {}),
    HOME: options.scratchDir,
    TMPDIR: joinUnderPath(options.scratchDir, 'tmp'),
    LANG: 'en_US.UTF-8',
    TZ: options.timeZone || 'UTC',
    PYTHONPATH: options.agentDir,
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
    MPLBACKEND: 'Agg',
    MPLCONFIGDIR: joinUnderPath(options.scratchDir, '.matplotlib'),
    ...(options.bridgePort === undefined ? { POUTINE_BRIDGE_FD: '3' } : { POUTINE_BRIDGE_PORT: String(options.bridgePort), POUTINE_BRIDGE_HOST: loopbackIpv4 }),
    POUTINE_BRIDGE_TOKEN: options.token,
  }
}

/** Watches a spawned run for the limits its launcher cannot enforce by itself; answers how to stop watching. */
export type SandboxRunWatch = (pid: number, exceeded: (limit: { code: number; message: string }) => void) => () => void

export type SandboxLaunchSpec = { file: string; args: string[]; env: Record<string, string>; watch?: SandboxRunWatch }

/**
 * CoreFoundation's `__CF_USER_TEXT_ENCODING` (`0x<uid>:0x<encoding>:0x<region>`) for this user.
 * With it, CF init in the sandboxed CPython does not look the user up (getpwuid → a Mach
 * service the profile denies, which can hang). The app's value is used only when it has that
 * exact form and names this uid; otherwise it is `0x<uid>:0x0:0x0`. Nothing else is read from
 * the app's environment.
 */
export function cfUserTextEncoding(value: string | undefined, uid: number | undefined): string | undefined {
  if (uid === undefined) return undefined
  const ownUid = `0x${uid.toString(16).toUpperCase()}`
  const match = /^(0x[0-9A-Fa-f]{1,8}):0x[0-9A-Fa-f]{1,8}:0x[0-9A-Fa-f]{1,8}$/u.exec(value ?? '')
  return match && match[1]?.toUpperCase().replace('0X', '0x') === ownUid ? value : `${ownUid}:0x0:0x0`
}

/** The bridge token is the only secret. It is loaded from the scratch env file so it is not a helper argument. */
const sandboxSecretEnvKeys = new Set(['POUTINE_BRIDGE_TOKEN'])

export function sandboxedLaunchSpec(
  launcher: SandboxLauncher,
  options: { scratchDir: string; token: string; runId?: string; limits?: SandboxLimits; timeZone?: string; programArgs?: string[] },
): SandboxLaunchSpec {
  const limits = options.limits ?? sandboxDefaultLimits
  const cfEncoding = cfUserTextEncoding(process.env.__CF_USER_TEXT_ENCODING, process.getuid?.())
  const env = sandboxChildEnv({
    scratchDir: options.scratchDir,
    agentDir: launcher.agentDir,
    token: options.token,
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    ...(cfEncoding ? { cfUserTextEncoding: cfEncoding } : {}),
  })
  const secret: Record<string, string> = {}
  const published: [string, string][] = options.runId ? [[runMarkerEnvKey, options.runId]] : []
  for (const [key, value] of Object.entries(env)) {
    if (sandboxSecretEnvKeys.has(key)) secret[key] = value
    else published.push([key, value])
  }
  mkdirSync(options.scratchDir, { recursive: true })
  mkdirSync(joinUnderPath(options.scratchDir, 'tmp'), { recursive: true })
  const secretArgs = secretEnvFileArgs(options.scratchDir, secret)
  const spec: SandboxLaunchSpec = {
    file: launcher.helper,
    args: [
      'run',
      '--runtime', launcher.pythonDir,
      '--scratch', options.scratchDir,
      '--read-only', launcher.agentDir,
      '--cpu-seconds', String(limits.cpuSeconds),
      '--memory-mb', String(limits.memoryMb),
      '--wall-seconds', String(limits.wallSeconds),
      '--max-processes', String(limits.maxProcesses),
      '--max-file-mb', String(limits.maxFileMb),
      ...secretArgs,
      ...published.flatMap(([key, value]) => ['--env', `${key}=${value}`]),
      '--', launcher.python,
      ...(options.programArgs ?? ['-m', 'poutine_sandbox_agent']),
    ],
    // The helper ignores its own environment; give it nothing anyway.
    env: {},
  }
  assertCredentialsNotInArgv(spec.args, Object.values(secret))
  return spec
}

/** Helper exit codes (mac/SandboxHelper HelperExitCode) → user-facing text. */
export function sandboxExitMessage(code: number | null, stderrTail: string): string | undefined {
  const helperLine = stderrTail.split('\n').reverse().find((line) => line.startsWith('poutine-sandbox: '))
  const helperMessage = helperLine?.slice('poutine-sandbox: '.length).trim()
  switch (code) {
    case 0: return undefined
    case 121: return helperMessage || 'The agent exceeded the memory limit.'
    case 122: return helperMessage || 'The agent exceeded its time limit.'
    case 123: return helperMessage || 'The agent exceeded the CPU time limit.'
    case 125: return helperMessage || 'The sandbox could not be set up, so the agent did not run.'
    default: return stderrTail.trim() || undefined
  }
}

export type SandboxRunEvent =
  | { kind: 'line'; line: string }
  | {
    kind: 'exit'
    code: number | null
    error?: string
    /** An aborted run's child was still running at the kill deadline, so its process groups were SIGKILLed. */
    didNotStop?: true
  }

export type SandboxRunOptions = {
  taskSpec: SandboxTaskSpec
  /** Builds the process to spawn for this run (production: sandboxedLaunchSpec). */
  /**
   * `tcp` is the Windows loopback bridge (one connection). Mac stays
   * on the inherited fd and never sets this.
   */
  bridge?: 'stdio' | 'tcp'
  launch: (context: { scratchDir: string; token: string; runId: string; bridgePort?: number }) => SandboxLaunchSpec
  onEvent: (event: SandboxRunEvent) => void
  /**
   * Serves an allowlisted, token-authenticated bridge request. `signal`
   * aborts when the run ends (exit, abort, timeout) so in-flight model calls
   * stop spending tokens.
   */
  handleBridgeRequest: (method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
  timeoutMs?: number
  /** How long the runtime may take to produce its first output (default sandboxStartupTimeoutMs). */
  startupTimeoutMs?: number
  maxOutputBytes?: number
  killGraceMs?: number
  /** How long a SIGKILLed child may take to close before its run ends anyway (default 2 s). */
  settleGraceMs?: number
}

export type SandboxRunHandle = {
  abort: () => void
  /** Resolves when the child has exited and the scratch dir is gone. */
  done: Promise<void>
  scratchDir: string
}


function serveBridge(
  socket: Socket,
  token: string,
  handle: SandboxRunOptions['handleBridgeRequest'],
  signal: AbortSignal,
) {
  let buffer = ''
  // Responses are serialized per connection (the Python client is
  // request/response), so a hostile client cannot interleave state.
  let chain: Promise<void> = Promise.resolve()
  socket.setEncoding('utf8')
  socket.on('data', (part: string) => {
    buffer = appendEncodedText(buffer, part)
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      chain = (async () => {
        try {
          await chain
          return await serveLine(line)
        } catch {
          // best-effort: one bridge request that fails does not stop the next line on the socket
          return undefined
        }
      })()
      newline = buffer.indexOf('\n')
    }
    if (buffer.length > sandboxMaxBridgeFrameBytes) socket.destroy()
  })
  socket.on('error', () => socket.destroy())

  async function serveLine(line: string) {
    const frame = parseSandboxBridgeRequestLine(line)
    if (!frame) {
      socket.destroy()
      return
    }
    let response: SandboxBridgeResponseFrame
    if (!secretsMatch(frame.token, token)) {
      response = { id: frame.id, ok: false, reason: 'auth', message: 'Invalid bridge token.' }
    } else if (!isSandboxBridgeMethod(frame.method)) {
      response = { id: frame.id, ok: false, reason: 'unknown-method', message: `Unknown bridge method "${String(frame.method)}".` }
    } else if (signal.aborted) {
      response = { id: frame.id, ok: false, reason: 'aborted', message: 'The agent run has ended.' }
    } else {
      try {
        const result = await handle(frame.method, frame.params, signal)
        response = { id: frame.id, ok: true, result: result ?? null }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code
        const message = errorMessageOr(error, 'Bridge request failed.')
        if (code === 'invalid') response = { id: frame.id, ok: false, reason: 'invalid', message }
        else if (code === 'quota') response = { id: frame.id, ok: false, reason: 'quota', message }
        else if (code === 'unavailable') response = { id: frame.id, ok: false, reason: 'unavailable', message }
        else if (code === 'aborted') response = { id: frame.id, ok: false, reason: 'aborted', message }
        else if (code === 'auth') response = { id: frame.id, ok: false, reason: 'auth', message }
        else if (code === 'unknown_method' || code === 'unknown-method') response = { id: frame.id, ok: false, reason: 'unknown-method', message }
        else response = { id: frame.id, ok: false, reason: 'internal', message }
      }
    }
    if (!socket.destroyed) socket.write(encodeSandboxBridgeResponse(response))
  }
}

export const pythonAgentDidNotStartMessage = 'The Python agent did not start.'
const pythonAgentBridgeDidNotOpenMessage = 'The Python agent bridge did not open.'

/**
 * Windows bridge: one loopback listener, one accepted socket, then the pinned
 * CPython. The token stays in the child environment. A second connection is
 * destroyed. Abort before the child exists closes the listener and the scratch dir.
 */
function startLoopbackSandboxRun(options: SandboxRunOptions): SandboxRunHandle {
  const timeoutMs = options.timeoutMs ?? sandboxDefaultTimeoutMs
  const startupTimeoutMs = options.startupTimeoutMs ?? sandboxStartupTimeoutMs
  const maxOutputBytes = options.maxOutputBytes ?? sandboxMaxOutputBytes
  const killGraceMs = options.killGraceMs ?? defaultKillGraceMs
  const settleGraceMs = options.settleGraceMs ?? defaultSettleGraceMs
  const scratchDir = mkdtempSync(join(tmpdir(), agentScratchPrefix(sandboxAgentScratchPrefix)))
  ensurePrivateDirectory(joinUnderPath(scratchDir, 'tmp'))
  const token = randomBytes(24).toString('hex')
  const runId = randomBytes(12).toString('hex')
  const runAbort = new AbortController()

  let child: ChildProcess | undefined
  let bridgeSocket: Socket | undefined
  let settled = false
  let timedOut = false
  let started = false
  let startupFailed = false
  let aborted = false
  let outputBytes = 0
  let outputCapped = false
  let stdoutBuffer = ''
  let stderrTail = ''
  let killed = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  const runTimers: { timeout?: ReturnType<typeof setTimeout>; startup?: ReturnType<typeof setTimeout> } = {}
  let marked: ReturnType<typeof markRunProcesses> = []
  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => { resolveDone = resolve })

  const server: Server = createServer()
  const closeServer = () => {
    server.close(() => undefined)
  }
  const finish = (code: number | null, error?: string) => {
    if (settled) return
    settled = true
    clearTimeout(runTimers.timeout)
    clearTimeout(runTimers.startup)
    if (killTimer) clearTimeout(killTimer)
    if (settleTimer) clearTimeout(settleTimer)
    runAbort.abort()
    bridgeSocket?.destroy()
    closeServer()
    void (async () => {
      // best-effort: removing a scratch directory that is already gone
      await removeTree(scratchDir).catch(() => undefined)
      options.onEvent({ kind: 'exit', code, ...(error ? { error } : {}), ...(aborted && killed ? { didNotStop: true as const } : {}) })
      resolveDone()
    })()
  }
  const closed = (code: number | null) => {
    if (startupFailed) {
      finish(sandboxRuntimeDidNotStartCode, pythonAgentDidNotStartMessage)
      return
    }
    const error = timedOut
      ? `The sandbox agent timed out after ${Math.round(timeoutMs / 1000)}s.`
      : aborted
        ? (killed ? 'The sandbox agent run was aborted and did not stop, so it was killed.' : 'The sandbox agent run was aborted.')
        : child ? sandboxExitMessage(code, stderrTail) : pythonAgentBridgeDidNotOpenMessage
    finish(code, error)
  }
  const terminate = () => {
    if (!child) {
      closeServer()
      if (startupFailed) finish(sandboxRuntimeDidNotStartCode, pythonAgentDidNotStartMessage)
      else if (aborted) finish(null, 'The sandbox agent run was aborted.')
      else if (timedOut) finish(null, `The sandbox agent timed out after ${Math.round(timeoutMs / 1000)}s.`)
      else finish(null, pythonAgentBridgeDidNotOpenMessage)
      return
    }
    if (!killTimer) marked = markRunProcesses(child.pid ?? 0)
    signalRunChild(child)
    killTimer ??= setTimeout(() => {
      killed = true
      killRunProcessGroups(child?.pid ?? 0, { rootRunning: child?.exitCode === null && child?.signalCode === null })
      reapMarkedProcesses(marked)
      reapRunMarkedProcesses(runId)
      settleTimer = setTimeout(() => closed(null), settleGraceMs)
    }, killGraceMs)
  }
  runTimers.timeout = setTimeout(() => {
    timedOut = true
    terminate()
  }, timeoutMs)
  runTimers.startup = setTimeout(() => {
    if (started) return
    startupFailed = true
    terminate()
  }, startupTimeoutMs)
  const markStarted = () => {
    if (started) return
    started = true
    clearTimeout(runTimers.startup)
  }

  server.on('error', () => {
    if (!settled) finish(null, pythonAgentBridgeDidNotOpenMessage)
  })
  server.on('connection', (socket) => {
    if (settled || bridgeSocket) {
      socket.destroy()
      return
    }
    bridgeSocket = socket
    closeServer()
    serveBridge(socket, token, options.handleBridgeRequest, runAbort.signal)
    socket.once('data', markStarted)
  })
  server.listen(0, loopbackIpv4, () => {
    if (settled || aborted) return
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0
    if (!port) {
      finish(null, pythonAgentBridgeDidNotOpenMessage)
      return
    }
    let launch: SandboxLaunchSpec
    try {
      launch = options.launch({ scratchDir, token, runId, bridgePort: port })
      child = spawnSupervised('sandbox-run', launch.file, launch.args, {
        cwd: scratchDir,
        env: withTelemetryOff(launch.env),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish(null, errorMessageOr(error, pythonAgentDidNotStartMessage))
      return
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      markStarted()
      if (outputCapped) return
      outputBytes += Buffer.byteLength(chunk)
      if (outputBytes > maxOutputBytes || stdoutBuffer.length + chunk.length > sandboxMaxBridgeFrameBytes) {
        outputCapped = true
        if (child) stopOutputCappedMonitor(child)
        finish(null, 'The sandbox agent exceeded the output limit.')
        return
      }
      stdoutBuffer = appendEncodedText(stdoutBuffer, chunk)
      let newline = stdoutBuffer.indexOf('\n')
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).trim()
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        if (line && !settled) options.onEvent({ kind: 'line', line })
        newline = stdoutBuffer.indexOf('\n')
      }
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000)
    })
    child.on('error', (error) => finish(null, error.message))
    child.on('close', closed)
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(`${JSON.stringify(options.taskSpec)}\n`)
  })

  return {
    abort: () => {
      if (settled) return
      aborted = true
      runAbort.abort()
      terminate()
    },
    done,
    scratchDir,
  }
}

export function startSandboxRun(options: SandboxRunOptions): SandboxRunHandle {
  if (options.bridge === 'tcp') return startLoopbackSandboxRun(options)
  const timeoutMs = options.timeoutMs ?? sandboxDefaultTimeoutMs
  const startupTimeoutMs = options.startupTimeoutMs ?? sandboxStartupTimeoutMs
  const maxOutputBytes = options.maxOutputBytes ?? sandboxMaxOutputBytes
  const killGraceMs = options.killGraceMs ?? defaultKillGraceMs
  const settleGraceMs = options.settleGraceMs ?? defaultSettleGraceMs
  const scratchDir = mkdtempSync(join(tmpdir(), agentScratchPrefix(sandboxAgentScratchPrefix)))
  mkdirSync(joinUnderPath(scratchDir, 'tmp'))
  const token = randomBytes(24).toString('hex')
  // Not the token: the run's processes carry this id in their environment so the deadline can find them.
  const runId = randomBytes(12).toString('hex')
  const runAbort = new AbortController()

  let child: ChildProcess
  let watch: SandboxRunWatch | undefined
  try {
    const launch = options.launch({ scratchDir, token, runId })
    watch = launch.watch
    child = spawnSupervised('sandbox-run', launch.file, launch.args, {
      cwd: scratchDir,
      env: withTelemetryOff(launch.env),
      // fd 3 is a socketpair: the bridge. Nothing else is inherited.
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    void removeTree(scratchDir)
    throw error
  }

  const bridgeSocket = child.stdio[3] as Socket | null
  if (bridgeSocket) serveBridge(bridgeSocket, token, options.handleBridgeRequest, runAbort.signal)

  let settled = false
  let timedOut = false
  let started = false
  let startupFailed = false
  let aborted = false
  let outputBytes = 0
  let outputCapped = false
  let stdoutBuffer = ''
  let stderrTail = ''
  let killed = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let marked: ReturnType<typeof markRunProcesses> = []

  const terminate = () => {
    // Before the first terminate signal, while descendants still name this child as parent.
    // The deadline reaps those pids even if the child has been reparented out of the group walk.
    if (!killTimer) marked = markRunProcesses(child.pid ?? 0)
    signalRunChild(child)
    killTimer ??= setTimeout(() => {
      // Still running at the deadline: kill the run's process groups, the child's own and each
      // one below it (the monitor's confined group), and nothing outside them (an exited child's
      // pid is never signalled, so a reused pid never is). Then end the run even if it never closes.
      killed = true
      killRunProcessGroups(child.pid ?? 0, { rootRunning: child.exitCode === null && child.signalCode === null })
      reapMarkedProcesses(marked)
      reapRunMarkedProcesses(runId)
      settleTimer = setTimeout(() => closed(null), settleGraceMs)
    }, killGraceMs)
  }
  const timeoutTimer = setTimeout(() => {
    timedOut = true
    terminate()
  }, timeoutMs)
  const startupTimer = setTimeout(() => {
    if (started) return
    startupFailed = true
    terminate()
  }, startupTimeoutMs)
  const markStarted = () => {
    if (started) return
    started = true
    clearTimeout(startupTimer)
  }
  bridgeSocket?.once('data', markStarted)
  let overLimit: { code: number; message: string } | undefined
  const stopWatching = child.pid === undefined ? undefined : watch?.(child.pid, (limit) => {
    overLimit = limit
    terminate()
  })

  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  const finish = (code: number | null, error?: string) => {
    if (settled) return
    settled = true
    stopWatching?.()
    clearTimeout(timeoutTimer)
    clearTimeout(startupTimer)
    if (killTimer) clearTimeout(killTimer)
    if (settleTimer) clearTimeout(settleTimer)
    runAbort.abort()
    bridgeSocket?.destroy()
    void (async () => {
      // best-effort: removing a scratch directory that is already gone
      await removeTree(scratchDir).catch(() => undefined)
      options.onEvent({ kind: 'exit', code, ...(error ? { error } : {}), ...(aborted && killed ? { didNotStop: true as const } : {}) })
      resolveDone()
    })()
  }

  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    markStarted()
    if (outputCapped) return
    outputBytes += Buffer.byteLength(chunk)
    if (outputBytes > maxOutputBytes || stdoutBuffer.length + chunk.length > sandboxMaxBridgeFrameBytes) {
      outputCapped = true
      stopOutputCappedMonitor(child)
      finish(null, 'The sandbox agent exceeded the output limit.')
      return
    }
    stdoutBuffer = appendEncodedText(stdoutBuffer, chunk)
    let newline = stdoutBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim()
      stdoutBuffer = stdoutBuffer.slice(newline + 1)
      if (line && !settled) options.onEvent({ kind: 'line', line })
      newline = stdoutBuffer.indexOf('\n')
    }
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-4000)
  })
  child.on('error', (error) => finish(null, error.message))
  const closed = (code: number | null) => {
    if (startupFailed) {
      finish(sandboxRuntimeDidNotStartCode, sandboxRuntimeDidNotStartMessage)
      return
    }
    if (overLimit) {
      finish(overLimit.code, overLimit.message)
      return
    }
    const error = timedOut
      ? `The sandbox agent timed out after ${Math.round(timeoutMs / 1000)}s.`
      : aborted
        ? (killed ? 'The sandbox agent run was aborted and did not stop, so it was killed.' : 'The sandbox agent run was aborted.')
        : sandboxExitMessage(code, stderrTail)
    finish(code, error)
  }
  child.on('close', closed)

  // Hand the task spec to the sidecar and close stdin (single-document spec).
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(`${JSON.stringify(options.taskSpec)}\n`)

  return {
    abort: () => {
      if (settled) return
      aborted = true
      runAbort.abort()
      terminate()
    },
    done,
    scratchDir,
  }
}
