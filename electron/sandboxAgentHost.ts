/**
 * Electron-main side of sandboxed agents (docs/sandboxed-agents-design.md):
 * the run registry, bridge-call routing to the renderer, and whether the pinned
 * Python runtime is installed (Settings -> Components installs and removes it,
 * electron/components/componentsHost.ts). main.ts only wires IPC to it
 * (registerSandboxAgentIpc) so the logic stays testable without Electron.
 *
 * Mac runs launch ONLY through the signed helper on the installed runtime
 * (resolveSandboxLauncher). Windows passes `requiresHelper: false` and a
 * direct launch (electron/platform/win32/agentLaunch.ts) over the loopback bridge.
 */
import type {
  AgentAbortResult,
  AgentBridgeRequest,
  AgentBridgeResponse,
  AgentEvent,
  AgentClaimPathsRequest,
  AgentRuntimeStatus,
  AgentStartRequest,
  AgentStartResult,
} from '../src/platform/agentPlatformTypes'
import { defaultAgentName, isAgentRunId, sanitizeAgentName } from '../src/domain/agentRunCommit'
import type { AgentRunLogEntry } from '../src/domain/agentRunLog'
import type { AgentRunRecorder } from './agentRunRecorder'
import { SANDBOX_PROTOCOL_VERSION, sandboxAgentStartRefusals } from '../src/services/sandboxAgentProtocol'
import { sandboxAgentTools } from '../src/services/sandboxAgentTools'
import { maxSourceBytes } from '../src/domain/limits'
import {
  resolveSandboxLauncher,
  sandboxedLaunchSpec,
  startSandboxRun,
  type SandboxRunHandle,
  type SandboxRunOptions,
} from './sandboxBroker'
import {
  installedPythonRuntime,
  pythonRuntimeUnsupportedReason,
  type InstalledPythonRuntime,
  type PythonRuntimeArch,
  type PythonRuntimeLock,
} from './components/pythonRuntime'
import { errorMessageOr } from '../src/domain/errors.ts'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { sendIpcEvent, type WithoutRequestId } from './ipcEvents'
import type { IpcEventArgs } from '../src/platform/ipcEvents'

export type SandboxAgentSender = {
  send: (channel: string, payload: unknown) => void
  isDestroyed: () => boolean
  /** The window closed. Optional so a sender that never closes can omit it. */
  once?: (event: 'destroyed', listener: () => void) => void
  /** The window's webContents id: the origin of its vault write-queue jobs (FR87). */
  id?: number
}

/** The run-log reason of a run whose window closed while it ran. */
export const sandboxAgentWindowClosedReason = 'window closed'
/** The run-log reason of a run the app's quit stopped. */
export const sandboxAgentAppQuitReason = 'app quit'
/** The run-log reason of a run stopped because Settings -> Components removed the Python runtime. */
export const sandboxAgentRuntimeRemovedReason = 'runtime removed'
/** The run-log reason of a run whose child was still running at the kill deadline after its abort. */
export const sandboxAgentDidNotStopReason = 'did not stop'

export type SandboxAgentHostDeps = {
  helperPath: () => string
  /** Directory containing the poutine_sandbox_agent package. */
  agentDir: () => string
  /** userData/components, the component owner's root (a temp profile's dir under dev:temp/tests). */
  componentsRoot: () => string
  lock: PythonRuntimeLock
  arch: PythonRuntimeArch | null
  exists?: (path: string) => boolean
  installedRuntime?: (root: string, lock: PythonRuntimeLock, arch: PythonRuntimeArch) => InstalledPythonRuntime | null
  startRun?: (options: SandboxRunOptions) => SandboxRunHandle
  timeZone?: () => string
  /**
   * Mac requires the Seatbelt helper. Windows sets this false and supplies
   * `directLaunch` so the pinned CPython starts without that helper.
   */
  requiresHelper?: boolean
  /** How a direct launch reaches the app: `tcp`, a loopback port (Windows), else the socket on fd 3 (Linux). */
  directBridge?: 'tcp' | 'fd'
  directLaunch?: (
    runtime: { python: string; pythonDir: string; agentDir: string },
    options: { scratchDir: string; token: string; runId: string; bridgePort?: number; timeZone?: string },
  ) => ReturnType<typeof sandboxedLaunchSpec>
  /** A2: per-run commit scope + run log (electron/agentRunRecorder.ts). */
  recorder?: AgentRunRecorder
}

