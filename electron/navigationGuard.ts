/**
 * App-window navigation guard (SEC-1, SEC-2). The app's own renderer windows — created by `createWindow` in
 * electron/main.ts — must never navigate in-window to, or open a second
 * window for, anything but the app's own renderer surface:
 *   - dev: the Vite dev server origin (`ELECTRON_RENDERER_URL`)
 *   - built: `app://poutine/index.html` (electron/appProtocol.ts)
 *
 * This is NOT the in-app browser panel's policy — that WebContentsView loads
 * arbitrary untrusted web pages on purpose and keeps its own rules
 * (`browserSessionPolicy.ts`'s `installBrowserWindowOpenPolicy` plus the
 * `will-navigate` handler wired in `electron/main.ts`'s browser host code).
 * This module only ever gets installed on an app `BrowserWindow`'s own
 * webContents.
 *
 * Behavior:
 *   - `will-navigate` / `will-redirect` (in-window navigation): allowed only
 *     when the target is the app's own origin/file; everything else —
 *     another http(s) page, a `poutine://` link, `javascript:`, `data:`, any
 *     `file:` URL, another app:// path, unparseable input — is denied.
 *   - `setWindowOpenHandler` (window.open / target=_blank / middle-click):
 *     never creates a second BrowserWindow. A validated http(s) URL is
 *     handed to the system browser (`shell.openExternal`); a `poutine://`
 *     URL is handed to the app's existing link handler by the same route an
 *     external `poutine://` link already uses — the OS re-dispatches it back
 *     into this app via `app.on('open-url', ...)` because the app registers
 *     itself as the `poutine:` protocol's handler (see electron/main.ts).
 *     Everything else is just denied — nothing opens.
 *   - `will-frame-navigate` (subframes only): an iframe in the app window may
 *     only load an app-made blob: URL (the attachment PDF preview), Chromium's
 *     built-in PDF viewer, or about:blank/about:srcdoc. Any other app file is
 *     denied, and an opaque-origin blob: URL (`blob:null/…`) is denied.
 *   - WebRTC IP handling is `disable_non_proxied_udp` on app windows.
 *
 * Only Electron *types* are declared structurally (mirrors
 * browserSessionPolicy.ts) so the policy functions are unit-testable in node
 * without pulling in the `electron` module.
 */
import { sanitizeBrowserNavigationUrl } from '../src/domain/browserAddress'

export type AppOrigin = {
  /** Vite dev server origin (e.g. "http://localhost:5173"); null in built apps. */
  devServerOrigin: string | null
  /** The built renderer's origin, `app://poutine` (electron/appProtocol.ts). */
  appOrigin: string
}

const appEntryPaths = new Set(['/', '/index.html'])

/** Whether `rawUrl` (a URL or a bare origin) is on the app renderer's own origin: app://poutine, or the dev server in dev. */
export function isAppRendererOrigin(rawUrl: unknown, origin: AppOrigin): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    // best-effort: a URL that does not parse is not allowed
    return false
  }
  const schemeHost = schemeHostOf(parsed)
  return schemeHost === origin.appOrigin || (origin.devServerOrigin !== null && schemeHost === origin.devServerOrigin)
}

/** `scheme://host[:port]` — Node's URL reports `origin` "null" for a custom scheme like app:. */
function schemeHostOf(parsed: URL): string {
  return `${parsed.protocol}//${parsed.host}`
}

/**
 * Pure policy: is `rawUrl` the app's own renderer surface — the only target
 * allowed to load in the app window itself. Everything else (an arbitrary
 * http/https page, a `poutine://` deep link, `javascript:`, `data:`, any
 * `file:` URL, another app:// path, or unparseable input) returns false.
 *
 * Query/hash differences on an otherwise-matching URL are ignored (both the
 * dev-origin and app-origin checks compare origin/path only), so
 * client-side routing within the app's own page is unaffected.
 */
export function isAppOwnNavigationTarget(rawUrl: unknown, origin: AppOrigin): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    // best-effort: a URL that does not parse is not allowed
    return false
  }
  if (origin.devServerOrigin) {
    try {
      if (parsed.origin === new URL(origin.devServerOrigin).origin) return true
    } catch {
      // best-effort: malformed dev-origin config; fall through to the packaged-file check
    }
  }
  return schemeHostOf(parsed) === origin.appOrigin && appEntryPaths.has(parsed.pathname)
}

/** Chromium's built-in PDF viewer extension (renders the attachment PDF preview). */
const chromiumPdfViewerOrigin = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'

