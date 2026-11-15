/**
 * The vault's cache of remote images (SEC-2). A note keeps the image's address
 * (`![alt](https://…)`), but the app never loads it: when the image is inserted, or when the
 * user presses Load image, native code downloads it once (`corePlatformApi()?.fetchRemoteImage`,
 * rules in src/domain/remoteImageFetch.ts), the editor re-encodes it, and it is written here:
 * `web-images/<sha256 of the address>.<ext>`. The folder syncs with the vault, so every
 * device shows the cached copy without downloading it again, and a note shows its remote
 * image only from here. Files are named by the address, so two devices caching one image
 * write the same file.
 *
 * The index (address hash → file) is kept in memory, so the editor's import can ask
 * synchronously whether an address is cached. It never lists or walks the vault: when a note
 * opens, `findCachedRemoteImages` checks only the files its own image addresses would have.
 */
import { createChangeSignal } from '../domain/externalStore'
import { corePlatformApi } from '../platform/platformApi'
import { remoteImageFailureMessage, remoteImageUrlRejection, sniffRemoteImageMime } from '../domain/remoteImageFetch'
import { isRemoteMarkdownImageUrl } from '../domain/markdownHtmlImage'
import { sha256Bytes } from '../domain/sha256'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { vaultWriteCoordinatorFor } from './vaultWriteCoordinatorRegistry'
import { bytesToHex } from '../domain/bytesToHex'

export const remoteImageCacheRelativeDir = 'web-images'

type VaultIndex = { files: Map<string, string>; checked: Set<string> }

/** The extensions a cached file can have: what the canvas encoders return (WebP, or PNG on iOS; JPEG). */
const cachedExtensions = ['webp', 'png', 'jpg'] as const

const indexes = new Map<string, VaultIndex>()
const inFlight = new Map<string, Promise<string>>()
const changes = createChangeSignal()
let version = 0

function notify() {
  version += 1
  changes.notify()
}

function hex(bytes: Uint8Array) {
  return bytesToHex(bytes)
}

/** The cache key of an image address: the SHA-256 of the trimmed address, in hex. */
export function remoteImageCacheKey(url: string): string {
  return hex(sha256Bytes(url.trim()))
}

function cacheDir(vaultPath: string) {
  return joinVaultPath(vaultPath, remoteImageCacheRelativeDir)
}

function indexFor(vaultPath: string): VaultIndex {
  let index = indexes.get(vaultPath)
  if (!index) {
    index = { files: new Map(), checked: new Set() }
    indexes.set(vaultPath, index)
  }
  return index
}

/**
 * Looks up the cached files of these image addresses (the ones an opened note names), each
 * address once per session: one `fileExists` per possible extension, never a folder listing.
 * Listeners hear when the index gains a file, and the editor shows those images.
 */
export async function findCachedRemoteImages(vaultPath: string, urls: readonly string[]): Promise<void> {
  const fileExists = corePlatformApi()?.fileExists
  if (!fileExists || !vaultPath) return
  const index = indexFor(vaultPath)
  let changed = false
  for (const url of urls) {
    const key = remoteImageCacheKey(url)
    if (index.files.has(key) || index.checked.has(key)) continue
    index.checked.add(key)
    for (const extension of cachedExtensions) {
      const name = `${key}.${extension}`
      // best-effort: a cache file that cannot be stated is absent
      if (await fileExists(joinVaultPath(cacheDir(vaultPath), name)).catch(() => false)) {
        index.files.set(key, name)
        changed = true
        break
      }
    }
  }
  if (changed) notify()
}

/** The cached file of an image address (absolute path), or '' when it is not cached. */
export function cachedRemoteImagePath(vaultPath: string, url: string): string {
  const name = indexes.get(vaultPath)?.files.get(remoteImageCacheKey(url))
  return name ? joinVaultPath(cacheDir(vaultPath), name) : ''
}

export function isRemoteImageCached(vaultPath: string, url: string): boolean {
  return Boolean(cachedRemoteImagePath(vaultPath, url))
}

export type RemoteImageEncoder = (bytes: Uint8Array, mimeType: string) => Promise<{ bytes: Uint8Array; extension: string }>

/**
 * Downloads, re-encodes and caches one image address; resolves to the cached file's path.
 * Throws with a message for the user when the address is refused or the download fails.
 */
export function cacheRemoteImage(vaultPath: string, url: string, encode: RemoteImageEncoder): Promise<string> {
  const cached = cachedRemoteImagePath(vaultPath, url)
  if (cached) return Promise.resolve(cached)
  const key = `${vaultPath}\u0000${remoteImageCacheKey(url)}`
  const pending = inFlight.get(key)
  if (pending) return pending
  const job = (async () => {
    try {
      return await downloadIntoCache(vaultPath, url, encode)
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, job)
  return job
}

async function downloadIntoCache(vaultPath: string, url: string, encode: RemoteImageEncoder): Promise<string> {
  const rejection = remoteImageUrlRejection(url)
  if (rejection) throw new Error(remoteImageFailureMessage(rejection))
  const fetchRemoteImage = corePlatformApi()?.fetchRemoteImage
  if (!fetchRemoteImage) throw new Error('This device cannot download images.')
  const result = await fetchRemoteImage(url.trim())
  if (!result.ok) throw new Error(remoteImageFailureMessage(result.reason, result.status))
  return storeRemoteImage(vaultPath, url, result.bytes, result.mimeType, encode)
}

/**
 * Caches an image the browser already handed over with its address (a drag or a copy from a
 * web page carries both): the bytes are stored under the address, so nothing is downloaded.
 * The bytes must be a raster image by their own signature, like a download's.
 */
export async function cacheRemoteImageBytes(vaultPath: string, url: string, bytes: Uint8Array, encode: RemoteImageEncoder): Promise<string> {
  const cached = cachedRemoteImagePath(vaultPath, url)
  if (cached) return cached
  if (!isRemoteMarkdownImageUrl(url)) throw new Error(remoteImageFailureMessage('invalid-url'))
  const mimeType = sniffRemoteImageMime(bytes)
  if (!mimeType) throw new Error(remoteImageFailureMessage('not-image'))
  return storeRemoteImage(vaultPath, url, bytes, mimeType, encode)
}

async function storeRemoteImage(vaultPath: string, url: string, bytes: Uint8Array, mimeType: string, encode: RemoteImageEncoder): Promise<string> {
  const encoded = await encode(bytes, mimeType)
  const name = `${remoteImageCacheKey(url)}.${encoded.extension}`
  const path = joinVaultPath(cacheDir(vaultPath), name)
  // Asset bytes are write-coordinator jobs, like every vault write (STORE-9).
  await vaultWriteCoordinatorFor(vaultPath).writeVaultFile(vaultPath, path, encoded.bytes)
  indexFor(vaultPath).files.set(remoteImageCacheKey(url), name)
  notify()
  return path
}

/** For useSyncExternalStore: a number that changes whenever an index gains a file. */
export function subscribeRemoteImageCache(listener: () => void) {
  return changes.subscribe(listener)
}

export function remoteImageCacheVersion() {
  return version
}

/** Tests only: forget every index. */
export function resetRemoteImageCacheForTests() {
  indexes.clear()
  inFlight.clear()
  version = 0
}
