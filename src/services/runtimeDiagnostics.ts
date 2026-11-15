import { randomIdText } from '../domain/ids'
import { createErrorRefSequence } from '../domain/errorRef'
import { nowDate, nowMs } from '../domain/dateKeys'
import { flushVaultForExport } from './rendererVaultFlush'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { unknownErrorMessage } from '../domain/unknownText'
import { isRuntimeDiagnosticPath } from '../domain/runtimeInternalPaths'
import { platformApi, platformMethod } from '../platform/platformApi'
import { redactError, redactLogDetails } from './logRedaction'
import { readRuntimeDebugLogTail, runtimeDebugLogExportMaxBytes, runtimeDebugLogRelativePath } from '../domain/vaultLogRetention'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { diagnosticBundleText, diagnosticNativeLogNames, rendererTailText } from '../../electron/diagnosticBundle'

export type RuntimeDiagnosticEntry = {
  at?: string
  category: string
  event: string
  details?: Record<string, unknown>
}

export type RuntimeErrorNotice = {
  event: 'window_error' | 'unhandled_rejection'
  message: string
  source?: string
  line?: number
  column?: number
  stack?: string
  /** The reference id the user sees for it (OB3), logged with the error's breadcrumb. */
  ref: string
}

export const diagnosticTailRelativePath = '.poutine/diagnostics/runtime-debug-tail.jsonl'
const lastActionRelativePath = '.poutine/diagnostics/last-action.json'
const diagnosticTailEntryLimit = 300
/** The tail file is rewritten at most once per this delay, not once per event (V5). */
const diagnosticTailWriteDelayMs = 1000
/**
 * Chromium reports this when a ResizeObserver callback resizes what it observes.
 * It is not an app error (SE1): the invariant monitor ignores it, and the tray must not either.
 */
const benignWindowError = /ResizeObserver loop/u

export function isBenignWindowError(message: string): boolean {
  return benignWindowError.test(message)
}

let activeVaultRoot = ''
let writeQueue = Promise.resolve()
let diagnosticWriteFailed: string | undefined

type DiagnosticsFailureLog = (event: string, error: unknown) => void
let diagnosticsFailureLog: DiagnosticsFailureLog | null = null

/** Installed by the runtime logger so a diagnostics failure is logged through it, not `console`. */
export function setRuntimeDiagnosticsFailureLogger(log: DiagnosticsFailureLog | null) {
  diagnosticsFailureLog = log
}

function reportDiagnosticsFailure(event: string, error: unknown) {
  if (diagnosticsFailureLog) {
    diagnosticsFailureLog(event, error)
    return
  }
  recordRuntimeDiagnostic({
    category: 'log',
    event,
    details: {
      level: 'error',
      ...(redactLogDetails({ error: redactError(error) }) as Record<string, unknown>),
    },
  })
}

function rememberDiagnosticWriteFailure(event: string, error: unknown) {
  const message = error instanceof Error && error.message.trim()
    ? error.message
    : 'Runtime diagnostics could not be saved.'
  const first = diagnosticWriteFailed === undefined
  diagnosticWriteFailed = message
  if (!first) return
  reportDiagnosticsFailure(event, error)
}

let installedGlobalHandlers = false
let diagnosticsEnabled = typeof import.meta === 'undefined' || import.meta.env?.MODE !== 'test'
let bootSessionIdValue: string | null = null
let bootTagValue: string | null = null
let nextErrorRef: (() => string) | null = null
/** Minted on first use, not at import: the iOS index engine (JavaScriptCore) bundles this module
 *  and has no `crypto` global. */
function bootSessionId() {
  bootTagValue ??= randomIdText(8)
  bootSessionIdValue ??= `${nowMs().toString(36)}-${bootTagValue}`
  return bootSessionIdValue
}