function isAppMadeBlobUrl(parsed: URL, origin: AppOrigin): boolean {
  let inner: string
  try {
    inner = schemeHostOf(new URL(parsed.href.slice('blob:'.length)))
  } catch {
    // best-effort: a blob URL that does not parse is not allowed
    return false
  }
  if (inner === origin.appOrigin) return true
  if (!origin.devServerOrigin) return false
  try {
    return inner === new URL(origin.devServerOrigin).origin
  } catch {
    // best-effort: a dev origin that does not parse is not this blob
    return false
  }
}


/**
 * Pure policy: may a subframe of the app window navigate to `rawUrl`? Only
 * the app's own frame surfaces (see the module comment); everything else —
 * http(s) pages, other app files, data:, javascript:, opaque-origin blobs —
 * is denied.
 */
export function isAppFrameNavigationTarget(rawUrl: unknown, origin: AppOrigin): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  if (rawUrl === 'about:blank' || rawUrl === 'about:srcdoc') return true
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    // best-effort: a URL that does not parse is not allowed
    return false
  }
  if (parsed.protocol === 'blob:') return isAppMadeBlobUrl(parsed, origin)
  if (parsed.protocol === 'chrome-extension:') return parsed.origin === chromiumPdfViewerOrigin || rawUrl.startsWith(`${chromiumPdfViewerOrigin}/`)
  return false
}

export type ExternalOpenTarget =
  | { via: 'system-browser'; url: string }
  | { via: 'app-link'; url: string }

/**
 * Pure policy for a `setWindowOpenHandler` request: what, if anything,
 * should happen in place of a second BrowserWindow. A validated http(s) URL
 * goes to the system browser; a `poutine://` URL goes to the app's own link
 * handler. Returns null for everything else (`javascript:`, `data:`,
 * `file:`, an unparseable value) — the caller just denies it.
 */
export function externalOpenTargetFor(rawUrl: unknown): ExternalOpenTarget | null {
  const httpUrl = sanitizeBrowserNavigationUrl(rawUrl)
  if (httpUrl) return { via: 'system-browser', url: httpUrl }
  if (typeof rawUrl === 'string') {
    try {
      if (new URL(rawUrl).protocol === 'poutine:') return { via: 'app-link', url: rawUrl }
    } catch {
      // best-effort: a URL that does not parse is not an app link
      return null
    }
  }
  return null
}

type GuardFrame = { readonly origin: string; readonly parent: GuardFrame | null }
type FrameNavigateEvent = { url: string; isMainFrame: boolean; frame: GuardFrame | null; preventDefault(): void }

type GuardWebContents = {
  on(event: 'will-navigate' | 'will-redirect', listener: (event: { preventDefault(): void }, url: string) => void): unknown
  on(event: 'will-frame-navigate', listener: (event: FrameNavigateEvent) => void): unknown
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  setWebRTCIPHandlingPolicy(policy: 'disable_non_proxied_udp'): void
}

export type NavigationGuardDeps = {
  /** Opens a URL in the system's default handler for it (`shell.openExternal`). */
  openExternal: (url: string) => Promise<void> | void
}

/**
 * Wires the policy onto one app BrowserWindow's web contents. Call once per
 * window, right after creation.
 */
export function installNavigationGuard(contents: GuardWebContents, origin: AppOrigin, deps: NavigationGuardDeps) {
  const denyStrayInWindowNavigation = (event: { preventDefault(): void }, url: string) => {
    if (!isAppOwnNavigationTarget(url, origin)) event.preventDefault()
  }
  contents.on('will-navigate', denyStrayInWindowNavigation)
  contents.on('will-redirect', denyStrayInWindowNavigation)
  contents.on('will-frame-navigate', (event: FrameNavigateEvent) => {
    // The main frame is covered by will-navigate above.
    if (event.isMainFrame) return
    if (!isAppFrameNavigationTarget(event.url, origin)) event.preventDefault()
  })
  // Backstop for WebRTC (the CSP doesn't cover it):
  // no UDP that bypasses a proxy, so no STUN/TURN-over-UDP to arbitrary hosts.
  // The app itself uses no WebRTC.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(({ url }) => {
    const target = externalOpenTargetFor(url)
    if (target) {
      try {
        void deps.openExternal(target.url)
      } catch {
        // best-effort: a failed system-browser dispatch must not throw into Electron
      }
    }
    return { action: 'deny' }
  })
}
