import { describe, expect, it } from 'vitest'
import { splitLines } from './splitLines.mjs'

describe('splitLines', () => {
  it('splits on LF and keeps an empty line', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b', ''])
    expect(splitLines('')).toEqual([''])
  })
})
