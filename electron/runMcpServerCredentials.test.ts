import { describe, expect, it, vi } from 'vitest'
import { runMcpCredentialFailureMessage, type RunMcpServer } from '../src/domain/runMcpServers'
import type { McpOAuthTokens } from './mcpOAuth'
import { createRunMcpServerCredentials, mcpOAuthClientSecretName, runMcpServerSecretName } from './runMcpServerCredentials'
import { createSecretDestinations } from './secretDestinations'
import { loopbackRedirectReleased } from './testFixtures/loopbackRedirectReleased'
import { memorySecretStore } from './testFixtures/memorySecretStore'

const docs = { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: false } as const

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

function setup(servers: RunMcpServer[] = [docs, { kind: 'command', name: 'files', command: 'npx', args: [], trusted: false }], remote?: { fetch: FetchLike; openBrowser: (page: string) => Promise<void> }) {
  const store = memorySecretStore()
  const confirm = vi.fn(async () => false)
  const destinations = createSecretDestinations({ store, confirm })
  const credentials = createRunMcpServerCredentials({
    store,
    destinations,
    servers: () => servers,
    openBrowser: remote?.openBrowser ?? (async () => undefined),
    fetch: remote?.fetch ?? (async (_url, init) => {
      const form = new URLSearchParams(init.body as string)
      return new Response(JSON.stringify({ access_token: `fresh-from-${form.get('refresh_token')}`, token_type: 'Bearer', expires_in: 3600 }), { status: 200 })
    }),
  })
  return { store, confirm, credentials }
}

function signedIn(expiresAt: number): McpOAuthTokens {
  return { accessToken: 'old', refreshToken: 'refresh-1', expiresAt, tokenEndpoint: 'https://auth.example/token', issuer: 'https://auth.example', clientId: 'c', resource: docs.url }
}

