/**
 * Main-process relay for issue-tracker HTTP (tracker mirror, PHASES-1-9-PLAN.md
 * J1; docs/tracker-mirror.md "Credentials").
 *
 * Each device stores its own credential per tracker site in the Phase 0
 * secret store (`trackerCredential_<connectionId>`: site URL + auth type +
 * username + token). The renderer's connectors send site-relative requests;
 * main joins them to the credential's own site, adds the auth header and
 * returns the response. The renderer can ask whether a credential is saved,
 * save or delete one — it can never read a token back, and a request can
 * never carry the token to another host (the site is fixed when the token is
 * saved; paths are site-relative; a redirect fails the request).
 *
 * In the app, requests go through Chromium's network stack in a dedicated
 * in-memory session (`electronTrackerFetch`, electron/trackerRelayFetch.ts):
 * it trusts the certificates the macOS keychain trusts (a company's private
 * CA on a self-hosted GitLab or Jira Data Center) and follows the system
 * proxy settings, where Node's `fetch` trusts only its bundled CAs. Failures
 * come back as typed codes with a readable reason (`network` = host not
 * reachable, retried; `tls` = certificate not trusted).
 */
import { urlOriginAndPath } from '../src/domain/baseUrl'
import { hostPlatform } from './platform/host'
import type { SecretStore } from './secretStore'
import { assertSafeSecretKey } from './security'
import { credentialTransportAllowed } from '../src/domain/loopbackUrl'
import type { TrackerCredentialInput, TrackerCredentialStatus, TrackerRelayRequest, TrackerRelayResult } from '../src/services/trackerMirror/trackerRelayTypes'
import { errorMessage, withTimeout } from '../src/domain/errors'
import { scalarText } from '../src/domain/scalarText'
import { bodyMaxBytes } from '../src/domain/limits'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'
import { networkUnreachablePattern } from '../src/domain/networkReachability'
import { serverUnreachableMessage } from '../src/domain/errorText/http'

export const trackerRelayChannels = [
  'tracker:credentialStatus',
  'tracker:setCredential',
  'tracker:deleteCredential',
  'tracker:request',
] as const

export type TrackerFetch = (url: string, init: RequestInit) => Promise<Response>

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const forwardedRequestHeaders = new Set(['accept', 'content-type', 'x-atlassian-token'])
const droppedResponseHeaders = new Set(['set-cookie', 'set-cookie2'])
const maxTokenLength = 8 * 1024
const defaultMaxResponseBytes = 20 * 1024 * 1024
const defaultTimeoutMs = 60_000

export function trackerCredentialSecretName(connectionId: unknown): string {
  if (typeof connectionId !== 'string' || !/^[a-z0-9_-]{1,60}$/u.test(connectionId)) throw new Error('Invalid tracker connection id.')
  return assertSafeSecretKey(`trackerCredential_${connectionId}`)
}

/** https anywhere; plain http only for loopback and private-network hosts
 *  (a Data Center server on the LAN). No credentials, query or fragment. */
export function trackerSiteUrlAllowed(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    // best-effort: a site URL that does not parse is refused
    return false
  }
  if (url.username || url.password || url.search || url.hash) return false
  return credentialTransportAllowed(url)
}

function normalizedSiteUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!trackerSiteUrlAllowed(text)) throw new Error('The tracker address must be an https:// URL (plain http only on this network).')
  return urlOriginAndPath(new URL(text))
}

function parseStored(raw: string | null): TrackerCredentialInput | null {
  if (!raw) return null
  try {
    const parsed = decodeJsonOrThrow(raw, isPartialRecord<TrackerCredentialInput>)
    if (typeof parsed.siteUrl !== 'string' || typeof parsed.token !== 'string' || (parsed.authType !== 'basic' && parsed.authType !== 'bearer')) return null
    return { siteUrl: parsed.siteUrl, authType: parsed.authType, token: parsed.token, ...(typeof parsed.username === 'string' && parsed.username ? { username: parsed.username } : {}) }
  } catch {
    // best-effort: malformed stored credential text is not a credential
    return null
  }
}

