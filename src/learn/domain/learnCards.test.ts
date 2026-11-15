// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { blankTermInLine, glossaryCardsForConcept, learnCardDraftsToCreate, learnCardsForConcept } from './learnCards'
import { parseTermLearnRef } from './studyIds.ts'
import type { PackConcept } from './packTypes.ts'
import { at } from '../../test/at';

const concept: Pick<PackConcept, 'id' | 'cards'> = {
  id: 'softmax',
  cards: [
    { id: 'c0', type: 'fact', front: 'Who introduced softmax?', back: 'A 1990 paper on neural-network outputs.' },
    { id: 'c1', type: 'formula', front: 'softmax(z)_i = ▢', back: '$e^{z_i}/\\sum_j e^{z_j}$' },
    { id: 'c2', type: 'shape', front: 'Output shape?', back: '(B, T, V)' },
  ],
}

describe('learnCardsForConcept', () => {
  it('maps every card entry with sourceId, cardType, and learnRef', () => {
    const drafts = learnCardsForConcept(concept)
    expect(drafts).toEqual([
      { front: 'Who introduced softmax?', back: 'A 1990 paper on neural-network outputs.', sourceId: 'study_softmax', cardType: 'fact', learnRef: 'softmax#card:c0' },
      { front: 'softmax(z)_i = ▢', back: '$e^{z_i}/\\sum_j e^{z_j}$', sourceId: 'study_softmax', cardType: 'formula', learnRef: 'softmax#card:c1' },
      { front: 'Output shape?', back: '(B, T, V)', sourceId: 'study_softmax', cardType: 'shape', learnRef: 'softmax#card:c2' },
    ])
  })

  it('is empty for a concept with no cards', () => {
    expect(learnCardsForConcept({ id: 'softmax', cards: [] })).toEqual([])
  })
})

describe('learnCardDraftsToCreate', () => {
  it('returns every draft when nothing exists yet', () => {
    expect(learnCardDraftsToCreate(concept, new Set())).toHaveLength(3)
  })

  it('excludes drafts whose learnRef already exists (idempotent)', () => {
    const drafts = learnCardDraftsToCreate(concept, new Set(['softmax#card:c0', 'softmax#card:c2']))
    expect(drafts).toHaveLength(1)
    expect(at(drafts, 0).learnRef).toBe('softmax#card:c1')
  })

  it('is empty once every card has been created', () => {
    const allRefs = new Set(learnCardsForConcept(concept).map((d) => d.learnRef))
    expect(learnCardDraftsToCreate(concept, allRefs)).toEqual([])
  })
})

describe('glossary cards (M5)', () => {
  const glossary = [
    { term: 'softmax', owner: 'softmax', line: 'Softmax squashes scores into probabilities.' },
    { term: 'logits', owner: 'softmax', line: 'Raw scores before softmax; logits can be any number.' },
    { term: 'vocabulary', owner: 'bpe', line: "The model's list of tokens." },
  ]

  it('makes a forward and a reverse card per term the concept owns, with term learnRefs', () => {
    const drafts = glossaryCardsForConcept({ id: 'softmax' }, glossary)
    expect(drafts).toHaveLength(4)
    expect(drafts[0]).toEqual({
      front: 'What does “softmax” mean?',
      back: 'Softmax squashes scores into probabilities.',
      sourceId: 'study_softmax',
      cardType: 'term',
      learnRef: 'softmax#term:softmax:forward',
    })
    expect(drafts[1]).toMatchObject({
      front: 'Which term is this? ▢ squashes scores into probabilities.',
      back: 'softmax',
      learnRef: 'softmax#term:softmax:reverse',
    })
    expect(at(drafts, 3).front).toBe('Which term is this? Raw scores before softmax; ▢ can be any number.')
    expect(parseTermLearnRef(at(drafts, 3).learnRef)).toEqual({ slug: 'softmax', term: 'logits', direction: 'reverse' })
  })

  it('blanks each part of a compound term', () => {
    expect(blankTermInLine('token vs word', 'A token is a chunk, not a word.')).toBe('A ▢ is a chunk, not a ▢.')
    expect(blankTermInLine('encode / decode', 'Encode and decode mean text ↔ ids.')).toBe('▢ and ▢ mean text ↔ ids.')
  })

  it('is idempotent alongside the authored cards', () => {
    const all = learnCardDraftsToCreate(concept, new Set(), glossary)
    expect(all).toHaveLength(3 + 4)
    const refs = new Set(all.map((draft) => draft.learnRef))
    expect(learnCardDraftsToCreate(concept, refs, glossary)).toEqual([])
    expect(learnCardDraftsToCreate(concept, new Set(['softmax#term:logits:forward']), glossary).map((d) => d.learnRef))
      .not.toContain('softmax#term:logits:forward')
  })
})
