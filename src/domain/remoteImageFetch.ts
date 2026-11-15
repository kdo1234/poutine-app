/**
 * Remote image fetch policy (SEC-2): a note never loads a remote image itself. A remote
 * image is downloaded once, when it is inserted (or when the user asks with Load image),
 * by native code outside the web view (`electron/remoteImageIpc.ts` on the Mac, the
 * `PoutineRemoteImage` plugin on iOS over PoutineSyncCore `RemoteImageFetch`), then
 * re-encoded and cached in the vault (`src/services/remoteImageCache.ts`); the note shows
 * the cached copy. Both natives follow these rules; the URL cases are shared in
 * `shared/contracts/remote-image/url-policy.json`.
 *
 * - https only, no user info in the URL;
 * - never a host in the shared host-block table (`isBlockedRemoteImageHost`, generated from
 *   that JSON). The check does not resolve DNS: iOS cannot see the address before connecting.
 *   It runs again on every redirect hop and, on the Mac, on the address the name resolves to;
 * - at most `remoteImageMaxRedirects` redirects, `remoteImageTimeoutMs` for the whole
 *   exchange, `remoteImageMaxBytes` of body, no cookies;
 * - the body must be a raster image by its own bytes (`sniffRemoteImageMime`), never SVG.
 */

import { formatBytes } from './appLocale'
import { remoteImageMaxBytes } from './limits'
import { isBlockedRemoteImageHost } from './remoteImageHost.generated'

export { isBlockedRemoteImageHost, remoteImageMaxBytes }
export const remoteImageMaxRedirects = 3
export const remoteImageTimeoutMs = 20_000

export type RemoteImageUrlRejection = 'invalid-url' | 'not-https' | 'credentials' | 'private-host'

export type RemoteImageFetchFailure =
  | RemoteImageUrlRejection
  | 'too-many-redirects'
  | 'http-error'
  | 'not-image'
  | 'too-large'
  | 'timeout'
  | 'network'

export type RemoteImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif' | 'image/heic'

export type RemoteImageFetchResult =
  | { ok: true; bytes: Uint8Array; mimeType: RemoteImageMime }
  | { ok: false; reason: RemoteImageFetchFailure; status?: number }

/** A failed fetch: the reason is the closed RemoteImageFetchFailure union, the status the HTTP code when there was one. */
export function remoteImageFailure(reason: RemoteImageFetchFailure, status?: number): Extract<RemoteImageFetchResult, { ok: false }> {
  const answer: Extract<RemoteImageFetchResult, { ok: false }> = { ok: false, reason }
  if (status) answer.status = status
  return answer
}

const failureMessages: Record<RemoteImageFetchFailure, string> = {
  'invalid-url': 'That is not a valid image address.',
  'not-https': 'Only https image addresses can be downloaded.',
  credentials: 'An image address with a user name or password is not downloaded.',
  'private-host': 'Images on this device or its local network are not downloaded.',
  'too-many-redirects': 'The image address redirected too many times.',
  'http-error': 'The server did not return the image.',
  'not-image': 'The address is not a PNG, JPEG, GIF, WebP, AVIF or HEIC image.',
  'too-large': `The image is larger than ${formatBytes(remoteImageMaxBytes, 1)}.`,
  timeout: 'Downloading the image took too long.',
  network: 'The image could not be downloaded.',
}

export function remoteImageFailureMessage(reason: RemoteImageFetchFailure, status?: number): string {
  const message = failureMessages[reason]
  return reason === 'http-error' && status ? `${message} (HTTP ${status})` : message
}

/** Why `raw` may not be fetched as a remote image, or null when it may. */
export function remoteImageUrlRejection(raw: string): RemoteImageUrlRejection | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    // best-effort: text that is not a URL is the validation answer
    return 'invalid-url'
  }
  if (url.protocol !== 'https:') return url.protocol === 'http:' ? 'not-https' : 'invalid-url'
  if (url.username || url.password) return 'credentials'
  if (!url.hostname) return 'invalid-url'
  return isBlockedRemoteImageHost(url.hostname) ? 'private-host' : null
}

function startsWith(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false
  return prefix.every((value, index) => bytes[offset + index] === value)
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0))

/** The raster image type `bytes` are, by their own signature; null for anything else (SVG included). */
export function sniffRemoteImageMime(bytes: Uint8Array): RemoteImageMime | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif'
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp'
  if (startsWith(bytes, ascii('ftyp'), 4)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12))
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'image/heic'
  }
  return null
}
