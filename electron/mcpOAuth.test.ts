import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bearerChallenge, discoverMcpAuthorization, refreshMcpOAuth, signInToMcpServer, type McpOAuthClient, type McpOAuthClients } from './mcpOAuth'
import { loopbackRedirectReleased } from './testFixtures/loopbackRedirectReleased'

const fetchImpl = (url: string, init: RequestInit) => fetch(url, init)
const servers: Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close()
    server.closeAllConnections()
  }
})

type Options = { metadata?: Record<string, unknown>; unsigned?: boolean; bare?: boolean }

/** Kept OAuth clients in memory, by issuer. */
function memoryClients(): McpOAuthClients & { kept: Map<string, McpOAuthClient> } {
  const kept = new Map<string, McpOAuthClient>()
  return {
    kept,
    get: async (issuer) => kept.get(issuer) ?? null,
    set: async (issuer, client) => { kept.set(issuer, client) },
    delete: async (issuer) => { kept.delete(issuer) },
  }
}

/**
 * An MCP server at /mcp that asks for a sign-in, with its sign-in server at
 * /auth. `bare`: it publishes no metadata, and signs in at /authorize, /token
 * and /register of its origin (the specification defaults).
 */
async function signInServer(options: Options = {}) {
  const seen = { registrations: [] as unknown[], authorizations: [] as URLSearchParams[], tokens: [] as URLSearchParams[] }
  let origin = ''
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', origin)
      if (options.bare && url.pathname !== '/mcp') url.pathname = `/auth${url.pathname}`
      const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (url.pathname === '/mcp') {
        if (options.unsigned || req.headers.authorization === 'Bearer access-1') return json(200, { jsonrpc: '2.0', id: 1, result: {} })
        res.writeHead(401, { 'www-authenticate': options.bare ? 'Bearer' : `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="files:read"` }).end()
        return
      }
      if (options.bare && url.pathname.startsWith('/auth/.well-known/')) return void res.writeHead(404).end()
      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: `${origin}/mcp`, authorization_servers: [`${origin}/auth`] })
      if (url.pathname === '/.well-known/oauth-authorization-server/auth') {
        return json(200, {
          issuer: `${origin}/auth`,
          authorization_endpoint: `${origin}/auth/authorize`,
          token_endpoint: `${origin}/auth/token`,
          registration_endpoint: `${origin}/auth/register`,
          code_challenge_methods_supported: ['S256'],
          ...options.metadata,
        })
      }
      if (url.pathname === '/auth/register') {
        seen.registrations.push(JSON.parse(body))
        return json(201, { client_id: `client-${seen.registrations.length}` })
      }
      if (url.pathname === '/auth/authorize') {
        seen.authorizations.push(url.searchParams)
        const back = new URL(url.searchParams.get('redirect_uri') ?? '')
        back.searchParams.set('code', 'code-1')
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        res.writeHead(302, { location: back.toString() }).end()
        return
      }
      if (url.pathname === '/auth/token') {
        const form = new URLSearchParams(body)
        seen.tokens.push(form)
        if (form.get('grant_type') === 'refresh_token') return json(200, { access_token: 'access-2', token_type: 'bearer', expires_in: 60 })
        const challenge = seen.authorizations.at(-1)?.get('code_challenge')
        const verified = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge
        if (!verified || form.get('code') !== 'code-1') return json(400, { error: 'invalid_grant' })
        return json(200, { access_token: 'access-1', token_type: 'Bearer', refresh_token: 'refresh-1', expires_in: 3600 })
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const address = server.address()
  origin = `http://127.0.0.1:${address && typeof address === 'object' ? address.port : 0}`
  return { url: `${origin}/mcp`, origin, seen }
}

/** The browser: a callback with the wrong state is refused, then the sign-in page's redirect lands. */
async function browser(page: string): Promise<void> {
  const redirect = (await fetch(page, { redirect: 'manual' })).headers.get('location') ?? ''
  const forged = new URL(redirect)
  forged.searchParams.set('state', 'forged')
  expect((await fetch(forged)).status).toBe(404)
  expect((await fetch(redirect)).status).toBe(200)
}

