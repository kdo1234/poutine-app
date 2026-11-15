import { describe, expect, it } from 'vitest'
import { hasCodeMember } from './errorClassConsumed.mjs'

const old = /^\s+(?:(?:public|protected|readonly|override|declare)\s+)*code\??\s*[:=]/mu

describe('hasCodeMember', () => {
  it.each([
    ['{\n  code = 1\n}', true],
    ['{\n  readonly code: string\n}', true],
    ['{\n  public readonly code?: string\n}', true],
    ['{\n  override\n  code = 2\n}', true],
    ['{\n\n\n  code: X\n}', true],
    ['{ code: X }', false],
    ['{\n  codeX: 1\n}', false],
    ['{\n  decode = 1\n}', false],
    ['{\n  code\n}', false],
    ['code = 1', false],
    [' code = 1', true],
    ['{ readonly code = 1 }', false],
    ['{\n  readonly\ncode = 1\n}', true],
    ['{ x;\n  code: 1 }', true],
  ])('%j -> %s', (body, expected) => {
    expect(hasCodeMember(body)).toBe(expected)
    expect(old.test(body)).toBe(expected)
  })

  it('agrees with the old regex on generated bodies', () => {
    let seed = 5
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const parts = ['code', ' ', '\n', '\r', ' ', '\t', 'public', 'readonly', 'override', 'x', ':', '=', '?', '{', '}', ';', 'codex']
    for (let i = 0; i < 20000; i++) {
      let body = ''
      for (let j = Math.floor(next() * 12); j > 0; j--) body += parts[Math.floor(next() * parts.length)]
      expect(hasCodeMember(body), JSON.stringify(body)).toBe(old.test(body))
    }
  })

  it('reads a long blank run without a code member in linear time', () => {
    const body = `{${'\n'.repeat(200000)}x`
    const started = performance.now()
    expect(hasCodeMember(body)).toBe(false)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
