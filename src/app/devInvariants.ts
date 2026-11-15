import { isRuntimeDiagnosticPath } from '../domain/runtimeInternalPaths'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { setPlatformApiDecorator } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { poutineRuntimeLogger } from '../services/logger'
import { isBenignWindowError, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { isMobileBuild } from './deviceClass'
import { blankOverwriteReason, objectFileKindForPath } from './devInvariantRules'
import type { InvariantId, InvariantViolation } from '../platform/devInvariantTypes'
import { setInvariantProbeSink, type InvariantMonitorBridge, type InvariantProbeEvent } from '../platform/invariantProbe'
import { diagnosticStack } from '../domain/limits'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowDate, nowMs } from '../domain/dateKeys'

/**
 * Debug-only invariant monitors (docs/testing-strategy.md, "Invariant monitors"). Loaded
 * lazily by main.tsx when `invariantMonitorsRequested()` (dev servers, dev mobile builds,
 * the Electron e2e harness and `npm run dev:temp`), and by the vitest app-shell helper
 * (src/test/invariantTestUtils.ts). Never part of a production bundle.
 *
 * It observes the platform API (every vault write goes through `platformApi()`), a few
 * probe events (src/platform/invariantProbe.ts) and window errors, and records a violation of:
 *   2 blank-overwrite  no write replaces an object with content by a blank object;
 *   3 idle-write       no vault write while the app is idle (no input, sync or job);
 *   5 uncaught-error / unhandled-rejection / error-boundary;
 *   6 save-commit      every save that changes an object is committed (iOS; Electron main
 *                      checks exactly one commit per save, electron/devInvariants.ts).
 * The index is the device index owner's (READ-6): what it holds is tested against the vault
 * by the owners' own suites, not watched from a window.
 * Violations go to the runtime diagnostics log (category `invariant`), the logger, and
 * `window.__poutineInvariantViolations`; `window.__poutineInvariants.settle()` waits for
 * pending checks (and Electron main's) and returns them all — the e2e fixtures fail a test
 * on any.
 */

export type InvariantCheck = 'blank' | 'idle' | 'errors' | 'commits'

export type InvariantMonitorOptions = {
  checks?: Partial<Record<InvariantCheck, boolean>>
  /** No idle-write or idle-heap check this soon after the monitors start. */
  startupGraceMs?: number
  /** A write this long after the last input, sync event or job is an idle write. */
  activityWindowMs?: number
  /** A changed save must be committed within this long. */
  commitWindowMs?: number
  tickMs?: number
  /** Electron main's monitors (default: `window.poutine.invariantMonitors` when enabled). */
  mainBridge?: InvariantMonitorBridge | null
  /** The renderer sees each auto-commit (iOS); Electron main checks commits itself. */
  commitsObservedHere?: boolean
  recordDiagnostics?: boolean
  exposeGlobals?: boolean
}

export type InvariantMonitor = {
  violations: () => InvariantViolation[]
  /** Wait (bounded) for pending commit checks, then return every violation so far. */
  settle: (options?: { timeoutMs?: number }) => Promise<InvariantViolation[]>
  markActivity: (source: string) => void
  /** Run the periodic commit check now. */
  tick: () => void
  stop: () => void
}

type WriteMethod = 'writeFile' | 'writeFileIfUnchanged' | 'queueVaultTextWrite' | 'appendFile' | 'writeBinaryFile' | 'deleteFile' | 'moveFile' | 'appendVaultLog'

type RootState = { root: string }

type PendingSave = { root: string; path: string; saves: number; commits: number; lastEventAt: number }

const defaultOptions = {
  startupGraceMs: 20_000,
  activityWindowMs: 10_000,
  commitWindowMs: 10_000,
  tickMs: 5_000,
}

const activityEvents = ['keydown', 'pointerdown', 'mousedown', 'touchstart', 'input', 'paste', 'drop', 'wheel', 'focus', 'blur'] as const

type InvariantWindow = Window & {
  __poutineInvariantViolations?: InvariantViolation[]
  __poutineInvariants?: InvariantMonitor
  __poutineInvariantOptions?: InvariantMonitorOptions
}

let activeMonitor: InvariantMonitor | null = null

function trimSlash(path: string) {
  return trimTrailingSlashes(path)
}

function withoutPrivatePrefix(path: string) {
  return path.startsWith('/private/') ? path.slice('/private'.length) : path
}

function errorMessage(value: unknown) {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms) })
}

