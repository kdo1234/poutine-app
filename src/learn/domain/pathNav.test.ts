// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PackConcept, PackStep } from './packTypes.ts'
import type { MasteryState } from './mastery.ts'
import { conceptNeighbors, conceptPositionLabel, conceptsInPathOrder, firstIncompleteConceptId, neededByChain, stepRecapFor } from './pathNav.ts'

function concept(patch: Partial<PackConcept> & Pick<PackConcept, 'id' | 'order'>): PackConcept {
  return {
    title: patch.id,
    kind: 'math',
    year: 2000,
    origin: '',
    needs: [],
    aliases: [],
    step: 1,
    phase: 1,
    depth: 1,
    neededBy: null,
    review: 'approved',
    tier: 'core',
    cards: [],
    exercises: [],
    code: [],
    sentence: '',
    picture: '',
    how: '',
    workedExample: '',
    nameNote: '',
    tryIt: '',
    placeholder: false,
    ...patch,
  }
}

describe('conceptsInPathOrder', () => {
  it('sorts by order ascending regardless of input order', () => {
    const a = concept({ id: 'a', order: 3 })
    const b = concept({ id: 'b', order: 1 })
    const c = concept({ id: 'c', order: 2 })
    expect(conceptsInPathOrder([a, b, c]).map((x) => x.id)).toEqual(['b', 'c', 'a'])
  })
})

describe('conceptNeighbors', () => {
  const a = concept({ id: 'a', order: 1 })
  const b = concept({ id: 'b', order: 2 })
  const c = concept({ id: 'c', order: 3 })
  const all = [a, b, c]

  it('returns prev/next for a middle concept', () => {
    expect(conceptNeighbors(all, 'b')).toEqual({ prev: a, next: c })
  })

  it('returns null prev for the first concept', () => {
    expect(conceptNeighbors(all, 'a')).toEqual({ prev: null, next: b })
  })

  it('returns null next for the last concept', () => {
    expect(conceptNeighbors(all, 'c')).toEqual({ prev: b, next: null })
  })

  it('returns nulls for an unknown id', () => {
    expect(conceptNeighbors(all, 'z')).toEqual({ prev: null, next: null })
  })
})

describe('neededByChain', () => {
  it('walks neededBy up to the step-level concept', () => {
    const matmul = concept({ id: 'matmul', order: 1, neededBy: 'attention' })
    const attention = concept({ id: 'attention', order: 2, neededBy: 'transformer-block' })
    const transformerBlock = concept({ id: 'transformer-block', order: 3, neededBy: null })
    const byId = new Map([
      ['matmul', matmul],
      ['attention', attention],
      ['transformer-block', transformerBlock],
    ])
    expect(neededByChain(byId, 'matmul')).toEqual(['attention', 'transformer-block'])
  })

  it('is empty for a concept used directly by a step', () => {
    const step = concept({ id: 'step-concept', order: 1, neededBy: null })
    const byId = new Map([['step-concept', step]])
    expect(neededByChain(byId, 'step-concept')).toEqual([])
  })
})

describe('firstIncompleteConceptId', () => {
  const a = concept({ id: 'a', order: 1 })
  const b = concept({ id: 'b', order: 2 })
  const c = concept({ id: 'c', order: 3 })
  const all = [a, b, c]

  it('returns the first concept whose status is not done/mastered', () => {
    const statusFor = (id: string): MasteryState => (id === 'a' ? 'done' : id === 'b' ? 'in-progress' : 'not-started')
    expect(firstIncompleteConceptId(all, statusFor)).toBe('b')
  })

  it('falls back to the first concept when everything is done', () => {
    expect(firstIncompleteConceptId(all, () => 'mastered')).toBe('a')
  })
})

describe('conceptPositionLabel', () => {
  it('formats "Step N · k of total"', () => {
    const concept97 = concept({ id: 'x', order: 23, step: 5 })
    expect(conceptPositionLabel(concept97, 97)).toBe('Step 5 · 23 of 97')
  })
})

describe('stepRecapFor', () => {
  const steps: PackStep[] = [
    { phase: 1, n: 1, title: 'One', uses: ['b'], recap: { know: 'Knows one.', open: 'What about two?' } },
    { phase: 1, n: 2, title: 'Two', uses: ['c'], recap: { know: 'Knows two.', open: 'Done?' } },
  ]
  const concepts = [
    concept({ id: 'a', order: 1, step: 1 }),
    concept({ id: 'b', order: 2, step: 1 }),
    concept({ id: 'c', order: 3, step: 2 }),
  ]

  it('shows the recap only on the last concept of a step, with the next step', () => {
    expect(stepRecapFor(concepts, steps, 'a')).toBeNull()
    const recap = stepRecapFor(concepts, steps, 'b')
    expect(recap?.recap.know).toBe('Knows one.')
    expect(recap?.next?.title).toBe('Two')
  })

  it('has no next step after the last step', () => {
    expect(stepRecapFor(concepts, steps, 'c')?.next).toBeNull()
  })

  it('returns null for a pack without recaps or an unknown id', () => {
    expect(stepRecapFor(concepts, steps.map(({ recap: _recap, ...step }) => step), 'b')).toBeNull()
    expect(stepRecapFor(concepts, steps, 'missing')).toBeNull()
  })
})
