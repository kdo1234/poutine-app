import { describe, expect, it } from 'vitest'
import {
  stripHashComment, stripLineTail, stripSpacedSuffix, stripTrailingCommaOrSemicolon, trimLeadingAny, trimLeadingSlashes,
  trimTrailingAny, trimTrailingChar, trimTrailingSlashes, trimTrailingWhitespace,
} from './trailingTrim'

const cases = ['', '/', '////', 'a', 'a/', 'a//', '/a/', '//a b//', 'a/b', 'a/\n/', '=\n==', 'x=']

const PIECES = ['#', '?', ' ', 'a', '\n', '\r', ',', ';', '.', '/', 'Pinned', ' pinned', '"', ')', ']']
function everyString(depth: number, check: (value: string) => void) {
  const walk = (prefix: string, left: number) => {
    check(prefix)
    if (left === 0) return
    for (const piece of PIECES) walk(prefix + piece, left - 1)
  }
  walk('', depth)
}

describe('trailingTrim', () => {
  it('matches the regexes it replaces on every short string', () => {
    everyString(4, (v) => {
      expect(stripHashComment(v)).toBe(v.replace(/(^|\s)#.*$/, ''))
      expect(stripLineTail(v, '#')).toBe(v.replace(/#.*$/, ''))
      expect(stripLineTail(v, '?#')).toBe(v.replace(/[?#].*$/u, ''))
      expect(stripTrailingCommaOrSemicolon(v)).toBe(v.replace(/[,;]\s*$/u, ''))
      expect(stripSpacedSuffix(v, 'Pinned')).toBe(v.replace(/\s+Pinned$/i, ''))
      expect(trimTrailingAny(v, '.!?')).toBe(v.replace(/[.!?]+$/u, ''))
      expect(trimTrailingAny(v, '"])')).toBe(v.replace(/["\])]+$/u, ''))
      expect(trimLeadingAny(trimTrailingAny(v, ' '), ' ')).toBe(v.replace(/^ +| +$/gu, ''))
    })
  })
  it('stays fast on a long run that never ends the way the regex wants', () => {
    const started = Date.now()
    expect(stripHashComment('# '.repeat(50_000) + '\n')).toHaveLength(100_001)
    expect(stripLineTail('#'.repeat(100_000) + '\n', '#')).toHaveLength(100_001)
    expect(stripTrailingCommaOrSemicolon(',' + ' '.repeat(100_000) + 'x')).toHaveLength(100_002)
    expect(stripSpacedSuffix(' '.repeat(100_000) + 'x', 'Pinned')).toHaveLength(100_001)
    expect(Date.now() - started).toBeLessThan(1000)
  })
  it('matches the regexes it replaces', () => {
    for (const value of cases) {
      expect(trimTrailingSlashes(value)).toBe(value.replace(/\/+$/u, ''))
      expect(trimLeadingSlashes(value)).toBe(value.replace(/^\/+/u, ''))
      expect(trimTrailingChar(value, '=')).toBe(value.replace(/=+$/u, ''))
      expect(trimTrailingChar(value, '\n')).toBe(value.replace(/\n+$/u, ''))
    }
  })
  it('matches \\s+$ on every whitespace code point', () => {
    const spaces = '\t\n\v\f\r         　﻿​᠎'
    for (const ch of spaces) {
      const value = `a${ch}${ch}`
      expect(trimTrailingWhitespace(value)).toBe(value.replace(/\s+$/u, ''))
    }
  })
  it('stays fast on a long adversarial run', () => {
    const long = `${'/'.repeat(200_000)}x`
    const started = Date.now()
    expect(trimTrailingSlashes(long)).toBe(long)
    expect(trimLeadingSlashes(long)).toBe('x')
    expect(trimTrailingChar(`${'='.repeat(200_000)}x`, '=')).toHaveLength(200_001)
    expect(trimTrailingWhitespace(`${' '.repeat(200_000)}x`)).toHaveLength(200_001)
    expect(Date.now() - started).toBeLessThan(500)
  })
})