function validPath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.length > 4096) return false
  if (path.includes('\\') || /[\s#]/u.test(path)) return false
  return !(path.split('?')[0] ?? '').split('/').some((segment) => segment === '..' || segment === '.')
}

function requestUrl(siteUrl: string, request: TrackerRelayRequest): string | null {
  const url = new URL(`${siteUrl}${request.path}`)
  const site = new URL(siteUrl)
  if (url.origin !== site.origin || !url.pathname.startsWith(site.pathname)) return null
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url.toString()
}

const tlsFailure = /ERR_CERT_|ERR_SSL_|ERR_BAD_SSL|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|ERR_TLS_|certificate/iu

/** The error and its causes as one line (Node's fetch puts the reason in `cause`). */
function failureText(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (current instanceof Error) {
      const code = (current as { code?: unknown }).code
      parts.push(typeof code === 'string' && !current.message.includes(code) ? `${current.message} (${code})` : current.message)
      current = (current as { cause?: unknown }).cause
    } else {
      parts.push(scalarText(current) || 'an unknown failure')
      break
    }
  }
  return parts.filter(Boolean).join(': ')
}

/** The host of a tracker site URL (the raw text when it does not parse). */
function trackerHost(siteUrl: string): string {
  try {
    return new URL(siteUrl).host
  } catch {
    // best-effort: a site URL that does not parse keeps its text as the host label
    return siteUrl
  }
}

/** How a TLS failure tells the user to trust a company root. The Mac names Keychain; every other desktop names this device. */
export function trackerTlsTrustHint(platform: NodeJS.Platform = hostPlatform()): string {
  return platform === 'darwin'
    ? 'add its root certificate to the macOS keychain and trust it'
    : 'trust its root certificate on this device'
}

/** A failed tracker fetch as a typed, readable relay result. */
export function trackerFetchFailure(error: unknown, siteUrl: string, timedOut: boolean): Extract<TrackerRelayResult, { ok: false }> {
  const host = trackerHost(siteUrl)
  if (timedOut) return { ok: false, code: 'network', error: `${host} did not answer in time. Check the network or VPN connection.` }
  const detail = failureText(error) || 'unknown error'
  if (/redirect/iu.test(detail)) {
    return { ok: false, code: 'invalid', error: `${host} answered with a redirect, which Poutine does not follow with your token. Check the tracker address (https://, and the full path when the tracker is not at the root of the host).` }
  }
  if (tlsFailure.test(detail)) {
    return { ok: false, code: 'tls', error: `The certificate of ${host} is not trusted (${detail}). If your company uses its own certificate authority, ${trackerTlsTrustHint()}, then try again.` }
  }
  if (networkUnreachablePattern.test(detail)) return { ok: false, code: 'network', error: `Cannot reach ${host} (${detail}). Check the network or VPN connection.` }
  return { ok: false, code: 'network', error: detail }
}

function authorization(credential: TrackerCredentialInput): string {
  return credential.authType === 'basic'
    ? `Basic ${Buffer.from(`${credential.username ?? ''}:${credential.token}`).toString('base64')}`
    : `Bearer ${credential.token}`
}

/** The `origin + path` a site URL is compared by ('' when it is not one). */
function trackerSiteKey(raw: string): string {
  try {
    return normalizedSiteUrl(raw)
  } catch {
    // best-effort: a site URL that does not parse is empty
    return ''
  }
}

