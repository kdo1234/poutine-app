import { describe, expect, it } from 'vitest'
import { levenshteinDistance, sequenceEditDistance } from './editDistance'

describe('levenshteinDistance', () => {
  it('counts code points, including a character outside the BMP as one step', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3)
    expect(levenshteinDistance('', 'abc')).toBe(3)
    expect(levenshteinDistance('é', 'e')).toBe(1)
    expect(levenshteinDistance('a😀', 'a')).toBe(1)
    expect(levenshteinDistance('a😀', 'ab')).toBe(1)
  })
})

describe('sequenceEditDistance', () => {
  it('counts whole items, not characters', () => {
    expect(sequenceEditDistance(['the', 'quick', 'fox'], ['the', 'quick', 'fox'])).toBe(0)
    expect(sequenceEditDistance(['the', 'quick', 'fox'], ['the', 'quack', 'fox'])).toBe(1)
    expect(sequenceEditDistance([], ['a', 'b'])).toBe(2)
    expect(sequenceEditDistance(['a', 'b', 'c'], ['c', 'b', 'a'])).toBe(2)
  })
})
