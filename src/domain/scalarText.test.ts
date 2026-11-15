import { describe, expect, it } from 'vitest'
import { scalarText } from './scalarText'

describe('scalarText', () => {
  it.each([
    ['text', 'text'],
    [12, '12'],
    [true, 'true'],
    [Number.NaN, ''],
    [{ name: 'auditor' }, ''],
    [['a'], ''],
    [null, ''],
    [undefined, ''],
  ])('reads %o as %o', (value, text) => {
    expect(scalarText(value)).toBe(text)
  })
})
