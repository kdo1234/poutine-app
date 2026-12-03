/**
 * Typed client for the Pyodide kernel worker (design doc §4). Pure logic —
 * worker creation is injected — so this is unit-testable with a fake worker
 * (see `kernelClient.test.ts`); the only thing that touches the real `Worker`
 * constructor is `createDefaultKernelWorker()` at the bottom of this file.
 *
 * - Lazy start: no worker exists until the first `exec`/`test`/`reset` call.
 * - Requests made before `ready` arrives are queued and flushed in order.
 * - `interrupt()` terminates the worker and starts a fresh one on every
 *   platform (§4) — there is no faster in-place interrupt. Every namespace
 *   is lost; pending requests reject and a `restarted` event fires so the UI
 *   can tell the learner to re-run cells.
 */

import { getDeviceClass, isMobileBuild, type DeviceClass } from '../../app/deviceClass'
import { recordRuntimeDiagnostic } from '../../services/runtimeDiagnostics'
import kernelWorkerUrl from './kernel.worker.ts?worker&url'
import type { VizSpec } from '../viz/spec'
import type { KernelRequest, KernelResponse, KernelStreamName, KernelTestErrorInfo, TensorInfo, TraceStep, TraceValue } from './kernelProtocol'
import { learnKernelMaxStdoutBytes } from './kernelLimits'
import { errorMessage } from '../../domain/errors.ts'

export interface WorkerLike {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

export type WorkerFactory = () => WorkerLike

export interface ExecCallbacks {
  onStream?: (name: KernelStreamName, text: string) => void
  onDisplay?: (viz: VizSpec) => void
}

export interface ExecOptions {
  /** Per-call override. `0` disables the deadline for this call; omitted uses `defaultTimeoutMs`. */
  timeoutMs?: number
}

export type ExecResult =
  | { ok: true; repr?: string; tensor?: TensorInfo; ms: number }
  | { ok: false; ename: string; evalue: string; traceback: string[]; ms: number }

interface KernelErrorInfo {
  ename: string
  evalue: string
  traceback: string[]
}

/** Default `maxSteps` for `trace` (design doc §11.3): enough for a small loop, bounded for an endless one. */
export const DEFAULT_TRACE_MAX_STEPS = 300

/** Shared-client deadline for one `exec`, `test`, or `trace`. Long enough for a real lesson cell. */
export const LEARN_KERNEL_CELL_TIMEOUT_MS = 5 * 60 * 1000

export { learnKernelMaxStdoutBytes }

/** Shared-client deadline for the `ready` handshake. Shorter than a cell. */
export const LEARN_KERNEL_READY_TIMEOUT_MS = 2 * 60 * 1000

export interface TraceOptions extends ExecOptions {
  maxSteps?: number
  onStream?: (name: KernelStreamName, text: string) => void
}

/** Outcome of `trace`: the steps recorded, plus the cell's error (if it raised) — like `exec`, a Python error resolves rather than rejects. */
export interface TraceResult {
  steps: TraceStep[]
  /** Variables before the cell ran (see `KernelTraceResultMessage.before`). */
  before?: Record<string, TraceValue>
  truncated: boolean
  error?: KernelErrorInfo
}

export interface TestResult {
  passed: boolean
  message?: string
  /** Present when the check failed with an exception (not a failed assert). */
  error?: KernelTestErrorInfo
  ms: number
}

export interface KernelClientOptions {
  createWorker: WorkerFactory
  /** Resolved once, lazily, the first time a worker is started (a function so it can depend on runtime app state). */
  baseUrl: string | (() => string)
  /** Default timeout for `exec`/`test`/`trace`. On expiry the client interrupts and rejects. `undefined` disables it. */
  defaultTimeoutMs?: number
  /** Rejects in-flight work if `ready` never arrives. `undefined` waits without a handshake deadline. */
  readyTimeoutMs?: number
  /** Total Python stdout for this worker. Defaults to `learnKernelMaxStdoutBytes`. */
  maxStdoutBytes?: number
}

type KernelState = 'idle' | 'starting' | 'ready'

/** The namespace `warmUp` runs in, apart from every concept's own. */
const WARM_UP_NAMESPACE = '__warmup__'

/** Public status surface for UI (design doc §4's "starting…/ready/restarted" indicator). */
export type KernelStatus = KernelState

/** Text for a rejected `exec` / `test` / `trace` when the kernel process never became ready. */
export function kernelFailureText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The Python kernel stopped.'
}

