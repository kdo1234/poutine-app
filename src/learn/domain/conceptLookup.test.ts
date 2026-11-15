// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { findConceptByIdOrAlias } from './conceptLookup.ts'
import { testPack } from '../components/__fixtures__/testPack.ts'

describe('findConceptByIdOrAlias', () => {
  it('finds a concept by its id', () => {
    expect(findConceptByIdOrAlias(testPack.concepts, 'softmax')?.title).toBe('Softmax')
  })

  it('falls back to matching an alias', () => {
    const concepts = testPack.concepts.map((concept) =>
      concept.id === 'softmax' ? { ...concept, aliases: ['normalized-exponential'] } : concept,
    )
    expect(findConceptByIdOrAlias(concepts, 'normalized-exponential')?.id).toBe('softmax')
  })

  it('returns undefined when neither the id nor any alias matches', () => {
    expect(findConceptByIdOrAlias(testPack.concepts, 'does-not-exist')).toBeUndefined()
  })
})