/** A new reference id for an error the user sees (OB3): this launch's boot tag and a sequence. */
export function nextUserErrorRef(): string {
  bootSessionId()
  nextErrorRef ??= createErrorRefSequence((bootTagValue ?? '').slice(0, 4))
  return nextErrorRef()
}
const pendingEntriesBeforeVaultRoot: Array<{ entry: RuntimeDiagnosticEntry; breadcrumb: boolean }> = []
/** The newest entries of `diagnosticTailRoot`'s log only: a vault switch starts a new tail (V5). */
const diagnosticTailEntries: Required<RuntimeDiagnosticEntry>[] = []
let diagnosticTailRoot = ''
let diagnosticTailTimer: ReturnType<typeof setTimeout> | null = null
let pendingLastAction: { root: string; payload: Required<RuntimeDiagnosticEntry> } | null = null
let lastActionTimer: ReturnType<typeof setTimeout> | null = null
const runtimeErrorNoticeListeners = new Set<(notice: RuntimeErrorNotice) => void>()

export function subscribeRuntimeErrorNotices(listener: (notice: RuntimeErrorNotice) => void) {
  runtimeErrorNoticeListeners.add(listener)
  return () => {
    runtimeErrorNoticeListeners.delete(listener)
  }
}

export function setRuntimeDiagnosticsEnabledForTests(enabled: boolean) {
  diagnosticsEnabled = enabled
}

export function setRuntimeDiagnosticsVaultRoot(root: string) {
  diagnosticWriteFailed = undefined
  const nextRoot = root && root !== noVaultSelectedLabel ? root : ''
  if (nextRoot !== diagnosticTailRoot) {
    flushRuntimeDiagnosticTail()
    diagnosticTailEntries.splice(0)
    diagnosticTailRoot = nextRoot
  }
  activeVaultRoot = nextRoot
  if (!activeVaultRoot || pendingEntriesBeforeVaultRoot.length === 0) return
  const pending = pendingEntriesBeforeVaultRoot.splice(0)
  for (const pendingEntry of pending) {
    if (pendingEntry.breadcrumb) recordRuntimeBreadcrumb(pendingEntry.entry)
    else recordRuntimeDiagnostic(pendingEntry.entry)
  }
}

export function runtimeDiagnosticPath(root = activeVaultRoot) {
  return root ? joinVaultPath(root, runtimeDebugLogRelativePath) : runtimeDebugLogRelativePath
}

export function runtimeDiagnosticTailPath(root = activeVaultRoot) {
  return root ? joinVaultPath(root, diagnosticTailRelativePath) : diagnosticTailRelativePath
}

export function runtimeLastActionPath(root = activeVaultRoot) {
  return root ? joinVaultPath(root, lastActionRelativePath) : lastActionRelativePath
}

/**
 * The file paths an entry is about (`details.path` / `relativePath`, and those of each
 * `details.changes` item).
 */
function entryPaths(details: Record<string, unknown> | undefined): string[] {
  if (!details) return []
  const pathsOf = (value: unknown): string[] => {
    if (!value || typeof value !== 'object') return []
    const record = value as Record<string, unknown>
    return [record.path, record.relativePath].filter((path): path is string => typeof path === 'string' && path.length > 0)
  }
  return [...pathsOf(details), ...(Array.isArray(details.changes) ? details.changes.flatMap(pathsOf) : [])]
}

/**
 * Whether an entry only reports on the diagnostics files themselves. Logging it would write
 * those files again — the write→change event→log→write loop that kept the iOS app busy forever.
 */
export function isRuntimeDiagnosticSelfReport(entry: RuntimeDiagnosticEntry): boolean {
  const paths = entryPaths(entry.details)
  return paths.length > 0 && paths.every(isRuntimeDiagnosticPath)
}

/** Desktop's one device log. Null on mobile, which has no main.log. */
function mainLogSink() {
  return platformMethod('appendMainLog')
}