export function createTrackerRelay(deps: {
  store: Pick<SecretStore, 'get' | 'set' | 'delete'>
  fetch: TrackerFetch
  timeoutMs?: number
  maxResponseBytes?: number
  /**
   * SEC-1: the tracker sites the vaults main serves link (`settings/tracker-mirror.json`). A
   * request goes only to one of them, so the relay is no proxy to any host a renderer names.
   * Absent (tests of the relay alone): no restriction.
   */
  linkedSites?: () => Promise<readonly string[]>
  /** D2: false when the device has no network (electron/networkReachability.ts); the request is not sent. Absent: always try. */
  online?: () => boolean
}) {
  const fetchImpl: TrackerFetch = deps.fetch
  const timeoutMs = deps.timeoutMs ?? defaultTimeoutMs
  const maxResponseBytes = deps.maxResponseBytes ?? defaultMaxResponseBytes

  return {
    async status(connectionId: unknown): Promise<TrackerCredentialStatus> {
      const stored = parseStored(await deps.store.get(trackerCredentialSecretName(connectionId)))
      if (!stored) return { saved: false }
      return { saved: true, siteUrl: stored.siteUrl, authType: stored.authType, ...(stored.username ? { username: stored.username } : {}) }
    },

    async setCredential(connectionId: unknown, input: unknown): Promise<{ ok: true }> {
      const name = trackerCredentialSecretName(connectionId)
      const candidate = (input ?? {}) as Partial<TrackerCredentialInput>
      const siteUrl = normalizedSiteUrl(candidate.siteUrl)
      if (candidate.authType !== 'basic' && candidate.authType !== 'bearer') throw new Error('Unknown tracker sign-in type.')
      const token = typeof candidate.token === 'string' ? candidate.token.trim() : ''
      if (!token) throw new Error('The token is empty.')
      if (token.length > maxTokenLength) throw new Error('The token is too long.')
      const username = typeof candidate.username === 'string' ? candidate.username.trim() : ''
      if (candidate.authType === 'basic' && !username) throw new Error('Enter the account email (user name) for this token.')
      const stored: TrackerCredentialInput = { siteUrl, authType: candidate.authType, token, ...(username ? { username } : {}) }
      await deps.store.set(name, JSON.stringify(stored))
      return { ok: true }
    },

    async deleteCredential(connectionId: unknown): Promise<{ ok: true }> {
      await deps.store.delete(trackerCredentialSecretName(connectionId))
      return { ok: true }
    },

    async request(connectionId: unknown, raw: unknown): Promise<TrackerRelayResult> {
      const request = (raw ?? {}) as TrackerRelayRequest
      if (!methods.has(request.method) || !validPath(request.path)) return { ok: false, code: 'invalid', error: 'Invalid tracker request.' }
      if (request.body !== undefined && (typeof request.body !== 'string' || Buffer.byteLength(request.body) > bodyMaxBytes)) {
        return { ok: false, code: 'invalid', error: 'Invalid tracker request body.' }
      }
      let credential: TrackerCredentialInput | null
      try {
        credential = parseStored(await deps.store.get(trackerCredentialSecretName(connectionId)))
      } catch (error) {
        return { ok: false, code: 'no-credential', error: errorMessage(error) }
      }
      if (!credential) return { ok: false, code: 'no-credential', error: 'No tracker token is saved on this device for this site.' }
      if (deps.linkedSites) {
        const site = trackerSiteKey(credential.siteUrl)
        // best-effort: a linked-site list that fails is not a link
        const linked = (await deps.linkedSites().catch(() => [] as string[])).map(trackerSiteKey)
        if (!site || !linked.includes(site)) return { ok: false, code: 'not-linked', error: `${credential.siteUrl} is not a tracker site an open vault links.` }
      }
      let url: string | null
      try {
        url = requestUrl(credential.siteUrl, request)
      } catch {
        url = null
      }
      if (!url) return { ok: false, code: 'invalid', error: 'Invalid tracker request.' }
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        if (forwardedRequestHeaders.has(name.toLowerCase()) && typeof value === 'string') headers[name.toLowerCase()] = value
      }
      headers.authorization = authorization(credential)
      if (deps.online && !deps.online()) {
        return { ok: false, code: 'network', error: serverUnreachableMessage({ server: trackerHost(credential.siteUrl), url: credential.siteUrl, cause: '', offline: true }) }
      }
      const signal = withTimeout(undefined, timeoutMs)
      try {
        const response = await fetchImpl(url, {
          method: request.method,
          headers,
          ...(request.body !== undefined ? { body: request.body } : {}),
          // Never follow a redirect with the token (to a login page or another host).
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          signal,
        })
        const responseHeaders: Record<string, string> = {}
        response.headers.forEach((value, name) => {
          if (!droppedResponseHeaders.has(name.toLowerCase())) responseHeaders[name.toLowerCase()] = value
        })
        const body = await response.text()
        if (Buffer.byteLength(body) > maxResponseBytes) return { ok: false, code: 'too-large', error: 'The tracker response is too large.' }
        return { ok: true, status: response.status, headers: responseHeaders, body }
      } catch (error) {
        return trackerFetchFailure(error, credential.siteUrl, signal.aborted)
      }
    },
  }
}

export type TrackerRelay = ReturnType<typeof createTrackerRelay>

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export function registerTrackerRelayIpc(ipc: IpcLike, relay: TrackerRelay) {
  ipc.handle('tracker:credentialStatus', (_event, connectionId) => relay.status(connectionId))
  ipc.handle('tracker:setCredential', (_event, connectionId, input) => relay.setCredential(connectionId, input))
  ipc.handle('tracker:deleteCredential', (_event, connectionId) => relay.deleteCredential(connectionId))
  ipc.handle('tracker:request', (_event, connectionId, request) => relay.request(connectionId, request))
}
