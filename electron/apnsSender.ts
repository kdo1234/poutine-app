/**
 * L2: the Mac wakes a paired iPhone/iPad with a silent APNs background push, sent
 * directly from Electron main to Apple over HTTP/2 with token (JWT) auth using the
 * the developer's `.p8` key (kept in the main-process secret store, electron/secretStore.ts).
 *
 * The push is `{"aps":{"content-available":1}}` with `apns-push-type: background` and
 * `apns-priority: 5` — Apple rations these, so pushes are coalesced to at most one
 * per device per 5 minutes. The transport is injectable: tests (and anything not
 * running as the user's app) talk to a local mock, never to Apple.
 */
import { createPrivateKey, sign } from 'node:crypto'
import { connect, type ClientHttp2Session } from 'node:http2'
import type { ApnsEnvironment, ApnsPushResult } from '../src/platform/lanBackgroundSyncTypes'
import { errorMessage, asError } from '../src/domain/errors'
import { isRecord } from '../src/domain/unknownText'
import { decodeJsonOrThrow } from '../src/domain/jsonDecode'
import { appendEncodedText } from './commandRunner'

export type { ApnsEnvironment, ApnsPushResult,  }

export type ApnsCredentials = { keyId: string; teamId: string; privateKeyPem: string }

export type ApnsTarget = { deviceToken: string; topic: string; environment: ApnsEnvironment }

type ApnsRequest = { origin: string; path: string; headers: Record<string, string>; body: string }
type ApnsResponse = { status: number; body: string }

export type ApnsTransport = {
  post(request: ApnsRequest): Promise<ApnsResponse>
  close(): void
}

export function apnsOrigin(environment: ApnsEnvironment): string {
  return environment === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
}

const appleIdPattern = /^[A-Z0-9]{10}$/

/** The 10-character Key ID and Team ID, normalized (throws a user-facing message). */
export function parseApnsIds(input: { keyId: unknown; teamId: unknown }): { keyId: string; teamId: string } {
  const keyId = typeof input.keyId === 'string' ? input.keyId.trim().toUpperCase() : ''
  const teamId = typeof input.teamId === 'string' ? input.teamId.trim().toUpperCase() : ''
  if (!appleIdPattern.test(keyId)) throw new Error('The Key ID is the 10-character id shown next to the key in the Apple Developer portal.')
  if (!appleIdPattern.test(teamId)) throw new Error('The Team ID is the 10-character id of your Apple Developer team.')
  return { keyId, teamId }
}

/** Validate an imported key: 10-char Key ID and Team ID, and a PKCS#8 P-256 private key. */
export function parseApnsAuthKey(input: { keyId: unknown; teamId: unknown; privateKeyPem: unknown }): ApnsCredentials {
  const { keyId, teamId } = parseApnsIds(input)
  const privateKeyPem = typeof input.privateKeyPem === 'string' ? input.privateKeyPem.trim() : ''
  let key
  try {
    key = createPrivateKey({ key: privateKeyPem, format: 'pem' })
  } catch {
    throw new Error('That file is not an APNs auth key (.p8).')
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('An APNs auth key is a P-256 (ES256) key; this one is not.')
  }
  return { keyId, teamId, privateKeyPem }
}

/** ES256 provider token: header {alg, kid}, claims {iss: team id, iat}. */
export function signApnsJwt(credentials: ApnsCredentials, issuedAtSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'ES256', kid: credentials.keyId })}.${encode({ iss: credentials.teamId, iat: issuedAtSeconds })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key: credentials.privateKeyPem, dsaEncoding: 'ieee-p1363' })
  return `${unsigned}.${signature.toString('base64url')}`
}