export function recordRuntimeDiagnostic(entry: RuntimeDiagnosticEntry) {
  const root = activeVaultRoot
  if (!diagnosticsEnabled) return
  if (isRuntimeDiagnosticSelfReport(entry)) return
  const appendMainLog = mainLogSink()
  // Mobile keeps events until a vault exists. Desktop sends them to main.log at once.
  if (!root && !appendMainLog) {
    queuePendingEntry(entry, false)
    return
  }
  const redactedPayload = sanitizeDiagnosticEntry({ ...entry, at: entry.at ?? nowDate().toISOString() })
  if (root) rememberTailEntry(redactedPayload)
  writeQueue = (async () => {
    try {
      await writeQueue
        // best-effort: a failed earlier diagnostics write must not block the next, and that failure is already recorded
        .catch(() => undefined)
      if (appendMainLog) {
        await appendMainLog({
          category: redactedPayload.category,
          event: redactedPayload.event,
          details: redactedPayload.details,
        })
      } else if (root) {
        const api = platformApi()
        if (!api?.appendFile) return
        await api.appendFile(runtimeDiagnosticPath(root), `${JSON.stringify(redactedPayload)}\n`)
      }
      // Logging the failure itself must not clear it: export stays blocked until a real write works.
      if (!entry.event.startsWith('runtime_diagnostics.')) diagnosticWriteFailed = undefined
    } catch (error) {
      rememberDiagnosticWriteFailure('runtime_diagnostics.append_failed', error)
    }
  })()
}

export function recordRuntimeBreadcrumb(entry: RuntimeDiagnosticEntry) {
  const root = activeVaultRoot
  if (!diagnosticsEnabled) return
  if (!root && !mainLogSink()) {
    queuePendingEntry(entry, true)
    return
  }
  const payload = sanitizeDiagnosticEntry({ ...entry, at: entry.at ?? nowDate().toISOString() })
  recordRuntimeDiagnostic(payload)
  if (!root) return
  pendingLastAction = { root, payload }
  // An error or a page lifecycle event may be the last thing this page does: write the tail and
  // the last action now. Any other breadcrumb waits for the tail's delay, so a burst (one chat
  // send records several) rewrites last-action.json once, not once per breadcrumb (FR51).
  if (isLastWordBreadcrumb(payload)) {
    flushRuntimeDiagnosticTail()
    flushLastAction()
    return
  }
  lastActionTimer ??= setTimeout(flushLastAction, diagnosticTailWriteDelayMs)
}

function isLastWordBreadcrumb(entry: RuntimeDiagnosticEntry) {
  return entry.category === 'js' || entry.category === 'browser'
}

/** Writes the newest breadcrumb as last-action.json, once. */
function flushLastAction() {
  if (lastActionTimer) {
    clearTimeout(lastActionTimer)
    lastActionTimer = null
  }
  const pending = pendingLastAction
  pendingLastAction = null
  if (!pending) return
  writeQueue = (async () => {
    try {
      await writeQueue
        // best-effort: a failed earlier diagnostics write must not block the next, and that failure is already recorded
        .catch(() => undefined)
      const api = platformApi()
      if (!api?.writeFile) return
      await api.writeFile(runtimeLastActionPath(pending.root), `${JSON.stringify(pending.payload, null, 2)}\n`)
      diagnosticWriteFailed = undefined
    } catch (error) {
      rememberDiagnosticWriteFailure('runtime_diagnostics.breadcrumb_failed', error)
    }
  })()
}

function rememberTailEntry(payload: Required<RuntimeDiagnosticEntry>) {
  diagnosticTailEntries.push(payload)
  if (diagnosticTailEntries.length > diagnosticTailEntryLimit) {
    diagnosticTailEntries.splice(0, diagnosticTailEntries.length - diagnosticTailEntryLimit)
  }
  diagnosticTailTimer ??= setTimeout(() => {
    diagnosticTailTimer = null
    flushRuntimeDiagnosticTail()
  }, diagnosticTailWriteDelayMs)
}

/** Queues one rewrite of the tail file with the entries remembered so far. */
function flushRuntimeDiagnosticTail() {
  if (diagnosticTailTimer) {
    clearTimeout(diagnosticTailTimer)
    diagnosticTailTimer = null
  }
  const root = diagnosticTailRoot
  if (!root || diagnosticTailEntries.length === 0) return
  const content = `${diagnosticTailEntries.map((entry) => JSON.stringify(entry)).join('\n')}\n`
  writeQueue = (async () => {
    try {
      await writeQueue
        // best-effort: a failed earlier diagnostics write must not block the next, and that failure is already recorded
        .catch(() => undefined)
      const api = platformApi()
      if (!api?.writeFile) return
      await api.writeFile(runtimeDiagnosticTailPath(root), content)
    } catch (error) {
      rememberDiagnosticWriteFailure('runtime_diagnostics.tail_write_failed', error)
    }
  })()
}

