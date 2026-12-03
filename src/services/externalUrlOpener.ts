import { safeExternalUrl } from '../domain/safeExternalUrl'

/**
 * The one renderer call that opens a link outside the app (SEC-2). The URL passes the shared
 * allowlist (`safeExternalUrl`) first; it then opens as a new window, which the app never creates:
 * Electron's window-open handler hands an http(s) URL to `shell.openExternal` and a `poutine:` URL
 * to the app's link handler (`externalOpenTargetFor` in electron/navigationGuard.ts), and the iOS
 * web view's navigation policy sends it to the system (`WebViewNavigationPolicy`). The app window
 * itself never navigates. Returns whether the URL was handed on.
 */
export function openExternalUrl(raw: unknown): boolean {
  const url = safeExternalUrl(raw)
  if (!url) return false
  window.open(url, '_blank', 'noopener,noreferrer')
  return true
}
