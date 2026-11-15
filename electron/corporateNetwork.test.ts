import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCorporateNetwork, noProxyWithLoopback, proxyFromResolution, withCorporateNetwork, writeCaBundles } from './corporateNetwork'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const bundle = { extra: '/net/system-ca.pem', full: '/net/all-ca.pem' }

describe('corporate network (electron/corporateNetwork.ts)', () => {
  it('reads the first http(s) proxy of a PAC answer, and DIRECT as no proxy', () => {
    expect(proxyFromResolution('DIRECT')).toBeNull()
    expect(proxyFromResolution('PROXY proxy.corp.test:8080; DIRECT')).toBe('http://proxy.corp.test:8080')
    expect(proxyFromResolution('HTTPS secure.corp.test:443')).toBe('https://secure.corp.test:443')
    expect(proxyFromResolution('SOCKS5 socks.corp.test:1080; PROXY proxy.corp.test:3128')).toBe('http://proxy.corp.test:3128')
    expect(proxyFromResolution('DIRECT; PROXY proxy.corp.test:8080')).toBeNull()
    expect(proxyFromResolution('PROXY not a target')).toBeNull()
    expect(proxyFromResolution('')).toBeNull()
  })

  it('fills in the system proxy and CA files where the user set none, and keeps loopback direct', () => {
    expect(withCorporateNetwork({ PATH: '/bin' }, { proxy: 'http://proxy.corp.test:8080', caBundle: bundle })).toEqual({
      PATH: '/bin',
      HTTPS_PROXY: 'http://proxy.corp.test:8080',
      HTTP_PROXY: 'http://proxy.corp.test:8080',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      NODE_EXTRA_CA_CERTS: bundle.extra,
      SSL_CERT_FILE: bundle.full,
    })
    expect(noProxyWithLoopback('.corp.test, localhost')).toBe('.corp.test,localhost,127.0.0.1,::1')
    expect(withCorporateNetwork({}, { proxy: null, caBundle: null })).toEqual({})
  })

  it('never overrides a proxy or CA variable the user set, in any spelling', () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'ALL_PROXY']) {
      const env = withCorporateNetwork({ [name]: 'http://mine:1' }, { proxy: 'http://proxy.corp.test:8080', caBundle: null })
      expect(env, name).toEqual({ [name]: 'http://mine:1' })
    }
    expect(withCorporateNetwork({ NODE_EXTRA_CA_CERTS: '/mine.pem', SSL_CERT_FILE: '/mine-all.pem' }, { proxy: null, caBundle: bundle }))
      .toEqual({ NODE_EXTRA_CA_CERTS: '/mine.pem', SSL_CERT_FILE: '/mine-all.pem' })
  })

  it('writes the CA bundles only when the trust settings add a CA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'poutine-ca-'))
    roots.push(dir)
    expect(writeCaBundles(join(dir, 'none'), { system: [], bundled: ['B'] })).toBeNull()
    const files = writeCaBundles(join(dir, 'network'), { system: ['-----BEGIN CERTIFICATE-----\nCOMPANY\n-----END CERTIFICATE-----\n'], bundled: ['-----BEGIN CERTIFICATE-----\nPUBLIC\n-----END CERTIFICATE-----'] })
    expect(files).toEqual({ extra: join(dir, 'network', 'system-ca.pem'), full: join(dir, 'network', 'all-ca.pem') })
    expect(readFileSync(files?.extra ?? '', 'utf8')).toBe('-----BEGIN CERTIFICATE-----\nCOMPANY\n-----END CERTIFICATE-----\n')
    expect(readFileSync(files?.full ?? '', 'utf8')).toBe('-----BEGIN CERTIFICATE-----\nPUBLIC\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nCOMPANY\n-----END CERTIFICATE-----\n')
  })

  it('resolves the proxy per URL, writes the bundle once, and treats a failed lookup as direct', async () => {
    const resolveProxy = vi.fn(async (url: string) => (url.includes('anthropic') ? 'PROXY proxy.corp.test:8080' : 'DIRECT'))
    const caBundle = vi.fn(() => bundle)
    const network = createCorporateNetwork({ resolveProxy, caBundle })
    expect(await network.forUrl('https://api.anthropic.com')).toEqual({ proxy: 'http://proxy.corp.test:8080', caBundle: bundle })
    expect(await network.forUrl('https://api.openai.com')).toEqual({ proxy: null, caBundle: bundle })
    expect(caBundle).toHaveBeenCalledTimes(1)
    const failing = createCorporateNetwork({ resolveProxy: async () => { throw new Error('no session') }, caBundle: () => null })
    expect(await failing.forUrl('https://api.anthropic.com')).toEqual({ proxy: null, caBundle: null })
  })
})