/** Mobile only, capped at 100. Desktop has main.log, so it does not queue. */
function queuePendingEntry(entry: RuntimeDiagnosticEntry, breadcrumb: boolean) {
  pendingEntriesBeforeVaultRoot.push({ entry, breadcrumb })
  if (pendingEntriesBeforeVaultRoot.length > 100) {
    pendingEntriesBeforeVaultRoot.splice(0, pendingEntriesBeforeVaultRoot.length - 100)
  }
}

async function readTailText(readFileTail: (path: string, maxBytes: number) => Promise<{ content: string } | null>, path: string, maxBytes: number): Promise<string> {
  try {
    const tail = await readFileTail(path, maxBytes)
    return tail?.content ?? ''
  } catch {
    // best-effort: a missing diagnostics file is an empty tail
    return ''
  }
}

/**
 * iOS Copy Diagnostics. The text is diagnosticBundleText; the share sheet sends it.
 * Nothing writes `<vault>/diagnostics/runtime-debug-export-*`. Mac writes the same text
 * from the save dialog (app:exportDiagnosticBundle).
 */
export async function exportRuntimeDiagnosticLog(root = activeVaultRoot, appVersion = '') {
  const api = platformApi()
  const shareText = platformMethod('shareText')
  if (!root || root === noVaultSelectedLabel || !api?.readFileTail || !shareText) {
    return { ok: false as const, reason: 'Diagnostic bundle export is not available in this app build.' }
  }
  try {
    await writeQueue
  } catch (error) {
    return {
      ok: false as const,
      reason: error instanceof Error && error.message.trim() ? error.message : 'Runtime diagnostics could not be saved.',
    }
  }
  if (diagnosticWriteFailed) return { ok: false as const, reason: diagnosticWriteFailed }
  const saved = await flushVaultForExport(root, 'export-runtime-diagnostics')
  if (!saved.ok) return saved
  const readFileTail = api.readFileTail
  const read = (relativePath: string, maxBytes: number) => readTailText(readFileTail, joinVaultPath(root, relativePath), maxBytes)
  // The newest 5 MB across the live and rotated files (PV7). Desktop no longer appends this log.
  const runtimeLog = await readRuntimeDebugLogTail(async (relativePath, maxBytes) => {
    try {
      const tail = await readFileTail(joinVaultPath(root, relativePath), maxBytes)
      return { content: tail.content, truncated: tail.truncated }
    } catch {
      // best-effort: a missing diagnostics file is an empty tail
      return null
    }
  })
  const tailFile = await read(diagnosticTailRelativePath, runtimeDebugLogExportMaxBytes)
  const nativeLogs: Record<string, string> = {}
  for (const name of diagnosticNativeLogNames) {
    const content = await read(`.poutine/diagnostics/${name}`, runtimeDebugLogExportMaxBytes)
    if (content.trim()) nativeLogs[name] = content
  }
  const readDeviceInfo = platformMethod('getBluetoothDeviceInfo')
  // best-effort: device info that cannot be read leaves the OS version blank
  const info = readDeviceInfo ? await readDeviceInfo().catch(() => undefined) : undefined
  const text = diagnosticBundleText({
    exportedAt: nowDate().toISOString(),
    appVersion,
    osVersion: [info?.systemName, info?.systemVersion].filter((part) => !!part).join(' '),
    platform: info?.kind ?? '',
    arch: '',
    vaultRoot: root,
    gitBranch: '',
    watchedVaults: [root],
    recentVaults: [],
    settings: {},
    mainLog: '',
    rendererTail: rendererTailText(tailFile, runtimeLog),
    nativeLogs,
    lastAction: await read(lastActionRelativePath, runtimeDebugLogExportMaxBytes),
    components: [],
    componentStates: [],
  })
  const shared = await shareText(text)
  if (!shared.ok) return { ok: false as const, reason: shared.reason ?? 'The diagnostics bundle could not be shared.' }
  return { ok: true as const, shared: true as const }
}

