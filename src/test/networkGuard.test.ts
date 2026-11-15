import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { allowLiveNetwork, allowTestServer, assertNoUnmockedNetworkCalls, installNetworkGuard, takeUnmockedNetworkCalls, unmockedFetch } from './networkGuard'

describe('the test network guard (AI10)', () => {
  it('is installed by setup.ts, on globalThis and the DOM window', () => {
    expect(globalThis.fetch).toBe(unmockedFetch)
    expect(window.fetch).toBe(unmockedFetch)
    expect(() => fetch('/not-served')).toThrow('Unmocked network call: /not-served')
    expect(takeUnmockedNetworkCalls()).toEqual(['/not-served'])
  })

  it('stubs the bundled docs fetch that useDocsLoader catches, and does not record it', async () => {
    await expect(fetch('/docs/user-guide.md')).rejects.toThrow('Bundled docs are not served in tests')
    await expect(fetch('/docs/technical-guide.md')).rejects.toThrow('Bundled docs are not served in tests')
    expect(takeUnmockedNetworkCalls()).toEqual([])
  })

  it('records a call whose throw the caller swallowed', () => {
    try {
      fetch('https://example.test/silent')
    } catch {
      // The offline path. The throw alone would not fail the test.
    }
    expect(() => assertNoUnmockedNetworkCalls()).toThrow('Unmocked network call: https://example.test/silent')
  })

  it('throws on an unmocked call, naming the URL', () => {
    const real = async () => new Response('real')
    const target: { fetch?: unknown } = { fetch: real }
    installNetworkGuard(target)
    expect(target.fetch).toBe(unmockedFetch)
    expect(() => (target.fetch as (url: string) => unknown)('http://127.0.0.1:11434/api/chat')).toThrow('Unmocked network call: http://127.0.0.1:11434/api/chat')
    expect(() => unmockedFetch(new URL('https://example.test/a'))).toThrow('Unmocked network call: https://example.test/a')
    expect(() => unmockedFetch(new Request('https://example.test/b'))).toThrow('Unmocked network call: https://example.test/b')
    expect(takeUnmockedNetworkCalls()).toEqual([
      'http://127.0.0.1:11434/api/chat',
      'https://example.test/a',
      'https://example.test/b',
    ])
  })

  it('passes data: URLs and a test-started loopback server through, and nothing else on loopback', async () => {
    expect(await (await fetch('data:text/plain,hello')).text()).toBe('hello')
    const server = createServer((_request, response) => response.writeHead(200, { 'access-control-allow-origin': '*' }).end('mock'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const revoke = allowTestServer(origin)
    try {
      expect(await (await fetch(`${origin}/api`)).text()).toBe('mock')
      expect(() => fetch('http://127.0.0.1:11434/api/chat')).toThrow('Unmocked network call')
    } finally {
      revoke()
      server.close()
    }
    expect(() => fetch(`${origin}/api`)).toThrow('Unmocked network call')
    expect(takeUnmockedNetworkCalls()).toEqual([
      'http://127.0.0.1:11434/api/chat',
      `${origin}/api`,
    ])
  })

  it('restores the real fetch only for a live run (POUTINE_LIVE=1)', () => {
    const real = async () => new Response('real')
    const target: { fetch?: unknown } = { fetch: real }
    installNetworkGuard(target)
    expect(() => allowLiveNetwork({}, target)).toThrow(/needs POUTINE_LIVE=1/u)
    expect(target.fetch).toBe(unmockedFetch)
    allowLiveNetwork({ POUTINE_LIVE: '1' }, target)
    expect(target.fetch).not.toBe(unmockedFetch)
  })
})
