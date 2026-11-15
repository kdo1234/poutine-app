import { describe, expect, it } from 'vitest'
import { addCodePointCompare } from './sonar-fix-s2871.mjs'

const compare = '(left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)'

describe('addCodePointCompare', () => {
  it('adds a code-point compare to a bare sort and toSorted', () => {
    const source = 'const names = keys.sort()\nconst copy = names.toSorted()\n'
    expect(addCodePointCompare(source)).toBe(`const names = keys.sort(${compare})\nconst copy = names.toSorted(${compare})\n`)
  })

  it('leaves a sort that already has a compare', () => {
    const source = 'keys.sort((a, b) => a - b)\nkeys.sort((a, b) => a.localeCompare(b))\n'
    expect(addCodePointCompare(source)).toBe(source)
  })

  it('keeps the default string order, including digits', () => {
    const names = ['b', 'a', '10', '2']
    const before = [...names].sort()
    const after = [...names].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
    expect(after).toEqual(before)
  })
})
