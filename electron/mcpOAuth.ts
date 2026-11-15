/**
 * Sign-in (OAuth 2.1 with PKCE) for an address server of "MCP servers for
 * Poutine runs", as the MCP authorization specification defines it (SEC-10,
 * S14e). Main runs the whole flow; the tokens never reach the renderer and are
 * stored by electron/runMcpServerCredentials.ts.
 *
 * 1. The server answers an unsigned request with 401; its protected resource
 *    metadata (RFC 9728) names the sign-in server. A server without that
 *    metadata signs in at its own origin (the MCP authorization specification).
 * 2. The sign-in server's metadata (RFC 8414, or OpenID discovery) gives the
 *    endpoints; one without metadata gets the specification defaults /authorize,
 *    /token and /register at its origin. Poutine registers itself (RFC 7591)
 *    with a loopback redirect once per sign-in server and keeps that client
 *    (`McpOAuthClients`); a sign-in server that does not let apps register
 *    takes the client id the user registered for Poutine.
 * 3. The browser opens the sign-in page; the redirect lands on a one-shot
 *    listener on 127.0.0.1 that checks `state`; the code is exchanged with the
 *    PKCE verifier and the server's address as `resource` (RFC 8707).
 *
 * Every endpoint must be https (plain http only on loopback or a private
 * network, `credentialTransportAllowed`), and redirects are refused.
 */
import { trimTrailingUrlSlash } from '../src/domain/baseUrl'
import { logElectronError } from './logger'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { credentialTransportAllowed } from '../src/domain/loopbackUrl'
import { isRecord } from '../src/domain/unknownText'
import { nowMs } from '../src/domain/dateKeys'

export type McpOAuthTokens = {
  accessToken: string
  refreshToken?: string
  /** Epoch milliseconds; absent when the sign-in server gave no lifetime. */
  expiresAt?: number
  tokenEndpoint: string
  /** The sign-in server whose kept client (McpOAuthClients) this sign-in uses. */
  issuer: string
  clientId: string
  clientSecret?: string
  resource: string
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** The OAuth client Poutine signs in with at one sign-in server. `redirectUri` is set when Poutine registered it itself. */
export type McpOAuthClient = { clientId: string; clientSecret?: string; redirectUri?: string }

/** The kept clients, one per sign-in server (its issuer address). */
export type McpOAuthClients = {
  get: (issuer: string) => Promise<McpOAuthClient | null>
  set: (issuer: string, client: McpOAuthClient) => Promise<void>
  delete: (issuer: string) => Promise<void>
}

const enterClientId = 'enter the client id you registered for Poutine (redirect address http://127.0.0.1/callback), or save a header instead'

const requestTimeoutMs = 30_000
const maxMetadataBytes = 256 * 1024
const protocolVersion = '2025-03-26'

function base64url(bytes: Buffer): string {
  return bytes.toString('base64url')
}

/** An endpoint the sign-in may use: https, or http on loopback or a private network. */
function endpoint(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !credentialTransportAllowed(raw)) throw new Error(`its ${what} is not an https address`)
  return raw
}

async function readJson(response: Response, what: string): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (text.length > maxMetadataBytes) throw new Error(`its ${what} is too large`)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`its ${what} is not JSON`)
  }
  if (!isRecord(parsed)) throw new Error(`its ${what} is not a JSON object`)
  return parsed
}

async function getJson(fetchImpl: FetchLike, url: string, what: string): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(requestTimeoutMs) })
  if (!response.ok) {
    // best-effort: cancelling a response body is cleanup
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  return readJson(response, what)
}

