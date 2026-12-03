/**
 * One Learn kernel per window, launched only through the sandbox helper (SEC-3).
 * main.ts registers the IPC. A missing helper or runtime refuses; nothing runs outside the profile.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendEncodedText } from './commandRunner'
import { killTree, spawnSupervised } from './processSupervisor'
import { withTelemetryOff } from './telemetryOffEnv'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { removeTree } from './atomicWrite'
import { agentScratchPrefix, learnKernelScratchPrefix } from './agentScratchSweep'
import { join } from 'node:path'
import { learnKernelDirectLaunch, learnKernelLaunch, learnKernelStopMessage, type LearnKernelLaunch } from './learnKernelLaunch'
import { hostPlatform } from './platform/host'
import { linuxConfinedLaunch } from './platform/linux/confine'
import { logElectronError, poutineElectronLogger } from './logger'
import { resolveSandboxLauncher, sandboxMaxBridgeFrameBytes, sandboxMaxOutputBytes, stopOutputCappedMonitor } from './sandboxBroker'
import { errorMessageOr } from '../src/domain/errors.ts'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { sendIpcEvent } from './ipcEvents'

export type LearnKernelSender = {
  id: number
  send: (channel: string, payload: unknown) => void
  isDestroyed: () => boolean
  once: (event: 'destroyed', listener: () => void) => void
}

type LearnKernelPaths = {
  helper: string
  pythonDir: string
  python: string
  kernelDir: string
  learnDir: string
  /** Set when the kernel runs as pinned CPython with no Seatbelt helper. */
  direct?: boolean
}

export type LearnKernelResolveResult =
  | { ok: true; paths: LearnKernelPaths }
  | { ok: false; message: string }

