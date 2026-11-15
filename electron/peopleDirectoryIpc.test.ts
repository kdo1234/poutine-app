// Lookups run against a local mock HTTP server only — never a real service.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { peopleDirectoryTokenSecretName, registerPeopleDirectoryIpc } from './peopleDirectoryIpc'
import { memorySecretStore } from './testFixtures/memorySecretStore'
import { defaultPeopleDirectoryConfig } from '../src/domain/peopleDirectoryConfig'
import { at } from '../src/test/at';

type Handler = (event: unknown, ...args: unknown[]) => unknown
type Seen = { url: string; headers: IncomingHttpHeaders }

const fixtures: Record<string, (response: import('node:http').ServerResponse) => void> = {
  '/people?email=casey.morgan%40example.com': (response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ results: [{ first: 'Casey', last: 'Morgan', uid: 'u-1' }] }))
  },
  '/people?email=nobody%40example.com': (response) => response.writeHead(404).end('{"error":"not found"}'),
  '/people?email=locked%40example.com': (response) => response.writeHead(401).end('{"error":"token"}'),
  '/people?email=boom%40example.com': (response) => response.writeHead(500).end('oops'),
  '/people?email=slow%40example.com': (response) => {
    setTimeout(() => {
      if (!response.destroyed) response.writeHead(200).end('{}')
    }, 2_500)
  },
  '/people?email=garbled%40example.com': (response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"results": [ {"first": "Casey"')
  },
  '/people?email=moved%40example.com': (response) => response.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' }).end(),
  '/people?email=huge%40example.com': (response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ blob: 'x'.repeat(1_100_000) }))
  },
}

let server: Server
let origin = ''
let seen: Seen[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url ?? '', headers: request.headers })
    const fixture = fixtures[request.url ?? '']
    if (fixture) fixture(response)
    else response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})


function configYaml(overrides: Record<string, unknown> = {}) {
  const lines = [
    'format: poutine.people-directory.v1',
    'enabled: true',
    `urlTemplate: "${origin}/people?email={email}"`,
    'timeoutMs: 1000',
    'headers:',
    '  X-Client: poutine-test',
    'mapping:',
    '  root: results[0]',
    '  firstName: first',
  ]
  for (const [key, value] of Object.entries(overrides)) lines.push(`${key}: ${JSON.stringify(value)}`)
  return lines.join('\n')
}

function setup(options: { yaml?: string | null; consented?: string[] } = {}) {
  const handlers = new Map<string, Handler>()
  const store = memorySecretStore()
  const vaultFiles = new Map<string, string>()
  if (options.yaml !== null) vaultFiles.set('/vaults/work', options.yaml ?? configYaml())
  let consented = options.consented ?? [origin]
  registerPeopleDirectoryIpc({ handle: (channel, listener) => handlers.set(channel, listener as never) }, store, {
    readVaultConfig: async (root) => {
      if (root !== '/vaults/work') throw new Error('Vault path is not trusted by this app session.')
      return vaultFiles.get(root) ?? ''
    },
    consentedOrigins: async (vaultKey) => vaultKey === 'vault_work' ? consented : [],
  })
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
  const lookup = (email: string) => invoke('peopleDirectory:lookup', { vaultKey: 'vault_work', vaultRoot: '/vaults/work', email, config: defaultPeopleDirectoryConfig })
  return { handlers, store, vaultFiles, invoke, lookup, setConsented: (next: string[]) => { consented = next } }
}

beforeEach(() => {
  seen = []
})

