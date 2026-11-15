// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { conceptNeedsQuickCheck, normalizeShapeAnswer, quickCheckCardsForConcept, shapeAnswerIsCorrect } from './quickCheck'
import type { ConceptCard } from './packTypes.ts'
import { at } from '../../test/at';

const cards: ConceptCard[] = [
  { id: 'code-1', type: 'code', front: 'Implement it.', back: 'Hint.', exercise: 'ex-1' },
  { id: 'fact-2', type: 'fact', front: 'Who?', back: 'Bridle.' },
  { id: 'formula-3', type: 'formula', front: 'f(x) = ▢', back: '$x^2$' },
  { id: 'shape-4', type: 'shape', front: 'Shape?', back: '(B, T)' },
  { id: 'predict-5', type: 'predict', front: 'Output?', back: '42' },
]

describe('quickCheckCardsForConcept', () => {
  it('prefers cards that test understanding: predict, then shape, before formula and fact', () => {
    const picked = quickCheckCardsForConcept({ cards })
    expect(picked.map((p) => p.index)).toEqual([4, 3])
    expect(picked.map((p) => p.card.type)).toEqual(['predict', 'shape'])
  })

  it('is empty when no cards are eligible (code and bug need Python)', () => {
    expect(quickCheckCardsForConcept({ cards: [at(cards, 0)] })).toEqual([])
  })

  it('breaks ties by frontmatter order', () => {
    const two: ConceptCard[] = [
      { id: 'predict-6', type: 'predict', front: 'A?', back: 'a' },
      { id: 'predict-7', type: 'predict', front: 'B?', back: 'b' },
      { id: 'predict-8', type: 'predict', front: 'C?', back: 'c' },
    ]
    expect(quickCheckCardsForConcept({ cards: two }).map((p) => p.index)).toEqual([0, 1])
  })

  it('includes the v9 self-graded types (why, picture) but never bug', () => {
    const v9: ConceptCard[] = [
      { id: 'bug-9', type: 'bug', front: 'What is wrong?', back: 'b', exercise: 'ex-1' },
      { id: 'why-10', type: 'why', front: 'Why?', back: 'Because.' },
      { id: 'picture-11', type: 'picture', front: 'Which?', back: 'That one.', viz: { primitive: 'distribution' } },
    ]
    expect(quickCheckCardsForConcept({ cards: v9 }).map((p) => p.card.type)).toEqual(['picture', 'why'])
  })

  it('returns fewer than two when only one is eligible', () => {
    expect(quickCheckCardsForConcept({ cards: [at(cards, 1)] })).toHaveLength(1)
  })
})

describe('conceptNeedsQuickCheck', () => {
  it('is false for project concepts regardless of status', () => {
    expect(conceptNeedsQuickCheck({ kind: 'project' }, 'not-started')).toBe(false)
    expect(conceptNeedsQuickCheck({ kind: 'project' }, 'in-progress')).toBe(false)
  })

  it('is false once done or mastered', () => {
    expect(conceptNeedsQuickCheck({ kind: 'math' }, 'done')).toBe(false)
    expect(conceptNeedsQuickCheck({ kind: 'math' }, 'mastered')).toBe(false)
  })

  it('is true for not-started or in-progress non-project concepts', () => {
    expect(conceptNeedsQuickCheck({ kind: 'math' }, 'not-started')).toBe(true)
    expect(conceptNeedsQuickCheck({ kind: 'math' }, 'in-progress')).toBe(true)
  })
})

describe('shape answer normalization', () => {
  it('collapses whitespace and trims', () => {
    expect(normalizeShapeAnswer('  (B,  T,\nV)  ')).toBe('(B, T,\nV)'.replace(/\s+/g, ' '))
  })

  it('matches after normalization', () => {
    expect(shapeAnswerIsCorrect('(B, T, V)', '(B, T, V)')).toBe(true)
    expect(shapeAnswerIsCorrect('  (B,   T, V) ', '(B, T, V)')).toBe(true)
  })

  it('does not match a different answer', () => {
    expect(shapeAnswerIsCorrect('(B, T)', '(B, T, V)')).toBe(false)
  })
})
