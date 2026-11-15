/**
 * Address-bar resolution and navigation scheme policy for the in-app browser
 * (docs/in-app-browser-design.md). Shared by the renderer panel chrome and
 * the Electron browser host, so the http/https-only rule is enforced with the
 * same logic on both sides of the IPC boundary.
 */
import { browserHistoryConsented } from './consents'

export const defaultBrowserSearchEngineUrl = 'https://duckduckgo.com/?q={query}'

/** Search runs only after the device setting is on. An absent or false setting does not touch the store. */
export async function browserHistorySearchGate<T>(
  settings: Record<string, unknown> | null | undefined,
  search: () => Promise<T> | T,
): Promise<{ ok: true; rows: T } | { ok: false; reason: 'consent-required' }> {
  if (!browserHistoryConsented(settings)) return { ok: false, reason: 'consent-required' }
  return { ok: true, rows: await search() }
}

/**
 * Returns a normalized http(s) URL when the value is allowed to load in the
 * embedded browser view, or null for every other scheme (file:, javascript:,
 * data:, about:, custom protocols) and for unparseable input.
 */
export function sanitizeBrowserNavigationUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    // best-effort: text that is not a URL is not opened
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname) return null
  return parsed.toString()
}

export type BrowserAddressResolution = {
  kind: 'url' | 'search'
  url: string
}

const domainLikePattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?(\/\S*)?$/i
const localhostPattern = /^localhost(:\d{1,5})?(\/\S*)?$/i
const ipv4Pattern = /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?(\/\S*)?$/

/**
 * Resolves raw address-bar input to a navigation target: explicit http(s)
 * URLs and domain-shaped input navigate directly; everything else (including
 * blocked schemes) becomes a search using the engine URL template. The
 * template uses `{query}` or `%s` as the query placeholder.
 */
export function resolveBrowserAddressInput(
  input: string,
  searchEngineUrl: string = defaultBrowserSearchEngineUrl,
): BrowserAddressResolution | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  const direct = sanitizeBrowserNavigationUrl(trimmed)
  if (direct) return { kind: 'url', url: direct }
  const hasWhitespace = /\s/.test(trimmed)
  if (!hasWhitespace && !/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed)
    && (domainLikePattern.test(trimmed) || localhostPattern.test(trimmed) || ipv4Pattern.test(trimmed))) {
    const upgraded = sanitizeBrowserNavigationUrl(`https://${trimmed}`)
    if (upgraded) return { kind: 'url', url: upgraded }
  }
  const searchUrl = webSearchUrl(trimmed, searchEngineUrl)
  return searchUrl ? { kind: 'search', url: searchUrl } : null
}

/**
 * The one owner of web search URLs (PV10, concern `web-search-url`): renders the engine template
 * (DuckDuckGo unless the setting names another) for a query; http(s) engines only.
 */
export function webSearchUrl(query: string, searchEngineUrl: string = defaultBrowserSearchEngineUrl): string | null {
  const template = searchEngineUrl.includes('{query}') || searchEngineUrl.includes('%s')
    ? searchEngineUrl
    : defaultBrowserSearchEngineUrl
  const rendered = template.replace('{query}', encodeURIComponent(query)).replace('%s', encodeURIComponent(query))
  return sanitizeBrowserNavigationUrl(rendered)
}
