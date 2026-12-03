import { describe, expect, it } from 'vitest'
import { replaceTail, stripBlockComments, stripLineComments, stripTrailing, tailStart, trailingDocCommentStart, stripFinalLineBreak, keywordAfterLeadingComments } from './textTails.mjs'
import { fastestOf } from '../../src/test/fastestOf.ts'

describe('textTails', () => {
  it.each([
    ['a#b', 'a'],
    ['a#b\nc', 'a#b\nc'],
    ['a#b\nc#d', 'a#b\nc'],
    ['a#b\r', 'a#b\r'],
    ['no marker', 'no marker'],
    ['##', ''],
  ])('replaceTail drops %j from the first # on its last line: %j', (input, expected) => {
    expect(replaceTail(input, /#/u)).toBe(expected)
    expect(tailStart(input, /#/u) < 0).toBe(expected === input)
  })

  it('replaceTail puts a replacement where the tail was', () => {
    expect(replaceTail('f(a, b)', /\(/u, '(...)')).toBe('f(...)')
  })

  it.each([['a///', 'a'], ['///', ''], ['a/b', 'a/b'], ['', ''], ['a//\n', 'a//\n']])('stripTrailing %j', (input, expected) => {
    expect(stripTrailing(input, '/')).toBe(expected)
  })

  it.each([
    ['a/* x */b', 'ab'],
    ['/*/ x', '/*/ x'],
    ['/**/x/* y */z', 'xz'],
    ['a /* open', 'a /* open'],
    ['/* a\nb */ c', ' c'],
  ])('stripBlockComments %j', (input, expected) => {
    expect(stripBlockComments(input)).toBe(expected)
  })

  it.each([
    ['a // b\nc // d', 'a \nc '],
    ['x\r\ny//z\r\n', 'x\r\ny\r\n'],
    ['', ''],
  ])('stripLineComments %j', (input, expected) => {
    expect(stripLineComments(input)).toBe(expected)
  })

  it('stripLineComments keeps a // that follows a colon when asked', () => {
    expect(stripLineComments('http://a // b\n//c', { keepAfterColon: true })).toBe('http://a \n')
    expect(stripLineComments('a:// b', { keepAfterColon: true })).toBe('a:// b')
  })

  it('answers long adversarial inputs in linear time', () => {
    const slashes = '/'.repeat(300_000)
    expect(stripTrailing(`${slashes}x${slashes}`, '/')).toBe(`${slashes}x`)
    expect(replaceTail(`${'#'.repeat(300_000)}\n${'?'.repeat(300_000)}`, /#/u)).toBe(`${'#'.repeat(300_000)}\n${'?'.repeat(300_000)}`)
    expect(stripBlockComments('/*x'.repeat(300_000))).toBe('/*x'.repeat(300_000))
    expect(stripLineComments(`x${'/'.repeat(300_000)}`)).toBe('x')
  })
})

describe('stripFinalLineBreak', () => {
  it('agrees with the regex on generated texts', () => {
    let seed = 3
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const parts = ['a', ' ', '\n', '\r', '\t', '\u2028', '}', '\n\n']
    for (let i = 0; i < 20000; i++) {
      let text = ''
      for (let j = Math.floor(next() * 10); j > 0; j--) text += parts[Math.floor(next() * parts.length)]
      expect(stripFinalLineBreak(text), JSON.stringify(text)).toBe(text.replace(/\n\s*$/u, ''))
    }
  })

  it('reads a long run of line breaks before a character in linear time', () => {
    const text = `a${'\n'.repeat(200000)}b`
    expect(stripFinalLineBreak(text)).toBe(text)
    expect(fastestOf(3, () => stripFinalLineBreak(text))).toBeLessThan(1000)
  })
})

describe('trailingDocCommentStart', () => {
  const old = (text) => /\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n$/u.exec(text)?.index ?? -1

  it.each([
    ['/** doc */\n', 0],
    ['x\n/** a */\n/** b */\n', 11],
    ['/** a /** b */\n', 0],
    ['/**/\n', -1],
    ['/***/\n', 0],
    ['/** a */ x */\n', -1],
    ['/** a */', -1],
    ['plain\n', -1],
  ])('%j starts at %i', (text, expected) => {
    expect(trailingDocCommentStart(text)).toBe(expected)
    expect(old(text)).toBe(expected)
  })

  it('agrees with the regex on generated texts', () => {
    let seed = 9
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const parts = ['/**', '*/', '/*', '*', '/', '\n', 'x', ' ', '**/']
    for (let i = 0; i < 30000; i++) {
      let text = ''
      for (let j = Math.floor(next() * 9); j > 0; j--) text += parts[Math.floor(next() * parts.length)]
      if (next() < 0.7) text += '*/\n'
      expect(trailingDocCommentStart(text), JSON.stringify(text)).toBe(old(text))
    }
  })

  it('reads many unclosed openers in linear time', () => {
    const text = `${'/** '.repeat(100000)}\n`
    expect(trailingDocCommentStart(text)).toBe(-1)
    expect(trailingDocCommentStart(`${text}*/\n`)).toBe(0)
    expect(fastestOf(3, () => trailingDocCommentStart(`${text}*/\n`))).toBeLessThan(1000)
  })
})

describe('keywordAfterLeadingComments', () => {
  const keyword = /(?:async function\*?|function\*?|const|type)\b/y
  const old = /(^|\n)((?:\s*(?:\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*)(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*)*)?)(async function\*?|function\*?|const|type)\b/

  it('agrees with the regex on generated texts whose comments hold no keyword', () => {
    const alphabet = ['\n', ' ', '\t', '/* x */', '/* a * b */', '/***/', '// y\n', 'const', 'function', 'function*', 'async function', 'type', 'x', 'constant']
    let seed = 0x9e3779b9
    const next = () => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return (seed >>> 0) / 0x100000000
    }
    for (let n = 0; n < 20000; n++) {
      const text = Array.from({ length: Math.floor(next() * 9) }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
      const match = old.exec(text)
      expect(keywordAfterLeadingComments(text, keyword), JSON.stringify(text)).toBe(match ? match.index + match[1].length + match[2].length : -1)
    }
  })

  it('answers long comment runs without a keyword quickly (no regex backtracking)', () => {
    const runs = () => {
      expect(keywordAfterLeadingComments(`${'/**/ '.repeat(100_000)}x`, keyword)).toBe(-1)
      expect(keywordAfterLeadingComments('// y\n'.repeat(3_000), keyword)).toBe(-1)
    }
    expect(fastestOf(3, runs)).toBeLessThan(500)
  })
})