describe('saved headers and sign-ins of added address servers (S14e, SEC-10)', () => {
  it('saves a header in the secret store bound to the address, and shows only header names', async () => {
    const { store, credentials } = setup()
    expect(await credentials.saveHeader('docs', 'Authorization', 'Bearer abc')).toEqual({ ok: true, status: { headerNames: ['Authorization'], signedIn: false } })
    expect(await credentials.saveHeader('docs', 'authorization', 'Bearer def')).toEqual({ ok: true, status: { headerNames: ['authorization'], signedIn: false } })
    expect(JSON.stringify(await credentials.status('docs'))).not.toContain('def')
    expect(store.values.get(`dest_${runMcpServerSecretName('docs')}`)).toBe('["https://docs.example/mcp"]')
    expect(await credentials.forget('docs')).toEqual({ ok: true, status: { headerNames: [], signedIn: false } })
    expect([...store.values.keys()]).toEqual([])
  })

  it.each([
    ['files', 'X-Key', 'v', { ok: false as const, reason: 'not-url-server' as const }],
    ['gone', 'X-Key', 'v', { ok: false as const, reason: 'not-url-server' as const }],
    ['docs', 'Bad Name', 'v', { ok: false as const, reason: 'bad-header-name' as const }],
    ['docs', 'Mcp-Session-Id', 'v', { ok: false as const, reason: 'reserved-header' as const, name: 'Mcp-Session-Id' }],
    ['docs', 'X-Key', 'a\r\nHost: evil', { ok: false as const, reason: 'header-value-invalid' as const, name: 'X-Key' }],
  ])('refuses a header for %s: %s', async (name, header, value, refused) => {
    const { store, credentials } = setup()
    expect(await credentials.saveHeader(name, header, value)).toEqual(refused)
    expect(runMcpCredentialFailureMessage(refused)).toMatch(/\S/u)
    expect(store.values.size).toBe(0)
  })

  it('refuses any credential for a plain-http public address', async () => {
    const { credentials } = setup([{ kind: 'url', name: 'docs', url: 'http://docs.example/mcp', trusted: false }])
    const refused = await credentials.saveHeader('docs', 'X-Key', 'v')
    expect(refused).toEqual({ ok: false, reason: 'needs-https', name: 'docs' })
    if (!refused.ok) expect(runMcpCredentialFailureMessage(refused)).toBe('docs needs an https address before Poutine sends it a credential.')
  })

  it('gives a run the saved headers, a sign-in token in place of a saved Authorization, and refreshes a token about to end', async () => {
    const { store, credentials } = setup()
    expect(await credentials.httpAuth(docs)).toBeUndefined()
    await store.set(runMcpServerSecretName('docs'), JSON.stringify({ headers: { Authorization: 'Bearer saved', 'X-Team': 't' }, oauth: signedIn(Date.now() + 1_000) }))
    await store.set(`dest_${runMcpServerSecretName('docs')}`, JSON.stringify([docs.url]))
    const auth = await credentials.httpAuth(docs)
    expect(auth?.headers()).toEqual({ 'X-Team': 't', authorization: 'Bearer fresh-from-refresh-1' })
    expect(JSON.parse(store.values.get(runMcpServerSecretName('docs')) ?? '{}').oauth.accessToken).toBe('fresh-from-refresh-1')
    expect(await auth?.refresh?.()).toBe(true)
  })

  it('refuses the run when the saved credentials are bound to another address and the user does not allow it', async () => {
    const { store, confirm, credentials } = setup()
    await store.set(runMcpServerSecretName('docs'), JSON.stringify({ headers: { 'X-Key': 'v' } }))
    await store.set(`dest_${runMcpServerSecretName('docs')}`, JSON.stringify(['https://elsewhere.example/mcp']))
    await expect(credentials.httpAuth(docs)).rejects.toThrow('The saved headers and sign-in of docs may not go to https://docs.example/mcp, so the run was refused.')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('forgets, from the saved secrets alone, the credentials of every server the saved list drops or moves (S14e, S14f)', async () => {
    const servers: RunMcpServer[] = [docs, { ...docs, name: 'kept', url: 'https://kept.example/mcp' }, { ...docs, name: 'moved' }, { ...docs, name: 'gone' }]
    const { store, credentials } = setup(servers)
    for (const name of ['docs', 'kept', 'moved', 'gone']) await credentials.saveHeader(name, 'X-Key', 'v')
    await store.set('apiKey_other', 'k')
    // The list the credentials were saved under is not needed: a list that did not parse leaves them findable.
    await credentials.forgetUnlisted([{ ...docs, trusted: true }, { ...docs, name: 'kept', url: 'https://kept.example/mcp/' }, { ...docs, name: 'moved', url: 'https://other.example/mcp' }, { kind: 'command', name: 'gone', command: 'npx', args: [], trusted: false }])
    expect([...store.values.keys()].sort()).toEqual(['apiKey_other', `dest_${runMcpServerSecretName('docs')}`, `dest_${runMcpServerSecretName('kept')}`, runMcpServerSecretName('docs'), runMcpServerSecretName('kept')].sort())
    await credentials.forgetUnlisted([])
    expect([...store.values.keys()]).toEqual(['apiKey_other'])
  })

  it('keeps one OAuth client per sign-in server in the secret store, shared by its servers, and forgets it with the last sign-in there (S14f, S14g)', async () => {
    const registrations: string[] = []
    const fetchImpl: FetchLike = async (url) => {
      if (url === docs.url || url === 'https://docs.example/wiki') return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } })
      if (url === 'https://docs.example/register') {
        registrations.push(url)
        return Response.json({ client_id: 'registered-1' }, { status: 201 })
      }
      if (url === 'https://docs.example/token') return Response.json({ access_token: 'token-1', token_type: 'Bearer' })
      return new Response(null, { status: 404 })
    }
    // The browser: the sign-in page sends it straight back to Poutine's loopback redirect with a code.
    const openBrowser = async (page: string) => {
      const sent = new URL(page)
      const back = new URL(sent.searchParams.get('redirect_uri') ?? '')
      back.search = new URLSearchParams({ code: 'code-1', state: sent.searchParams.get('state') ?? '' }).toString()
      await fetch(back)
    }
    const { store, credentials } = setup([docs, { ...docs, name: 'wiki', url: 'https://docs.example/wiki' }], { fetch: fetchImpl, openBrowser })
    const client = mcpOAuthClientSecretName('https://docs.example')
    expect(await credentials.signIn('docs', async () => true)).toEqual({ ok: true, status: { headerNames: [], signedIn: true } })
    await loopbackRedirectReleased((JSON.parse(store.values.get(client) ?? '{}') as { redirectUri?: string }).redirectUri)
    expect(await credentials.signIn('wiki', async () => true)).toEqual({ ok: true, status: { headerNames: [], signedIn: true } })
    expect(registrations).toHaveLength(1)
    expect(JSON.parse(store.values.get(client) ?? '{}')).toMatchObject({ clientId: 'registered-1' })
    expect(mcpOAuthClientSecretName('https://docs.example')).not.toBe(mcpOAuthClientSecretName('https://docs.example/tenant'))
    await store.set(mcpOAuthClientSecretName('https://gone.example'), JSON.stringify({ clientId: 'stale' }))
    expect(await credentials.forget('docs')).toEqual({ ok: true, status: { headerNames: [], signedIn: false } })
    expect([...store.values.keys()].filter((key) => key.startsWith('mcpOAuthClient_'))).toEqual([client])
    await credentials.forgetUnlisted([])
    expect([...store.values.keys()]).toEqual([])
  })

})
