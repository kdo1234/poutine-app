/**
 * The one URL allowlist for links the app opens or renders (SEC-2).
 *
 * A link's target comes from untrusted content (a note, a web clip, a synced
 * source record, a Learn pack, model output), and on iOS any scheme opens on
 * tap (`tel:`, another app's scheme, `javascript:` in some views). Every
 * `href={…}` and `window.open(…)` with a computed URL goes through
 * `safeExternalUrl` (the `poutine/no-raw-href` ESLint rule): only http(s)
 * without embedded credentials, `mailto:` and the app's own `poutine:` links
 * pass. The iOS WebView's navigation policy allows the same schemes
 * (`WebViewNavigationPolicy` in ios/PoutineMobileCore).
 */

const safeExternalUrlSchemes: readonly string[] = ['http:', 'https:', 'mailto:', 'poutine:']

/** The normalized URL when it may be opened or linked, else null. */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    // best-effort: text that is not a URL is not opened
    return null
  }
  if (!safeExternalUrlSchemes.includes(url.protocol)) return null
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    if (!url.hostname || url.username || url.password) return null
  }
  return url.href
}