export function installRuntimeDiagnosticHandlers() {
  if (installedGlobalHandlers || typeof window === 'undefined') return
  installedGlobalHandlers = true
  recordRuntimeDiagnostic({
    category: 'app',
    event: 'diagnostics_installed',
    details: lifecycleDetails(),
  })
  window.addEventListener('error', (event) => {
    if (isBenignWindowError(event.message)) return
    const errorRecord = redactError(event.error)
    const ref = nextUserErrorRef()
    recordRuntimeBreadcrumb({
      category: 'js',
      event: 'window_error',
      details: {
        ref,
        message: event.message,
        sourceUrl: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        error: errorRecord,
      },
    })
    publishRuntimeErrorNotice({
      event: 'window_error',
      message: event.message || unknownErrorMessage(event.error, 'Unhandled JavaScript error.'),
      source: event.filename,
      line: event.lineno || undefined,
      column: event.colno || undefined,
      stack: errorRecord.frames?.join('\n'),
      ref,
    })
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reasonRecord = redactError(event.reason)
    const ref = nextUserErrorRef()
    recordRuntimeBreadcrumb({
      category: 'js',
      event: 'unhandled_rejection',
      details: { ref, reason: reasonRecord },
    })
    publishRuntimeErrorNotice({
      event: 'unhandled_rejection',
      message: unknownErrorMessage(event.reason, 'Unhandled JavaScript promise rejection.'),
      stack: reasonRecord.frames?.join('\n'),
      ref,
    })
  })
  // OB1: main's process errors and window crashes land in this vault's diagnostics tail too.
  platformMethod('onMainProcessError')?.((error) => recordRuntimeBreadcrumb({ category: 'main', event: error.event, details: { ...error } }))
  window.addEventListener('pagehide', (event) => {
    recordRuntimeBreadcrumb({
      category: 'browser',
      event: 'pagehide',
      details: { ...lifecycleDetails(), persisted: event.persisted },
    })
  })
  window.addEventListener('pageshow', (event) => {
    recordRuntimeBreadcrumb({
      category: 'browser',
      event: 'pageshow',
      details: { ...lifecycleDetails(), persisted: event.persisted },
    })
  })
  window.addEventListener('beforeunload', () => {
    recordRuntimeBreadcrumb({
      category: 'browser',
      event: 'beforeunload',
      details: lifecycleDetails(),
    })
  })
  window.addEventListener('freeze', () => {
    recordRuntimeBreadcrumb({
      category: 'browser',
      event: 'freeze',
      details: lifecycleDetails(),
    })
  })
  document.addEventListener('visibilitychange', () => {
    recordRuntimeBreadcrumb({
      category: 'browser',
      event: 'visibilitychange',
      details: lifecycleDetails(),
    })
  })
}

function publishRuntimeErrorNotice(notice: RuntimeErrorNotice) {
  for (const listener of runtimeErrorNoticeListeners) {
    try {
      listener(notice)
    } catch (error) {
      reportDiagnosticsFailure('runtime_diagnostics.notice_listener_failed', error)
    }
  }
}

function sanitizeDiagnosticEntry(entry: RuntimeDiagnosticEntry): Required<RuntimeDiagnosticEntry> {
  return {
    at: entry.at ?? nowDate().toISOString(),
    category: String(entry.category || 'app').slice(0, 80),
    event: String(entry.event || 'event').slice(0, 120),
    details: redactLogDetails({ bootSessionId: bootSessionId(), ...(entry.details ?? {}) }) as Record<string, unknown>,
  }
}

/**
 * The host user agent, for diagnostics records only (APP-3: nothing branches on
 * it — device decisions go through src/app/deviceClass.ts and the capability model).
 */
export function diagnosticUserAgent(): string {
  return typeof navigator !== 'undefined' ? navigator.userAgent : ''
}

