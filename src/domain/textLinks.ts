import { safeExternalUrl } from './safeExternalUrl'

/**
 * Web addresses typed or pasted into plain text (a task name, a single-line or multi-line text
 * field). The stored text never changes: a span names where an address sits and the URL it opens.
 * `http://` and `https://` addresses and `www.` hosts (opened as https) are found; trailing
 * punctuation that ends a sentence is left out the way common linkifiers do, and a closing bracket
 * stays in the address only when the address opened it ("https://en.wikipedia.org/wiki/Foo_(bar)").
 * Every span's URL has passed `safeExternalUrl` and is http(s) (SEC-2): `javascript:`, `file:`,
 * `mailto:` and app-internal schemes never become links here.
 */
export type TextLinkSpan = {
  start: number
  end: number
  /** The text as written: no shortening. */
  text: string
  /** The http(s) URL a click opens. */
  href: string
}

const linkCandidatePattern = /(?:https?:\/\/|www\.)[^\s<>"'`]+/giu
const trailingPunctuation = new Set(['.', ',', ':', ';', '!', '?', '*', '_', '~', '\'', '"'])
const closingBrackets: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
const textLinkSchemes = new Set(['http:', 'https:'])

function countOf(text: string, char: string) {
  let count = 0
  for (const each of text) if (each === char) count += 1
  return count
}

/** The candidate without the sentence punctuation and unmatched closing brackets after it. */
function trimLinkEnd(candidate: string) {
  let end = candidate.length
  while (end > 0) {
    const last = candidate[end - 1] ?? ''
    const opening = closingBrackets[last]
    const body = candidate.slice(0, end)
    if (trailingPunctuation.has(last) || (opening && countOf(body, opening) < countOf(body, last))) end -= 1
    else break
  }
  return candidate.slice(0, end)
}

/** A word character or a dot before the match means it is part of a longer word ("awww.x", "a.www.x"). */
function startsMidWord(text: string, index: number) {
  return index > 0 && /[\p{L}\p{N}_.@/-]/u.test(text[index - 1] ?? '')
}

/** The http(s) URL the written address opens, or null when it may not be linked. */
export function textLinkHref(written: string): string | null {
  const absolute = /^www\./iu.test(written) ? `https://${written}` : written
  const safe = safeExternalUrl(absolute)
  if (!safe) return null
  return textLinkSchemes.has(new URL(safe).protocol) ? safe : null
}

/** The web addresses in `text`, in order. */
export function textLinkSpans(text: string): TextLinkSpan[] {
  const spans: TextLinkSpan[] = []
  for (const match of text.matchAll(linkCandidatePattern)) {
    const start = match.index
    if (startsMidWord(text, start)) continue
    const written = trimLinkEnd(match[0])
    if (/^(?:https?:\/\/|www\.)$/iu.test(written)) continue
    const href = textLinkHref(written)
    if (href) spans.push({ start, end: start + written.length, text: written, href })
  }
  return spans
}