/** Starts the monitors once per JS context (a second call returns the running one). */
export function startInvariantMonitors(input: InvariantMonitorOptions = {}): InvariantMonitor {
  if (activeMonitor) return activeMonitor
  const win = typeof window === 'undefined' ? null : window as InvariantWindow
  const options = { ...defaultOptions, ...win?.__poutineInvariantOptions, ...input }
  const checks: Record<InvariantCheck, boolean> = {
    blank: true, idle: true, errors: true, commits: true,
    ...win?.__poutineInvariantOptions?.checks,
    ...input.checks,
  }
  const mainBridge = input.mainBridge !== undefined
    ? input.mainBridge
    : (win?.poutine?.invariantMonitors?.enabled ? win.poutine.invariantMonitors : null)
  // Electron main owns the blank-write and commit checks at the real write boundary.
  const blankCheckedHere = checks.blank && !mainBridge
  const commitsCheckedHere = checks.commits && (options.commitsObservedHere ?? (!mainBridge && isMobileBuild()))
  const recordDiagnostics = options.recordDiagnostics ?? true

  const startedAt = nowMs()
  let lastActivityAt = startedAt
  let sequence = 0
  const violations: InvariantViolation[] = win && options.exposeGlobals !== false
    ? (win.__poutineInvariantViolations ??= [])
    : []
  const violationsByKey = new Map<string, InvariantViolation>()
  const roots = new Map<string, RootState>()
  const pendingSaves = new Map<string, PendingSave>()
  const cleanups: Array<() => void> = []
  let currentTarget: PlatformApi | null = null
  let stopped = false

  function report(violation: InvariantViolation) {
    poutineRuntimeLogger.warn('invariant.violation', { invariant: violation.invariant, process: violation.process, message: violation.message })
    if (recordDiagnostics) {
      recordRuntimeDiagnostic({
        category: 'invariant',
        event: violation.invariant,
        details: { id: violation.id, process: violation.process, message: violation.message, ...violation.details },
      })
    }
  }

  function record(invariant: InvariantId, message: string, details: Record<string, unknown> = {}, key = `${invariant}:${message}`) {
    const existing = violationsByKey.get(key)
    if (existing) {
      existing.details.repeats = (typeof existing.details.repeats === 'number' ? existing.details.repeats : 1) + 1
      return
    }
    const violation: InvariantViolation = { id: `renderer-${++sequence}`, invariant, message, at: nowDate().toISOString(), process: 'renderer', details }
    violationsByKey.set(key, violation)
    violations.push(violation)
    report(violation)
  }

  function adopt(violation: InvariantViolation) {
    if (violations.some((known) => known.id === violation.id)) return
    violations.push(violation)
    report(violation)
  }

  function markActivity(source: string) {
    void source
    lastActivityAt = nowMs()
  }

  function idle(at = nowMs()) {
    return at - startedAt > options.startupGraceMs && at - lastActivityAt > options.activityWindowMs
  }

  // ---- vaults (the roots writes are attributed to) ----

  function rootState(root: string | null | undefined): RootState | null {
    if (!root || root === noVaultSelectedLabel) return null
    const key = trimSlash(withoutPrivatePrefix(root))
    let state = roots.get(key)
    if (!state) {
      state = { root: trimSlash(root) }
      roots.set(key, state)
    }
    return state
  }

  function rootForPath(path: string): RootState | null {
    const normalized = withoutPrivatePrefix(path)
    let best: RootState | null = null
    let bestLength = -1
    for (const [key, state] of roots) {
      if ((normalized === key || normalized.startsWith(`${key}/`)) && key.length > bestLength) {
        best = state
        bestLength = key.length
      }
    }
    return best
  }

  // ---- writes (invariants 2, 3, 6) ----

  function noteWrite(method: WriteMethod, path: string) {
    if (stopped || isRuntimeDiagnosticPath(path)) return
    const at = nowMs()
    if (checks.idle && idle(at)) {
      record('idle-write', `${method} ${path} while the app was idle`, { method, path, secondsSinceActivity: Math.round((at - lastActivityAt) / 1000) }, `idle-write:${method}:${path}`)
    }
  }

  async function beforeTextWrite(method: WriteMethod, path: string, content: string) {
    if (isRuntimeDiagnosticPath(path)) return
    noteWrite(method, path)
    const state = rootForPath(path)
    const kind = state ? objectFileKindForPath(state.root, path) : null
    if (!state || !kind || (!blankCheckedHere && !commitsCheckedHere) || !currentTarget?.readFile) return
    let previous: string | null
    try {
      previous = await currentTarget.readFile(path)
    } catch {
      previous = null
    }
    if (blankCheckedHere) {
      const reason = blankOverwriteReason(kind, previous, content)
      if (reason) record('blank-overwrite', `${method} ${path}: ${reason}`, { method, path, kind }, `blank-overwrite:${path}`)
    }
    if (commitsCheckedHere && previous !== content) noteChangedSave(state.root, path)
  }

  function noteChangedSave(root: string, path: string) {
    const key = `${root}\u0000${path}`
    const entry = pendingSaves.get(key) ?? { root, path, saves: 0, commits: 0, lastEventAt: 0 }
    entry.saves += 1
    entry.commits = 0
    entry.lastEventAt = nowMs()
    pendingSaves.set(key, entry)
  }

  function noteCommit(root: string, ok: boolean) {
    if (!commitsCheckedHere) return
    if (!ok) {
      record('save-commit', `an auto-commit of ${root || 'the vault'} failed`, { root }, `save-commit-failed:${root}`)
      return
    }
    const target = trimSlash(withoutPrivatePrefix(root))
    for (const entry of pendingSaves.values()) {
      if (!root || trimSlash(withoutPrivatePrefix(entry.root)) === target) {
        entry.commits += 1
        entry.lastEventAt = nowMs()
      }
    }
  }

  function evaluateCommits(force: boolean) {
    const at = nowMs()
    for (const [key, entry] of pendingSaves) {
      if (!force && at - entry.lastEventAt < options.commitWindowMs) continue
      pendingSaves.delete(key)
      if (entry.commits === 0) {
        record('save-commit', `${entry.path} changed but was never committed`, { root: entry.root, path: entry.path, saves: entry.saves }, `save-commit:${entry.path}`)
      }
    }
  }

  // ---- the platform API decorator ----

  function decorate(target: PlatformApi): PlatformApi {
    currentTarget = target
    subscribe(target)
    const overrides: Partial<Record<keyof PlatformApi, unknown>> = {}
    const writeFile = target.writeFile
    if (writeFile) {
      overrides.writeFile = async (path: string, content: string) => {
        await beforeTextWrite('writeFile', path, content)
        return writeFile.call(target, path, content)
      }
    }
    const writeFileIfUnchanged = target.writeFileIfUnchanged
    if (writeFileIfUnchanged) {
      overrides.writeFileIfUnchanged = async (path: string, content: string, expected: Parameters<NonNullable<PlatformApi['writeFileIfUnchanged']>>[2]) => {
        await beforeTextWrite('writeFileIfUnchanged', path, content)
        return writeFileIfUnchanged.call(target, path, content, expected)
      }
    }
    const queueVaultTextWrite = target.queueVaultTextWrite
    if (queueVaultTextWrite) {
      overrides.queueVaultTextWrite = async (path: string, content: string, condition: Parameters<NonNullable<PlatformApi['queueVaultTextWrite']>>[2]) => {
        await beforeTextWrite('queueVaultTextWrite', path, content)
        return queueVaultTextWrite.call(target, path, content, condition)
      }
    }
    const pathWrite = <M extends 'appendFile' | 'writeBinaryFile' | 'deleteFile'>(method: M) => {
      const original = target[method] as ((path: string, ...rest: unknown[]) => Promise<unknown>) | undefined
      if (!original) return
      overrides[method] = (path: string, ...rest: unknown[]) => {
        noteWrite(method, path)
        return original.call(target, path, ...rest)
      }
    }
    pathWrite('appendFile')
    pathWrite('writeBinaryFile')
    pathWrite('deleteFile')
    const moveFile = target.moveFile
    if (moveFile) {
      overrides.moveFile = (fromPath: string, toPath: string) => {
        noteWrite('moveFile', toPath)
        return moveFile.call(target, fromPath, toPath)
      }
    }
    const appendVaultLog = target.appendVaultLog
    if (appendVaultLog) {
      overrides.appendVaultLog = (root: string, entries: Parameters<NonNullable<PlatformApi['appendVaultLog']>>[1]) => {
        noteWrite('appendVaultLog', `${trimSlash(root)}/.poutine/logs`)
        rootState(root)
        return appendVaultLog.call(target, root, entries)
      }
    }
    // Listing a vault's objects (and the boot's `vault-ready`) is when the monitors learn its root.
    const listMarkdown = target.listMarkdown
    if (listMarkdown) {
      overrides.listMarkdown = (root: string) => {
        rootState(root)
        return listMarkdown.call(target, root)
      }
    }
    const bound = new WeakMap<object, unknown>()
    return new Proxy(target, {
      get(object, property) {
        if (typeof property === 'string' && Object.prototype.hasOwnProperty.call(overrides, property)) return overrides[property as keyof PlatformApi]
        const value: unknown = Reflect.get(object, property, object)
        if (typeof value !== 'function') return value
        let fn = bound.get(value)
        if (!fn) {
          fn = (value as (...args: unknown[]) => unknown).bind(object)
          bound.set(value, fn)
        }
        return fn
      },
    })
  }

  function subscribe(target: PlatformApi) {
    const api = target
    const listen = (unsubscribe: (() => void) | undefined) => { if (unsubscribe) cleanups.push(unsubscribe) }
    listen(api.onVaultChanged?.((root, change) => {
      const changes = Array.isArray(change) ? change : change ? [change] : []
      // The app's own writes echo back as local-ui (Electron) / local-native (iOS): not activity,
      // or a write → change event → write loop would keep itself "active" forever.
      const external = changes.some((item) => item.source !== 'local-ui' && item.source !== 'local-native' && !isRuntimeDiagnosticPath(item.relativePath))
      if (external) markActivity('vault-change')
      if (changes.every((item) => isRuntimeDiagnosticPath(item.relativePath))) return
      rootState(root)
    }))
    listen(api.onVaultReplaced?.(() => markActivity('vault-replaced')))
    listen(api.onLanSyncEvent?.(() => markActivity('lan-sync')))
    listen(api.onLanBackgroundSyncStatus?.(() => markActivity('lan-sync')))
    listen(api.onSyncConflictEvent?.(() => markActivity('sync-conflict')))
    listen(api.onAgentEvent?.(() => markActivity('agent')))
    // Observed, never subscribed as the page's command listener: that would tell main the page is
    // ready before the app shell listens, and a Mac share sent then would reach no one.
    listen(typeof api.observeAppCommands === 'function' ? api.observeAppCommands(() => markActivity('app-command')) : undefined)
    listen(typeof api.onPowerEvent === 'function' ? api.onPowerEvent(() => markActivity('power')) : undefined)
  }

  // ---- errors (invariant 5) and probes ----

  const onWindowError = (event: ErrorEvent) => {
    const message = event.message || errorMessage(event.error)
    if (isBenignWindowError(message)) return
    record('uncaught-error', message, { source: event.filename, line: event.lineno, column: event.colno, stack: event.error instanceof Error ? diagnosticStack(event.error.stack) : undefined })
  }
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason
    record('unhandled-rejection', errorMessage(reason), { stack: reason instanceof Error ? diagnosticStack(reason.stack) : undefined })
  }
  const onActivityEvent = () => markActivity('input')
  const onVisibility = () => markActivity('visibility')

  function onProbe(event: InvariantProbeEvent) {
    if (event.type === 'activity') markActivity(event.source)
    else if (event.type === 'commit') noteCommit(event.root, event.ok)
    else if (event.type === 'vault-ready') rootState(event.root)
    else if (event.type === 'render-error' && checks.errors) record('error-boundary', `the ${event.region} error boundary caught: ${event.message}`, { region: event.region })
  }

  // ---- periodic checks (invariant 6) ----

  function tick() {
    if (stopped) return
    if (commitsCheckedHere) evaluateCommits(false)
  }

  async function settle({ timeoutMs = 20_000 }: { timeoutMs?: number } = {}) {
    const deadline = nowMs() + timeoutMs
    if (commitsCheckedHere) {
      const waiting = () => [...pendingSaves.values()].some((entry) => entry.commits === 0 && nowMs() - entry.lastEventAt < options.commitWindowMs)
      while (nowMs() < deadline && waiting()) await sleep(100)
      evaluateCommits(true)
    }
    tick()
    if (mainBridge) {
      try {
        for (const violation of await mainBridge.settle()) adopt(violation)
      } catch (error) {
        poutineRuntimeLogger.warn('invariant.main_settle_failed', { message: errorMessage(error) })
      }
    }
    return [...violations]
  }

  function stop() {
    if (stopped) return
    stopped = true
    setPlatformApiDecorator(null)
    setInvariantProbeSink(null)
    for (const cleanup of cleanups.splice(0)) cleanup()
    if (activeMonitor === monitor) activeMonitor = null
    if (win && win.__poutineInvariants === monitor) Reflect.deleteProperty(win, '__poutineInvariants')
  }

  setPlatformApiDecorator(decorate)
  setInvariantProbeSink(onProbe)
  if (win) {
    if (checks.errors) {
      win.addEventListener('error', onWindowError)
      win.addEventListener('unhandledrejection', onRejection)
      cleanups.push(() => {
        win.removeEventListener('error', onWindowError)
        win.removeEventListener('unhandledrejection', onRejection)
      })
    }
    for (const type of activityEvents) win.addEventListener(type, onActivityEvent, { capture: true, passive: true })
    win.document.addEventListener('visibilitychange', onVisibility)
    cleanups.push(() => {
      for (const type of activityEvents) win.removeEventListener(type, onActivityEvent, { capture: true })
      win.document.removeEventListener('visibilitychange', onVisibility)
    })
  }
  if (mainBridge) cleanups.push(mainBridge.onViolation(adopt))
  const interval = setInterval(tick, options.tickMs)
  cleanups.push(() => clearInterval(interval))

  const monitor: InvariantMonitor = { violations: () => [...violations], settle, markActivity, tick, stop }
  activeMonitor = monitor
  if (win && options.exposeGlobals !== false) win.__poutineInvariants = monitor
  return monitor
}

/** The running monitors, if any (tests). */
export function activeInvariantMonitor() {
  return activeMonitor
}
