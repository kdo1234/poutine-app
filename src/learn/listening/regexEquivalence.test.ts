import { describe, expect, it } from 'vitest'
import { glossarySurfaceForms } from '../domain/glossaryHighlights'
import { blankTermInLine } from '../domain/learnCards'
import { splitListedFront } from './spokenScript'
import { inlineToWords, markdownBlocks, splitSentences } from './spokenText'

const PIECES = ['a', ' ', '·', ':', '?', '\n', 'x y', '/', 'vs', 'vs.', ',', '(', ')', ' / ', ' vs ']
function everyString(depth: number, check: (value: string) => void) {
  const walk = (prefix: string, left: number) => {
    check(prefix)
    if (left === 0) return
    for (const piece of PIECES) walk(prefix + piece, left - 1)
  }
  walk('', depth)
}

const TOO_COMMON = new Set(['training', 'step', 'supervised', 'stochastic'])

describe('learn text helpers match the regexes they replaced', () => {
  it('order-card fronts', () => {
    everyString(5, (s) => {
      const match = /^(.*?):\s*([^:]*·[^:]*?)\??\s*$/u.exec(s)
      expect(splitListedFront(s)).toEqual(match ? { prompt: match[1], items: match[2] } : null)
    })
  })
  it('glossary surface forms', () => {
    everyString(4, (term) => {
      const expected = term
        .replace(/\([^)]*\)/gu, ' ')
        .split(/\s+\/\s+|\s+vs\.?\s+/u)
        .map((form) => form.trim())
        .filter((form) => form.length >= 2 && !TOO_COMMON.has(form.toLowerCase()))
      expect(glossarySurfaceForms(term)).toEqual(expected)
    })
  })
  it('blanked terms', () => {
    const blank = blankTermInLine('zz', 'zz')
    const line = 'we encode and decode, token vs word / more'
    for (const term of ['encode / decode', 'token vs word', 'encode  /  decode', 'token  vs.  word', 'encode,decode']) {
      const parts = term.split(/\s*(?:\/|,|\bvs\.?(?=\s))\s*/u).map((part) => part.trim()).filter((part) => part.length >= 2).sort((x, y) => y.length - x.length)
      let masked = line
      for (const part of parts) masked = masked.replace(new RegExp(`(?<![\\p{L}\\p{N}])${part}(?![\\p{L}\\p{N}])`, 'giu'), blank)
      expect(blankTermInLine(term, line)).toBe(masked)
    }
  })
  it('powers read the same with or without spaces around the sign', () => {
    expect(inlineToWords('e^(−x)')).toBe(inlineToWords('e^(  −   x )'))
    expect(inlineToWords('e^(-x)')).toContain('minus')
    expect(inlineToWords(`e^(${' '.repeat(50_000)}+ 2)`)).toBeTypeOf('string')
  })
  it('stays fast on long adversarial text', () => {
    const started = Date.now()
    expect(splitSentences(`${'.'.repeat(100_000)}x`)).toHaveLength(1)
    expect(markdownBlocks(`${'$$'.repeat(1)} ${' '.repeat(100_000)}x`)).toHaveLength(1)
    expect(markdownBlocks(`- ${' '.repeat(100_000)}x\ry`)).toBeDefined()
    expect(glossarySurfaceForms(`a${' '.repeat(100_000)}b`)).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
