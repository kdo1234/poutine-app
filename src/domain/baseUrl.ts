import { trimTrailingSlashes } from './trailingTrim.ts'
import { isMobileBuild } from './mobileBuild'

/**
 * The one base-URL normaliser (D1a). Trailing slashes go, and the scheme and host
 * are folded, so one endpoint is one key. Path case stays as written.
 */

/** Drop trailing slashes. A lone `/` becomes empty. */
export function trimTrailingUrlSlash(path: string): string {
  return trimTrailingSlashes(path)
}

/**
 * `raw`, or `fallback` when `raw` is blank. An absolute URL loses its trailing
 * slash, fragment and the case of its scheme and host. Anything else only loses
 * the trailing slash.
 */
export function normalizeBaseUrl(raw: string | null | undefined, fallback = ''): string {
  const text = (typeof raw === 'string' ? raw.trim() : '') || fallback.trim()
  if (!text) return ''
  try {
    const url = new URL(text)
    const path = trimTrailingUrlSlash(url.pathname)
    const pathname = path === '/' ? '' : path
    return `${url.protocol}//${url.host}${pathname}${url.search}`
  } catch {
    return trimTrailingUrlSlash(text)
  }
}

/** Origin plus path, no trailing slash and no query or fragment. */
export function urlOriginAndPath(url: URL): string {
  const path = trimTrailingUrlSlash(url.pathname)
  return `${url.origin}${path === '/' ? '' : path}`
}

/**
 * Why iOS refuses `raw`, or null. The iOS app has no App Transport Security exception, so it
 * loads https only; a plain-http address is refused with this message on iOS (SEC-1).
 * Desktop builds return null.
 */
export function iosPlainHttpProblem(raw: string | URL): string | null {
  if (!isMobileBuild()) return null
  let protocol: string
  try {
    protocol = (typeof raw === 'string' ? new URL(raw.trim()) : raw).protocol
  } catch {
    // best-effort: text that is not an address has its own validation answer
    return null
  }
  return protocol === 'http:' ? 'iOS only connects over https. Use an https:// address; plain http:// is not loaded on iPhone or iPad.' : null
}

/** Why `raw` can't be an Ollama base URL, or null: it must be http(s) with a host. A blank one means the default. */
export function ollamaBaseUrlProblem(raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    // best-effort: text that is not an address is the validation answer
    return 'Enter a full address, such as http://localhost:11434.'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The address must start with http:// or https://.'
  if (!url.hostname) return 'The address needs a host name.'
  return iosPlainHttpProblem(url)
}