describe('MCP sign-in (S14e, SEC-10)', () => {
  it('discovers the sign-in server, registers with a loopback redirect, and exchanges the code with PKCE for the server as resource', async () => {
    const remote = await signInServer()
    const confirm = vi.fn(async () => true)
    const tokens = await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients: memoryClients(), confirm, openBrowser: browser })
    expect(confirm).toHaveBeenCalledWith(new URL(remote.origin).host)
    expect(tokens).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1', clientId: 'client-1', tokenEndpoint: `${remote.origin}/auth/token`, resource: remote.url })
    expect(tokens.expiresAt).toBeGreaterThan(Date.now())
    expect(remote.seen.registrations[0]).toMatchObject({ redirect_uris: [expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/u)], token_endpoint_auth_method: 'none' })
    const page = remote.seen.authorizations[0]
    expect(Object.fromEntries(['response_type', 'client_id', 'code_challenge_method', 'resource', 'scope'].map((key) => [key, page?.get(key)])))
      .toEqual({ response_type: 'code', client_id: 'client-1', code_challenge_method: 'S256', resource: remote.url, scope: 'files:read' })
    expect(remote.seen.tokens[0]?.get('resource')).toBe(remote.url)
    const fresh = await refreshMcpOAuth(tokens, fetchImpl)
    expect(fresh).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-1', clientId: 'client-1' })
  })

  it('opens nothing and registers nothing when the user does not allow the sign-in page', async () => {
    const remote = await signInServer()
    const openBrowser = vi.fn(browser)
    await expect(signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients: memoryClients(), confirm: async () => false, openBrowser })).rejects.toThrow('the sign-in was not allowed')
    expect(openBrowser).not.toHaveBeenCalled()
    expect(remote.seen.registrations).toEqual([])
  })

  it.each([
    [{ unsigned: true }, 'it does not ask for a sign-in'],
    [{ metadata: { authorization_endpoint: 'http://example.com/authorize' } }, 'its sign-in page is not an https address'],
    [{ metadata: { token_endpoint: 'ftp://example.com/token' } }, 'its token endpoint is not an https address'],
    [{ metadata: { code_challenge_methods_supported: ['plain'] } }, 'its sign-in server does not support PKCE (S256)'],
  ] as Array<[Options, string]>)('refuses a server whose sign-in cannot be done safely: %j', async (options, reason) => {
    const remote = await signInServer(options)
    await expect(discoverMcpAuthorization(remote.url, fetchImpl)).rejects.toThrow(reason)
  })

  it('signs in again with the kept client on the redirect address it registered (S14f)', async () => {
    const remote = await signInServer()
    const clients = memoryClients()
    const signIn = async () => {
      await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: browser })
      await loopbackRedirectReleased(clients.kept.get(`${remote.origin}/auth`)?.redirectUri)
    }
    // The first sign-in registers a client on the port the product bound with port 0; the test only dials that port, it never binds it.
    await signIn()
    await signIn()
    await signIn()
    const registered = (remote.seen.registrations[0] as { redirect_uris: string[] }).redirect_uris[0]
    expect(remote.seen.registrations).toHaveLength(1)
    expect(remote.seen.authorizations.map((page) => page.get('redirect_uri'))).toEqual([registered, registered, registered])
  })

  it('registers again, and keeps the new client, when the kept client\'s port is taken (S14f)', async () => {
    const remote = await signInServer()
    const clients = memoryClients()
    // The test holds an OS-assigned port for the whole test, so nothing else can take it and nothing has to be freed and re-taken.
    const taken = createServer()
    await new Promise<void>((resolve, reject) => { taken.once('error', reject); taken.listen(0, '127.0.0.1', resolve) })
    const takenRedirect = `http://127.0.0.1:${(taken.address() as { port: number }).port}/callback`
    clients.kept.set(`${remote.origin}/auth`, { clientId: 'kept-1', redirectUri: takenRedirect })
    try {
      expect(await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: browser })).toMatchObject({ clientId: 'client-1' })
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()))
    }
    expect(remote.seen.registrations).toHaveLength(1)
    const used = remote.seen.authorizations[0]?.get('redirect_uri')
    expect(used).not.toBe(takenRedirect)
    expect(remote.seen.registrations[0]).toMatchObject({ redirect_uris: [used] })
    expect(clients.kept.get(`${remote.origin}/auth`)?.redirectUri).toBe(used)
  })

  it('drops a kept client whose sign-in did not finish, so the next sign-in registers again (S14f)', async () => {
    const remote = await signInServer()
    const clients = memoryClients()
    await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: browser })
    await loopbackRedirectReleased(clients.kept.get(`${remote.origin}/auth`)?.redirectUri)
    await expect(signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: async () => undefined, timeoutMs: 50 }))
      .rejects.toThrow('the sign-in did not finish in time')
    expect(clients.kept.size).toBe(0)
    expect(await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: browser })).toMatchObject({ clientId: 'client-2' })
  })

  it('signs in with the client id the user entered where apps cannot register, and keeps it once it worked (S14f)', async () => {
    const remote = await signInServer({ metadata: { registration_endpoint: undefined } })
    const clients = memoryClients()
    const signIn = (clientId?: string) => signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, ...(clientId ? { clientId } : {}), confirm: async () => true, openBrowser: browser })
    await expect(signIn()).rejects.toThrow('its sign-in server does not let apps register: enter the client id you registered for Poutine (redirect address http://127.0.0.1/callback), or save a header instead')
    expect(await signIn(' mine ')).toMatchObject({ accessToken: 'access-1', clientId: 'mine' })
    expect(await signIn()).toMatchObject({ clientId: 'mine' })
    expect(remote.seen.authorizations.map((page) => page.get('client_id'))).toEqual(['mine', 'mine'])
    expect(remote.seen.registrations).toEqual([])
  })

  it('drops a kept entered client id whose sign-in did not finish, so the next sign-in asks for one again (S14g)', async () => {
    const remote = await signInServer({ metadata: { registration_endpoint: undefined } })
    const clients = memoryClients()
    expect(await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, clientId: 'wrong', confirm: async () => true, openBrowser: browser })).toMatchObject({ clientId: 'wrong', issuer: `${remote.origin}/auth` })
    await expect(signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: async () => undefined, timeoutMs: 50 }))
      .rejects.toThrow('the sign-in did not finish in time')
    expect(clients.kept.size).toBe(0)
    await expect(signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients, confirm: async () => true, openBrowser: browser })).rejects.toThrow('its sign-in server does not let apps register')
  })

  it('signs in at the server\'s own origin with the default endpoints when it publishes no metadata (S14f)', async () => {
    const remote = await signInServer({ bare: true })
    expect(await discoverMcpAuthorization(remote.url, fetchImpl)).toEqual({
      issuer: remote.origin, authorizationEndpoint: `${remote.origin}/authorize`, tokenEndpoint: `${remote.origin}/token`, registrationEndpoint: `${remote.origin}/register`,
    })
    expect(await signInToMcpServer({ serverUrl: remote.url, fetch: fetchImpl, clients: memoryClients(), confirm: async () => true, openBrowser: browser }))
      .toMatchObject({ accessToken: 'access-1', clientId: 'client-1', tokenEndpoint: `${remote.origin}/token` })
  })

  it('reads the parameters of a Bearer challenge', () => {
    expect(bearerChallenge('Bearer realm="x", resource_metadata="https://a.example/.well-known/oauth-protected-resource", scope=files')).toEqual({
      realm: 'x', resource_metadata: 'https://a.example/.well-known/oauth-protected-resource', scope: 'files',
    })
    expect(bearerChallenge('Basic realm="x"')).toEqual({})
  })

  it.each([
    ['Bearer a=b', { a: 'b' }],
    ['Bearer 9-abc=1, x_y-z = "q\\"r"', { abc: '1', 'x_y-z': 'q"r' }],
    ['Bearer 9-=1', {}],
    ['Bearer a="x"b=2', { a: 'x', b: '2' }],
    ['Bearer a=1,b=2', { a: '1', b: '2' }],
    ['bearer  -x=1', { x: '1' }],
  ])('reads the parameters of %j', (header, expected) => {
    expect(bearerChallenge(header)).toEqual(expected)
  })

  it('reads a very long parameter name without scanning every start', () => {
    expect(bearerChallenge(`Bearer ${'a'.repeat(200_000)}`)).toEqual({})
    expect(bearerChallenge(`Bearer ${'a'.repeat(200_000)}=1`)).toEqual({ [`${'a'.repeat(200_000)}`]: '1' })
  })
})