interface PendingExec {
  kind: 'exec'
  resolve: (result: ExecResult) => void
  reject: (error: Error) => void
  callbacks: ExecCallbacks
  repr: string | undefined
  tensor: TensorInfo | undefined
  errorInfo: KernelErrorInfo | undefined
  timeoutHandle: ReturnType<typeof setTimeout> | undefined
}

interface PendingTrace {
  kind: 'trace'
  resolve: (result: TraceResult) => void
  reject: (error: Error) => void
  onStream?: (name: KernelStreamName, text: string) => void
  errorInfo: KernelErrorInfo | undefined
  timeoutHandle: ReturnType<typeof setTimeout> | undefined
}

interface PendingTest {
  kind: 'test'
  resolve: (result: TestResult) => void
  reject: (error: Error) => void
  timeoutHandle: ReturnType<typeof setTimeout> | undefined
}

interface PendingReset {
  resolve: () => void
}

/** A request queued because it was made before the worker reported `ready`. */
type QueuedSend = () => void

export class KernelClient {
  private readonly createWorker: WorkerFactory
  private readonly baseUrl: string | (() => string)
  private readonly defaultTimeoutMs: number | undefined
  private readonly readyTimeoutMs: number | undefined
  private readonly maxStdoutBytes: number
  private stdoutBytes = 0
  private stdoutCapped = false
  private readyTimer: ReturnType<typeof setTimeout> | undefined

  private worker: WorkerLike | null = null
  private state: KernelState = 'idle'
  /** Why the kernel last returned to idle. Null while a start is in progress or the kernel is ready. */
  private failure: string | null = null
  private nextId = 0
  private warmedUp = false

  private readonly sendQueue: QueuedSend[] = []
  private readonly pendingExec = new Map<string, PendingExec>()
  private readonly pendingTest = new Map<string, PendingTest>()
  private readonly pendingTrace = new Map<string, PendingTrace>()
  private readonly pendingReset = new Map<string, PendingReset>()
  private readonly restartListeners = new Set<() => void>()
  private readonly statusListeners = new Set<(status: KernelStatus) => void>()

  constructor(options: KernelClientOptions) {
    this.createWorker = options.createWorker
    this.baseUrl = options.baseUrl
    this.defaultTimeoutMs = options.defaultTimeoutMs
    this.readyTimeoutMs = options.readyTimeoutMs
    this.maxStdoutBytes = options.maxStdoutBytes ?? learnKernelMaxStdoutBytes
  }

  /** Subscribes to "the kernel was just interrupted/restarted"; returns an unsubscribe function. */
  onRestart(listener: () => void): () => void {
    this.restartListeners.add(listener)
    return () => this.restartListeners.delete(listener)
  }

  /** Current lifecycle state: `idle` (no worker yet), `starting` (init in flight), `ready`. */
  getStatus(): KernelStatus {
    return this.state
  }

  /** The host's refusal or the last fatal message, while the kernel is idle after a failed start. */
  getFailure(): string | null {
    return this.failure
  }

