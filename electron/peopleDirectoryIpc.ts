/**
 * People directory lookups (PHASES-1-9-PLAN.md H2) run here in main, never in
 * the renderer:
 *   - main reads `settings/people-directory.yaml` from the (trusted) vault root
 *     itself, so the only host a request can reach is the exact origin the
 *     vault configures — the renderer cannot point a lookup anywhere else;
 *   - the per-device token lives in the secret store bound to the origin it
 *     was saved for (`{ origin, token }`); a synced change of the URL to
 *     another origin never receives it (`token-origin-mismatch`);
 *   - nothing is sent before this device consented to that origin
 *     (device-local app settings, the consent owner src/domain/consents.ts);
 *   - GET only, redirects are not followed, the answer is capped at 1 MB and
 *     the configured timeout covers the whole exchange.
 * No channel returns the token.
 */
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
  buildPeopleDirectoryUrl,
  parsePeopleDirectoryConfigYaml,
  peopleDirectoryAuthHeader,
  peopleDirectoryOrigin,
} from '../src/domain/peopleDirectoryConfig'
import {
  peopleDirectoryMaxResponseBytes,
  type PeopleDirectoryLookupResponse,
  type PeopleDirectoryTokenStatus,
} from '../src/domain/peopleDirectoryWire'
import type { SecretStore } from './secretStore'
import { assertSafeSecretKey } from './security'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'

const maxTokenLength = 8 * 1024

export function peopleDirectoryTokenSecretName(vaultKey: unknown): string {
  if (typeof vaultKey !== 'string' || !vaultKey) throw new Error('Invalid vault key.')
  return assertSafeSecretKey(`peopleDirectoryToken_${vaultKey}`)
}

type StoredToken = { origin: string; token: string }

function parseStoredToken(raw: string | null): StoredToken | null {
  if (!raw) return null
  try {
    const parsed = decodeJsonOrThrow(raw, isPartialRecord<StoredToken>)
    return typeof parsed.origin === 'string' && typeof parsed.token === 'string' && parsed.token ? { origin: parsed.origin, token: parsed.token } : null
  } catch {
    // best-effort: malformed stored token text is not a token
    return null
  }
}

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

type HttpGetResult =
  | { kind: 'response'; status: number; text: string }
  | { kind: 'failure'; reason: 'timeout' | 'network' | 'too-large'; status?: number }

export type PeopleDirectoryIpcDeps = {
  /** Raw `settings/people-directory.yaml` of a TRUSTED vault root ('' when
   *  absent); throws for a root this session does not trust. */
  readVaultConfig: (vaultRoot: string) => Promise<string>
  /** Origins this device consented to for the vault (device-local). */
  consentedOrigins: (vaultKey: string) => Promise<readonly string[]>
  httpGet?: (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpGetResult>
}

/** GET without following redirects; the timeout covers the whole exchange. */
function nodeHttpGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<HttpGetResult> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: HttpGetResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const send = url.startsWith('https:') ? httpsRequest : httpRequest
    const request = send(url, { method: 'GET', headers }, (response: IncomingMessage) => {
      const status = response.statusCode ?? 0
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (part: Buffer) => {
        const byteCount = part.length
        size += byteCount
        if (size > peopleDirectoryMaxResponseBytes) {
          finish({ kind: 'failure', reason: 'too-large', status })
          request.destroy()
          return
        }
        chunks.push(part)
      })
      response.on('end', () => finish({ kind: 'response', status, text: Buffer.concat(chunks).toString('utf8') }))
      response.on('error', () => finish({ kind: 'failure', reason: 'network', status }))
    })
    const timer = setTimeout(() => {
      finish({ kind: 'failure', reason: 'timeout' })
      request.destroy()
    }, timeoutMs)
    request.on('error', () => finish({ kind: 'failure', reason: 'network' }))
    request.end()
  })
}

function requestArgs(value: unknown): { vaultKey: string; vaultRoot: string } {
  const candidate = (value ?? {}) as { vaultKey?: unknown; vaultRoot?: unknown }
  if (typeof candidate.vaultKey !== 'string' || !candidate.vaultKey) throw new Error('Invalid vault key.')
  if (typeof candidate.vaultRoot !== 'string' || !candidate.vaultRoot) throw new Error('Vault path is not trusted by this app session.')
  return { vaultKey: candidate.vaultKey, vaultRoot: candidate.vaultRoot }
}

