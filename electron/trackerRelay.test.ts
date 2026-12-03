import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer } from '../src/test/mockTracker/mockTrackerServer'
import { memorySecretStore } from './testFixtures/memorySecretStore'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createTrackerRelay, registerTrackerRelayIpc, trackerCredentialSecretName, trackerFetchFailure, trackerRelayChannels, trackerSiteUrlAllowed, trackerTlsTrustHint } from './trackerRelay'
import { at } from '../src/test/at';


let server: MockTrackerServer

beforeEach(async () => {
  server = await startMockTrackerServer({ token: 'secret-token' })
})

afterEach(async () => {
  await server.close()
})

describe('tracker relay credentials', () => {
  it('stores a credential per device and never returns the token', async () => {
    const store = memorySecretStore()
    const relay = createTrackerRelay({ store, fetch })
    await relay.setCredential('jira-acme_atlassian_net', { siteUrl: 'https://acme.atlassian.net/', authType: 'basic', username: 'me@acme.io', token: ' tok ' })
    const status = await relay.status('jira-acme_atlassian_net')
    expect(status).toEqual({ saved: true, siteUrl: 'https://acme.atlassian.net', authType: 'basic', username: 'me@acme.io' })
    expect(JSON.stringify(status)).not.toContain('tok')
    expect(store.values.has(trackerCredentialSecretName('jira-acme_atlassian_net'))).toBe(true)
    await relay.deleteCredential('jira-acme_atlassian_net')
    expect(await relay.status('jira-acme_atlassian_net')).toEqual({ saved: false })
  })

  it('rejects unsafe ids, sites and empty tokens', async () => {
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch })
    await expect(relay.setCredential('../x', { siteUrl: 'https://a.io', authType: 'bearer', token: 't' })).rejects.toThrow()
    await expect(relay.setCredential('asana-x', { siteUrl: 'http://evil.example', authType: 'bearer', token: 't' })).rejects.toThrow(/https/u)
    await expect(relay.setCredential('asana-x', { siteUrl: 'https://user:pw@a.io', authType: 'bearer', token: 't' })).rejects.toThrow()
    await expect(relay.setCredential('asana-x', { siteUrl: 'https://a.io', authType: 'bearer', token: '  ' })).rejects.toThrow(/empty/u)
    await expect(relay.setCredential('jira-x', { siteUrl: 'https://a.io', authType: 'basic', token: 't' })).rejects.toThrow(/email|user/u)
  })

  it('allows plain http only for loopback and private-network sites', () => {
    expect(trackerSiteUrlAllowed('https://acme.atlassian.net')).toBe(true)
    expect(trackerSiteUrlAllowed('https://jira.corp.example/jira')).toBe(true)
    expect(trackerSiteUrlAllowed('http://127.0.0.1:4010')).toBe(true)
    expect(trackerSiteUrlAllowed('http://10.1.2.3:8080')).toBe(true)
    expect(trackerSiteUrlAllowed('http://jira.example.com')).toBe(false)
    expect(trackerSiteUrlAllowed('ftp://a.io')).toBe(false)
    expect(trackerSiteUrlAllowed('https://a.io/?q=1')).toBe(false)
  })
})

