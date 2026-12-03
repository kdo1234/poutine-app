/**
 * Security policy for the in-app browser (docs/in-app-browser-design.md).
 *
 * Browser views load untrusted web pages, so they get their own persistent
 * session partition (never the app renderer's default session) with:
 *   - permission requests/checks denied by default; camera/microphone prompt
 *     the user once per origin (answer remembered for the app session)
 *   - device (USB/HID/serial) access always denied
 *   - downloads saved straight into the Downloads folder under a sanitized,
 *     unique name (no path traversal); past 3 from one site in 10 s the
 *     user is asked with the save panel instead (SC8)
 *   - window.open / target=_blank never creates a native window
 * plus an app-wide guard refusing `<webview>` attachment.
 *
 * Only Electron *types* are imported so the policy is unit-testable in node.
 */
import { existsSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { sanitizeBrowserNavigationUrl } from '../src/domain/browserAddress'
import { isAppRendererOrigin, type AppOrigin } from './navigationGuard'
import { joinUnderPath, slashPath } from '../src/domain/vaultPathIdentity'

// Structural slices of the Electron types. Importing 'electron' types here
// would pull electron.d.ts's DOM augmentations into the renderer tsconfig
// (src/tests import this module), so only the members used are declared.
type PolicyWebContents = {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  loadURL(url: string): Promise<void>
}
type PolicyDownloadItem = {
  getFilename(): string
  getURL(): string
  getSavePath(): string
  setSavePath(path: string): void
  setSaveDialogOptions(options: { title?: string; message?: string; defaultPath?: string }): void
  cancel(): void
  once(event: 'done', listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown
}
type PermissionSession = {
  setPermissionRequestHandler(handler: (webContents: unknown, permission: string, callback: (granted: boolean) => void, details: { requestingUrl?: string; isMainFrame?: boolean }) => void): void
  setPermissionCheckHandler(handler: (webContents: unknown, permission: string, requestingOrigin: string, details: { mediaType?: string; requestingUrl?: string; isMainFrame?: boolean }) => boolean): void
  setDevicePermissionHandler(handler: () => boolean): void
}
type PolicySession = PermissionSession & {
  on(event: 'will-download', listener: (event: unknown, item: PolicyDownloadItem, webContents?: { getURL(): string }) => void): unknown
}
type PolicyApp = {
  on(event: 'web-contents-created', listener: (event: unknown, contents: { on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): unknown }) => void): unknown
}
type BrowserViewWebPreferences = {
  partition: string
  sandbox: boolean
  contextIsolation: boolean
  nodeIntegration: boolean
  backgroundThrottling: boolean
}

export const browserSessionPartition = 'persist:browser'

/** The slice of Electron's `session` module that clearing browsing data uses. */
export type BrowserSessionModule = {
  fromPartition: (partition: string) => { clearStorageData: () => Promise<void>; clearCache: () => Promise<void> }
}

/** PV2: cookies, browser storage, IndexedDB and the HTTP cache of the browser's own partition. */
export async function clearBrowserSessionData(sessionModule: BrowserSessionModule): Promise<void> {
  const browserSession = sessionModule.fromPartition(browserSessionPartition)
  await browserSession.clearStorageData()
  await browserSession.clearCache()
}

export function browserViewWebPreferences(): BrowserViewWebPreferences {
  // Untrusted web content: Chromium sandbox, no node integration, and no
  // preload script — the page gets zero IPC surface into the app.
  return {
    partition: browserSessionPartition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    backgroundThrottling: true,
  }
}

/**
 * The app window's web preferences (SEC-1: the renderer is untrusted): the Chromium sandbox
 * and context isolation on, no Node integration, no `<webview>`, and repeated dialogs
 * suppressible (SC5: set explicitly, never left to Electron's defaults); the preload's
 * contextBridge API is its only way into main. Developer tools exist only unpackaged (SM5).
 */
export function appWindowWebPreferences(preload: string, build: { isPackaged: boolean }) {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
    safeDialogs: true,
    devTools: !build.isPackaged,
    // MB-1: a hidden or minimized window is throttled like any page (timers about once a
    // second, rAF and CSS animations stopped); the 60 s scheduler tick still fires, and a tick
    // missed in App Nap or sleep is caught by routineWake and the run-once-on-wake policy.
    backgroundThrottling: true,
  } as const
}

/**
 * What the app renderer may use besides the microphone (W4): notifications and its own copy and
 * paste. `fullscreen` and `pointerLock` stay refused: no panel calls requestFullscreen or
 * requestPointerLock (an eslint no-restricted-properties rule keeps it so), and the window's full
 * screen is native, not this permission.
 */