export function registerPeopleDirectoryIpc(ipc: IpcLike, store: SecretStore, deps: PeopleDirectoryIpcDeps) {
  const httpGet = deps.httpGet ?? nodeHttpGet

  ipc.handle('peopleDirectory:tokenStatus', async (_event, vaultKey: unknown): Promise<PeopleDirectoryTokenStatus> => {
    const stored = parseStoredToken(await store.get(peopleDirectoryTokenSecretName(vaultKey)))
    return stored ? { saved: true, origin: stored.origin } : { saved: false }
  })

  ipc.handle('peopleDirectory:setToken', async (_event, args: unknown) => {
    const { vaultKey, vaultRoot } = requestArgs(args)
    const rawToken = (args as { token?: unknown }).token
    const token = typeof rawToken === 'string' ? rawToken.trim() : ''
    if (!token) throw new Error('Token is empty.')
    if (token.length > maxTokenLength || /[\r\n]/u.test(token)) throw new Error('Token is not valid.')
    // Bound to the origin the vault configures right now (read here, not
    // taken from the caller).
    const { config } = parsePeopleDirectoryConfigYaml(await deps.readVaultConfig(vaultRoot))
    const origin = peopleDirectoryOrigin(config.urlTemplate)
    if (!origin) throw new Error('Set a valid directory URL before saving a token.')
    await store.set(peopleDirectoryTokenSecretName(vaultKey), JSON.stringify({ origin, token } satisfies StoredToken))
    return { ok: true, origin }
  })

  ipc.handle('peopleDirectory:deleteToken', async (_event, vaultKey: unknown) => {
    await store.delete(peopleDirectoryTokenSecretName(vaultKey))
    return { ok: true }
  })

  ipc.handle('peopleDirectory:lookup', async (_event, args: unknown): Promise<PeopleDirectoryLookupResponse> => {
    const { vaultKey, vaultRoot } = requestArgs(args)
    const email = typeof (args as { email?: unknown }).email === 'string' ? (args as { email: string }).email : ''
    const { config } = parsePeopleDirectoryConfigYaml(await deps.readVaultConfig(vaultRoot))
    if (!config.urlTemplate) return { ok: false, reason: 'not-configured' }
    if (!config.enabled) return { ok: false, reason: 'disabled' }
    const built = buildPeopleDirectoryUrl(config.urlTemplate, email)
    if (!built.ok && built.reason === 'invalid-email') return { ok: false, reason: 'invalid-email' }
    if (!built.ok) return { ok: false, reason: 'invalid-config' }
    const { url, origin } = built
    if (!(await deps.consentedOrigins(vaultKey)).includes(origin)) return { ok: false, reason: 'consent-required', origin }
    const stored = parseStoredToken(await store.get(peopleDirectoryTokenSecretName(vaultKey)))
    if (stored && stored.origin !== origin) return { ok: false, reason: 'token-origin-mismatch', origin }
    const headers: Record<string, string> = { accept: 'application/json', ...config.headers }
    if (stored) {
      const [name, value] = peopleDirectoryAuthHeader(config, stored.token)
      headers[name] = value
    }
    const result = await httpGet(url, headers, config.timeoutMs)
    if (result.kind === 'failure' && result.reason === 'timeout') return { ok: false, reason: 'timeout', origin, ...(result.status ? { status: result.status } : {}) }
    if (result.kind === 'failure' && result.reason === 'too-large') return { ok: false, reason: 'too-large', origin, ...(result.status ? { status: result.status } : {}) }
    if (result.kind === 'failure') return { ok: false, reason: 'network', origin, ...(result.status ? { status: result.status } : {}) }
    const { status, text } = result
    if (status >= 300 && status < 400) return { ok: false, reason: 'redirect', status, origin }
    if (status === 404) return { ok: false, reason: 'not-found', status, origin }
    if (status === 401 || status === 403) return { ok: false, reason: 'unauthorized', status, origin }
    if (status < 200 || status >= 300) return { ok: false, reason: 'http-error', status, origin }
    try {
      return { ok: true, status, origin, body: text.trim() ? JSON.parse(text) as unknown : null }
    } catch {
      return { ok: false, reason: 'malformed-json', status, origin }
    }
  })
}