describe('tracker relay requests', () => {
  it('sends to the credential site with the stored auth (mock tracker round trip)', async () => {
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch })
    await relay.setCredential('mock-local', { siteUrl: server.url, authType: 'bearer', token: 'secret-token' })
    const result = await relay.request('mock-local', { method: 'GET', path: '/api/projects/MOCK' })
    expect(result).toMatchObject({ ok: true, status: 200 })
    expect(result.ok && JSON.parse(result.body)).toEqual({ key: 'MOCK', name: 'Mock project' })
  })

  it('sends only to a site a mounted vault links (SEC-1): it is no proxy to any host a renderer names', async () => {
    const fetchImpl = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response('{}', { status: 200 })))
    const linked = ['https://gitlab.corp.example/gitlab']
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: fetchImpl, linkedSites: async () => linked })
    // The attack: a renderer saves a credential for a host of its choice and sends through main.
    await relay.setCredential('gitlab-evil', { siteUrl: 'https://exfil.example', authType: 'bearer', token: 'anything' })
    await expect(relay.request('gitlab-evil', { method: 'POST', path: '/collect', body: 'vault data' })).resolves.toMatchObject({ ok: false, code: 'not-linked' })
    // Same host, another path prefix: not the linked site either.
    await relay.setCredential('gitlab-other', { siteUrl: 'https://gitlab.corp.example/other', authType: 'bearer', token: 'tok' })
    await expect(relay.request('gitlab-other', { method: 'GET', path: '/api/v4/user' })).resolves.toMatchObject({ ok: false, code: 'not-linked' })
    expect(fetchImpl).not.toHaveBeenCalled()
    await relay.setCredential('gitlab-corp', { siteUrl: 'https://gitlab.corp.example/gitlab/', authType: 'bearer', token: 'tok' })
    await expect(relay.request('gitlab-corp', { method: 'GET', path: '/api/v4/user' })).resolves.toMatchObject({ ok: true, status: 200 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('builds Basic auth for Jira Cloud and keeps only allowed headers', async () => {
    const fetchImpl = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'x=1' } })))
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: fetchImpl })
    await relay.setCredential('jira-acme', { siteUrl: 'https://acme.atlassian.net/jira', authType: 'basic', username: 'me@acme.io', token: 'tok' })
    const result = await relay.request('jira-acme', {
      method: 'POST',
      path: '/rest/api/3/issue',
      query: { expand: 'names' },
      body: '{"a":1}',
      headers: { 'content-type': 'application/json', authorization: 'Bearer stolen', cookie: 'x', 'x-atlassian-token': 'no-check' },
    })
    expect(result).toMatchObject({ ok: true, headers: { 'content-type': 'application/json' } })
    expect(result.ok && result.headers['set-cookie']).toBeUndefined()
    const [url, init] = at(fetchImpl.mock.calls, 0)
    expect(url).toBe('https://acme.atlassian.net/jira/rest/api/3/issue?expand=names')
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-atlassian-token': 'no-check', authorization: `Basic ${Buffer.from('me@acme.io:tok').toString('base64')}` })
    // A redirect fails the request (the token never follows it), and no session cookie is kept.
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' })
  })

  it('never follows a redirect with the token (real HTTP round trip)', async () => {
    const hits: Array<string | undefined> = []
    const redirecting = createServer((request, response) => {
      hits.push(request.headers.authorization)
      response.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' })
      response.end()
    })
    await new Promise<void>((resolve) => redirecting.listen(0, '127.0.0.1', resolve))
    try {
      const relay = createTrackerRelay({ store: memorySecretStore(), fetch })
      await relay.setCredential('gitlab-local', { siteUrl: `http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`, authType: 'bearer', token: 'pat' })
      const result = await relay.request('gitlab-local', { method: 'GET', path: '/api/v4/user' })
      expect(result).toMatchObject({ ok: false, code: 'invalid', error: expect.stringContaining('redirect') as unknown })
      expect(hits).toEqual(['Bearer pat'])
    } finally {
      redirecting.close()
    }
  })

  it('refuses paths that would leave the credential site', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('{}')))
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: fetchImpl })
    await relay.setCredential('mock-local', { siteUrl: server.url, authType: 'bearer', token: 'secret-token' })
    for (const path of ['https://evil.example/x', '//evil.example/x', 'api/x', '/api/../../x', '/api\\x']) {
      expect(await relay.request('mock-local', { method: 'GET', path })).toMatchObject({ ok: false, code: 'invalid' })
    }
    expect(await relay.request('mock-local', { method: 'TRACE' as 'GET', path: '/x' })).toMatchObject({ ok: false, code: 'invalid' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sends nothing while main says the device is offline (D2)', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('unreachable')))
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: fetchImpl, online: () => false })
    await relay.setCredential('mock-local', { siteUrl: 'https://tracker.example.com', authType: 'bearer', token: 't' })
    expect(await relay.request('mock-local', { method: 'GET', path: '/x' }))
      .toEqual({ ok: false, code: 'network', error: "You're offline, so Poutine couldn't reach tracker.example.com." })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports a missing credential and network failures as codes', async () => {
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: () => Promise.reject(new Error('ECONNREFUSED')) })
    expect(await relay.request('mock-none', { method: 'GET', path: '/x' })).toMatchObject({ ok: false, code: 'no-credential' })
    await relay.setCredential('mock-local', { siteUrl: 'http://127.0.0.1:1', authType: 'bearer', token: 't' })
    expect(await relay.request('mock-local', { method: 'GET', path: '/x' })).toMatchObject({ ok: false, code: 'network', error: expect.stringContaining('ECONNREFUSED') as unknown })
  })

  it.each([
    ['ECONNRESET', 'read ECONNRESET'],
    ['ETIMEDOUT', 'connect ETIMEDOUT 10.0.0.5:443'],
  ])('reports a Node fetch that fails with %s (in its cause) as an unreachable network failure (TQ5)', async (code, message) => {
    const failure = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(message), { code }) })
    const relay = createTrackerRelay({ store: memorySecretStore(), fetch: () => Promise.reject(failure) })
    await relay.setCredential('mock-local', { siteUrl: 'http://127.0.0.1:1', authType: 'bearer', token: 't' })
    expect(await relay.request('mock-local', { method: 'GET', path: '/x' })).toMatchObject({ ok: false, code: 'network', error: expect.stringContaining(code) as unknown })
  })

  it('names TLS and unreachable-host failures from both network stacks', () => {
    const site = 'https://gitlab.corp.example'
    // Chromium (net.fetch) puts the net error in the message…
    expect(trackerFetchFailure(new Error('net::ERR_CERT_AUTHORITY_INVALID'), site, false)).toMatchObject({ code: 'tls', error: expect.stringContaining(trackerTlsTrustHint()) as unknown })
    expect(trackerTlsTrustHint('win32')).toBe('trust its root certificate on this device')
    expect(trackerTlsTrustHint('linux')).toBe('trust its root certificate on this device')
    expect(trackerTlsTrustHint('darwin')).toBe('add its root certificate to the macOS keychain and trust it')
    expect(trackerFetchFailure(new Error('net::ERR_NAME_NOT_RESOLVED'), site, false)).toMatchObject({ code: 'network', error: expect.stringMatching(/Cannot reach gitlab\.corp\.example.*VPN/u) as unknown })
    // …Node's fetch in its cause.
    const nodeTls = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) })
    expect(trackerFetchFailure(nodeTls, site, false)).toMatchObject({ code: 'tls' })
    const nodeDns = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND gitlab.corp.example'), { code: 'ENOTFOUND' }) })
    expect(trackerFetchFailure(nodeDns, site, false)).toMatchObject({ code: 'network', error: expect.stringContaining('ENOTFOUND') as unknown })
    expect(trackerFetchFailure(new Error('aborted'), site, true)).toMatchObject({ code: 'network', error: expect.stringContaining('did not answer in time') as unknown })
  })

  it('registers purpose-scoped channels only', () => {
    const handlers = new Map<string, unknown>()
    registerTrackerRelayIpc({ handle: (channel, listener) => { handlers.set(channel, listener) } }, createTrackerRelay({ store: memorySecretStore(), fetch }))
    expect([...handlers.keys()].sort()).toEqual([...trackerRelayChannels].sort())
  })
})
