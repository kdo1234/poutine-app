import { currentDeviceClass } from './platformApi'
import { isNativePlatformAvailable } from './nativePluginAvailability'
import { platformCapabilitiesFor } from './platformCapabilities'
import { followAbort, withTimeout } from '../domain/errors'

type NativePaperEditorMode = 'edit' | 'view'

export type NativePaperEditorOpenOptions = {
  vaultId?: string
  /** The vault folder this open addresses. Omitted only by callers that have no mounted path. */
  root?: string
  paperId: string
  title?: string
  mode?: NativePaperEditorMode
  /**
   * Person id of the current vault user. When non-empty, the native page
   * editor resolves "me"/"i" in an assignee cell to this id — mirrors
   * `currentUserReferencePersonId` in src/domain/references.ts.
   */
  currentUserId?: string
  /**
   * The paper's current layout in the panel, including an unsaved draft
   * change. Native opens this editor unless an inked sidecar fixes the layout.
   */
  layout?: 'grid' | 'freeform'
  /** The on-device (mlx) model id the app has selected; the editors' title and body cleanup uses it when it is resident or installed. */
  modelId?: string
}

export type NativePaperSavedEvent = {
  paperId: string
  updatedAt: string
  inkDocument?: unknown
  relatedTaskIds?: string[]
  relatedNoteIds?: string[]
  sizeWarning?: { severity: string; message: string }
}

export type NativePaperRecognitionEvent = {
  paperId: string
  rowId?: string
  cellKey: string
  status: string
  phase?: 'htrWait' | 'htr' | 'normWait' | 'norm'
  text: string
  errorMessage?: string
}

export type NativePaperRowCreateEvent = {
  paperId: string
  rowId: string
  rowType: 'task' | 'note'
  objectId?: string
  fields: Record<string, string>
}

export type NativePaperPersonCreatedEvent = {
  paperId: string
  rowId: string
  personId: string
  firstName: string
  lastName: string
}

export type NativePaperClosedEvent = {
  paperId: string
}

export type NativePaperEditorSession = { vaultId: string; root: string }

/** The vault an open editor is writing into, keyed by paper id. The last open wins. */
const nativePaperEditorSessions = new Map<string, NativePaperEditorSession>()

export function nativePaperEditorSession(paperId: string): NativePaperEditorSession | undefined {
  return nativePaperEditorSessions.get(paperId)
}

export function rememberNativePaperEditorSession(paperId: string, session: NativePaperEditorSession) {
  if (!paperId || !session.vaultId) return
  nativePaperEditorSessions.set(paperId, session)
}

export function forgetNativePaperEditorSession(paperId: string) {
  nativePaperEditorSessions.delete(paperId)
}

type NativePaperEditorEventMap = {
  paperSaved: NativePaperSavedEvent
  recognitionUpdated: NativePaperRecognitionEvent
  paperRowCreateRequested: NativePaperRowCreateEvent
  paperPersonCreated: NativePaperPersonCreatedEvent
  paperClosed: NativePaperClosedEvent
}

/** Every native event this bridge understands; asserted against
 * shared/contracts/paper-editor/contract.json by the contract test. */
export const nativePaperEditorEventNames = [
  'paperSaved',
  'recognitionUpdated',
  'paperRowCreateRequested',
  'paperPersonCreated',
  'paperClosed',
] as const satisfies readonly (keyof NativePaperEditorEventMap)[]

type NativePaperEditorSubscription = { remove(): void }
type NativePaperEditorListenerPlugin = {
  addListener<K extends keyof NativePaperEditorEventMap>(
    eventName: K,
    listener: (event: NativePaperEditorEventMap[K]) => void
  ): Promise<NativePaperEditorSubscription>
}

/**
 * Run `fn` against the native paper-editor plugin, calling the method INSIDE this helper and
 * returning its result. We must never return (or `await`) the Capacitor plugin proxy itself:
 * the proxy is thenable (its `get` trap hands back a function for `.then`), so an async function
 * that returns it gets "assimilated" — the runtime calls `proxy.then()`, which Capacitor rejects
 * with "PoutinePaperEditor.then() is not implemented on ios". That spurious unhandled rejection is
 * exactly what the old `await paperEditorPlugin()` pattern produced on every call. Calling the
 * method here returns a real Capacitor result promise (a plain object on iOS), never the proxy.
 */