type PendingBridgeCall = { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }

const maxHistoryMessages = 200

function historyFrom(value: unknown): AgentStartRequest['history'] {
  if (!Array.isArray(value)) return undefined
  const history = value
    .filter((entry): entry is { role: 'user' | 'assistant'; content: string } =>
      Boolean(entry) && typeof entry === 'object'
      && ((entry as { role?: unknown }).role === 'user' || (entry as { role?: unknown }).role === 'assistant')
      && typeof (entry as { content?: unknown }).content === 'string')
    .map((entry) => ({ role: entry.role, content: entry.content }))
  return history.length ? history.slice(-maxHistoryMessages) : undefined
}

export function createSandboxAgentHost(deps: SandboxAgentHostDeps) {
  const startRun = deps.startRun ?? startSandboxRun
  const findInstalled = deps.installedRuntime ?? installedPythonRuntime
  const runs = new Map<string, SandboxRunHandle>()
  /** SEC-1 (SEC-R3): the window that started each run, from start until its finish; only it may act on the run. */
  const owners = new Map<string, SandboxAgentSender>()
  const bridgeCalls = new Map<string, PendingBridgeCall>()
  let bridgeCallCounter = 0
  function installed(): InstalledPythonRuntime | null {
    return deps.arch ? findInstalled(deps.componentsRoot(), deps.lock, deps.arch) : null
  }

  function runtimeStatus(): AgentRuntimeStatus {
    return {
      state: pythonRuntimeUnsupportedReason(deps.lock, deps.arch) ? 'unsupported' : installed() ? 'installed' : 'not-installed',
      pythonVersion: deps.lock.python.version,
      packages: deps.lock.packages.map((pkg) => `${pkg.name}==${pkg.version}`),
      helperAvailable: deps.requiresHelper === false ? true : (deps.exists ?? (() => true))(deps.helperPath()),
    }
  }

  /** `requestId` names a run that `sender`'s window started. */
  function ownedBy(sender: SandboxAgentSender, requestId: unknown): requestId is string {
    const owner = typeof requestId === 'string' ? owners.get(requestId) : undefined
    return owner !== undefined && (owner === sender || (owner.id !== undefined && owner.id === sender.id))
  }

  function rejectBridgeCalls(requestId: string, reason: string) {
    for (const [key, pending] of [...bridgeCalls]) {
      if (!key.startsWith(`${requestId}:`)) continue
      bridgeCalls.delete(key)
      pending.reject(new Error(reason))
    }
  }

  function start(sender: SandboxAgentSender, request: AgentStartRequest): AgentStartResult {
    const requestId = typeof request?.requestId === 'string' ? request.requestId : ''
    const prompt = typeof request?.prompt === 'string' ? request.prompt : ''
    if (!requestId || !prompt.trim()) throw new Error('Invalid sandbox agent request.')
    if (runs.has(requestId) || owners.has(requestId)) throw new Error('A sandbox agent run with this id is already active.')
    owners.set(requestId, sender)
    const recorder = deps.recorder
    const vaultRoot = typeof request.vaultRoot === 'string' && request.vaultRoot ? request.vaultRoot : undefined
    recorder?.begin({
      runId: requestId,
      ...(vaultRoot ? { vaultRoot } : {}),
      trigger: request.trigger === 'schedule' ? 'schedule' : 'chat',
      agentName: sanitizeAgentName(typeof request.agentName === 'string' ? request.agentName : defaultAgentName),
      ...(typeof request.routineId === 'string' && isAgentRunId(request.routineId) ? { routineId: request.routineId } : {}),
      prompt,
      ...(sender.id !== undefined ? { origin: sender.id } : {}),
    })
    // A run that cannot start is still a (failed) run in the log; a scheduled
    // one notifies (unattended failures must surface).
    const recordFailedStart = (error: string) => {
      owners.delete(requestId)
      recorder?.exited(requestId, { code: null, error })
      void recorder?.finish(requestId)
    }
    const refusedStart = (reason: Extract<AgentStartResult, { ok: false }>['reason']): AgentStartResult => {
      recordFailedStart(sandboxAgentStartRefusals[reason])
      return { ok: false, reason }
    }
    const failedStart = (error: Error): never => {
      recordFailedStart(error.message)
      throw error
    }
    const requiresHelper = deps.requiresHelper !== false
    const installedRuntime = installed()
    let launcher: { helper: string; pythonDir: string; python: string; agentDir: string }
    if (!requiresHelper) {
      if (!installedRuntime) return refusedStart('runtime-missing')
      if (!deps.directLaunch) return failedStart(new Error('The Python agent has no launch on this system.'))
      launcher = { helper: '', pythonDir: installedRuntime.pythonDir, python: installedRuntime.python, agentDir: deps.agentDir() }
    } else {
      const resolution = resolveSandboxLauncher({
        helper: deps.helperPath(),
        agentDir: deps.agentDir(),
        runtime: installedRuntime,
        ...(deps.exists ? { exists: deps.exists } : {}),
      })
      if (!resolution.ok) return resolution.reason === 'runtime-missing' ? refusedStart('runtime-missing') : failedStart(new Error(resolution.message))
      launcher = resolution.launcher
    }
    // Register before the child exists. A window that is already gone must not
    // spawn. No window is left to call agent:finish-run once its owner closed, so
    // the close finishes the run in the recorder itself: a running child is
    // aborted ("window closed") and the run finishes when it exits; a run that
    // already exited finishes now. Either way its claimed writes are committed
    // and its log entry written, as agent:finish-run would.
    let windowGone = sender.isDestroyed()
    let handle: SandboxRunHandle | undefined
    const windowClosed = () => {
      windowGone = true
      if (!handle || owners.get(requestId) !== sender) return
      owners.delete(requestId)
      if (runs.has(requestId)) stopRun(requestId, sandboxAgentWindowClosedReason)
      else void recorder?.finish(requestId)
    }
    sender.once?.('destroyed', windowClosed)
    if (windowGone) return refusedStart('window-closed')

    const live = () => !sender.isDestroyed()
    const sendBridgeCancel = (payload: WithoutRequestId<IpcEventArgs<'agent:bridge-cancel'>[0]>) => {
      if (live()) sendIpcEvent(sender, 'agent:bridge-cancel', { requestId, ...payload })
    }
    const sendBridgeRequest = (payload: WithoutRequestId<AgentBridgeRequest>) => {
      if (live()) sendIpcEvent(sender, 'agent:bridge-request', { requestId, ...payload })
    }
    const sendAgentEvent = (payload: WithoutRequestId<AgentEvent>) => {
      if (live()) sendIpcEvent(sender, 'agent:event', { requestId, ...payload })
    }
    // Bridge calls wait as long as the run lives: long model turns are
    // legitimate, and the run's wall-time limit bounds them. They end when
    // the run's signal aborts (exit, abort, timeout).
    const handleBridgeRequest = (method: string, params: Record<string, unknown>, signal: AbortSignal) =>
      new Promise<unknown>((resolveCall, rejectCall) => {
        if (sender.isDestroyed()) {
          rejectCall(new Error('The window that started this agent run is gone.'))
          handle?.abort()
          return
        }
        bridgeCallCounter += 1
        const callId = bridgeCallCounter
        const key = `${requestId}:${callId}`
        const onAbort = () => {
          if (!bridgeCalls.delete(key)) return
          sendBridgeCancel({ callId })
          rejectCall(new Error('The agent run ended.'))
        }
        bridgeCalls.set(key, {
          method,
          resolve: (value) => { signal.removeEventListener('abort', onAbort); resolveCall(value) },
          reject: (error) => { signal.removeEventListener('abort', onAbort); rejectCall(error) },
        })
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        sendBridgeRequest({ callId, method, params })
      })

    const history = historyFrom(request.history)
    try {
      handle = startRun({
        ...(requiresHelper || deps.directBridge !== 'tcp' ? {} : { bridge: 'tcp' as const }),
        taskSpec: {
          protocolVersion: SANDBOX_PROTOCOL_VERSION,
          maxSourceBytes,
          prompt,
          ...(typeof request.system === 'string' && request.system.trim() ? { system: request.system } : {}),
          ...(request.model && typeof request.model === 'object' ? { model: request.model } : {}),
          ...(typeof request.sessionId === 'string' && request.sessionId.trim() ? { sessionId: request.sessionId.trim() } : {}),
          ...(history ? { history } : {}),
          tools: sandboxAgentTools,
        },
        launch: ({ scratchDir, token, runId, bridgePort }) => {
          if (!requiresHelper) {
            if (!deps.directLaunch || (deps.directBridge === 'tcp' && bridgePort === undefined)) throw new Error('The Python agent bridge did not open.')
            return deps.directLaunch(launcher, {
              scratchDir,
              token,
              runId,
              ...(bridgePort === undefined ? {} : { bridgePort }),
              ...(deps.timeZone ? { timeZone: deps.timeZone() } : {}),
            })
          }
          return sandboxedLaunchSpec(launcher, {
            scratchDir,
            token,
            runId,
            ...(deps.timeZone ? { timeZone: deps.timeZone() } : {}),
          })
        },
        ...(typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0 ? { timeoutMs: request.timeoutMs } : {}),
        onEvent: (event) => {
          if (event.kind === 'line') recorder?.line(requestId, event.line)
          if (event.kind === 'exit') {
            runs.delete(requestId)
            rejectBridgeCalls(requestId, 'The agent run ended.')
            sendBridgeCancel({})
            if (event.didNotStop) recorder?.didNotStop(requestId, sandboxAgentDidNotStopReason)
            recorder?.exited(requestId, { code: event.code, ...(event.error ? { error: event.error } : {}) })
            if (windowGone) void recorder?.finish(requestId)
          }
          sendAgentEvent(event)
        },
        handleBridgeRequest,
      })
    } catch (error) {
      return failedStart(new Error(errorMessageOr(error, 'Unable to launch the sandbox agent.'), { cause: error }))
    }
    runs.set(requestId, handle)
    if (windowGone || sender.isDestroyed()) {
      // The run is already recorded and spawned: it ends as a closed window's run
      // (refusedStart would finish the recorder before the child exits).
      windowClosed()
      return { ok: false, reason: 'window-closed' }
    }
    return { ok: true }
  }

  function stopRun(requestId: string, reason?: string): AgentAbortResult {
    const handle = runs.get(requestId)
    if (!handle) return { ok: false, reason: 'not-running' }
    deps.recorder?.aborted(requestId, reason)
    handle.abort()
    return { ok: true }
  }

  function abort(sender: SandboxAgentSender, requestId: unknown): AgentAbortResult {
    return ownedBy(sender, requestId) ? stopRun(requestId) : { ok: false, reason: 'not-running' }
  }

  function claimPaths(sender: SandboxAgentSender, request: AgentClaimPathsRequest | undefined) {
    const requestId = request?.requestId
    if (!deps.recorder || !ownedBy(sender, requestId)) return Promise.reject(new Error('Agent run commits are unavailable.'))
    return deps.recorder.claim(requestId, Array.isArray(request?.paths) ? request.paths : [])
  }

  function finishRun(sender: SandboxAgentSender, requestId: unknown): Promise<AgentRunLogEntry | null> {
    if (!deps.recorder || !ownedBy(sender, requestId) || runs.has(requestId)) return Promise.resolve(null)
    owners.delete(requestId)
    return deps.recorder.finish(requestId)
  }

  function holdsPath(root: string, relativePath: string) {
    return deps.recorder?.holds(root, relativePath) ?? false
  }

  function bridgeResponse(sender: SandboxAgentSender, response: AgentBridgeResponse | undefined) {
    if (!response || !ownedBy(sender, response.requestId)) return
    const key = `${response.requestId}:${response.callId}`
    const pending = bridgeCalls.get(key)
    if (!pending) return
    bridgeCalls.delete(key)
    if (response.ok) {
      const model = (response.result as { model?: unknown } | null | undefined)?.model
      if (pending.method === 'run_model' && typeof model === 'string') deps.recorder?.model(response.requestId, model)
      pending.resolve(response.result ?? null)
      return
    }
    const error = new Error(response.error?.message || 'Bridge request failed.') as Error & { code?: string }
    if (response.error?.code) error.code = response.error.code
    pending.reject(error)
  }

  /** Stops every run; `reason` is what its log entry says. */
  function abortAll(reason: string) {
    for (const requestId of [...runs.keys()]) stopRun(requestId, reason)
  }

  /**
   * The quit's shutdown step: every run stops ("app quit") and, once its child exits (the
   * broker ends a child that will not stop at its kill deadline), finishes as the window would:
   * its claimed writes become its one commit and its log entry is written. No window calls
   * agent:finish-run during a quit. A run the shutdown deadline cuts off is handed to the next
   * launch (agentRunServices.handOffRunsOnQuit).
   */
  async function quitRuns(): Promise<void> {
    const ids = new Set([...runs.keys(), ...owners.keys()])
    await Promise.all([...ids].map(async (requestId) => {
      owners.delete(requestId)
      const done = runs.get(requestId)?.done
      stopRun(requestId, sandboxAgentAppQuitReason)
      await done
      await deps.recorder?.finish(requestId)
    }))
  }

  return { start, abort, bridgeResponse, abortAll, quitRuns, runtimeStatus, claimPaths, finishRun, holdsPath }
}

