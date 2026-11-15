import { describe, expect, it } from 'vitest'
import {
  browserHistorySearchGate,
  webSearchUrl,
  defaultBrowserSearchEngineUrl,
  resolveBrowserAddressInput,
  sanitizeBrowserNavigationUrl,
} from './browserAddress'

describe('sanitizeBrowserNavigationUrl', () => {
  it('allows http and https URLs', () => {
    expect(sanitizeBrowserNavigationUrl('https://example.com/a?b=c')).toBe('https://example.com/a?b=c')
    expect(sanitizeBrowserNavigationUrl('http://example.com')).toBe('http://example.com/')
  })

  it('blocks non-http(s) schemes', () => {
    expect(sanitizeBrowserNavigationUrl('file:///etc/passwd')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('data:text/html,<b>x</b>')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('about:blank')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('chrome://settings')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('ftp://example.com')).toBeNull()
  })

  it('rejects empty, non-string, and unparseable values', () => {
    expect(sanitizeBrowserNavigationUrl('')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('   ')).toBeNull()
    expect(sanitizeBrowserNavigationUrl(42)).toBeNull()
    expect(sanitizeBrowserNavigationUrl('not a url')).toBeNull()
    expect(sanitizeBrowserNavigationUrl('https://')).toBeNull()
  })

  it('trims surrounding whitespace', () => {
    expect(sanitizeBrowserNavigationUrl('  https://example.com  ')).toBe('https://example.com/')
  })
})

describe('resolveBrowserAddressInput', () => {
  it('returns null for empty input', () => {
    expect(resolveBrowserAddressInput('')).toBeNull()
    expect(resolveBrowserAddressInput('   ')).toBeNull()
  })

  it('navigates explicit http(s) URLs directly', () => {
    expect(resolveBrowserAddressInput('https://example.com/path')).toEqual({ kind: 'url', url: 'https://example.com/path' })
  })

  it('upgrades domain-shaped input to https', () => {
    expect(resolveBrowserAddressInput('example.com')).toEqual({ kind: 'url', url: 'https://example.com/' })
    expect(resolveBrowserAddressInput('sub.example.co.uk/deep/path?q=1')).toEqual({ kind: 'url', url: 'https://sub.example.co.uk/deep/path?q=1' })
    expect(resolveBrowserAddressInput('localhost:5173')).toEqual({ kind: 'url', url: 'https://localhost:5173/' })
    expect(resolveBrowserAddressInput('127.0.0.1:8080/x')).toEqual({ kind: 'url', url: 'https://127.0.0.1:8080/x' })
  })

  it('treats plain words and phrases as searches (default DuckDuckGo)', () => {
    expect(resolveBrowserAddressInput('poutine recipe')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=poutine%20recipe',
    })
    expect(resolveBrowserAddressInput('hello')?.kind).toBe('search')
  })

  it('sends blocked schemes to search instead of navigating', () => {
    const resolved = resolveBrowserAddressInput('javascript:alert(1)')
    expect(resolved?.kind).toBe('search')
    expect(resolved?.url.startsWith('https://duckduckgo.com/?q=')).toBe(true)
    expect(resolveBrowserAddressInput('file:///etc/passwd')?.kind).toBe('search')
  })

  it('uses a custom search engine template with {query} or %s', () => {
    expect(resolveBrowserAddressInput('cats', 'https://www.startpage.com/sp/search?query={query}')).toEqual({
      kind: 'search',
      url: 'https://www.startpage.com/sp/search?query=cats',
    })
    expect(resolveBrowserAddressInput('cats', 'https://searx.local.example/search?q=%s')?.url)
      .toBe('https://searx.local.example/search?q=cats')
  })

  it('falls back to the default engine when the template is unusable', () => {
    expect(resolveBrowserAddressInput('cats', 'file:///search?q={query}')).toBeNull()
    expect(resolveBrowserAddressInput('cats', 'no-placeholder-here')?.url)
      .toBe(defaultBrowserSearchEngineUrl.replace('{query}', 'cats'))
  })
})

describe('webSearchUrl', () => {
  it('encodes the query', () => {
    expect(webSearchUrl('a&b=c d')).toBe('https://duckduckgo.com/?q=a%26b%3Dc%20d')
  })
})

describe('browserHistorySearchGate', () => {
  it('refuses a history search when consent is absent or false and does not query the store', async () => {
    let queries = 0
    const search = () => {
      queries += 1
      return [{ url: 'https://example.com/', title: 'Example', visitedAt: '2026-06-01T00:00:00.000Z' }]
    }
    for (const settings of [null, undefined, {}, { browserHistoryToolConsent: false }, { browserHistoryToolConsent: 'true' }]) {
      expect(await browserHistorySearchGate(settings, search)).toEqual({ ok: false, reason: 'consent-required' })
    }
    expect(queries).toBe(0)
  })

  it('returns the store rows when consent is on', async () => {
    const rows = [{ url: 'https://example.com/', title: 'Example', visitedAt: '2026-06-01T00:00:00.000Z' }]
    let queries = 0
    expect(await browserHistorySearchGate({ browserHistoryToolConsent: true }, () => {
      queries += 1
      return rows
    })).toEqual({ ok: true, rows })
    expect(queries).toBe(1)
  })
})
