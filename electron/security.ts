import { formatBytes } from '../src/domain/appLocale'
import { relative, resolve } from 'node:path'
import { isLoopbackSocketAddress } from '../src/domain/loopbackUrl'
import { secretsMatch } from './secretCompare'
import { relativePathLeavesRoot } from './vaultRelativePath'

export const maxBrowserClipBodyBytes = 15 * 1000 * 1000
/** What a clip over maxBrowserClipBodyBytes is told (D-SJ6); the clipper's shared.js says the same before it sends. */
export const browserClipTooLargeReason = `This clip is too large: Poutine takes clips up to ${formatBytes(maxBrowserClipBodyBytes, 1)}. Clip a selection or a smaller page.`
export const maxBrowserClipImageBytes = 8 * 1024 * 1024

export function pathIsInsideRoot(root: string, target: string) {
  if (!root || !target) return false
  const rootPath = resolve(root)
  const targetPath = resolve(target)
  const relativePath = relative(rootPath, targetPath)
  return !relativePathLeavesRoot(relativePath)
}

/** `target` lies below `root` and is not `root` itself (a file path is never a vault folder, SEC-1). */
export function pathIsStrictlyInsideRoot(root: string, target: string) {
  return pathIsInsideRoot(root, target) && resolve(root) !== resolve(target)
}

/** The Poutine Clipper's Chrome extension id, fixed by the public `key` in its manifest: the same in every Chromium browser. */
export const poutineClipperChromeExtensionId = 'naefjhpfoobenncbgafkdddjffonofap'

/**
 * The Poutine Clipper's own origin, the only one the clip server answers (R31 clip-server
 * auth): its fixed Chrome id, or a Safari web extension (Safari gives each install its own id,
 * so there the pairing code is what tells the clipper apart). A request without an Origin,
 * from another extension or from any web page is refused.
 */
export function isPoutineClipperOrigin(origin: string | undefined) {
  if (!origin) return false
  if (origin === `chrome-extension://${poutineClipperChromeExtensionId}`) return true
  return /^safari-web-extension:\/\/[a-z0-9.-]+$/iu.test(origin)
}

/** The header the clipper sends the pairing code in (Poutine shows the code in Settings ▸ Browser Clipper). */
export const browserClipPairingHeader = 'x-poutine-pairing-code'

/** What the clip server answers a request without the right pairing code. */
export const browserClipUnpairedReason = 'Pair the clipper first: copy the pairing code from Poutine Settings ▸ Browser Clipper into the extension options.'

/** Whether a request carries the app's pairing code (compared in constant time, CH3). */
export async function browserClipPaired(header: string | string[] | undefined, pairingCode: () => Promise<string>): Promise<boolean> {
  const presented = Array.isArray(header) ? header[0] : header
  // A request that presents no code (an unpaired clipper's status probe) never reads secure
  // storage: the code is a Keychain-encrypted secret (KEYCHAIN-LAZY).
  if (typeof presented !== 'string' || !presented.trim()) return false
  return secretsMatch(presented.trim(), await pairingCode())
}

/**
 * Host header of a request to the loopback clip server: exactly this server's
 * loopback address and port. Anything else is a DNS-rebinding page whose name
 * now resolves to 127.0.0.1 (its fetches are "same-origin" to the attacker,
 * so they carry no Origin header).
 */
function allowedBrowserClipHost(host: string | undefined, port: number) {
  if (!host) return false
  const value = host.toLowerCase()
  return value === `127.0.0.1:${port}` || value === `localhost:${port}` || value === `[::1]:${port}`
}

export type BrowserClipRejection = 'local-only' | 'bad-host' | 'extension-only'

/** Why a clip-server request is refused, or null when it may proceed. */
export function browserClipRequestRejection(request: { remoteAddress: string | undefined; host: string | undefined; origin: string | undefined }, port: number): BrowserClipRejection | null {
  if (!isLoopbackSocketAddress(request.remoteAddress)) return 'local-only'
  if (!allowedBrowserClipHost(request.host, port)) return 'bad-host'
  if (!isPoutineClipperOrigin(request.origin)) return 'extension-only'
  return null
}

/** The sentence a clip rejection shows. The clip server sends the code as `reason` and this as `message`. */
export function browserClipRejectionMessage(reason: BrowserClipRejection): string {
  switch (reason) {
    case 'local-only': return 'Only localhost connections are allowed.'
    case 'bad-host': return 'Host is not allowed.'
    case 'extension-only': return 'Only the Poutine Clipper extension may connect.'
  }
}

export function browserClipCorsOrigin(origin: string | undefined) {
  return isPoutineClipperOrigin(origin) && origin ? origin : ''
}

export function assertSafeSecretKey(key: string) {
  if (typeof key !== 'string') throw new Error('Invalid secure storage key.')
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(key)) throw new Error('Invalid secure storage key.')
  return key
}

export function safeBrowserClipUrl(value: unknown) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : ''
  } catch {
    // best-effort: a URL that is not http or https is empty
    return ''
  }
}

export function validateBrowserClipDataUrl(dataUrl: unknown) {
  if (typeof dataUrl !== 'string') return null
  const match = dataUrl.match(/^data:([^;,]+);base64,([a-zA-Z0-9+/=\s]+)$/u)
  if (!match) return null
  const mimeType = (match[1] ?? '').toLowerCase()
  // Separate from the media-type table (src/domain/mediaTypes.ts) on purpose: that table says what a file name or bytes
  // are, this allow-list is the security limit on what the browser clip capture may send (the formats it produces).
  if (!['image/webp', 'image/jpeg', 'image/png'].includes(mimeType)) return null
  const bytes = Buffer.from((match[2] ?? '').replace(/\s+/gu, ''), 'base64')
  if (bytes.length > maxBrowserClipImageBytes) return null
  return { mimeType, bytes }
}
