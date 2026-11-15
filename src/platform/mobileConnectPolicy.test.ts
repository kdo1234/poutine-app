import { afterEach, describe, expect, it } from 'vitest'
import { MOBILE_APP_ORIGIN } from '../domain/contentSecurityPolicy'
import { installMobileConnectPolicy } from './mobileConnectPolicy'

function connectMetas() {
  return [...document.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"][data-poutine-connect-policy]')]
}

describe('installMobileConnectPolicy (SEC-1, SEC-2)', () => {
  afterEach(() => { for (const meta of connectMetas()) meta.remove() })

  it('adds one full-policy meta whose connect-src names no loopback and the configured LAN model hosts, never a public host', () => {
    expect(installMobileConnectPolicy({ ollamaBaseUrl: 'https://192.168.1.20:11434', selectedModel: { baseUrl: 'https://api.openai.com/v1' } }, document, 'production', ['https://192.168.1.20:11434'])).toBe(true)
    const [meta] = connectMetas()
    const policy = meta?.getAttribute('content') ?? ''
    expect(policy).toMatch(new RegExp(`^default-src 'self' ${MOBILE_APP_ORIGIN}; `, 'u'))
    expect(policy).toContain('https://192.168.1.20:11434')
    expect(policy).not.toMatch(/127\.0\.0\.1|https?:\/\/localhost/u)
    expect(policy).not.toMatch(/\bhttp:/u)
    expect(policy).not.toContain('api.openai.com')
    // A policy is enforced on its own: it must allow what the static meta allows (data:/blob:
    // images, blob: workers and frames), or its default-src would block them.
    expect(policy).toContain(`img-src 'self' ${MOBILE_APP_ORIGIN} data: blob:`)
    expect(policy).toContain(`worker-src 'self' ${MOBILE_APP_ORIGIN} blob:`)
    expect(policy).toContain(`frame-src 'self' ${MOBILE_APP_ORIGIN} blob:`)
  })

  it('installs once: a page can add policies but never relax one', () => {
    expect(installMobileConnectPolicy({}, document, 'production')).toBe(true)
    expect(installMobileConnectPolicy({ ollamaBaseUrl: 'http://192.168.1.30:11434' }, document, 'production')).toBe(false)
    expect(connectMetas()).toHaveLength(1)
    expect(connectMetas()[0]?.getAttribute('content')).not.toContain('192.168.1.30')
  })

  it('does not add a configured LAN host the user has not allowed (SEC-1)', () => {
    expect(installMobileConnectPolicy({ ollamaBaseUrl: 'http://192.168.1.20:11434' }, document, 'production')).toBe(true)
    expect(connectMetas()[0]?.getAttribute('content')).not.toContain('192.168.1.20')
  })
})
