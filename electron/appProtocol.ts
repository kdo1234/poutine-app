/**
 * The renderer's origin: `app://poutine` (SEC-1, SEC-2).
 *
 * App windows load `app://poutine/index.html` instead of a `file://` page. A
 * `file:` page's CSP `'self'` matches every `file:` URL, so any renderer XSS
 * could read `~/.ssh` or the vault's `.git` through fetch; `app://poutine`
 * serves only the built renderer directory (`dist/`), so `'self'` means
 * exactly the app's own files. The `grantFileProtocolExtraPrivileges` fuse
 * is off (package.json `build.electronFuses`).
 *
 * The scheme is registered before `ready` as standard + secure (a secure
 * context with a real origin: workers, module scripts, getUserMedia), with
 * fetch support and streaming (media seeking). It is registered only on the
 * default session, which only app windows use; the in-app browser's
 * `persist:browser` session can't load it.
 *
 * Every response carries the renderer CSP as a header
 * (`rendererContentSecurityPolicyHeader`, with the user's configured model
 * hosts in `connect-src`); worker scripts get their policy from it too.
 * The only HTML page served is `index.html`.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pathIsInsideRoot } from './security'

export const appScheme = 'app'
const appHost = 'poutine'
export const appOrigin = `${appScheme}://${appHost}`
export const appEntryUrl = `${appOrigin}/index.html`

/** For `protocol.registerSchemesAsPrivileged` (before app `ready`). */
export const appSchemePrivilege = {
  scheme: appScheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.whl': 'application/zip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.icns': 'image/icns',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
}

function contentTypeFor(path: string): string {
  return contentTypes[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * The file in `rendererRoot` that `rawUrl` names, or null when it is not an
 * `app://poutine/` URL or names anything outside the renderer directory
 * (encoded `/` or `\`, `..` after decoding, NUL). `/` is `index.html`.
 */
export function resolveAppAssetPath(rendererRoot: string, rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    // best-effort: a request URL that does not parse is refused
    return null
  }
  if (url.protocol !== `${appScheme}:` || url.host !== appHost || url.username || url.password) return null
  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    // best-effort: a request path that does not decode is refused
    return null
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null
  const segments = pathname.split('/').filter(Boolean)
  if (segments.some((segment) => segment === '..' || segment === '.')) return null
  // The renderer has one HTML page. Any other HTML path, including a removed host page, is refused.
  if (segments.some((segment) => segment.endsWith('.html')) && !(segments.length === 1 && segments[0] === 'index.html')) return null
  const resolved = resolve(rendererRoot, ...(segments.length ? segments : ['index.html']))
  return pathIsInsideRoot(rendererRoot, resolved) ? resolved : null
}

function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return 'invalid'
  let start: number
  let end: number
  if (!match[1]) {
    const suffix = Number(match[2])
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid'
  return { start, end }
}

export type AppProtocolHandlerDeps = {
  /** Absolute path of the built renderer directory (`dist/`). */
  rendererRoot: string
  /** The renderer CSP header value, built per request (it names the configured model hosts). */
  contentSecurityPolicy: () => Promise<string>
}

/** The `protocol.handle('app', …)` handler. */
export function createAppProtocolHandler(deps: AppProtocolHandlerDeps) {
  const rendererRoot = resolve(deps.rendererRoot)
  return async function handleAppRequest(request: Request): Promise<Response> {
    const path = resolveAppAssetPath(rendererRoot, request.url)
    if (!path) return new Response('Forbidden', { status: 403 })
    // best-effort: a renderer asset that cannot be stated is not found
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) return new Response('Not found', { status: 404 })
    const headers = new Headers({
      'content-type': contentTypeFor(path),
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      'cache-control': 'no-cache',
    })
    const policy = await deps.contentSecurityPolicy()
    if (policy) headers.set('content-security-policy', policy)
    const range = parseRange(request.headers.get('range'), info.size)
    if (range === 'invalid') {
      headers.set('content-range', `bytes */${info.size}`)
      return new Response(null, { status: 416, headers })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? info.size - 1
    headers.set('content-length', String(info.size === 0 ? 0 : end - start + 1))
    if (range) headers.set('content-range', `bytes ${start}-${end}/${info.size}`)
    if (request.method === 'HEAD' || info.size === 0) return new Response(null, { status: range ? 206 : 200, headers })
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>
    return new Response(body, { status: range ? 206 : 200, headers })
  }
}