function lifecycleDetails() {
  return {
    visibilityState: typeof document !== 'undefined' ? document.visibilityState : '',
    pageUrl: typeof location !== 'undefined' ? location.href : '',
    userAgent: diagnosticUserAgent(),
  }
}

const chatProbeClassNameLimit = 160
const markdownProbeClassNameLimit = 180

type ChatElementProbe = {
  tag: string
  id: string | undefined
  className: string | undefined
  action: string | undefined
  inputKind: string | undefined
  role: string | undefined
  ariaLabel: string | undefined
  placeholder: string | undefined
}

type KeyboardElementProbe = {
  tag: string
  id: string | undefined
  className: string | undefined
  inputKind: string | undefined
  dataComposerAction: string | undefined
  ariaLabel: string | undefined
  placeholder: string | undefined
  role: string | undefined
}

type MarkdownElementProbe = {
  tag: string
  className: string | undefined
  id: string | undefined
  role: string | undefined
  ariaLabel: string | undefined
  contentEditable: string | undefined
  isContentEditable: boolean
  inputKind: string | undefined
}

function truncatedClassName(element: Element, limit: number): string | undefined {
  const name = element.className
  return typeof name === 'string' ? name.slice(0, limit) : undefined
}

function probePlaceholder(element: HTMLElement, omitEmpty: boolean): string | undefined {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) return undefined
  if (omitEmpty) return element.placeholder || undefined
  return element.placeholder
}

function closestInputKind(element: Element): string | undefined {
  const holder = element.closest<HTMLElement>('[data-input-kind], [data-poutine-input-kind]')
  return holder?.dataset.inputKind ?? holder?.dataset.poutineInputKind
}

/**
 * One element probe. The three callers keep different fields: chat reads the
 * element's own dataset and drops an empty placeholder; keyboard names the
 * action `dataComposerAction` and keeps an empty placeholder; markdown accepts
 * any Element, keeps contentEditable, and reads the nearest input-kind holder.
 */
export function describeElement(element: EventTarget | Element | null | undefined, shape: 'chat'): ChatElementProbe | null
export function describeElement(element: EventTarget | Element | null | undefined, shape: 'markdown'): MarkdownElementProbe | null
export function describeElement(
  element: EventTarget | Element | null | undefined,
  shape: 'keyboard',
  inputKind: (element: HTMLElement) => string | undefined,
): KeyboardElementProbe | null
export function describeElement(
  element: EventTarget | Element | null | undefined,
  shape: 'chat' | 'keyboard' | 'markdown',
  inputKind?: (element: HTMLElement) => string | undefined,
): ChatElementProbe | KeyboardElementProbe | MarkdownElementProbe | null {
  if (shape === 'markdown') {
    if (!(element instanceof Element)) return null
    return {
      tag: element.tagName.toLowerCase(),
      className: truncatedClassName(element, markdownProbeClassNameLimit),
      id: element.id || undefined,
      role: element.getAttribute('role') ?? undefined,
      ariaLabel: element.getAttribute('aria-label') ?? undefined,
      contentEditable: element.getAttribute('contenteditable') ?? undefined,
      isContentEditable: element instanceof HTMLElement ? element.isContentEditable : false,
      inputKind: closestInputKind(element),
    }
  }
  if (!(element instanceof HTMLElement)) return null
  if (shape === 'chat') {
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || undefined,
      className: truncatedClassName(element, chatProbeClassNameLimit),
      action: element.dataset.composerAction,
      inputKind: element.dataset.inputKind,
      role: element.getAttribute('role') ?? undefined,
      ariaLabel: element.getAttribute('aria-label') ?? undefined,
      placeholder: probePlaceholder(element, true),
    }
  }
  return {
    tag: element.tagName.toLowerCase(),
    id: element.id || undefined,
    className: truncatedClassName(element, chatProbeClassNameLimit),
    inputKind: inputKind?.(element),
    dataComposerAction: element.dataset.composerAction,
    ariaLabel: element.getAttribute('aria-label') ?? undefined,
    placeholder: probePlaceholder(element, false),
    role: element.getAttribute('role') ?? undefined,
  }
}

