// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { validateContrasts } from './packValidation'
import { contrastCardsForConcept, learnCardDraftsToCreate } from './learnCards'
import { learnRefSlug } from './studyIds'
import type { ContrastEntry } from './packTypes'
import { at } from '../../test/at';

const order = new Map([['softmax', 13], ['logits', 20], ['kv-cache', 35]])
const row = {
  id: 'logits-vs-probabilities',
  a: 'logits',
  b: 'probabilities',
  pages: ['logits', 'softmax'],
  question: "What's the difference between logits and probabilities?",
  answer: 'Logits are raw scores; softmax turns them into probabilities that add up to 1.',
}

describe('"What\'s the difference?" pairs (PLAN §17 item 4)', () => {
  it('validates each pair and makes the later page its owner', () => {
    const { contrasts, issues } = validateContrasts({ contrast: [row] }, order)
    expect(issues).toEqual([])
    expect(at(contrasts, 0).owner).toBe('logits')
  })

  it('reports unknown pages, a missing "?", long answers and duplicate ids', () => {
    const { issues } = validateContrasts({
      contrast: [
        { ...row, pages: ['nope'] },
        { ...row, id: 'b', question: 'Tell me' },
        { ...row, id: 'c', answer: 'word '.repeat(31) },
        { ...row, id: 'b' },
      ],
    }, order)
    expect(issues).toEqual([
      'logits-vs-probabilities: "nope" is not a concept id',
      'b: "question" must end with "?"',
      'c: answer is 31 words (limit 30)',
      'contrast "b" is listed twice',
    ])
  })

  it('becomes one card on its owner, once, and its learnRef resolves to the owner', () => {
    const entry: ContrastEntry = { ...row, owner: 'logits' }
    expect(contrastCardsForConcept({ id: 'softmax' }, [entry])).toEqual([])
    const draft = at(contrastCardsForConcept({ id: 'logits' }, [entry]), 0)
    expect(draft).toEqual({
      front: row.question,
      back: row.answer,
      sourceId: 'study_logits',
      cardType: 'why',
      learnRef: 'logits#contrast:logits-vs-probabilities',
    })
    expect(learnRefSlug(draft.learnRef)).toBe('logits')
    expect(learnCardDraftsToCreate({ id: 'logits', cards: [] }, new Set([draft.learnRef]), [], [entry])).toEqual([])
  })
})

describe('replay.toml validation (PLAN §17 item 7)', () => {
  it('accepts known stations in pipeline order within the word limits', async () => {
    const { validateReplay } = await import('./packValidation')
    const ok = validateReplay({ step: [{ station: 'text', shows: 'x', says: 'y' }, { station: 'tokens', shows: 'x', says: 'y' }] }, ['text', 'tokens'])
    expect(ok.issues).toEqual([])
    const bad = validateReplay({ step: [{ station: 'tokens', shows: 'x', says: 'y' }, { station: 'text', shows: 'x', says: 'word '.repeat(36) }, { station: 'nope', shows: '', says: 'y' }] }, ['text', 'tokens'])
    expect(bad.issues).toEqual([
      'replay step[1]: "text" is out of pipeline order or repeated',
      'replay step[1]: "says" is 36 words (limit 35)',
      'replay step[2]: "nope" is not a pipeline station',
      'replay step[2]: needs "shows"',
    ])
  })
})
