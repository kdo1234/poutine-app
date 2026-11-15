import { describe, expect, it, vi } from 'vitest'
import { fetchRemoteImage, guardedLookup, registerRemoteImageIpc, type RemoteImageHttpGet } from './remoteImageIpc'

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

function server(routes: Record<string, Awaited<ReturnType<RemoteImageHttpGet>>>) {
  const requested: string[] = []
  const httpGet: RemoteImageHttpGet = async (url) => {
    requested.push(url)
    return routes[url] ?? { kind: 'failure', reason: 'http-error', status: 404 }
  }
  return { httpGet, requested }
}

describe('fetchRemoteImage', () => {
  it('returns the bytes and their sniffed type', async () => {
    const { httpGet } = server({ 'https://images.example.com/a.png': { kind: 'body', status: 200, bytes: png } })
    await expect(fetchRemoteImage('https://images.example.com/a.png', httpGet)).resolves.toEqual({ ok: true, bytes: png, mimeType: 'image/png' })
  })

  it('never requests a refused address', async () => {
    const { httpGet, requested } = server({})
    await expect(fetchRemoteImage('http://images.example.com/a.png', httpGet)).resolves.toEqual({ ok: false, reason: 'not-https' })
    await expect(fetchRemoteImage('https://192.168.1.4/a.png', httpGet)).resolves.toEqual({ ok: false, reason: 'private-host' })
    expect(requested).toEqual([])
  })

  it('follows a redirect, but never to this device or its network', async () => {
    const { httpGet, requested } = server({
      'https://images.example.com/a.png': { kind: 'redirect', location: '/b.png', status: 302 },
      'https://images.example.com/b.png': { kind: 'body', status: 200, bytes: png },
      'https://evil.example.com/x.png': { kind: 'redirect', location: 'https://169.254.169.254/latest/meta-data', status: 302 },
    })
    await expect(fetchRemoteImage('https://images.example.com/a.png', httpGet)).resolves.toMatchObject({ ok: true })
    await expect(fetchRemoteImage('https://evil.example.com/x.png', httpGet)).resolves.toEqual({ ok: false, reason: 'private-host' })
    expect(requested).not.toContain('https://169.254.169.254/latest/meta-data')
  })

  it('stops after three redirects', async () => {
    const httpGet: RemoteImageHttpGet = async (url) => ({ kind: 'redirect', location: `${url}x`, status: 302 })
    await expect(fetchRemoteImage('https://images.example.com/a', httpGet)).resolves.toEqual({ ok: false, reason: 'too-many-redirects' })
  })

  it('refuses a body that is not a raster image, whatever it claims', async () => {
    const { httpGet } = server({ 'https://images.example.com/a.png': { kind: 'body', status: 200, bytes: svg } })
    await expect(fetchRemoteImage('https://images.example.com/a.png', httpGet)).resolves.toEqual({ ok: false, reason: 'not-image', status: 200 })
  })

  it('gives up when the whole exchange takes too long', async () => {
    const httpGet: RemoteImageHttpGet = (_url, signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ kind: 'failure', reason: 'network' }))
    })
    await expect(fetchRemoteImage('https://images.example.com/slow.png', httpGet, 20)).resolves.toEqual({ ok: false, reason: 'timeout' })
  })
})

describe('guardedLookup', () => {
  it('refuses a name that resolves to this device', async () => {
    const error = await new Promise<unknown>((resolve) => guardedLookup('localhost', {}, (lookupError) => resolve(lookupError)))
    expect(error).toBeInstanceOf(Error)
  })
})

describe('registerRemoteImageIpc', () => {
  it('handles remoteImage:fetch and refuses a non-string address', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    registerRemoteImageIpc({ handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }) } as never)
    await expect(handlers.get('remoteImage:fetch')?.({}, 42)).resolves.toEqual({ ok: false, reason: 'invalid-url' })
  })
})