const appRendererPermissions = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write'])

/**
 * The app session's permission decision (W4). Electron grants every request a session has no
 * handler for, so the app's default session answers each one: only the app's own top-level
 * page may record audio (dictation, transcription), show notifications and use the clipboard; only
 * the open capture window (CAM-3) may use the camera, so a compromised workspace renderer cannot
 * open the camera once the user has granted the camera. Screen capture, geolocation, MIDI, HID, serial, USB and everything else
 * are refused, and so is any request from a frame or another origin.
 */
function appSessionPermissionAllowed(
  permission: string,
  request: { url: string | undefined; isMainFrame: boolean | undefined; mediaTypes: readonly unknown[] },
  origin: AppOrigin,
  fromCaptureWindow: boolean,
): boolean {
  if (request.isMainFrame === false || !isAppRendererOrigin(request.url, origin)) return false
  if (permission === 'media') return request.mediaTypes.length > 0 && request.mediaTypes.every((type) => type === 'audio' || (type === 'video' && fromCaptureWindow))
  return appRendererPermissions.has(permission)
}

/** Installs `appSessionPermissionAllowed` on the app window's session (session.defaultSession). */
export function installAppSessionPolicy(session: PermissionSession, appOrigin: () => AppOrigin, captureWebContentsId: () => number | null = () => null) {
  const isCapture = (webContents: unknown) => {
    const id = captureWebContentsId()
    return id !== null && (webContents as { id?: number } | null)?.id === id
  }
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = (details as { mediaTypes?: unknown }).mediaTypes
    callback(appSessionPermissionAllowed(permission, { url: details.requestingUrl, isMainFrame: details.isMainFrame, mediaTypes: Array.isArray(mediaTypes) ? mediaTypes : [] }, appOrigin(), isCapture(webContents)))
  })
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    appSessionPermissionAllowed(permission, { url: details?.requestingUrl || requestingOrigin, isMainFrame: details?.isMainFrame, mediaTypes: details?.mediaType ? [details.mediaType] : [] }, appOrigin(), isCapture(webContents)))
  session.setDevicePermissionHandler(() => false)
}

/**
 * A network-only session (the tracker relay, component downloads: electron/fetchOnlySession.ts)
 * renders nothing, so it grants nothing (W4): every permission request and check and every
 * device is denied and any download is cancelled. Electron grants whatever a session has no
 * handler for, so a session made only for `fetch` still gets the handlers.
 */
export function installFetchOnlySessionPolicy<S extends PolicySession>(session: S): S {
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.setDevicePermissionHandler(() => false)
  session.on('will-download', (_event, item) => item.cancel())
  return session
}

export type BrowserMediaType = 'audio' | 'video'

type BrowserMediaPromptRequest = {
  origin: string
  mediaTypes: BrowserMediaType[]
  webContents: unknown
}

type BrowserDownloadResult = {
  state: 'completed' | 'cancelled' | 'interrupted'
  path: string
  url: string
  filename: string
}

export type BrowserSessionPolicyDeps = {
  /** Asks the user whether `origin` may use the camera/microphone. */
  promptForMedia: (request: BrowserMediaPromptRequest) => Promise<boolean>
  downloadsDir: () => string
  onDownloadDone?: (result: BrowserDownloadResult) => void
  /** Marks a completed download quarantined (electron/downloadQuarantine.ts) before it is reported. */
  quarantine?: (path: string) => Promise<void>
  /** Told when a completed download could not be quarantined. */
  onQuarantineFailed?: (path: string, error: unknown) => void
  pathExists?: (path: string) => boolean
  now?: () => number
}

/** How many downloads one site may save without asking, and in what window (SC8). */
const browserDownloadBurst = { limit: 3, windowMs: 10_000 }

/**
 * Per-origin download burst limit (SC8): an origin saves `limit` downloads per `windowMs`
 * straight to Downloads (the Safari/Chrome default); more than that in the window and each
 * further one asks. Only downloads saved without asking count.
 */
function createDownloadBurstLimit(now: () => number = Date.now, burst = browserDownloadBurst) {
  const saved = new Map<string, number[]>()
  return (origin: string): boolean => {
    const at = now()
    const recent = (saved.get(origin) ?? []).filter((time) => at - time < burst.windowMs)
    const allowed = recent.length < burst.limit
    saved.set(origin, allowed ? [...recent, at] : recent)
    return allowed
  }
}

