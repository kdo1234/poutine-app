/**
 * Remote image downloads for notes (SEC-2) run here in main, never in the renderer, whose
 * CSP forbids remote loads. The renderer asks only when an image is inserted or the user
 * presses Load image (src/services/remoteImageCache.ts); it re-encodes the bytes and caches
 * them in the vault. The rules are src/domain/remoteImageFetch.ts:
 *   - https only, no user info, never a loopback / private / link-local / `.local` host, for
 *     the URL of every hop and for the address its name resolves to (DNS rebinding);
 *   - GET with no cookies or referrer, at most remoteImageMaxRedirects redirects, one timeout
 *     for the whole exchange, the body capped at remoteImageMaxBytes;
 *   - the body must be a raster image by its own bytes (never SVG or HTML).
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns'
import { request as httpsRequest } from 'node:https'
import type { IncomingMessage } from 'node:http'
import {
  isBlockedRemoteImageHost,
  remoteImageMaxBytes,
  remoteImageMaxRedirects,
  remoteImageFailure,
  remoteImageTimeoutMs,
  remoteImageUrlRejection,
  sniffRemoteImageMime,
  type RemoteImageFetchFailure,
  type RemoteImageFetchResult,
} from '../src/domain/remoteImageFetch'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

class BlockedAddressError extends Error {}

/** dns.lookup that refuses an answer on this device or its network. */
export function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback) {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '')
    const list = addresses
    const [first] = list
    if (!first || list.some((entry) => isBlockedRemoteImageHost(entry.address))) {
      return callback(new BlockedAddressError(`Blocked address for ${hostname}`), '')
    }
    if (options.all) return callback(null, list)
    return callback(null, first.address, first.family)
  })
}

type Hop =
  | { kind: 'redirect'; location: string; status: number }
  | { kind: 'body'; status: number; bytes: Uint8Array }
  | { kind: 'failure'; reason: RemoteImageFetchFailure; status?: number }

export type RemoteImageHttpGet = (url: string, signal: AbortSignal) => Promise<Hop>

function nodeHttpsGet(url: string, signal: AbortSignal): Promise<Hop> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (hop: Hop) => {
      if (settled) return
      settled = true
      resolve(hop)
    }
    const request = httpsRequest(url, {
      method: 'GET',
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1', 'User-Agent': 'Poutine' },
      lookup: guardedLookup,
      signal,
    }, (response: IncomingMessage) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400) {
        const location = response.headers.location
        response.resume()
        finish(location ? { kind: 'redirect', location, status } : { kind: 'failure', reason: 'http-error', status })
        return
      }
      if (status < 200 || status >= 300) {
        response.resume()
        finish({ kind: 'failure', reason: 'http-error', status })
        return
      }
      if (Number(response.headers['content-length'] ?? 0) > remoteImageMaxBytes) {
        request.destroy()
        finish({ kind: 'failure', reason: 'too-large', status })
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += Buffer.byteLength(chunk)
        if (size > remoteImageMaxBytes) {
          request.destroy()
          finish({ kind: 'failure', reason: 'too-large', status })
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish({ kind: 'body', status, bytes: new Uint8Array(Buffer.concat(chunks)) }))
      response.on('error', () => finish({ kind: 'failure', reason: signal.aborted ? 'timeout' : 'network', status }))
    })
    request.on('error', (error) => {
      if (signal.aborted) return finish({ kind: 'failure', reason: 'timeout' })
      finish({ kind: 'failure', reason: error instanceof BlockedAddressError ? 'private-host' : 'network' })
    })
    request.end()
  })
}

/** Downloads one remote image under the rules above. */
export async function fetchRemoteImage(rawUrl: string, httpGet: RemoteImageHttpGet = nodeHttpsGet, timeoutMs = remoteImageTimeoutMs): Promise<RemoteImageFetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let url = rawUrl.trim()
    for (let hop = 0; hop <= remoteImageMaxRedirects; hop += 1) {
      const rejection = remoteImageUrlRejection(url)
      if (rejection) return remoteImageFailure(rejection)
      const result = await httpGet(url, controller.signal)
      if (controller.signal.aborted) return { ok: false, reason: 'timeout' }
      if (result.kind === 'failure') return remoteImageFailure(result.reason, result.status)
      if (result.kind === 'redirect') {
        try {
          url = new URL(result.location, url).href
        } catch {
          return { ok: false, reason: 'invalid-url' }
        }
        continue
      }
      const mimeType = sniffRemoteImageMime(result.bytes)
      return mimeType ? { ok: true, bytes: result.bytes, mimeType } : { ok: false, reason: 'not-image', status: result.status }
    }
    return { ok: false, reason: 'too-many-redirects' }
  } finally {
    clearTimeout(timer)
  }
}

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export function registerRemoteImageIpc(ipc: IpcLike, httpGet?: RemoteImageHttpGet) {
  ipc.handle('remoteImage:fetch', async (_event, url: unknown): Promise<RemoteImageFetchResult> => {
    if (typeof url !== 'string' || url.length > 8192) return { ok: false, reason: 'invalid-url' }
    return fetchRemoteImage(url, httpGet)
  })
}
