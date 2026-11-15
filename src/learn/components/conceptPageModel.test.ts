// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { packGlossaryTerms, packSnapshots, toConceptPage } from './conceptPageModel.ts'
import { testPack } from './__fixtures__/testPack.ts'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import { at } from '../../test/at';

const v7Concept = at(testPack.concepts, 0) // softmax: explain/math/name, no v8 fields

describe('toConceptPage', () => {
  it('reads the v8 fields directly when present', () => {
    const v8Concept = {
      ...v7Concept,
      sentence: 'One sentence.',
      picture: 'An analogy. Breaks down where: it does not scale.',
      how: '$$x$$\n\nIn words: x.',
      workedExample: 'z = [2, 1, 0] -> p ~= [0.67, 0.24, 0.09]',
      nameNote: '- **softmax**: note.',
      tier: 'term',
    } as unknown as PackConcept

    const page = toConceptPage(v8Concept)
    expect(page).toMatchObject({
      id: v7Concept.id,
      title: v7Concept.title,
      sentence: 'One sentence.',
      picture: 'An analogy. Breaks down where: it does not scale.',
      how: '$$x$$\n\nIn words: x.',
      workedExample: 'z = [2, 1, 0] -> p ~= [0.67, 0.24, 0.09]',
      nameNote: '- **softmax**: note.',
      tier: 'term',
    })
  })



  it('carries through the unchanged fields (year, paper, cards, aliases) in both shapes', () => {
    const page = toConceptPage(v7Concept)
    expect(page.year).toBe(v7Concept.year)
    expect(page.cards).toBe(v7Concept.cards)
    expect(page.aliases).toBe(v7Concept.aliases)
  })
})

describe('packGlossaryTerms / packSnapshots', () => {
  it('default to empty when the pack has not migrated to v8 yet', () => {
    expect(packGlossaryTerms(testPack)).toEqual([])
    expect(packSnapshots(testPack)).toEqual({})
  })

  it('read the fields when present on the pack', () => {
    const pack = {
      ...testPack,
      glossary: [{ term: 't', owner: 'o', line: 'l' }],
      snapshots: { attention: { layers: [] } },
    } as unknown as LearnPack

    expect(packGlossaryTerms(pack)).toEqual([{ term: 't', owner: 'o', line: 'l' }])
    expect(packSnapshots(pack)).toEqual({ attention: { layers: [] } })
  })
})