/** `key="value"` parameters of a `WWW-Authenticate: Bearer ...` header. */
export function bearerChallenge(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header || !/^\s*bearer\b/iu.test(header)) return out
  for (const match of header.matchAll(/(?<![A-Za-z0-9_-])[0-9-]*([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/gu)) {
    out[(match[1] ?? '').toLowerCase()] = (match[2] ?? match[3] ?? '').replace(/\\(.)/gu, '$1')
  }
  return out
}

/** RFC 8414 / RFC 9728 well-known addresses: the path goes after the well-known segment, then the origin alone. */
function wellKnownCandidates(raw: string, suffixes: readonly string[]): string[] {
  const url = new URL(raw)
  const path = trimTrailingUrlSlash(url.pathname)
  const out: string[] = []
  for (const suffix of suffixes) {
    if (path) out.push(`${url.origin}/.well-known/${suffix}${path}`)
    out.push(`${url.origin}/.well-known/${suffix}`)
  }
  return [...new Set(out)]
}

export type McpAuthorizationServer = {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  scope?: string
}

/** Where the server at `serverUrl` signs in. Throws when it does not ask for a sign-in or cannot be read. */
export async function discoverMcpAuthorization(serverUrl: string, fetchImpl: FetchLike): Promise<McpAuthorizationServer> {
  const probe = await fetchImpl(serverUrl, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': protocolVersion },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'poutine', version: '1' } } }),
    signal: AbortSignal.timeout(requestTimeoutMs),
  })
  // best-effort: cancelling a response body is cleanup
  await probe.body?.cancel().catch(() => undefined)
  if (probe.status !== 401) throw new Error(probe.ok ? 'it does not ask for a sign-in' : `it answered HTTP ${probe.status}`)
  const challenge = bearerChallenge(probe.headers.get('www-authenticate'))
  const resourceCandidates = challenge.resource_metadata ? [endpoint(challenge.resource_metadata, 'resource metadata')] : wellKnownCandidates(serverUrl, ['oauth-protected-resource'])
  let resource: Record<string, unknown> | null = null
  for (const candidate of resourceCandidates) {
    resource = await getJson(fetchImpl, candidate, 'resource metadata')
    if (resource) break
  }
  const servers = resource?.authorization_servers
  const named = Array.isArray(servers) ? (servers as unknown[])[0] : undefined
  if (resource && typeof named !== 'string') throw new Error('it names no sign-in server')
  const issuer = endpoint(resource ? named : new URL(serverUrl).origin, 'sign-in server')
  let metadata: Record<string, unknown> | null = null
  for (const candidate of wellKnownCandidates(issuer, ['oauth-authorization-server', 'openid-configuration'])) {
    metadata = await getJson(fetchImpl, candidate, 'sign-in server metadata')
    if (metadata) break
  }
  if (!metadata) {
    const base = new URL(issuer).origin
    metadata = { authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register` }
  }
  const methods = metadata.code_challenge_methods_supported
  if (Array.isArray(methods) && !methods.includes('S256')) throw new Error('its sign-in server does not support PKCE (S256)')
  const scopes = challenge.scope || (Array.isArray(resource?.scopes_supported) ? resource.scopes_supported.filter((entry): entry is string => typeof entry === 'string').join(' ') : '')
  return {
    issuer,
    authorizationEndpoint: endpoint(metadata.authorization_endpoint, 'sign-in page'),
    tokenEndpoint: endpoint(metadata.token_endpoint, 'token endpoint'),
    ...(metadata.registration_endpoint === undefined ? {} : { registrationEndpoint: endpoint(metadata.registration_endpoint, 'registration endpoint') }),
    ...(scopes ? { scope: scopes } : {}),
  }
}

async function registerClient(fetchImpl: FetchLike, registrationEndpoint: string, redirectUri: string): Promise<McpOAuthClient> {
  const response = await fetchImpl(registrationEndpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Poutine',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    signal: AbortSignal.timeout(requestTimeoutMs),
  })
  if (!response.ok) {
    // best-effort: cancelling a response body is cleanup
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`its sign-in server refused to register Poutine (HTTP ${response.status}): ${enterClientId}`)
  }
  const body = await readJson(response, 'registration')
  if (typeof body.client_id !== 'string' || !body.client_id) throw new Error('its sign-in server gave Poutine no client id')
  return { clientId: body.client_id, ...(typeof body.client_secret === 'string' && body.client_secret ? { clientSecret: body.client_secret } : {}), redirectUri }
}

async function tokenRequest(fetchImpl: FetchLike, tokenEndpoint: string, form: Record<string, string>, previous?: McpOAuthTokens): Promise<Omit<McpOAuthTokens, 'tokenEndpoint' | 'issuer' | 'clientId' | 'clientSecret' | 'resource'>> {
  const response = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(requestTimeoutMs),
  })
  if (!response.ok) {
    // best-effort: cancelling a response body is cleanup
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`its sign-in server refused the token request (HTTP ${response.status})`)
  }
  const body = await readJson(response, 'token answer')
  if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('its sign-in server sent no access token')
  if (typeof body.token_type === 'string' && body.token_type.toLowerCase() !== 'bearer') throw new Error('its sign-in server sent a token that is not a bearer token')
  const refreshToken = typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : previous?.refreshToken
  const lifetime = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : undefined
  return {
    accessToken: body.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(lifetime === undefined ? {} : { expiresAt: nowMs() + lifetime * 1000 }),
  }
}

type OAuthClient = Pick<McpOAuthTokens, 'clientId' | 'clientSecret'>

function clientOf(tokens: OAuthClient): OAuthClient {
  return { clientId: tokens.clientId, ...(tokens.clientSecret ? { clientSecret: tokens.clientSecret } : {}) }
}

function clientForm(tokens: OAuthClient): Record<string, string> {
  return { client_id: tokens.clientId, ...(tokens.clientSecret ? { client_secret: tokens.clientSecret } : {}) }
}

/** A fresh access token from the refresh token. Throws when there is none or the sign-in server refuses. */
export async function refreshMcpOAuth(tokens: McpOAuthTokens, fetchImpl: FetchLike): Promise<McpOAuthTokens> {
  if (!tokens.refreshToken) throw new Error('the sign-in has ended')
  const fresh = await tokenRequest(fetchImpl, tokens.tokenEndpoint, { grant_type: 'refresh_token', refresh_token: tokens.refreshToken, resource: tokens.resource, ...clientForm(tokens) }, tokens)
  return { tokenEndpoint: tokens.tokenEndpoint, issuer: tokens.issuer, ...clientOf(tokens), resource: tokens.resource, ...fresh }
}

const callbackPage = '<!doctype html><meta charset="utf-8"><title>Poutine</title><p>You can close this tab and go back to Poutine.</p>'

function listenOn(server: Server, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/** The port of a loopback redirect address, or 0. */
function redirectPort(redirectUri: string | undefined): number {
  if (!redirectUri) return 0
  try {
    return Number(new URL(redirectUri).port) || 0
  } catch {
    // best-effort: a redirect URI that does not parse has no port
    return 0
  }
}

/**
 * One-shot loopback listener for the sign-in redirect: resolves with the code
 * of the answer that carries `state`. It takes `port` (the one a kept client
 * was registered with) when that is free, and any port otherwise; the caller
 * registers a new client when it did not get that port.
 */
async function listenForRedirect(timeoutMs: number, signal: AbortSignal | undefined, port: number): Promise<{ redirectUri: string; code: (state: string) => Promise<string>; close: () => void }> {
  const server: Server = createServer()
  await listenOn(server, port).catch(() => listenOn(server, 0))
  const address = server.address()
  const bound = address && typeof address === 'object' ? address.port : 0
  const close = () => {
    server.close()
    server.closeAllConnections?.()
  }
  return {
    redirectUri: `http://127.0.0.1:${bound}/callback`,
    close,
    code: (state) => new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the sign-in did not finish in time')), timeoutMs)
      const stop = () => reject(new Error('the sign-in was cancelled'))
      signal?.addEventListener('abort', stop, { once: true })
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (req.method !== 'GET' || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
          res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(callbackPage)
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        const error = url.searchParams.get('error')
        const code = url.searchParams.get('code')
        if (error || !code) reject(new Error(`the sign-in server answered ${(error ?? 'without a code').slice(0, 100)}`))
        else resolve(code)
      })
    }),
  }
}