/** One HTTP/2 session per APNs origin, reopened when it closes or errors. */
export function createHttp2ApnsTransport(options: { timeoutMs?: number } = {}): ApnsTransport {
  const timeoutMs = options.timeoutMs ?? 15_000
  const sessions = new Map<string, ClientHttp2Session>()

  function session(origin: string): ClientHttp2Session {
    const existing = sessions.get(origin)
    if (existing && !existing.closed && !existing.destroyed) return existing
    const created = connect(origin)
    created.on('error', () => { sessions.delete(origin) })
    created.on('close', () => { if (sessions.get(origin) === created) sessions.delete(origin) })
    created.on('goaway', () => { sessions.delete(origin) })
    created.unref()
    sessions.set(origin, created)
    return created
  }

  return {
    post(request) {
      return new Promise<ApnsResponse>((resolve, reject) => {
        let stream
        try {
          const http2Session = session(request.origin)
          stream = http2Session.request({ ':method': 'POST', ':path': request.path, ...request.headers })
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        let status = 0
        let body = ''
        stream.setEncoding('utf8')
        stream.setTimeout(timeoutMs, () => stream.close())
        stream.on('response', (headers) => { status = Number(headers[':status'] ?? 0) })
        stream.on('data', (part: string) => { body = appendEncodedText(body, part) })
        stream.on('end', () => resolve({ status, body }))
        stream.on('error', (error) => reject(asError(error)))
        stream.on('close', () => { if (!status) reject(new Error('APNs request closed without a response.')) })
        stream.end(request.body)
      })
    },
    close() {
      for (const http2Session of sessions.values()) http2Session.close()
      sessions.clear()
    },
  }
}

export type ApnsSenderOptions = {
  credentials: () => Promise<ApnsCredentials | null>
  transport: ApnsTransport
  /** Override the APNs host (tests: a local mock). */
  originFor?: (environment: ApnsEnvironment) => string
  now?: () => number
  minIntervalMs?: number
  /** Apple accepts a provider token for up to an hour and rejects refreshing it more than once per 20 minutes. */
  tokenTtlMs?: number
}

export type ApnsSender = {
  sendBackgroundPush(deviceId: string, target: ApnsTarget, options?: { force?: boolean }): Promise<ApnsPushResult>
  lastResult(deviceId: string): ApnsPushResult | undefined
  /** Forget the cached provider token (the key changed). */
  reset(): void
}

const apnsPushMinIntervalMs = 5 * 60_000

function apnsReason(body: string): string | undefined {
  try {
    const parsed = decodeJsonOrThrow(body, isRecord)
    return typeof parsed.reason === 'string' ? parsed.reason : undefined
  } catch {
    // best-effort: a push response that is not JSON has no reason
    return undefined
  }
}

export function createApnsSender(options: ApnsSenderOptions): ApnsSender {
  const now = options.now ?? Date.now
  const minIntervalMs = options.minIntervalMs ?? apnsPushMinIntervalMs
  const tokenTtlMs = options.tokenTtlMs ?? 50 * 60_000
  const originFor = options.originFor ?? apnsOrigin
  const lastSentAt = new Map<string, number>()
  const results = new Map<string, ApnsPushResult>()
  let providerToken: { jwt: string; keyId: string; issuedAt: number } | null = null

  function jwtFor(credentials: ApnsCredentials, fresh: boolean): string {
    const at = now()
    if (!fresh && providerToken && providerToken.keyId === credentials.keyId && at - providerToken.issuedAt < tokenTtlMs) return providerToken.jwt
    const jwt = signApnsJwt(credentials, Math.floor(at / 1000))
    providerToken = { jwt, keyId: credentials.keyId, issuedAt: at }
    return jwt
  }

  function record(deviceId: string, result: Omit<ApnsPushResult, 'at'>): ApnsPushResult {
    const full = { ...result, at: new Date(now()).toISOString() }
    if (result.status !== 'coalesced') results.set(deviceId, full)
    return full
  }

  return {
    async sendBackgroundPush(deviceId, target, sendOptions = {}) {
      const credentials = await options.credentials()
      if (!credentials) return record(deviceId, { status: 'not-configured' })
      const previous = lastSentAt.get(deviceId)
      if (!sendOptions.force && previous !== undefined && now() - previous < minIntervalMs) return record(deviceId, { status: 'coalesced' })
      lastSentAt.set(deviceId, now())
      const request = (jwt: string): ApnsRequest => ({
        origin: originFor(target.environment),
        path: `/3/device/${target.deviceToken}`,
        headers: {
          authorization: `bearer ${jwt}`,
          'apns-push-type': 'background',
          'apns-priority': '5',
          'apns-topic': target.topic,
          'apns-expiration': String(Math.floor(now() / 1000) + 3600),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ aps: { 'content-available': 1 } }),
      })
      try {
        let response = await options.transport.post(request(jwtFor(credentials, false)))
        if (response.status === 403 && apnsReason(response.body) === 'ExpiredProviderToken') {
          response = await options.transport.post(request(jwtFor(credentials, true)))
        }
        const reason = apnsReason(response.body)
        if (response.status === 200) return record(deviceId, { status: 'sent', httpStatus: 200 })
        if (response.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
          return record(deviceId, { status: 'unregistered', httpStatus: response.status, ...(reason ? { reason } : {}) })
        }
        return record(deviceId, { status: 'failed', httpStatus: response.status, ...(reason ? { reason } : {}) })
      } catch (error) {
        return record(deviceId, { status: 'failed', reason: errorMessage(error) })
      }
    },
    lastResult(deviceId) {
      return results.get(deviceId)
    },
    reset() {
      providerToken = null
    },
  }
}
