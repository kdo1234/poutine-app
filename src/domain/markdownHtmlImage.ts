/**
 * Inert parsing for raw `<img …>` HTML found in note markdown.
 *
 * MDXEditor's stock html-image import visitor assigns the raw HTML to
 * `innerHTML` of an element owned by the live document, which makes the
 * browser parse and *activate* it: `<img src=x onerror=…>` runs script in the
 * privileged renderer. Notes are synced/imported content, so they are
 * untrusted. This module parses with `DOMParser` (an inert document: no
 * resource loads, no event handlers, no script) and copies only an allowlisted
 * set of attributes.
 */

export type HtmlImageAttributes = {
  src: string
  altText: string
  title: string
  width?: number
  height?: number
}

const schemePattern = /^([a-z][a-z0-9+.-]*):/iu
const safeDataImagePattern = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/iu

/**
 * Allowlist for image sources that come from note content: http(s), inline
 * `data:image/*`, and scheme-less relative vault paths (the editor stores note
 * images as bare file names). Everything else (javascript:, file:, blob:,
 * protocol-relative `//host`, custom schemes) becomes an empty string.
 */
export function safeMarkdownImageSource(raw: string | null | undefined): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  // The URL parser drops tabs/newlines/control characters, so "java\nscript:" is still javascript:.
  // eslint-disable-next-line no-control-regex
  const compact = value.replace(/[\u0000-\u001f\u007f\s]+/gu, '')
  const scheme = schemePattern.exec(compact)?.[1]?.toLowerCase()
  if (scheme) {
    if (scheme === 'http' || scheme === 'https') return value
    if (scheme === 'data' && safeDataImagePattern.test(compact)) return value
    return ''
  }
  if (compact.startsWith('//') || compact.startsWith('\\\\') || compact.startsWith('/\\') || compact.startsWith('\\/')) return ''
  return value
}

/** True when the source is an http(s) URL the note should show as a link, not load (SEC-2). */
export function isRemoteMarkdownImageUrl(raw: string | null | undefined): boolean {
  const kept = safeMarkdownImageSource(raw)
  if (!kept) return false
  // eslint-disable-next-line no-control-regex
  const compact = kept.replace(/[\u0000-\u001f\u007f\s]+/gu, '')
  return /^https?:\/\//iu.test(compact)
}

function dimension(value: string | null): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

/** True when an mdast `html` node value is a raw `<img …>` tag (same test MDXEditor uses). */
export function isHtmlImageMarkup(value: unknown): value is string {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('<img')
}

/**
 * Parse the first `<img>` in an HTML fragment without touching the live
 * document. Returns null when there is no image element.
 */
export function parseHtmlImageMarkup(html: string): HtmlImageAttributes | null {
  if (typeof DOMParser === 'undefined') return null
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const img = parsed.querySelector('img')
  if (!img) return null
  return {
    src: safeMarkdownImageSource(img.getAttribute('src')),
    altText: img.getAttribute('alt') ?? '',
    title: img.getAttribute('title') ?? '',
    width: dimension(img.getAttribute('width')),
    height: dimension(img.getAttribute('height')),
  }
}

/**
 * The remote image addresses a note's markdown names (`![alt](https://…)`, `<img src="https://…">`),
 * once each, in order: what the remote image cache downloads when they are inserted (SEC-2).
 */
export function remoteMarkdownImageUrls(markdown: string): string[] {
  const urls: string[] = []
  const add = (raw: string | undefined) => {
    const url = raw?.trim() ?? ''
    if (url && isRemoteMarkdownImageUrl(url) && !urls.includes(url)) urls.push(url)
  }
  for (const match of markdown.matchAll(/!\[(?:[^\]\\]|\\.)*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/gu)) add(match[1] ?? match[2])
  for (const match of markdown.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) add(match[1] ?? match[2])
  return urls
}
