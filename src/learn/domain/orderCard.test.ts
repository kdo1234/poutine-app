// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isExactOrder, scrambledOrder } from './orderCard'

describe('scrambledOrder', () => {
  it('is a deterministic permutation per seed', () => {
    const a = scrambledOrder(5, 'softmax#card:c1')
    expect(a).toEqual(scrambledOrder(5, 'softmax#card:c1'))
    expect([...a].sort()).toEqual([0, 1, 2, 3, 4])
  })

  it('never starts in the correct order', () => {
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'card_1', 'card_2', 'x#card:c0']) {
      for (const count of [2, 3, 4]) {
        expect(scrambledOrder(count, seed)).not.toEqual(Array.from({ length: count }, (_, index) => index))
      }
    }
  })

  it('handles zero or one item', () => {
    expect(scrambledOrder(0, 's')).toEqual([])
    expect(scrambledOrder(1, 's')).toEqual([0])
  })
})

describe('isExactOrder', () => {
  it('is true only for every item in order', () => {
    expect(isExactOrder([0, 1, 2], 3)).toBe(true)
    expect(isExactOrder([0, 2, 1], 3)).toBe(false)
    expect(isExactOrder([0, 1], 3)).toBe(false)
  })
})