export type SandboxAgentHost = ReturnType<typeof createSandboxAgentHost>

type IpcLike = Pick<IpcRegistrar<{ sender: SandboxAgentSender }, { sender: SandboxAgentSender }>, 'handle' | 'on'>

export function registerSandboxAgentIpc(ipc: IpcLike, host: SandboxAgentHost, options: {
  /** Resolves a renderer-supplied vault root to a trusted one, or throws. */
  trustVaultRoot?: (root: string) => Promise<string>
} = {}) {
  // Payloads come from the renderer: start() and bridgeResponse() validate them;
  // the vault root must be one this app opened (else the run has no vault).
  ipc.handle('agent:start', async (event, request) => {
    const start = (request ?? {})
    let vaultRoot: string | undefined
    if (typeof start.vaultRoot === 'string' && start.vaultRoot && options.trustVaultRoot) {
      // best-effort: a vault trust check that fails does not trust the root
      vaultRoot = await options.trustVaultRoot(start.vaultRoot).catch(() => undefined)
    }
    if (event.sender.isDestroyed()) {
      return { ok: false as const, reason: 'window-closed' as const }
    }
    const { vaultRoot: _untrusted, ...rest } = start
    return host.start(event.sender, { ...rest, ...(vaultRoot ? { vaultRoot } : {}) })
  })
  ipc.handle('agent:claim-paths', (event, request) => host.claimPaths(event.sender, request as AgentClaimPathsRequest | undefined))
  ipc.handle('agent:finish-run', (event, requestId) => host.finishRun(event.sender, requestId))
  ipc.handle('agent:abort', (event, requestId) => host.abort(event.sender, requestId))
  ipc.on('agent:bridge-response', (event, response) => host.bridgeResponse(event.sender, response as AgentBridgeResponse | undefined))
  ipc.handle('agent:runtime-status', () => host.runtimeStatus())
}
