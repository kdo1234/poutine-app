import { describe, expect, it } from 'vitest'
import { compareCodePoints } from './compareCodePoints'

describe('compareCodePoints', () => {
  it('orders by code point: astral characters after every BMP character, prefixes first', () => {
    const sorted = ['b', 'a/b', 'a', '\u{1F600}', '�', 'B', 'a-c', 'é'].sort(compareCodePoints)
    expect(sorted).toEqual(['B', 'a', 'a-c', 'a/b', 'b', 'é', '�', '\u{1F600}'])
    expect(compareCodePoints('same', 'same')).toBe(0)
  })
})