  /** Subscribes to status transitions (idle/starting/ready); returns an unsubscribe function. Fires synchronously on every change, not on subscribe. */
  onStatusChange(listener: (status: KernelStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  private setState(state: KernelState): void {
    if (this.state === state) return
    this.state = state
    for (const listener of this.statusListeners) listener(state)
  }

  /**
   * Runs `code` in namespace `ns`. Resolves with the outcome (success or a
   * Python-level error) rather than rejecting for ordinary code errors;
   * rejects only for client-level failures (interrupt, timeout, worker crash).
   */
  exec(ns: string, code: string, callbacks: ExecCallbacks = {}, options: ExecOptions = {}): Promise<ExecResult> {
    this.ensureStarted()
    const id = this.makeId('exec')
    return new Promise<ExecResult>((resolve, reject) => {
      const pending: PendingExec = {
        kind: 'exec',
        resolve,
        reject,
        callbacks,
        repr: undefined,
        tensor: undefined,
        errorInfo: undefined,
        timeoutHandle: undefined,
      }
      this.pendingExec.set(id, pending)
      this.armTimeout(pending, options.timeoutMs)
      this.enqueueSend({ type: 'exec', id, ns, code })
    })
  }

  /** Runs `code` then `tests` against a fresh copy of `ns`'s namespace. */
  test(ns: string, code: string, tests: string, options: ExecOptions = {}): Promise<TestResult> {
    this.ensureStarted()
    const id = this.makeId('test')
    return new Promise<TestResult>((resolve, reject) => {
      const pending: PendingTest = { kind: 'test', resolve, reject, timeoutHandle: undefined }
      this.pendingTest.set(id, pending)
      this.armTimeout(pending, options.timeoutMs)
      this.enqueueSend({ type: 'test', id, ns, code, tests })
    })
  }

  /**
   * Runs `code` in namespace `ns` line by line (design doc §11.3) and resolves
   * with every step's line and variables. Like `exec`, it really runs in the
   * namespace, and a Python error resolves (in `error`) rather than rejects.
   */
  trace(ns: string, code: string, options: TraceOptions = {}): Promise<TraceResult> {
    this.ensureStarted()
    const id = this.makeId('trace')
    const maxSteps = options.maxSteps ?? DEFAULT_TRACE_MAX_STEPS
    return new Promise<TraceResult>((resolve, reject) => {
      const pending: PendingTrace = {
        kind: 'trace',
        resolve,
        reject,
        onStream: options.onStream,
        errorInfo: undefined,
        timeoutHandle: undefined,
      }
      this.pendingTrace.set(id, pending)
      this.armTimeout(pending, options.timeoutMs)
      this.enqueueSend({ type: 'trace', id, ns, code, maxSteps })
    })
  }

  /**
   * Starts the worker now and runs a throwaway cell so Python, numpy and the
   * torch shim are loaded before the learner's first Run (PLAN §14.3 S8).
   * Safe to call repeatedly and where no `Worker` exists (tests, SSR): it
   * never throws.
   */
  warmUp(): void {
    if (this.worker || this.warmedUp) return
    try {
      this.ensureStarted()
    } catch (err) {
      recordRuntimeDiagnostic({ category: 'learn-kernel', event: 'warm-up-failed', details: { message: String(err) } })
      return
    }
    this.warmedUp = true
    // best-effort: an interrupt or crash during warm-up is reported by the normal restart path
    this.exec(WARM_UP_NAMESPACE, 'import torch').catch(() => {})
  }

  /** Clears namespace `ns`'s state; its next `exec`/`test` starts fresh. */
  reset(ns: string): Promise<void> {
    this.ensureStarted()
    return new Promise<void>((resolve) => {
      this.pendingReset.set(ns, { resolve })
      this.enqueueSend({ type: 'reset', ns })
    })
  }

  /**
   * Terminates the worker and starts a fresh one (§4: the only interrupt
   * strategy, on every platform). Every namespace is lost. All in-flight
   * `exec`/`test` calls reject, and `restarted` listeners fire synchronously.
   */
  interrupt(): void {
    this.failAll(new Error('Python kernel was interrupted.'))
    this.worker?.terminate()
    this.worker = null
    this.setState('idle')
    this.sendQueue.length = 0
    for (const listener of this.restartListeners) listener()
    // Eagerly respawn so the next exec doesn't pay the lazy-start latency on
    // top of the "kernel restarted" UX moment.
    this.ensureStarted()
  }

  /** Tears down the worker without restarting it. For app teardown/tests. */
  dispose(): void {
    this.failAll(new Error('Kernel client disposed.'))
    this.worker?.terminate()
    this.worker = null
    this.setState('idle')
    this.sendQueue.length = 0
  }

  private makeId(prefix: string): string {
    this.nextId += 1
    return `${prefix}-${this.nextId}`
  }

  private armTimeout(pending: PendingExec | PendingTest | PendingTrace, timeoutMs: number | undefined): void {
    const effective = timeoutMs ?? this.defaultTimeoutMs
    if (!effective) return
    pending.timeoutHandle = setTimeout(() => {
      // interrupt() rejects this pending entry (among any others in flight)
      // via failAll(), so nothing further to do here.
      this.interrupt()
    }, effective)
  }

  private clearReadyTimeout(): void {
    if (this.readyTimer === undefined) return
    clearTimeout(this.readyTimer)
    this.readyTimer = undefined
  }

  private armReadyTimeout(): void {
    this.clearReadyTimeout()
    if (!this.readyTimeoutMs) return
    this.readyTimer = setTimeout(() => {
      this.readyTimer = undefined
      if (this.state !== 'starting') return
      const error = new Error('The Python kernel did not become ready in time.')
      this.failure = error.message
      this.failAll(error)
      this.worker?.terminate()
      this.worker = null
      this.sendQueue.length = 0
      this.setState('idle')
    }, this.readyTimeoutMs)
  }

  private enqueueSend(message: KernelRequest): void {
    const send = () => this.worker?.postMessage(message)
    if (this.state === 'ready') {
      send()
    } else {
      this.sendQueue.push(send)
    }
  }

  private ensureStarted(): void {
    if (this.worker) return
    this.stdoutBytes = 0
    this.stdoutCapped = false
    const worker = this.createWorker()
    this.worker = worker
    this.failure = null
    this.setState('starting')
    worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data as KernelResponse)
    worker.onerror = (event: ErrorEvent) => {
      const message = event.message || 'Kernel worker crashed.'
      this.failure = message
      this.failAll(new Error(message))
      this.worker = null
      this.setState('idle')
    }
    const resolvedBaseUrl = typeof this.baseUrl === 'function' ? this.baseUrl() : this.baseUrl
    worker.postMessage({ type: 'init', baseUrl: resolvedBaseUrl })
    this.armReadyTimeout()
  }

  private flushSendQueue(): void {
    const queued = this.sendQueue.splice(0, this.sendQueue.length)
    for (const send of queued) send()
  }

  private failAll(error: Error): void {
    this.clearReadyTimeout()
    for (const [id, pending] of this.pendingExec) {
      if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
      pending.reject(error)
      this.pendingExec.delete(id)
    }
    for (const [id, pending] of this.pendingTest) {
      if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
      pending.reject(error)
      this.pendingTest.delete(id)
    }
    for (const [id, pending] of this.pendingTrace) {
      if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
      pending.reject(error)
      this.pendingTrace.delete(id)
    }
    for (const [ns, pending] of this.pendingReset) {
      // A reset "fails" silently into a resolve — losing the namespace is
      // exactly what a reset wanted anyway (e.g. it raced an interrupt).
      pending.resolve()
      this.pendingReset.delete(ns)
    }
  }

  /** @returns true when this chunk crossed the cap. The crossing text is not delivered. */
  private noteStdout(text: string): boolean {
    if (this.stdoutCapped) return true
    const size = new TextEncoder().encode(text).byteLength
    if (this.stdoutBytes + size > this.maxStdoutBytes) {
      this.stdoutCapped = true
      const message = 'The Learn kernel exceeded the output limit.'
      this.failure = message
      this.failAll(new Error(message))
      this.worker?.terminate()
      this.worker = null
      this.sendQueue.length = 0
      this.setState('idle')
      return true
    }
    this.stdoutBytes += size
    return false
  }

  private handleMessage(message: KernelResponse): void {
    switch (message.type) {
      case 'warning':
        recordRuntimeDiagnostic({ category: 'learn-kernel', event: 'worker-warning', details: { message: message.message } })
        return
      case 'ready':
        this.clearReadyTimeout()
        this.setState('ready')
        this.flushSendQueue()
        return
      case 'fatal': {
        this.failure = message.message
        this.failAll(new Error(message.message))
        this.worker?.terminate()
        this.worker = null
        this.setState('idle')
        return
      }
      case 'stream': {
        if (message.name === 'stdout' && this.noteStdout(message.text)) return
        const pending = this.pendingExec.get(message.id)
        pending?.callbacks.onStream?.(message.name, message.text)
        this.pendingTrace.get(message.id)?.onStream?.(message.name, message.text)
        return
      }
      case 'display': {
        const pending = this.pendingExec.get(message.id)
        pending?.callbacks.onDisplay?.(message.viz)
        return
      }
      case 'result': {
        const pending = this.pendingExec.get(message.id)
        if (pending) {
          pending.repr = message.repr
          pending.tensor = message.tensor
        }
        return
      }
      case 'error': {
        const pending = this.pendingExec.get(message.id)
        const info = { ename: message.ename, evalue: message.evalue, traceback: message.traceback }
        if (pending) pending.errorInfo = info
        const trace = this.pendingTrace.get(message.id)
        if (trace) trace.errorInfo = info
        return
      }
      case 'done': {
        const pending = this.pendingExec.get(message.id)
        if (!pending) return
        if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
        this.pendingExec.delete(message.id)
        if (pending.errorInfo) {
          pending.resolve({ ok: false, ...pending.errorInfo, ms: message.ms })
        } else {
          pending.resolve({ ok: true, repr: pending.repr, ...(pending.tensor ? { tensor: pending.tensor } : {}), ms: message.ms })
        }
        return
      }
      case 'test-result': {
        const pending = this.pendingTest.get(message.id)
        if (!pending) return
        if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
        this.pendingTest.delete(message.id)
        pending.resolve({ passed: message.passed, message: message.message, ...(message.error ? { error: message.error } : {}), ms: message.ms })
        return
      }
      case 'trace-result': {
        const pending = this.pendingTrace.get(message.id)
        if (!pending) return
        if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle)
        this.pendingTrace.delete(message.id)
        pending.resolve({
          steps: message.steps,
          ...(message.before ? { before: message.before } : {}),
          truncated: message.truncated,
          ...(pending.errorInfo ? { error: pending.errorInfo } : {}),
        })
        return
      }
      case 'reset-done': {
        const pending = this.pendingReset.get(message.ns)
        if (!pending) return
        this.pendingReset.delete(message.ns)
        pending.resolve()
        return
      }
    }
  }
}

