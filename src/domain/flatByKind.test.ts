import { describe, expect, it } from 'vitest'
import { flatByKind } from './flatByKind'

describe('flatByKind', () => {
  it('flat members carry the map\'s values', () => {
    const list = [1]
    const flat = flatByKind({ alpha: list, beta: 'b' }, 'Records')
    expect(flat.alphaRecords).toBe(list)
    expect(flat.betaRecords).toBe('b')
    expect(Object.keys(flat)).toEqual(['alphaRecords', 'betaRecords'])
  })
})
