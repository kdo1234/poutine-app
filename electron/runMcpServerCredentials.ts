/**
 * Saved request headers and sign-ins of the address servers in "MCP servers
 * for Poutine runs" (SEC-10, S14e). Each server's credentials are one secret in
 * the main-process secret store (electron/secretStore.ts), bound to the
 * server's address when saved (electron/secretDestinations.ts), and sent only
 * by main's own client (electron/addedMcpServers.ts) to that address. The
 * renderer can save a header, start a sign-in, forget both, and read which
 * header names are saved and whether a sign-in is; it never reads a value back.
 *
 * Saving the list forgets the credentials of every server it does not keep at
 * the address they were saved for (`forgetUnlisted`, from the saved secrets
 * themselves, so it works when the old list did not parse), so a credential
 * never follows a renamed address.
 *
 * The OAuth client of each sign-in server is one more secret
 * (`mcpOAuthClient_<issuer digest>`), shared by every server that signs in
 * there, so Poutine registers once per sign-in server (electron/mcpOAuth.ts).
 * It is forgotten with the last saved sign-in at that sign-in server (when a
 * sign-in is forgotten or the list is saved), so no client outlives its use.
 */
import { createHash } from 'node:crypto'
import { credentialTransportAllowed } from '../src/domain/loopbackUrl'
import {
  maxRunMcpHeaders,
  runMcpHeaderProblem,
  type AddedRunMcpServer,
  type RunMcpServer,
  type RunMcpServerCredentialResult,
  type RunMcpServerCredentialStatus,
} from '../src/domain/runMcpServers'
import { refreshMcpOAuth, signInToMcpServer, type McpOAuthClient, type McpOAuthClients, type McpOAuthTokens } from './mcpOAuth'
import { normalizedSecretDestination, type SecretDestinations } from './secretDestinations'
import type { SecretStore } from './secretStore'
import { assertSafeSecretKey } from './security'
import { fetchWithTimeout } from '../src/domain/fetchTimeout'
import { serialByKey } from '../src/domain/keyedSerial.ts'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'
import { nowMs } from '../src/domain/dateKeys'

type UrlServer = Extract<AddedRunMcpServer, { kind: 'url' }>
type FetchLike = (url: string, init: RequestInit) => Promise<Response>
type Saved = { headers: Record<string, string>; oauth?: McpOAuthTokens }


/** What main's client sends to one address server: the saved headers, and a refresh for an ended sign-in. */
export type AddedServerHttpAuth = {
  headers: () => Record<string, string>
  /** True when a fresh access token is in place, so the request may be sent again. */
  refresh?: () => Promise<boolean>
}

/** Refresh an access token this close to its end before the run's first request. */
const refreshMarginMs = 60_000

const secretPrefix = 'runMcp_'
const clientPrefix = 'mcpOAuthClient_'

export function runMcpServerSecretName(name: string): string {
  return assertSafeSecretKey(`${secretPrefix}${name}`)
}

/** The secret that keeps the OAuth client Poutine uses at the sign-in server `issuer`. */
export function mcpOAuthClientSecretName(issuer: string): string {
  return assertSafeSecretKey(`${clientPrefix}${createHash('sha256').update(issuer).digest('hex').slice(0, 40)}`)
}

function parseClient(raw: string | null): McpOAuthClient | null {
  if (!raw) return null
  try {
    const parsed = decodeJsonOrThrow(raw, isPartialRecord<McpOAuthClient>)
    if (typeof parsed.clientId !== 'string' || !parsed.clientId) return null
    return {
      clientId: parsed.clientId,
      ...(typeof parsed.clientSecret === 'string' ? { clientSecret: parsed.clientSecret } : {}),
      ...(typeof parsed.redirectUri === 'string' ? { redirectUri: parsed.redirectUri } : {}),
    }
  } catch {
    // best-effort: malformed stored client text is not a client
    return null
  }
}