/** The module source of the iOS kernel worker's `blob:` bootstrap: it only imports the bundled worker. */
export function kernelWorkerBootstrapSource(workerUrl: string): string {
  return `import ${JSON.stringify(workerUrl)};\n`
}

let kernelWorkerBootstrapUrl: string | null = null

/**
 * Creates the real, browser-backed kernel worker via Vite's worker bundling.
 *
 * iOS (SEC-3): Capacitor serves the worker script without headers, so a
 * worker loaded from its URL would run with no CSP at all. There the worker
 * starts from a `blob:` bootstrap instead: a blob worker inherits its
 * creator's policies (the renderer CSP metas, src/domain/contentSecurityPolicy.ts),
 * so the kernel keeps `script-src` (no eval, no remote module import) and
 * `connect-src`. A Mac does not start this worker: Learn uses the sandbox helper.
 */
/** Desktop preload bridge: the kernel process is CPython run by main, not a renderer worker. */
export interface LearnKernelBridge {
  start: () => Promise<{ ok: true }>
  send: (message: unknown) => void
  stop: () => Promise<unknown>
  onMessage: (callback: (message: unknown) => void) => () => void
}

/** Presents the sandboxed kernel as the worker the client already drives. */
export function createSandboxKernelWorker(bridge: LearnKernelBridge): WorkerLike {
  let onmessage: ((event: MessageEvent) => void) | null = null
  let onerror: ((event: ErrorEvent) => void) | null = null
  const queued: unknown[] = []
  let open = false
  let stopped = false
  const unsubscribe = bridge.onMessage((message) => {
    onmessage?.({ data: message } as MessageEvent)
  })
  async function startBridge() {
    try {
      await bridge.start()
      if (stopped) return
      open = true
      for (const message of queued) bridge.send(message)
      queued.length = 0
    } catch (error: unknown) {
      if (!stopped) onerror?.({ message: errorMessage(error) } as ErrorEvent)
    }
  }
  void startBridge()
  return {
    postMessage(message) {
      if (open) bridge.send(message)
      else queued.push(message)
    },
    terminate() {
      stopped = true
      unsubscribe()
      void bridge.stop()
    },
    get onmessage() { return onmessage },
    set onmessage(value) { onmessage = value },
    get onerror() { return onerror },
    set onerror(value) { onerror = value },
  }
}

