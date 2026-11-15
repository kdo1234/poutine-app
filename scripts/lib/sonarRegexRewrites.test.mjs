import { describe, expect, it } from 'vitest'
import { swiftFunctionBodies } from '../check-concern-owners.mjs'
import { linkTexts } from '../check-principles.mjs'
import { dropTrailingParenthetical } from './gate-summaries.mjs'
import { vitestTestsCount } from './mutation-check.mjs'
import { exceptHeader } from './swallowedErrors.mjs'

// The script regexes Sonar flagged as super-linear (S8786, 2026-11-15 scan) are linear scans now. Each
// scan is compared with the regex it replaced on generated inputs, and timed on one adversarial input.

function samples(alphabet, count, maxLength) {
  let seed = 0x2545f491
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  return Array.from({ length: count }, () => Array.from({ length: Math.floor(next() * maxLength) }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''))
}

function linear(run) {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(500)
}

describe('script regex rewrites keep their matches', () => {
  it('exceptHeader', () => {
    for (const row of samples(['except', ' ', '\t', ':', '#', 'x', 'Error', '\r', 'pass'], 6000, 8)) {
      const found = /^(\s*)except\b[^#]*?:(.*)$/u.exec(row)
      expect(exceptHeader(row), JSON.stringify(row)).toEqual(found ? { indent: found[1], body: found[2] } : null)
    }
    linear(() => exceptHeader(`except${' '.repeat(200_000)}\r`))
  })

  it('dropTrailingParenthetical', () => {
    for (const line of samples(['(', ')', ' ', 'x', '1 passed', '\n'], 6000, 8)) {
      expect(dropTrailingParenthetical(line), JSON.stringify(line)).toBe(line.replace(/\s*\(.*\)$/u, ''))
    }
    linear(() => dropTrailingParenthetical(`1 passed${' '.repeat(200_000)}(x\n)`))
  })

  it('vitestTestsCount', () => {
    for (const line of samples(['Tests', ' ', '2', '13', ' failed', ' passed', '|', 'x', '(9)'], 6000, 8)) {
      const old = (word) => [...line.matchAll(new RegExp(String.raw`^\s*Tests\s+.*?(\d+) ${word}`, 'gmu'))].reduce((sum, m) => sum + Number(m[1]), 0)
      expect(vitestTestsCount(line, 'failed'), JSON.stringify(line)).toBe(old('failed'))
      expect(vitestTestsCount(line, 'passed'), JSON.stringify(line)).toBe(old('passed'))
    }
    expect(vitestTestsCount('   Test Files  1 passed (1)\n      Tests  2 failed | 9 passed (11)\n', 'passed')).toBe(9)
    linear(() => vitestTestsCount(`Tests ${'1'.repeat(100_000)}${' '.repeat(100_000)}`, 'failed'))
  })

  it('linkTexts', () => {
    for (const text of samples(['[', ']', '(', ')', 'a', ' ', '\n'], 8000, 10)) {
      expect(linkTexts(text), JSON.stringify(text)).toBe(text.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1'))
    }
    linear(() => linkTexts('['.repeat(200_000)))
    linear(() => linkTexts('[a]('.repeat(100_000)))
  })

  it('swiftFunctionBodies', () => {
    const old = /^ {2}(?:public |private |internal |fileprivate )?(?:static )?func ([^\n]*)\{([\s\S]*?)^ {2}\}/gm
    for (const text of samples(['  func f() {', '  static func g', '{', '\n', '  }', '    }', 'x', '  private '], 6000, 9)) {
      expect([...swiftFunctionBodies(text)], JSON.stringify(text)).toEqual([...text.matchAll(old)].map((m) => [m[1], m[2]]))
    }
    linear(() => [...swiftFunctionBodies('  func f() {\n'.repeat(50_000))])
  })
})
