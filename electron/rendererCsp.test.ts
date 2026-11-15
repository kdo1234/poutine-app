import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IndexHtmlTransformContext } from 'vite'
import { configuredModelHostOrigins, grantedConnectOrigins, mobileConnectContentSecurityPolicy, rendererContentSecurityPolicy, rendererCspPlugin, rendererMetaContentSecurityPolicy } from './rendererCsp'
import { MOBILE_APP_ORIGIN } from '../src/domain/contentSecurityPolicy'

function directive(policy: string, name: string): string[] {
  const entry = policy.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `))
  return entry ? entry.split(/\s+/u).slice(1) : []
}

const indexHtml = readFileSync(resolve(__dirname, '../index.html'), 'utf8')

function transform(context: Partial<IndexHtmlTransformContext>, html = indexHtml, platform: 'desktop' | 'mobile' = 'desktop'): string {
  const hook = rendererCspPlugin({ platform }).transformIndexHtml as { handler: (html: string, ctx: IndexHtmlTransformContext) => string }
  return hook.handler(html, context as IndexHtmlTransformContext)
}

function injectedPolicy(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? ''
}

describe('renderer Content-Security-Policy', () => {
  it('never allows eval or inline script in the packaged renderer', () => {
    const policy = rendererContentSecurityPolicy('production')
    const scripts = directive(policy, 'script-src')
    expect(scripts).toContain("'self'")
    expect(scripts).toContain("'wasm-unsafe-eval'")
    expect(scripts).not.toContain("'unsafe-eval'")
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(policy).not.toMatch(/'unsafe-eval'/u)
    expect(directive(policy, 'default-src')).toEqual(["'self'"])
    expect(directive(policy, 'base-uri')).toEqual(["'none'"])
    expect(directive(policy, 'object-src')).toEqual(['blob:'])
    expect(directive(policy, 'frame-src')).toEqual(["'self'", 'blob:'])
  })

  it('reaches no arbitrary host: no http:/https: wildcard in connect-src or img-src (SEC-1/SEC-2)', () => {
    for (const mode of ['production', 'development'] as const) {
      const policy = rendererContentSecurityPolicy(mode, { connectOrigins: ['http://192.168.1.20:11434'] })
      for (const name of ['connect-src', 'img-src', 'media-src', 'font-src', 'frame-src', 'default-src', 'script-src']) {
        expect(directive(policy, name), `${mode} ${name}`).not.toContain('http:')
        expect(directive(policy, name), `${mode} ${name}`).not.toContain('https:')
        expect(directive(policy, name), `${mode} ${name}`).not.toContain('*')
      }
      expect(directive(policy, 'img-src')).toEqual(["'self'", 'data:', 'blob:'])
      expect(directive(policy, 'connect-src')).toEqual(expect.arrayContaining(["'self'", 'http://192.168.1.20:11434']))
      // Ollama and MLX go through main (electron/localModelRelay.ts): no loopback host in connect-src.
      const loopback = directive(policy, 'connect-src').filter((source) => !source.startsWith('ws:') && /127\.0\.0\.1|localhost|\[::1\]/u.test(source))
      expect(loopback, `${mode} connect-src`).toEqual([])
    }
  })

  it('adds only private-network origins of configured base URLs to connect-src', () => {
    const settings = {
      ollamaBaseUrl: 'http://192.168.1.20:11434/',
      selectedModel: { provider: 'openaiCompatible', baseUrl: 'http://studio.local:4000/v1' },
      availableModels: [{ baseUrl: 'https://10.0.0.5' }, { baseUrl: 'https://attacker.example' }, { baseUrl: 'http://127.0.0.1:11434' }],
      other: { notAUrl: 'http://192.168.1.99', nestedBaseUrl: 'javascript:alert(1)', userBaseUrl: 'http://user:pw@192.168.1.7' },
    }
    expect(configuredModelHostOrigins(settings)).toEqual(['http://192.168.1.20:11434', 'http://studio.local:4000', 'https://10.0.0.5'])
    expect(configuredModelHostOrigins(null)).toEqual([])
    expect(grantedConnectOrigins(settings)).toEqual([])
    expect(grantedConnectOrigins({ ...settings, approvedConnectOrigins: ['http://192.168.1.20:11434', 'https://attacker.example'] })).toEqual(['http://192.168.1.20:11434'])
  })

  it('relaxes only what the Vite dev server needs in development', () => {
    const policy = rendererContentSecurityPolicy('development')
    expect(directive(policy, 'script-src')).toContain("'unsafe-inline'")
    expect(directive(policy, 'script-src')).not.toContain("'unsafe-eval'")
    expect(directive(policy, 'connect-src')).toContain('ws://127.0.0.1:*')
  })

  it('injects the static policy (all but default-src/connect-src, which the header carries) into index.html after the charset and before any script', () => {
    const built = transform({})
    expect(injectedPolicy(built)).toBe(rendererMetaContentSecurityPolicy('production'))
    expect(directive(injectedPolicy(built), 'connect-src')).toEqual([])
    expect(directive(injectedPolicy(built), 'default-src')).toEqual([])
    expect(directive(injectedPolicy(built), 'script-src')).toEqual(directive(rendererContentSecurityPolicy('production'), 'script-src'))
    const cspAt = built.indexOf('Content-Security-Policy')
    expect(built.indexOf('charset')).toBeLessThan(cspAt)
    expect(built.indexOf('<script')).toBeGreaterThan(cspAt)
    expect(injectedPolicy(transform({ server: {} as IndexHtmlTransformContext['server'] }))).toBe(rendererMetaContentSecurityPolicy('development'))
    expect(() => transform({}, '<p>no head</p>')).toThrow(/no <head>/u)
  })

  it('gives the iOS WebView the same policy as metas: a static meta naming the app origin, and a connect meta (SEC-1, SEC-2)', () => {
    for (const mode of ['production', 'development'] as const) {
      const meta = rendererMetaContentSecurityPolicy(mode, 'mobile')
      expect(directive(meta, 'script-src')).toEqual(expect.arrayContaining(["'self'", MOBILE_APP_ORIGIN, "'wasm-unsafe-eval'"]))
      expect(directive(meta, 'script-src')).not.toContain("'unsafe-eval'")
      if (mode === 'production') expect(directive(meta, 'script-src')).not.toContain("'unsafe-inline'")
      // No remote images, frames or plugins: only the bundle, data: and blob:.
      expect(directive(meta, 'img-src')).toEqual(["'self'", MOBILE_APP_ORIGIN, 'data:', 'blob:'])
      expect(directive(meta, 'frame-src')).toEqual(["'self'", MOBILE_APP_ORIGIN, 'blob:'])
      expect(directive(meta, 'worker-src')).toEqual(["'self'", MOBILE_APP_ORIGIN, 'blob:'])
      expect(directive(meta, 'connect-src')).toEqual([])
      expect(directive(meta, 'default-src')).toEqual([])
      for (const name of ['img-src', 'media-src', 'font-src', 'frame-src', 'script-src', 'style-src', 'worker-src']) {
        expect(directive(meta, name), `${mode} ${name}`).not.toContain('http:')
        expect(directive(meta, name), `${mode} ${name}`).not.toContain('https:')
        expect(directive(meta, name).some((source) => source.includes('*')), `${mode} ${name}`).toBe(false)
      }
      const connect = mobileConnectContentSecurityPolicy(mode, { connectOrigins: configuredModelHostOrigins({ ollamaBaseUrl: 'https://192.168.1.20:11434', other: { baseUrl: 'https://api.example.com' } }) })
      expect(directive(connect, 'default-src')).toEqual(["'self'", MOBILE_APP_ORIGIN])
      expect(directive(connect, 'connect-src')).toEqual(expect.arrayContaining(["'self'", MOBILE_APP_ORIGIN, 'https://192.168.1.20:11434']))
      expect(directive(connect, 'connect-src').some((source) => source.startsWith('http:'))).toBe(false)
      expect(directive(connect, 'connect-src')).not.toContain('https://api.example.com')
      expect(directive(connect, 'connect-src')).not.toContain('https:')
      // Each policy is enforced on its own, so the connect meta repeats every other directive.
      expect(directive(connect, 'img-src')).toEqual(directive(meta, 'img-src'))
      expect(directive(connect, 'worker-src')).toEqual(directive(meta, 'worker-src'))
      expect(directive(connect, 'script-src')).toEqual(directive(meta, 'script-src'))
    }
    // Desktop policies never name the iOS origin.
    expect(rendererContentSecurityPolicy('production')).not.toContain(MOBILE_APP_ORIGIN)
    expect(injectedPolicy(transform({}, indexHtml, 'mobile'))).toBe(rendererMetaContentSecurityPolicy('production', 'mobile'))
  })

  it('is registered on the iOS (mobile) build', () => {
    const config = readFileSync(resolve(__dirname, '../vite.mobile.config.ts'), 'utf8')
    expect(config).toMatch(/rendererCspPlugin\(\{ platform: 'mobile' \}\)/u)
  })

  it('is registered on the Electron renderer build', () => {
    const config = readFileSync(resolve(__dirname, '../electron.vite.config.ts'), 'utf8')
    expect(config).toMatch(/plugins: \[react\(\), devJsonImportAttributePlugin\(\), rendererCspPlugin\(\)\]/u)
  })
})