type Spawn = (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChildProcessWithoutNullStreams

export type LearnKernelHostDeps = {
  resolve: () => LearnKernelResolveResult
  spawnProcess?: Spawn
  /** Stops a kernel by pid: TERM, grace, KILL, on its process group. Defaults to the supervisor's `killTree`. */
  stopProcess?: (pid: number) => Promise<void>
  makeScratch?: () => Promise<string>
  removeScratch?: (dir: string) => Promise<void>
  /** Total stdout before the kernel is killed. Defaults to the agent broker cap. */
  maxOutputBytes?: number
}

type Session = {
  child: ChildProcessWithoutNullStreams
  scratch: string
  buffer: string
  stderrTail: string
  outputBytes: number
  stopping: boolean
  scratchRemoved: boolean
}

type StartResult = { ok: true } | { ok: false; message: string }

/** Reserved before the scratch directory exists, so stop can cancel a start that has not spawned. */
type Slot = {
  session: Session | null
  result: Promise<StartResult>
  finish: (result: StartResult) => void
}

/**
 * Lesson files on a real directory. A packaged app uses the `learn` extraResource.
 * `app.asar` also contains `dist/learn`, and `existsSync` sees inside the archive,
 * but the sandbox helper resolves real paths and cannot read the archive.
 */
export function learnContentDirectory(options: {
  packaged: boolean
  appPath: string
  rendererRoot: string
  resourcesPath: string
  exists?: (path: string) => boolean
}): string {
  if (options.packaged) return join(options.resourcesPath, 'learn')
  const exists = options.exists ?? existsSync
  const candidates = [
    join(options.appPath, 'public', 'learn'),
    join(options.rendererRoot, 'learn'),
  ]
  return candidates.find((dir) => exists(join(dir, 'manifest.json'))) ?? candidates[0]!
}

/** The installed runtime, the helper, and the lesson tree, or a refusal. No path here is a scratch dir. */
export function resolveLearnKernelPaths(options: {
  helper: string
  kernelDir: string
  learnDir: string
  runtime: { pythonDir: string; python: string } | null
  exists?: (path: string) => boolean
  /** Mac requires the helper. Windows passes false and launches CPython directly. */
  requireHelper?: boolean
}): LearnKernelResolveResult {
  const exists = options.exists ?? existsSync
  if (options.requireHelper === false) {
    if (!options.runtime || !exists(options.runtime.python)) {
      return { ok: false, message: 'The Python runtime for agents is not installed yet. Install it in Settings → Components.' }
    }
    if (!exists(options.kernelDir)) return { ok: false, message: 'The Learn kernel is not installed.' }
    if (!exists(options.learnDir)) return { ok: false, message: 'The Learn lesson files are not installed.' }
    return {
      ok: true,
      paths: {
        helper: '',
        pythonDir: options.runtime.pythonDir,
        python: options.runtime.python,
        kernelDir: options.kernelDir,
        learnDir: options.learnDir,
        direct: true,
      },
    }
  }
  const resolved = resolveSandboxLauncher({
    helper: options.helper,
    agentDir: options.kernelDir,
    runtime: options.runtime,
    exists,
  })
  if (!resolved.ok) return resolved
  if (!exists(options.learnDir)) return { ok: false, message: 'The Learn lesson files are not installed.' }
  return {
    ok: true,
    paths: {
      helper: resolved.launcher.helper,
      pythonDir: resolved.launcher.pythonDir,
      python: resolved.launcher.python,
      kernelDir: options.kernelDir,
      learnDir: options.learnDir,
    },
  }
}

export function createLearnKernelHost(deps: LearnKernelHostDeps) {
  const spawnProcess: Spawn = deps.spawnProcess ?? ((file, args, options) => spawnSupervised('learn-kernel', file, args, { ...options, env: withTelemetryOff(options.env), stdio: 'pipe' }))
  const stopProcess = deps.stopProcess ?? ((pid: number) => killTree(pid))
  const stopChild = (child: ChildProcessWithoutNullStreams) => {
    if (child.pid != null) void stopProcess(child.pid)
  }
  const maxOutputBytes = deps.maxOutputBytes ?? sandboxMaxOutputBytes
  const makeScratch = deps.makeScratch ?? (async () => {
    const dir = await mkdtemp(join(tmpdir(), agentScratchPrefix(learnKernelScratchPrefix)))
    mkdirSync(join(dir, 'tmp'))
    return dir
  })
  const removeScratch = deps.removeScratch ?? removeTree
  const slots = new Map<number, Slot>()

  function forgetScratch(dir: string) {
    void removeScratch(dir).catch((error) => logElectronError('learn-kernel-scratch', error))
  }

  function retire(session: Session) {
    if (session.scratchRemoved) return
    session.scratchRemoved = true
    forgetScratch(session.scratch)
  }

  function stop(id: number) {
    const slot = slots.get(id)
    if (!slot) return
    slots.delete(id)
    const session = slot.session
    if (!session) return
    session.stopping = true
    stopChild(session.child)
  }

  function deliver(sender: LearnKernelSender, line: string) {
    if (sender.isDestroyed()) return
    try {
      sendIpcEvent(sender, 'learn-kernel:message', JSON.parse(line) as unknown)
    } catch (error) {
      logElectronError('learn-kernel-message', error)
    }
  }

  function closeSession(sender: LearnKernelSender, session: Session, fatal: string | null) {
    if (!session.stopping) {
      session.stopping = true
      if (slots.get(sender.id)?.session === session) slots.delete(sender.id)
      if (fatal) deliver(sender, JSON.stringify({ type: 'fatal', message: fatal }))
    }
    retire(session)
  }

  function attach(sender: LearnKernelSender, session: Session) {
    session.child.stdin.on('error', () => undefined)
    session.child.on('error', (error: Error) => {
      logElectronError('learn-kernel-spawn', error)
      closeSession(sender, session, error.message)
    })
    session.child.stdout.setEncoding('utf8')
    session.child.stdout.on('data', (chunk: string) => {
      if (session.stopping) return
      session.outputBytes += Buffer.byteLength(chunk)
      // Same bounds as the agent broker: total stdout, and one unread frame.
      if (session.outputBytes > maxOutputBytes || session.buffer.length + chunk.length > sandboxMaxBridgeFrameBytes) {
        closeSession(sender, session, 'The Learn kernel exceeded the output limit.')
        stopOutputCappedMonitor(session.child)
        return
      }
      session.buffer = appendEncodedText(session.buffer, chunk)
      let newline = session.buffer.indexOf('\n')
      while (newline >= 0) {
        const line = session.buffer.slice(0, newline).trim()
        session.buffer = session.buffer.slice(newline + 1)
        if (line && !session.stopping) deliver(sender, line)
        newline = session.buffer.indexOf('\n')
      }
    })
    session.child.stderr.setEncoding('utf8')
    session.child.stderr.on('data', (chunk: string) => {
      session.stderrTail = (session.stderrTail + chunk).slice(-4000)
      if (session.stopping) return
      const text = chunk.trim()
      if (text) poutineElectronLogger.warn('learn-kernel-stderr', { message: text.slice(0, 500) })
    })
    session.child.on('exit', (code) => {
      closeSession(sender, session, learnKernelStopMessage(code, session.stderrTail))
    })
  }

  return {
    async start(sender: LearnKernelSender): Promise<StartResult> {
      const existing = slots.get(sender.id)
      if (existing) return existing.result
      if (sender.isDestroyed()) return { ok: false, message: 'The window closed before the Learn kernel started.' }
      let finish: (result: StartResult) => void = () => {}
      const result = new Promise<StartResult>((resolve) => {
        finish = (value) => {
          finish = () => {}
          resolve(value)
        }
      })
      const slot: Slot = { session: null, result, finish }
      slots.set(sender.id, slot)
      sender.once('destroyed', () => stop(sender.id))
      const fail = (value: StartResult) => {
        if (slots.get(sender.id) === slot) slots.delete(sender.id)
        slot.finish(value)
        return slot.result
      }
      const resolved = deps.resolve()
      if (!resolved.ok) return fail(resolved)
      let scratch: string
      try {
        scratch = await makeScratch()
      } catch (error) {
        return fail({ ok: false, message: errorMessageOr(error, 'The Learn kernel could not start.') })
      }
      if (slots.get(sender.id) !== slot || sender.isDestroyed()) {
        forgetScratch(scratch)
        return fail({ ok: false, message: 'The Learn kernel stopped before it started.' })
      }
      const raw: LearnKernelLaunch = resolved.paths.direct
        ? learnKernelDirectLaunch({ ...resolved.paths, scratchDir: scratch })
        : learnKernelLaunch({ ...resolved.paths, scratchDir: scratch })
      const spec: LearnKernelLaunch = resolved.paths.direct && hostPlatform() === 'linux'
        ? linuxConfinedLaunch(raw, {
          readOnly: [resolved.paths.pythonDir, resolved.paths.kernelDir],
          readWrite: [scratch, resolved.paths.learnDir],
          shareNet: false,
        })
        : raw
      const child = spawnProcess(spec.file, spec.args, { cwd: scratch, env: spec.env })
      const session: Session = { child, scratch, buffer: '', stderrTail: '', outputBytes: 0, stopping: false, scratchRemoved: false }
      attach(sender, session)
      if (slots.get(sender.id) !== slot || sender.isDestroyed()) {
        session.stopping = true
        stopChild(child)
        return fail({ ok: false, message: 'The Learn kernel stopped before it started.' })
      }
      slot.session = session
      slot.finish({ ok: true })
      return slot.result
    },
    send(sender: LearnKernelSender, message: unknown) {
      const session = slots.get(sender.id)?.session
      if (!session || session.stopping || !message || typeof message !== 'object') return
      try {
        session.child.stdin.write(`${JSON.stringify(message)}\n`)
      } catch (error) {
        logElectronError('learn-kernel-send', error)
      }
    },
    stop(senderId: number) {
      stop(senderId)
    },
    stopAll() {
      for (const id of [...slots.keys()]) stop(id)
    },
  }
}

type LearnKernelIpc = Pick<IpcRegistrar<{ sender: LearnKernelSender }, { sender: LearnKernelSender }>, 'handle' | 'on'>

export function registerLearnKernelIpc(ipc: LearnKernelIpc, host: ReturnType<typeof createLearnKernelHost>) {
  // A start that failed rejects with the text the Learn panel shows (R14).
  ipc.handle('learn-kernel:start', async (event) => {
    const started = await host.start(event.sender)
    if (!started.ok) throw new Error(started.message)
    return started
  })
  ipc.on('learn-kernel:send', (event, message) => host.send(event.sender, message))
  ipc.handle('learn-kernel:stop', (event) => {
    host.stop(event.sender.id)
    return { ok: true }
  })
}
