import { describe, expect, it } from 'vitest'
import { pushToMapList } from './mapList'

describe('pushToMapList', () => {
  it('creates the list on first use and appends to the same list after', () => {
    const map = new Map<string, number[]>()
    pushToMapList(map, 'a', 1)
    const first = map.get('a')
    pushToMapList(map, 'a', 2)
    pushToMapList(map, 'b', 3)
    expect(map.get('a')).toBe(first)
    expect([...map]).toEqual([['a', [1, 2]], ['b', [3]]])
  })
})