describe('people directory lookup in main (mock HTTP server)', () => {
  it('returns the JSON answer and sends the configured headers', async () => {
    const { lookup } = setup()
    await expect(lookup('Casey.Morgan@Example.com')).resolves.toEqual({
      ok: true,
      status: 200,
      origin,
      body: { results: [{ first: 'Casey', last: 'Morgan', uid: 'u-1' }] },
    })
    expect(seen).toHaveLength(1)
    expect(at(seen, 0).headers['x-client']).toBe('poutine-test')
    expect(at(seen, 0).headers.accept).toBe('application/json')
    expect(at(seen, 0).headers.authorization).toBeUndefined()
  })

  it('maps 404 to not-found, 401 to unauthorized and 500 to http-error', async () => {
    const { lookup } = setup()
    await expect(lookup('nobody@example.com')).resolves.toEqual({ ok: false, reason: 'not-found', status: 404, origin })
    await expect(lookup('locked@example.com')).resolves.toEqual({ ok: false, reason: 'unauthorized', status: 401, origin })
    await expect(lookup('boom@example.com')).resolves.toEqual({ ok: false, reason: 'http-error', status: 500, origin })
  })

  it('times out after the configured timeout', async () => {
    const { lookup } = setup()
    const started = Date.now()
    await expect(lookup('slow@example.com')).resolves.toEqual({ ok: false, reason: 'timeout', origin })
    expect(Date.now() - started).toBeLessThan(2_400)
  })

  it('reports malformed JSON and oversized answers', async () => {
    const { lookup } = setup()
    await expect(lookup('garbled@example.com')).resolves.toEqual({ ok: false, reason: 'malformed-json', status: 200, origin })
    await expect(lookup('huge@example.com')).resolves.toEqual({ ok: false, reason: 'too-large', status: 200, origin })
  })

  it('never follows a redirect', async () => {
    const { lookup } = setup()
    await expect(lookup('moved@example.com')).resolves.toEqual({ ok: false, reason: 'redirect', status: 302, origin })
    expect(seen).toHaveLength(1)
  })

  it('asks for consent before any email leaves the device', async () => {
    const { lookup } = setup({ consented: [] })
    await expect(lookup('casey.morgan@example.com')).resolves.toEqual({ ok: false, reason: 'consent-required', origin })
    expect(seen).toHaveLength(0)
  })

  it('reads the config from the vault itself, not from the caller', async () => {
    const missing = setup({ yaml: null })
    await expect(missing.lookup('casey.morgan@example.com')).resolves.toEqual({ ok: false, reason: 'not-configured' })
    const disabled = setup({ yaml: configYaml().replace('enabled: true', 'enabled: false') })
    await expect(disabled.lookup('casey.morgan@example.com')).resolves.toEqual({ ok: false, reason: 'disabled' })
    const insecure = setup({ yaml: configYaml().replace(origin, 'http://directory.example.com') })
    await expect(insecure.lookup('casey.morgan@example.com')).resolves.toEqual({ ok: false, reason: 'invalid-config' })
    const { invoke } = setup()
    await expect(invoke('peopleDirectory:lookup', { vaultKey: 'vault_work', vaultRoot: '/etc', email: 'casey.morgan@example.com' })).rejects.toThrow(/not trusted/u)
    expect(seen).toHaveLength(0)
  })

  it('rejects an invalid email without a request', async () => {
    const { lookup } = setup()
    await expect(lookup('not an email')).resolves.toEqual({ ok: false, reason: 'invalid-email' })
    expect(seen).toHaveLength(0)
  })
})

describe('the device token', () => {
  it('is bound to the configured origin, sent as the auth header, and never returned', async () => {
    const { invoke, lookup, store } = setup()
    await expect(invoke('peopleDirectory:tokenStatus', 'vault_work')).resolves.toEqual({ saved: false })
    await expect(invoke('peopleDirectory:setToken', { vaultKey: 'vault_work', vaultRoot: '/vaults/work', token: ' tok-123 ' })).resolves.toEqual({ ok: true, origin })
    await expect(invoke('peopleDirectory:tokenStatus', 'vault_work')).resolves.toEqual({ saved: true, origin })
    expect(JSON.parse(store.values.get(peopleDirectoryTokenSecretName('vault_work'))!)).toEqual({ origin, token: 'tok-123' })
    await lookup('casey.morgan@example.com')
    expect(at(seen, 0).headers.authorization).toBe('Bearer tok-123')
    await invoke('peopleDirectory:deleteToken', 'vault_work')
    await expect(invoke('peopleDirectory:tokenStatus', 'vault_work')).resolves.toEqual({ saved: false })
  })

  it('uses the configured token header and scheme', async () => {
    const yaml = `${configYaml()}\nauth:\n  header: X-Api-Token\n  scheme: ""`
    const { invoke, lookup } = setup({ yaml })
    await invoke('peopleDirectory:setToken', { vaultKey: 'vault_work', vaultRoot: '/vaults/work', token: 'tok-456' })
    await lookup('casey.morgan@example.com')
    expect(at(seen, 0).headers['x-api-token']).toBe('tok-456')
    expect(at(seen, 0).headers.authorization).toBeUndefined()
  })

  it('is not sent when the synced URL moved to another origin', async () => {
    const { invoke, lookup, vaultFiles, setConsented } = setup()
    await invoke('peopleDirectory:setToken', { vaultKey: 'vault_work', vaultRoot: '/vaults/work', token: 'tok-123' })
    const moved = origin.replace('127.0.0.1', 'localhost')
    vaultFiles.set('/vaults/work', configYaml().replace(origin, moved))
    setConsented([moved])
    await expect(lookup('casey.morgan@example.com')).resolves.toEqual({ ok: false, reason: 'token-origin-mismatch', origin: moved })
    expect(seen).toHaveLength(0)
  })

  it('cannot be saved without a usable URL in the vault', async () => {
    const { invoke } = setup({ yaml: null })
    await expect(invoke('peopleDirectory:setToken', { vaultKey: 'vault_work', vaultRoot: '/vaults/work', token: 'tok' })).rejects.toThrow(/URL/u)
  })
})