function parseSaved(raw: string | null): Saved | null {
  if (!raw) return null
  try {
    const parsed = decodeJsonOrThrow(raw, isPartialRecord<Saved>)
    const headers = parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
      ? Object.fromEntries(Object.entries(parsed.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
    const oauth = parsed.oauth && typeof parsed.oauth.accessToken === 'string' && typeof parsed.oauth.issuer === 'string' ? parsed.oauth : undefined
    return { headers, ...(oauth ? { oauth } : {}) }
  } catch {
    // best-effort: malformed stored credential text is not credentials
    return null
  }
}

/** The server name an IPC call gave, or '' (which names no server). */
function nameOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function statusOf(saved: Saved | null): RunMcpServerCredentialStatus {
  return { headerNames: Object.keys(saved?.headers ?? {}), signedIn: Boolean(saved?.oauth) }
}

type UrlServerRefusal = { ok: false; reason: 'not-url-server' } | { ok: false; reason: 'needs-https'; name: string }

function isUrlServer(value: UrlServer | UrlServerRefusal): value is UrlServer {
  return !('ok' in value)
}

export function createRunMcpServerCredentials(deps: {
  store: Pick<SecretStore, 'get' | 'set' | 'delete' | 'names'>
  destinations: Pick<SecretDestinations, 'bindOnSave' | 'clear' | 'approve' | 'bound'>
  /** The saved list (app settings); a list that does not parse is empty here. */
  servers: () => readonly RunMcpServer[]
  openBrowser: (url: string) => Promise<void>
  /** Main's HTTP client: Chromium's stack in the app (electron/fetchOnlySession.ts), so a corporate proxy and CA apply. */
  fetch: FetchLike
}) {
  const fetchImpl: FetchLike = (url, init) => fetchWithTimeout(
    (target, request) => deps.fetch(typeof target === 'string' ? target : url, request ?? {}),
    url,
    init,
  )
  const queues = serialByKey()

  /** One change at a time per server: a refresh never overwrites a header saved meanwhile. */
  function serial<T>(name: string, work: () => Promise<T>): Promise<T> {
    return queues.run(name, work)
  }

  function urlServer(name: unknown): UrlServer | UrlServerRefusal {
    const server = deps.servers().find((entry) => entry.name === name)
    if (!server || server.kind !== 'url') return { ok: false, reason: 'not-url-server' }
    if (!credentialTransportAllowed(server.url)) return { ok: false, reason: 'needs-https', name: server.name }
    return server
  }

  async function read(name: string): Promise<Saved | null> {
    return parseSaved(await deps.store.get(runMcpServerSecretName(name)))
  }

  async function write(server: UrlServer, saved: Saved): Promise<RunMcpServerCredentialStatus> {
    const secret = runMcpServerSecretName(server.name)
    await deps.store.set(secret, JSON.stringify(saved))
    await deps.destinations.bindOnSave(secret, normalizedSecretDestination(server.url))
    return statusOf(saved)
  }

  async function forget(name: string): Promise<void> {
    const secret = runMcpServerSecretName(name)
    await deps.store.delete(secret)
    await deps.destinations.clear(secret)
  }

  const clients: McpOAuthClients = {
    get: async (issuer) => parseClient(await deps.store.get(mcpOAuthClientSecretName(issuer))),
    set: (issuer, client) => deps.store.set(mcpOAuthClientSecretName(issuer), JSON.stringify(client)),
    delete: (issuer) => deps.store.delete(mcpOAuthClientSecretName(issuer)),
  }

  /** Sign-ins under way; a client one just registered has no saved sign-in naming it yet. */
  let signingIn = 0

  /** Forgets every kept client no saved sign-in uses. Skipped while a sign-in is under way. */
  async function forgetUnusedClients(): Promise<void> {
    if (signingIn > 0) return
    const saved = await Promise.all((await deps.store.names(secretPrefix)).map(async (secret) => parseSaved(await deps.store.get(secret))))
    const used = new Set(saved.flatMap((entry) => entry?.oauth ? [mcpOAuthClientSecretName(entry.oauth.issuer)] : []))
    if (signingIn > 0) return
    await Promise.all((await deps.store.names(clientPrefix)).filter((secret) => !used.has(secret)).map((secret) => deps.store.delete(secret)))
  }

  /** Does `servers` keep the server whose credentials are `secret` at an address they are bound to? An unreadable binding keeps them. */
  async function kept(secret: string, servers: readonly RunMcpServer[]): Promise<boolean> {
    const server = servers.find((entry) => entry.kind === 'url' && runMcpServerSecretName(entry.name) === secret)
    if (server?.kind !== 'url') return false
    // best-effort: a destination list that fails does not prove the server is bound
    const bound = await deps.destinations.bound(secret).catch(() => null)
    return bound === null || bound.includes(normalizedSecretDestination(server.url))
  }

  return {
    async status(name: unknown): Promise<RunMcpServerCredentialResult> {
      try {
        const server = urlServer(name)
        if (!isUrlServer(server)) return server
        return { ok: true, status: statusOf(await read(server.name)) }
      } catch {
        return { ok: false, reason: 'credential-failed' }
      }
    },

    saveHeader(name: unknown, header: unknown, value: unknown): Promise<RunMcpServerCredentialResult> {
      return serial(nameOf(name), async () => {
        try {
          const server = urlServer(name)
          if (!isUrlServer(server)) return server
          const headerName = typeof header === 'string' ? header.trim() : ''
          const headerValue = typeof value === 'string' ? value.trim() : ''
          const problem = runMcpHeaderProblem(headerName, headerValue)
          if (problem === 'bad-header-name') return { ok: false, reason: 'bad-header-name' }
          if (problem === 'reserved-header') return { ok: false, reason: 'reserved-header', name: headerName }
          if (problem === 'header-needs-value') return { ok: false, reason: 'header-needs-value', name: headerName }
          if (problem === 'header-value-invalid') return { ok: false, reason: 'header-value-invalid', name: headerName }
          const saved = (await read(server.name)) ?? { headers: {} }
          const headers = Object.fromEntries(Object.entries(saved.headers).filter(([key]) => key.toLowerCase() !== headerName.toLowerCase()))
          if (Object.keys(headers).length >= maxRunMcpHeaders) return { ok: false, reason: 'too-many-headers' }
          return { ok: true, status: await write(server, { ...saved, headers: { ...headers, [headerName]: headerValue } }) }
        } catch {
          return { ok: false, reason: 'credential-failed' }
        }
      })
    },

    /**
     * `confirm` is asked, naming the sign-in page's host, before the browser
     * opens it. `clientId` is the one the user registered for Poutine at a
     * sign-in server that does not let apps register; blank uses the kept one.
     */
    signIn(name: unknown, confirm: (host: string) => Promise<boolean>, clientId?: unknown): Promise<RunMcpServerCredentialResult> {
      return serial(nameOf(name), async () => {
        signingIn += 1
        try {
          const server = urlServer(name)
          if (!isUrlServer(server)) return server
          const oauth = await signInToMcpServer({
            serverUrl: server.url,
            fetch: fetchImpl,
            clients,
            ...(typeof clientId === 'string' && clientId.trim() ? { clientId: clientId.trim() } : {}),
            confirm,
            openBrowser: deps.openBrowser,
          })
          const saved = (await read(server.name)) ?? { headers: {} }
          return { ok: true, status: await write(server, { ...saved, oauth }) }
        } catch {
          return { ok: false, reason: 'sign-in-failed', name: nameOf(name) }
        } finally {
          signingIn -= 1
        }
      })
    },

    forget(name: unknown): Promise<RunMcpServerCredentialResult> {
      return serial(nameOf(name), async () => {
        try {
          const server = urlServer(name)
          if (!isUrlServer(server)) return server
          await forget(server.name)
          await forgetUnusedClients()
          return { ok: true, status: statusOf(null) }
        } catch {
          return { ok: false, reason: 'credential-failed' }
        }
      })
    },

    /**
     * Forgets the saved credentials of every server `servers` (the list just
     * saved) does not keep at the address they were saved for, then every kept
     * OAuth client no remaining sign-in uses.
     */
    async forgetUnlisted(servers: readonly RunMcpServer[]): Promise<void> {
      const secrets = await deps.store.names(secretPrefix)
      await Promise.all(secrets.map((secret) => {
        const name = secret.slice(secretPrefix.length)
        return serial(name, async () => {
          if (!(await kept(secret, servers))) await forget(name)
        })
      }))
      await forgetUnusedClients()
    },

    /**
     * The credentials one run sends to `server`, or undefined when none are
     * saved. Throws (refusing the run) when they may not go to its address.
     */
    async httpAuth(server: UrlServer): Promise<AddedServerHttpAuth | undefined> {
      const initial = await read(server.name)
      if (!initial) return undefined
      const secret = runMcpServerSecretName(server.name)
      if (!credentialTransportAllowed(server.url)
        || !(await deps.destinations.approve(secret, normalizedSecretDestination(server.url), `the MCP server ${server.name}`))) {
        throw new Error(`The saved headers and sign-in of ${server.name} may not go to ${server.url}, so the run was refused.`)
      }
      let live: Saved = initial
      const refresh = (): Promise<boolean> => serial(server.name, async () => {
        const current = await read(server.name)
        if (!current?.oauth?.refreshToken) return false
        try {
          const next: Saved = { ...current, oauth: await refreshMcpOAuth(current.oauth, fetchImpl) }
          await write(server, next)
          live = next
          return true
        } catch {
          // best-effort: a sign-in refresh that fails keeps the credentials already saved
          return false
        }
      })
      if (live.oauth?.expiresAt !== undefined && live.oauth.expiresAt - nowMs() < refreshMarginMs) await refresh()
      return {
        // A sign-in's token replaces a saved Authorization header.
        headers: () => live.oauth
          ? { ...Object.fromEntries(Object.entries(live.headers).filter(([key]) => key.toLowerCase() !== 'authorization')), authorization: `Bearer ${live.oauth.accessToken}` }
          : { ...live.headers },
        ...(initial.oauth?.refreshToken ? { refresh } : {}),
      }
    },
  }
}

export type RunMcpServerCredentials = ReturnType<typeof createRunMcpServerCredentials>

type IpcLike<Event> = Pick<IpcRegistrar<Event>, 'handle'>

/** The renderer's four calls: status, save a header, sign in (with an optional client id), forget. None returns a secret. */
export function registerRunMcpServerCredentialsIpc<Event>(
  ipc: IpcLike<Event>,
  credentials: RunMcpServerCredentials,
  /** Main's native question in the asking window before the browser opens the sign-in page. */
  confirmSignIn: (event: Event, server: string, host: string) => Promise<boolean>,
): void {
  ipc.handle('coding-agent:mcp-server-credentials', (_event, name: unknown) => credentials.status(name))
  ipc.handle('coding-agent:save-mcp-server-header', (_event, name: unknown, header: unknown, value: unknown) => credentials.saveHeader(name, header, value))
  ipc.handle('coding-agent:sign-in-mcp-server', (event, name: unknown, clientId: unknown) => credentials.signIn(name, (host) => confirmSignIn(event, nameOf(name), host), clientId))
  ipc.handle('coding-agent:forget-mcp-server-credentials', (_event, name: unknown) => credentials.forget(name))
}
