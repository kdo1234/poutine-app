import { afterEach, describe, expect, it } from 'vitest'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { componentRequest } from './componentInstaller'
import { parseBearerChallenge } from './registryTokenChallenge'

type Fixture = Awaited<ReturnType<typeof startComponentFixtureServer>>
const servers: Fixture[] = []
const start = async (routes: Parameters<typeof startComponentFixtureServer>[0]) => {
  const server = await startComponentFixtureServer(routes)
  servers.push(server)
  return server
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

const options = { fetchImpl: guardedFetch, allowHttpLoopback: true }
const secretToken = 'registry-token-value-1234'
const challengeFor = (realm: string) => ({ 'www-authenticate': `Bearer realm="${realm}",service="mirror.test",scope="repository:lib/tool:pull"` })

/** A registry that wants a Bearer token: 401 with a challenge until the right Authorization arrives. */
function registryRoute(realm: () => string, then?: () => { status: number; headers?: Record<string, string>; body?: string }) {
  return (request: { headers: { authorization?: string } }) => request.headers.authorization === `Bearer ${secretToken}`
    ? then?.() ?? { status: 200, body: 'blob bytes' }
    : { status: 401, body: 'unauthorized', headers: challengeFor(realm()) }
}

const tokenOk = () => ({ status: 200, body: JSON.stringify({ token: secretToken }) })

describe('Docker registry token challenge', () => {
  it('parses a Bearer challenge and ignores other schemes', () => {
    expect(parseBearerChallenge('Bearer realm="https://auth.example/token",service="reg",scope="repository:a/b:pull"')).toEqual({ realm: 'https://auth.example/token', service: 'reg', scope: 'repository:a/b:pull' })
    expect(parseBearerChallenge('Basic realm="x"')).toBeNull()
    expect(parseBearerChallenge('Bearer error="invalid_token"')).toBeNull()
    expect(parseBearerChallenge(null)).toBeNull()
  })

  it('reads a long registry header with no parameter in linear time', () => {
    const header = `Bearer ${'a'.repeat(200_000)} realm="https://auth.example/token"`
    const started = performance.now()
    expect(parseBearerChallenge(header)).toEqual({ realm: 'https://auth.example/token' })
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('fetches an anonymous token from another origin and retries once with it', async () => {
    const tokens = await start({ '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': tokenOk })
    const registry = await start({ '/v2/lib/tool/blobs/sha256:x': registryRoute(() => `${tokens.origin}/token`) })
    const response = await componentRequest(`${registry.origin}/v2/lib/tool/blobs/sha256:x`, options)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('blob bytes')
    expect(registry.requests.map((r) => r.headers.authorization)).toEqual([undefined, `Bearer ${secretToken}`])
    expect(tokens.requests).toHaveLength(1)
    expect(tokens.requests[0]?.headers.authorization).toBeUndefined()
  })

  it('sends the saved credential to a realm on the origin it is bound to, and Bearer afterwards', async () => {
    let registryOrigin = ''
    const registry = await start({
      '/v2/lib/tool/manifests/1': registryRoute(() => `${registryOrigin}/token`),
      '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': tokenOk,
    })
    registryOrigin = registry.origin
    const authorization = `Basic ${Buffer.from('user:secret').toString('base64')}`
    const response = await componentRequest(`${registry.origin}/v2/lib/tool/manifests/1`, { ...options, auth: { origin: registry.origin, authorization } })
    expect(response.status).toBe(200)
    const sent = registry.requests.map((r) => r.headers.authorization)
    // the first try carries the saved credential, the token fetch carries it, the retry carries only the token
    expect(sent).toEqual([authorization, authorization, `Bearer ${secretToken}`])
  })

  it('does not send the saved credential to a realm on another origin', async () => {
    const tokens = await start({ '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': tokenOk })
    const registry = await start({ '/v2/x': registryRoute(() => `${tokens.origin}/token`) })
    const authorization = 'Basic dXNlcjpzZWNyZXQ='
    await componentRequest(`${registry.origin}/v2/x`, { ...options, auth: { origin: registry.origin, authorization } })
    expect(tokens.requests[0]?.headers.authorization).toBeUndefined()
  })

  it('never loops: a second 401 is returned as is after one token fetch', async () => {
    const tokens = await start({ '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': tokenOk })
    const registry = await start({ '/v2/x': () => ({ status: 401, body: 'no', headers: challengeFor(`${tokens.origin}/token`) }) })
    const response = await componentRequest(`${registry.origin}/v2/x`, options)
    expect(response.status).toBe(401)
    expect(registry.requests).toHaveLength(2)
    expect(tokens.requests).toHaveLength(1)
  })

  it('refuses a plain-http realm that is not loopback, without a token request', async () => {
    const registry = await start({ '/v2/x': () => ({ status: 401, headers: challengeFor('http://auth.example/token') }) })
    await expect(componentRequest(`${registry.origin}/v2/x`, options)).rejects.toThrow(/token service must use https/)
    expect(registry.requests).toHaveLength(1)
  })

  it('does not follow a redirect from the realm, and keeps the token out of the error', async () => {
    const tokens = await start({ '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': () => ({ status: 302, headers: { location: 'http://127.0.0.1:1/elsewhere' } }) })
    const registry = await start({ '/v2/x': registryRoute(() => `${tokens.origin}/token`) })
    const failure = await componentRequest(`${registry.origin}/v2/x`, { ...options, auth: { origin: registry.origin, authorization: 'Basic c2VjcmV0cGFpcg==' } }).catch((error: unknown) => error)
    expect(String(failure)).toMatch(/refused to give a registry token \(302\)/)
    expect(String(failure)).not.toContain('c2VjcmV0cGFpcg==')
  })

  it('sends the token only to the issuing origin, not to a redirect target', async () => {
    const storage = await start({ '/blob': () => ({ status: 200, body: 'signed bytes' }) })
    const tokens = await start({ '/token?service=mirror.test&scope=repository%3Alib%2Ftool%3Apull': tokenOk })
    const registry = await start({ '/v2/blob': registryRoute(() => `${tokens.origin}/token`, () => ({ status: 307, headers: { location: `${storage.origin}/blob` } })) })
    const response = await componentRequest(`${registry.origin}/v2/blob`, options)
    expect(await response.text()).toBe('signed bytes')
    expect(storage.requests[0]?.headers.authorization).toBeUndefined()
  })
})