export function desktopLearnRuntimeMissingMessage(device: DeviceClass = getDeviceClass()): string {
  if (device === 'mac') return 'Learn on this Mac runs in the sandbox helper. Install the Python runtime in Settings → Sandboxed Agents.'
  return 'Install the Python runtime in Settings → Components.'
}

/** Desktop Electron has no Pyodide fallback. A missing helper reports the Settings install. */
function unavailableDesktopKernelWorker(): WorkerLike {
  let onerror: WorkerLike['onerror'] = null
  const worker: WorkerLike = {
    postMessage() {},
    terminate() {},
    onmessage: null,
    onerror: null,
  }
  Object.defineProperty(worker, 'onerror', {
    get: () => onerror,
    set: (value: WorkerLike['onerror']) => { onerror = value },
  })
  queueMicrotask(() => onerror?.({ message: desktopLearnRuntimeMissingMessage() } as ErrorEvent))
  return worker
}

export function createDefaultKernelWorker(): WorkerLike {
  const bridge = !isMobileBuild() ? window.poutine?.learnKernel : undefined
  if (bridge) return createSandboxKernelWorker(bridge)
  if (!isMobileBuild()) return unavailableDesktopKernelWorker()
  const workerUrl = new URL(kernelWorkerUrl, window.location.href).href
  kernelWorkerBootstrapUrl ??= URL.createObjectURL(new Blob([kernelWorkerBootstrapSource(workerUrl)], { type: 'text/javascript' }))
  return new Worker(kernelWorkerBootstrapUrl, { type: 'module' })
}

let sharedClient: KernelClient | null = null

/**
 * The one kernel client for the app session (design doc §4: "one worker per app session").
 * `session` is for tests that inject a short deadline or a fake worker; production passes only `baseUrl`.
 */
export function getKernelClient(
  baseUrl: string | (() => string),
  session?: { defaultTimeoutMs?: number; readyTimeoutMs?: number; createWorker?: WorkerFactory },
): KernelClient {
  if (!sharedClient) {
    sharedClient = new KernelClient({
      createWorker: session?.createWorker ?? createDefaultKernelWorker,
      baseUrl,
      defaultTimeoutMs: session?.defaultTimeoutMs ?? LEARN_KERNEL_CELL_TIMEOUT_MS,
      readyTimeoutMs: session?.readyTimeoutMs ?? LEARN_KERNEL_READY_TIMEOUT_MS,
    })
  }
  return sharedClient
}

/** Test-only: drops the session singleton so the next `getKernelClient` call makes a fresh one. */
export function resetKernelClientSingleton(): void {
  sharedClient?.dispose()
  sharedClient = null
}