type NativePaperEditorPlugin = typeof import('./capacitorPlatformApi').PoutinePaperEditor
async function withPaperEditor<T>(fn: (plugin: NativePaperEditorPlugin) => T | Promise<T>): Promise<T> {
  const plugin = (await import('./capacitorPlatformApi')).PoutinePaperEditor
  return fn(plugin)
}

/** Listener variant: resolves to `undefined` (no-op) on non-native platforms. */
async function withPaperEditorListener<T>(
  fn: (plugin: NativePaperEditorListenerPlugin) => Promise<T>,
): Promise<T | undefined> {
  if (!isNativePlatformAvailable()) return undefined
  const plugin = (await import('./capacitorPlatformApi')).PoutinePaperEditor as unknown as NativePaperEditorListenerPlugin
  return fn(plugin)
}

async function withBridgeTimeout<T>(promise: Promise<T>, message: string, milliseconds = 750): Promise<T> {
  const signal = withTimeout(undefined, milliseconds)
  return new Promise<T>((resolve, reject) => {
    const followed = followAbort(signal, () => reject(new Error(message)))
    void (async () => {
      let value
      try {
        value = await promise
      } catch (error: unknown) {
        followed.stop()
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      followed.stop()
      resolve(value)
    })()
  })
}

/**
 * Post a message straight to the native WKScriptMessageHandler
 * (`poutinePaperEditor`), handled in the plugin's
 * `userContentController(_:didReceive:)`.
 *
 * This is fire-and-forget — there is no Capacitor bridge round-trip to await,
 * so it can never hang behind a slow/asynchronous plugin promise (or, on this
 * codebase, behind `paperEditorPlugin()`'s dynamic import which can stall and
 * never settle). Returns true when the message was posted.
 *
 * Used for opening the editor (the path added in 10fa13be, removed in 69deb801,
 * restored here) and for the row create-result acknowledgements, whose native
 * `markRowCreated`/`markRowCreateFailed` actions the same handler accepts.
 */
function postPaperEditorWebKitMessage(message: Record<string, unknown>): boolean {
  const handler = (globalThis as typeof globalThis & {
    webkit?: { messageHandlers?: { poutinePaperEditor?: { postMessage(message: unknown): void } } }
  }).webkit?.messageHandlers?.poutinePaperEditor
  if (!handler) return false
  handler.postMessage(message)
  return true
}

export async function openNativePaperEditor(options: NativePaperEditorOpenOptions) {
  // Hosts without the page-drawing capability (Android read-mostly MVP) have
  // no native editor plugin — report view-only instead of hitting the bridge.
  if (!platformCapabilitiesFor(currentDeviceClass()).paperDrawing) {
    return { ok: true as const, canEdit: false, paperId: options.paperId }
  }
  if (options.vaultId) rememberNativePaperEditorSession(options.paperId, { vaultId: options.vaultId, root: options.root ?? '' })
  const payload = {
    vaultId: options.vaultId,
    paperId: options.paperId,
    mode: options.mode ?? 'edit',
    ...(options.title ? { title: options.title } : {}),
    ...(options.currentUserId ? { currentUserId: options.currentUserId } : {}),
    ...(options.layout ? { layout: options.layout } : {}),
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(options.root ? { root: options.root } : {}),
  }
  // Primary path: post directly to the native message handler (fire-and-forget,
  // no Capacitor bridge round-trip). The native plugin presents the editor in
  // its didReceive handler.
  if (postPaperEditorWebKitMessage(payload)) {
    return { ok: true as const, canEdit: true, paperId: payload.paperId }
  }

  // Fallback: Capacitor bridge (e.g. web/Electron, or if the WebKit message
  // handler is unavailable). The timeout is only a last-resort guard against a
  // completely dead bridge.
  try {
    return await withPaperEditor((plugin) => withBridgeTimeout(plugin.openPaper(payload), 'openPaper bridge did not respond', 20000))
  } catch (error) {
    if (error instanceof Error && error.message === 'openPaper bridge did not respond') {
      throw new Error('Native page editor bridge did not respond', { cause: error })
    }
    throw error
  }
}

export async function markNativePaperRowCreated(options: { paperId: string; rowId: string; objectId: string; fields?: Record<string, string> }) {
  // Primary path: fire-and-forget WebKit message. Going through
  // `paperEditorPlugin()` (a dynamic import that can stall and never settle)
  // would leave the row stuck on "Adding" because the acknowledgement never
  // reaches native. The native didReceive handler accepts this action.
  if (postPaperEditorWebKitMessage({ action: 'markRowCreated', ...options })) {
    return { ok: true as const, updated: true }
  }
  return withPaperEditor((plugin) => withBridgeTimeout(plugin.markRowCreated(options), 'markRowCreated bridge did not respond'))
}

export async function markNativePaperRowCreateFailed(options: { paperId: string; rowId: string; errorMessage?: string }) {
  if (postPaperEditorWebKitMessage({ action: 'markRowCreateFailed', ...options })) {
    return { ok: true as const }
  }
  return withPaperEditor((plugin) => withBridgeTimeout(plugin.markRowCreateFailed(options), 'markRowCreateFailed bridge did not respond'))
}

/** The person the editor asked to add (`paperPersonCreated`) is saved: its row may hold the id now. */
export function markNativePaperPersonCreated(options: { paperId: string; rowId: string; personId: string }) {
  return Promise.resolve({ ok: postPaperEditorWebKitMessage({ action: 'markPersonCreated', ...options }) })
}

/** The person the editor asked to add could not be saved: its row keeps the text, with the error. */
export function markNativePaperPersonCreateFailed(options: { paperId: string; rowId: string; personId: string; errorMessage?: string }) {
  return Promise.resolve({ ok: postPaperEditorWebKitMessage({ action: 'markPersonCreateFailed', ...options }) })
}

function onNativePaperEditorEvent<K extends keyof NativePaperEditorEventMap>(
  eventName: K,
  listener: (event: NativePaperEditorEventMap[K]) => void,
) {
  let active = true
  const recentEvents = new Set<string>()
  const handleEvent = (event: NativePaperEditorEventMap[K]) => {
    const key = JSON.stringify([eventName, event])
    if (recentEvents.has(key)) return
    recentEvents.add(key)
    globalThis.setTimeout?.(() => recentEvents.delete(key), 1000)
    listener(event)
  }
  // Primary: listen for the window CustomEvent the native plugin dispatches via
  // `dispatchPaperEditorEvent` (e.g. for paperRowCreateRequested / paperPersonCreated).
  // This needs no Capacitor bridge or `paperEditorPlugin()` dynamic import, so the
  // listener is live immediately even when that import stalls — which otherwise
  // meant the create-row event never reached JS and the row stuck on "Adding".
  const windowEventName = `poutinePaperEditor:${eventName}`
  const windowListener = (event: Event) => {
    if (active) handleEvent((event as CustomEvent).detail as NativePaperEditorEventMap[K])
  }
  globalThis.addEventListener?.(windowEventName, windowListener)

  // Secondary: Capacitor listener. Covers events not dispatched as window
  // CustomEvents (paperSaved/recognitionUpdated). Duplicates are de-duped above.
  const handle = withPaperEditorListener((plugin) => plugin.addListener(eventName, (event) => {
    if (active) handleEvent(event)
  // best-effort: the window event is the primary listener; the Capacitor listener is a second path
  })).catch(() => undefined)
  return () => {
    active = false
    globalThis.removeEventListener?.(windowEventName, windowListener)
    void (async () => {
      try {
        const subscription = await handle
        return subscription?.remove()
      } catch {
        // best-effort: removing the Capacitor listener is cleanup
      }
    })()
  }
}

export function onNativePaperSaved(listener: (event: NativePaperSavedEvent) => void) {
  return onNativePaperEditorEvent('paperSaved', listener)
}

export function onNativePaperRecognitionUpdated(listener: (event: NativePaperRecognitionEvent) => void) {
  return onNativePaperEditorEvent('recognitionUpdated', listener)
}

export function onNativePaperClosed(listener: (event: NativePaperClosedEvent) => void) {
  return onNativePaperEditorEvent('paperClosed', listener)
}

export function onNativePaperRowCreateRequested(listener: (event: NativePaperRowCreateEvent) => void) {
  return onNativePaperEditorEvent('paperRowCreateRequested', listener)
}

export function onNativePaperPersonCreated(listener: (event: NativePaperPersonCreatedEvent) => void) {
  return onNativePaperEditorEvent('paperPersonCreated', listener)
}
