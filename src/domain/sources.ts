import { trimTrailingUrlSlash } from './baseUrl'
import { idSafePart } from './ids'
import { fnv1a32Hex } from './fnv1a'
import { objectAssetRelativeDirs } from './objectAssetPaths'
import type { SourceRecord } from './types'
import { kindNewLabel } from './kindLabels'
import { objectTitleLine } from './objectTitles'
import { bytesToHex } from './bytesToHex'

export function canonicalizeSourceUri(uri: string) {
  const trimmed = uri.trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    url.protocol = url.protocol.toLowerCase()
    url.hostname = url.hostname.toLowerCase()
    if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) url.port = ''
    if (url.pathname !== '/') url.pathname = trimTrailingUrlSlash(url.pathname) || '/'
    const removableParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid']
    removableParams.forEach((key) => url.searchParams.delete(key))
    url.searchParams.sort()
    return url.toString()
  } catch {
    // best-effort: a source that is not a URL is kept as typed
    return trimmed
  }
}

/** The host of a web page address. A `file:` or `javascript:` page, or text that is no address, says so (FR15). */
function webSourceHost(canonicalUri: string): string {
  let url: URL
  try {
    url = new URL(canonicalUri)
  } catch {
    throw new Error('That is not a web page address. Use a full link that starts with https:// or http://.')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    throw new Error(`Only web pages (https:// or http://) can be clipped, not ${url.protocol} addresses.`)
  }
  return url.hostname.replace(/^www\./u, '')
}

export function sourceIdForWebUri(uri: string) {
  const canonicalUri = canonicalizeSourceUri(uri)
  if (!canonicalUri) throw new Error('Source URI is required.')
  const host = webSourceHost(canonicalUri)
  return `source_${idSafePart(host)}_${fnv1a32Hex(canonicalUri)}`
}

export function sourceIdForPdfHash(contentHash: string) {
  const hash = contentHash.trim().toLowerCase().replace(/[^a-f0-9]/gu, '')
  if (hash.length < 8) throw new Error('PDF content hash must contain at least 8 hex characters.')
  return `source_pdf_${hash.slice(0, 8)}`
}

/**
 * F11: a clip without a URL (a selection only) is identified by its content: the same text
 * clipped again finds the same source.
 */
export function sourceIdForClipContent(contentHash: string) {
  const hash = contentHash.trim().toLowerCase().replace(/[^a-f0-9]/gu, '')
  if (hash.length < 12) throw new Error('Clip content hash must contain at least 12 hex characters.')
  return `source_clip_${hash.slice(0, 12)}`
}

export function sourceAssetRoot(sourceId: string) {
  const [folder = ''] = objectAssetRelativeDirs('source', sourceId)
  return folder
}

export function sourceDisplayTitle(source: Pick<SourceRecord, 'name'> & Partial<Pick<SourceRecord, 'uri' | 'originalFileName'>>) {
  return objectTitleLine('source', { id: '', ...source }) || kindNewLabel('source')
}

export async function sha256Hex(bytes: Uint8Array | string) {
  const input = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input.slice().buffer)
  return bytesToHex(new Uint8Array(digest))
}

