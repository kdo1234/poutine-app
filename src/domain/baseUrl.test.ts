import { describe, expect, it } from 'vitest'
import { afterEach, vi } from 'vitest'
import { iosPlainHttpProblem, normalizeBaseUrl, ollamaBaseUrlProblem, trimTrailingUrlSlash, urlOriginAndPath } from './baseUrl'

describe('normalizeBaseUrl', () => {
  it('folds scheme and host case and drops a trailing slash, so one endpoint is one key', () => {
    expect(normalizeBaseUrl('HTTP://Example.COM:11434/v1/')).toBe('http://example.com:11434/v1')
    expect(normalizeBaseUrl('http://example.com:11434/v1')).toBe('http://example.com:11434/v1')
  })

  it('uses the fallback when the value is blank, and only trims a non-URL', () => {
    expect(normalizeBaseUrl('  ', 'http://localhost:11434/')).toBe('http://localhost:11434')
    expect(normalizeBaseUrl(undefined, 'http://localhost:11434')).toBe('http://localhost:11434')
    expect(normalizeBaseUrl('not a url/')).toBe('not a url')
  })

  it('keeps a query and drops a fragment', () => {
    expect(normalizeBaseUrl('https://x.example/openai/deployments/gpt/?api-version=1#x')).toBe('https://x.example/openai/deployments/gpt?api-version=1')
  })
})

describe('url path helpers', () => {
  it('drops trailing slashes and joins origin and path', () => {
    expect(trimTrailingUrlSlash('/jira/')).toBe('/jira')
    expect(trimTrailingUrlSlash('/')).toBe('')
    expect(urlOriginAndPath(new URL('HTTPS://Tracker.Example/jira/'))).toBe('https://tracker.example/jira')
    expect(urlOriginAndPath(new URL('https://tracker.example/'))).toBe('https://tracker.example')
  })
})

describe('ollamaBaseUrlProblem', () => {
  it.each([
    ['', null],
    ['http://localhost:11434', null],
    ['https://mac.local:11434/', null],
    ['localhost:11434', 'http'],
    ['ftp://mac.local', 'http'],
    ['not a url', 'full address'],
    ['http://', 'full address'],
  ])('%s', (raw, problem) => {
    const result = ollamaBaseUrlProblem(raw)
    if (problem) expect(result).toContain(problem)
    else expect(result).toBeNull()
  })
})

describe('iosPlainHttpProblem (no ATS exception on iOS)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(['http://localhost:11434', 'http://192.168.1.4:11434', 'http://mac.local/v1'])('iOS refuses %s and names https', (raw) => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(iosPlainHttpProblem(raw)).toContain('https://')
    expect(ollamaBaseUrlProblem(raw)).toContain('https://')
  })

  it('iOS accepts https and the paired-Mac relay scheme; desktop accepts http', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    expect(iosPlainHttpProblem('https://mac.local:11434')).toBeNull()
    expect(iosPlainHttpProblem('poutine-paired-ollama://mac_alex')).toBeNull()
    vi.stubGlobal('__PLATFORM__', 'desktop')
    expect(iosPlainHttpProblem('http://localhost:11434')).toBeNull()
  })
})