/**
 * Signs in to the server at `serverUrl`. `confirm` sees the sign-in page's
 * host before the browser opens; `openBrowser` opens the page. The client is
 * `clientId` when the user entered one, else the one kept for the sign-in
 * server, else one Poutine registers and keeps. A kept client is dropped when
 * a sign-in with it fails, so the next sign-in registers again or asks for a
 * client id (a wrong entered id never comes back); an entered one is kept once
 * a sign-in with it worked.
 */
export async function signInToMcpServer(input: {
  serverUrl: string
  fetch: FetchLike
  clients: McpOAuthClients
  clientId?: string
  confirm: (signInHost: string) => Promise<boolean>
  openBrowser: (url: string) => Promise<void>
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<McpOAuthTokens> {
  const authorization = await discoverMcpAuthorization(input.serverUrl, input.fetch)
  const entered = input.clientId?.trim()
  const kept = entered ? null : await input.clients.get(authorization.issuer)
  if (!entered && !kept && !authorization.registrationEndpoint) throw new Error(`its sign-in server does not let apps register: ${enterClientId}`)
  if (!(await input.confirm(new URL(authorization.authorizationEndpoint).host))) throw new Error('the sign-in was not allowed')
  const listener = await listenForRedirect(input.timeoutMs ?? 300_000, input.signal, redirectPort(kept?.redirectUri))
  // A kept client is registered for one redirect address and the sign-in server rejects any other: when its port was taken, register again.
  const keptUsable = kept && (!kept.redirectUri || kept.redirectUri === listener.redirectUri)
  let client: McpOAuthClient | null = entered ? { clientId: entered } : keptUsable ? kept : null
  try {
    if (!client && authorization.registrationEndpoint) {
      client = await registerClient(input.fetch, authorization.registrationEndpoint, listener.redirectUri)
      await input.clients.set(authorization.issuer, client)
    }
    if (!client) throw new Error(`its sign-in server does not let apps register: ${enterClientId}`)
    const verifier = base64url(randomBytes(32))
    const state = base64url(randomBytes(16))
    const page = new URL(authorization.authorizationEndpoint)
    page.searchParams.set('response_type', 'code')
    page.searchParams.set('client_id', client.clientId)
    page.searchParams.set('redirect_uri', listener.redirectUri)
    page.searchParams.set('code_challenge', base64url(createHash('sha256').update(verifier).digest()))
    page.searchParams.set('code_challenge_method', 'S256')
    page.searchParams.set('state', state)
    page.searchParams.set('resource', input.serverUrl)
    if (authorization.scope) page.searchParams.set('scope', authorization.scope)
    const code = listener.code(state)
    // best-effort: the sign-in code waiter is settled by the token request, not by opening the browser
    code.catch(() => undefined)
    await input.openBrowser(page.toString())
    const tokens = await tokenRequest(input.fetch, authorization.tokenEndpoint, {
      grant_type: 'authorization_code',
      code: await code,
      redirect_uri: listener.redirectUri,
      code_verifier: verifier,
      resource: input.serverUrl,
      ...clientForm(client),
    })
    if (entered) await input.clients.set(authorization.issuer, client)
    return { ...tokens, tokenEndpoint: authorization.tokenEndpoint, issuer: authorization.issuer, ...clientOf(client), resource: input.serverUrl }
  } catch (error) {
    if (kept) await input.clients.delete(authorization.issuer).catch((error) => logElectronError('mcp_oauth.client_delete_failed', error))
    throw error
  } finally {
    listener.close()
  }
}
