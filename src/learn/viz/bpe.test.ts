// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { countPairs, gpt2Chunks, runBpe, runBpeChunked } from './bpe'
import { at } from '../../test/at';

describe('countPairs', () => {
  it('counts adjacent pairs and sorts by count desc, then first occurrence asc', () => {
    const counts = countPairs(['a', 'a', 'b', 'a', 'a'])
    // (a,a) occurs at index 0 and 2 -> count 2; (a,b) and (b,a) each occur once.
    expect(counts[0]).toEqual({ a: 'a', b: 'a', count: 2, firstIndex: 0 })
    expect(counts.slice(1).every((p) => p.count === 1)).toBe(true)
  })

  it('returns an empty array for a single token', () => {
    expect(countPairs(['x'])).toEqual([])
  })
})

describe('runBpe', () => {
  it('matches the classic "aaabdaaabac" walkthrough (documented tie-break: leftmost-occurring pair wins ties)', () => {
    const steps = runBpe('aaabdaaabac')

    // Step 0: untouched input, split into 11 single-character tokens.
    expect(at(steps, 0).tokens.join('')).toBe('aaabdaaabac')
    expect(at(steps, 0).tokens.length).toBe(11)

    // Merge 1: "aa" is the unambiguous most-frequent pair (count 4) -> Z.
    expect(at(steps, 1).merge).toEqual({ a: 'a', b: 'a', newToken: 'Z', count: 4 })
    expect(at(steps, 1).tokens.join('')).toBe('ZabdZabac')
    expect(at(steps, 1).tokens.length).toBe(9)

    // Merge 2: "Za" and "ab" tie at count 2; "Za" occurs first (index 0 vs 1) -> Y.
    expect(at(steps, 2).merge).toEqual({ a: 'Z', b: 'a', newToken: 'Y', count: 2 })
    expect(at(steps, 2).tokens.join('')).toBe('YbdYbac')
    expect(at(steps, 2).tokens.length).toBe(7)

    // Merge 3: "Yb" is now the unambiguous most-frequent pair (count 2) -> X.
    expect(at(steps, 3).merge).toEqual({ a: 'Y', b: 'b', newToken: 'X', count: 2 })
    expect(at(steps, 3).tokens.join('')).toBe('XdXac')
    expect(at(steps, 3).tokens.length).toBe(5)

    // No pair repeats in "XdXac" -> stop. Sequence length shrinks 11 -> 9 -> 7 -> 5,
    // matching the classic example's final compressed form.
    expect(steps.length).toBe(4)
  })

  it('respects a maxMerges cap', () => {
    const steps = runBpe('aaabdaaabac', 1)
    expect(steps.length).toBe(2)
    expect(at(steps, 1).merge?.newToken).toBe('Z')
  })

  it('stops immediately when no pair repeats', () => {
    const steps = runBpe('abcdef')
    expect(steps.length).toBe(1)
    expect(at(steps, 0).merge).toBeUndefined()
  })

  it('handles an empty string without throwing', () => {
    const steps = runBpe('')
    expect(steps).toEqual([{ tokens: [], pairCounts: [] }])
  })
})

describe('runBpeChunked (PLAN §21)', () => {
  it('splits like GPT-2 and never merges across a chunk', () => {
    expect(gpt2Chunks('the cat sat on the mat')).toEqual(['the', ' cat', ' sat', ' on', ' the', ' mat'])
    const steps = runBpeChunked('the cat sat on the mat', 3)
    expect(steps.slice(1).map((step) => step.merge?.newToken)).toEqual(['at', 'th', 'the'])
    expect(at(steps, 3).chunks).toEqual([['the'], [' ', 'c', 'at'], [' ', 's', 'at'], [' ', 'o', 'n'], [' ', 'the'], [' ', 'm', 'at']])
    expect(at(steps, 0).pairCounts.some((pair) => pair.a === 'e' && pair.b === ' ')).toBe(false)
  })
})
