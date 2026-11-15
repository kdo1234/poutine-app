import { describe, expect, it } from 'vitest'
import { closedDeleteSet } from './deleteSelection'

describe('closedDeleteSet', () => {
  it('drops an undeletable object and everything it links to', () => {
    const links = new Map([['a', new Set(['b'])], ['b', new Set(['c'])]])
    expect([...closedDeleteSet(new Set(['a', 'b', 'c']), links, new Set(['a']))]).toEqual([])
  })

  it('keeps a selection nothing outside links into', () => {
    expect([...closedDeleteSet(new Set(['a', 'b']), new Map([['a', new Set(['b'])]]))].sort()).toEqual(['a', 'b'])
  })
})
