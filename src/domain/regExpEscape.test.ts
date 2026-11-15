import { describe, expect, it } from 'vitest'
import { escapeRegExp } from './regExpEscape'

describe('escapeRegExp', () => {
  it.each(['a.b', 'note_(1)', 'x+y*z?', '^start$', '{2}', '[set]', 'a|b', 'back\\slash', '(a+)+$'])('%s matches only itself', (text) => {
    const pattern = new RegExp(`^${escapeRegExp(text)}$`, 'u')
    expect(pattern.test(text)).toBe(true)
    expect(pattern.test(`${text}x`)).toBe(false)
  })

  it('leaves text without syntax characters unchanged', () => {
    expect(escapeRegExp('note_abc-12 é')).toBe('note_abc-12 é')
  })
})
