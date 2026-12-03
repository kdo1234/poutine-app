import { describe, expect, it } from 'vitest'
import { ensureRemoteRepositoryPrivate } from './remoteRepositoryPrivacy'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function requestUrl(url: string | URL | Request): string {
  if (typeof url === 'string') return url
  if (url instanceof URL) return url.href
  return url.url
}

describe('remote repository privacy', () => {
  it('does not check a repository on this device', async () => {
    const calls: string[] = []
    const result = await ensureRemoteRepositoryPrivate('D:\\vaults\\bare.git', undefined, (url) => {
      calls.push(requestUrl(url))
      return Promise.resolve(jsonResponse(200, { private: false }))
    })
    expect(result).toEqual({ ok: true, local: true })
    const forward = await ensureRemoteRepositoryPrivate('C:/Users/example/vault.git', undefined, (url) => {
      calls.push(requestUrl(url))
      return Promise.resolve(jsonResponse(200, { private: false }))
    })
    expect(forward).toEqual({ ok: true, local: true })
    const unc = await ensureRemoteRepositoryPrivate('\\\\server\\share\\vault.git', undefined, (url) => {
      calls.push(requestUrl(url))
      return Promise.resolve(jsonResponse(200, { private: false }))
    })
    expect(unc).toEqual({ ok: true, local: true })
    expect(calls).toEqual([])
  })

  it('refuses git and a public GitHub repository, and accepts a private one', async () => {
    const git = await ensureRemoteRepositoryPrivate('git://github.com/acme/vault.git', 'tok')
    expect(git.ok).toBe(false)
    const pub = await ensureRemoteRepositoryPrivate('https://github.com/acme/vault.git', 'tok', () => Promise.resolve(jsonResponse(200, { visibility: 'public', private: false })))
    expect(pub.ok).toBe(false)
    if (!pub.ok) expect(pub.message).toContain('public')
    let followed = 0
    const priv = await ensureRemoteRepositoryPrivate('https://github.com/acme/vault.git', 'secret-token', (url, init) => {
      followed += init?.redirect === 'manual' ? 1 : 0
      expect(requestUrl(url)).toBe('https://api.github.com/repos/acme/vault')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-token')
      return Promise.resolve(jsonResponse(200, { visibility: 'private', private: true }))
    })
    expect(priv).toEqual({ ok: true, local: false })
    expect(followed).toBe(1)
  })

  it('does not follow a redirect', async () => {
    const moved = await ensureRemoteRepositoryPrivate('https://github.com/acme/vault.git', undefined, () => Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://example.com/elsewhere' } })))
    expect(moved.ok).toBe(false)
    if (!moved.ok) expect(moved.message).toContain('moved')
  })
})