function originOf(url: string | undefined): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return parsed.origin === 'null' ? '' : parsed.origin
  } catch {
    // best-effort: a page URL that does not parse has no origin
    return ''
  }
}

function mediaTypesOf(details: unknown): BrowserMediaType[] {
  const raw = (details as { mediaTypes?: unknown })?.mediaTypes
  if (!Array.isArray(raw)) return []
  return raw.filter((type): type is BrowserMediaType => type === 'audio' || type === 'video')
}

function safeDownloadFilename(filename: string): string {
  const name = [...basename(slashPath(filename))]
    .filter((char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f)
    .join('')
    .replace(/^\.+/, '')
    .trim()
  return name || 'download'
}

function uniqueDownloadPath(dir: string, filename: string, pathExists: (path: string) => boolean = existsSync): string {
  const safe = safeDownloadFilename(filename)
  const extension = extname(safe)
  const stem = extension ? safe.slice(0, -extension.length) : safe
  let candidate = joinUnderPath(dir, safe)
  for (let index = 1; pathExists(candidate) && index < 10_000; index += 1) {
    candidate = joinUnderPath(dir, `${stem} (${index})${extension}`)
  }
  return candidate
}

export function installBrowserSessionPolicy(session: PolicySession, deps: BrowserSessionPolicyDeps) {
  // origin -> media type -> user's answer, for this app session.
  const mediaDecisions = new Map<string, Map<BrowserMediaType, boolean>>()
  const pathExists = deps.pathExists ?? existsSync

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission !== 'media') {
      callback(false)
      return
    }
    const origin = originOf(details.requestingUrl)
    const mediaTypes = mediaTypesOf(details)
    if (!origin || mediaTypes.length === 0) {
      callback(false)
      return
    }
    const known = mediaDecisions.get(origin)
    if (known && mediaTypes.every((type) => known.has(type))) {
      callback(mediaTypes.every((type) => known.get(type) === true))
      return
    }
    void (async () => {
      const allowed = await deps.promptForMedia({ origin, mediaTypes, webContents })
        // best-effort: a media prompt that fails is not permission
        .catch(() => false)
      const decisions = mediaDecisions.get(origin) ?? new Map<BrowserMediaType, boolean>()
      for (const type of mediaTypes) decisions.set(type, allowed)
      mediaDecisions.set(origin, decisions)
      callback(allowed)
    })()
  })

  session.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    if (permission !== 'media') return false
    const type = details?.mediaType
    if (type !== 'audio' && type !== 'video') return false
    return mediaDecisions.get(originOf(requestingOrigin))?.get(type) === true
  })

  session.setDevicePermissionHandler(() => false)

  const withinBurst = createDownloadBurstLimit(deps.now)
  session.on('will-download', (_event, item, webContents) => {
    const filename = safeDownloadFilename(item.getFilename())
    let path: string
    try {
      path = uniqueDownloadPath(deps.downloadsDir(), filename, pathExists)
    } catch {
      item.cancel()
      return
    }
    const origin = originOf(webContents?.getURL()) || originOf(item.getURL()) || 'this page'
    if (withinBurst(origin)) item.setSavePath(path)
    // Past the burst: no save path, so Electron shows the save panel (here pre-filled) and the
    // user saves or cancels it.
    else item.setSaveDialogOptions({ title: 'Save Download', message: `${origin} is downloading several files. Save ${filename}?`, defaultPath: path })
    item.once('done', (_doneEvent, state) => {
      const savedPath = item.getSavePath() || path
      const marked = state === 'completed' && deps.quarantine ? deps.quarantine(savedPath) : Promise.resolve()
      void (async () => {
        await marked
          .catch((error: unknown) => deps.onQuarantineFailed?.(savedPath, error))
        return deps.onDownloadDone?.({ state, path: savedPath, url: item.getURL(), filename })
      })()
    })
  })
}

export function installBrowserWindowOpenPolicy(
  contents: PolicyWebContents,
  handlers: { onNavigationBlocked: (url: string) => void },
) {
  contents.setWindowOpenHandler(({ url }) => {
    const safeUrl = sanitizeBrowserNavigationUrl(url)
    // best-effort: a window open that fails to load does not throw into Electron
    if (safeUrl) void contents.loadURL(safeUrl).catch(() => undefined)
    else handlers.onNavigationBlocked(url)
    return { action: 'deny' }
  })
}

/** App-wide: no web contents (app renderer or browser view) may attach a `<webview>`. */
export function hardenCreatedWebContents(app: PolicyApp) {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (attachEvent) => {
      attachEvent.preventDefault()
    })
  })
}
