// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  conceptRecall,
  learnCardTemplate,
  leechRoute,
  pickWarmUpCards,
  transitiveNeeds,
  warmUpCardsForConcept,
  type LearnCardRowLike,
} from './learnMemory'
import type { PackConcept } from './packTypes'
import { testPack } from '../components/__fixtures__/testPack.ts'
import { at } from '../../test/at';

function concept(id: string, order: number, needs: string[] = [], patch: Partial<PackConcept> = {}): PackConcept {
  return { ...at(testPack.concepts, 0), id, title: id.toUpperCase(), order, needs, cards: [], exercises: [], ...patch }
}

const concepts = [
  concept('tensor', 1),
  concept('matmul', 2, ['tensor']),
  concept('softmax', 3, ['tensor'], {
    cards: [
      { id: 'c0', type: 'why', front: 'Why subtract the max?', back: 'No overflow.' },
      { id: 'c1', type: 'bug', front: 'What is wrong?', back: 'Off by one.', exercise: 'fix-it' },
    ],
    exercises: [{ id: 'fix-it', prompt: '', starter: 'bad()', solution: 'good()', test: 'assert True' }],
  }),
  concept('attention', 4, ['matmul', 'softmax']),
]
const pack = { concepts }

function row(id: string, patch: Partial<LearnCardRowLike> = {}): LearnCardRowLike {
  return {
    id,
    front: `${id}?`,
    back: 'a',
    sourceId: 'study_tensor',
    cardType: 'name',
    dueDate: '2026-07-20',
    suspended: false,
    intervalDays: 10,
    repetitions: 2,
    ...patch,
  }
}

describe('transitiveNeeds', () => {
  it('walks needs recursively, in path order, without the concept itself', () => {
    expect(transitiveNeeds(concepts, 'attention')).toEqual(['tensor', 'matmul', 'softmax'])
    expect(transitiveNeeds(concepts, 'tensor')).toEqual([])
  })
})

describe('pickWarmUpCards (M3)', () => {
  const today = '2026-07-07'

  it('puts due cards first (earliest first), then the weakest', () => {
    const picked = pickWarmUpCards([
      row('strong', { fsrsStability: 40 }),
      row('weak', { fsrsStability: 2 }),
      row('due-late', { dueDate: '2026-07-07' }),
      row('due-early', { dueDate: '2026-07-01' }),
    ], today, 3)
    expect(picked.map((card) => card.id)).toEqual(['due-early', 'due-late', 'weak'])
  })

  it('orders the weakest by FSRS stability, then id', () => {
    const picked = pickWarmUpCards([
      row('stable-6-easy', { fsrsStability: 6 }),
      row('stable-3', { fsrsStability: 3.2 }),
      row('stable-6-hard', { fsrsStability: 6 }),
    ], today)
    expect(picked.map((card) => card.id)).toEqual(['stable-3', 'stable-6-easy'])
  })

  it('skips suspended cards and cards that need Python (code, bug)', () => {
    const picked = pickWarmUpCards([
      row('suspended', { suspended: true, dueDate: '2026-07-01' }),
      row('code', { cardType: 'code', dueDate: '2026-07-01' }),
      row('bug', { cardType: 'bug', dueDate: '2026-07-01' }),
      row('ok'),
    ], today)
    expect(picked.map((card) => card.id)).toEqual(['ok'])
  })

  it('draws from every concept in the transitive needs, and nothing else', () => {
    const cardsBySlug = new Map([
      ['tensor', [row('t1', { dueDate: '2026-07-01' })]],
      ['softmax', [row('s1', { sourceId: 'study_softmax' })]],
      ['attention', [row('own', { sourceId: 'study_attention', dueDate: '2026-06-01' })]],
    ])
    expect(warmUpCardsForConcept(concepts, at(concepts, 3), cardsBySlug, today).map((card) => card.id)).toEqual(['t1', 's1'])
    expect(warmUpCardsForConcept(concepts, at(concepts, 0), cardsBySlug, today)).toEqual([])
  })
})

describe('learnCardTemplate', () => {
  it('finds the [[cards]] entry and a bug card exercise', () => {
    const template = learnCardTemplate(pack, { sourceId: 'study_softmax', learnRef: 'softmax#card:c1' })
    expect(template.concept?.id).toBe('softmax')
    expect(template.conceptCard?.type).toBe('bug')
    expect(template.exercise?.id).toBe('fix-it')
  })

  it('resolves a glossary card to its concept with no template', () => {
    const template = learnCardTemplate(pack, { sourceId: 'study_softmax', learnRef: 'softmax#term:logits:reverse' })
    expect(template).toEqual({ concept: concepts[2], conceptCard: null, exercise: null })
  })

  it('falls back to the sourceId when the learnRef is missing', () => {
    expect(learnCardTemplate(pack, { sourceId: 'study_matmul' }).concept?.id).toBe('matmul')
  })
})

describe('leechRoute (M4)', () => {
  it('routes a card missed 8+ times (K7) to its concept and that concept’s prerequisites', () => {
    const route = leechRoute(pack, row('c', { sourceId: 'study_attention', learnRef: 'attention#term:x:forward', lapses: 8 }))
    expect(route?.concept.id).toBe('attention')
    expect(route?.prerequisites.map((item) => item.id)).toEqual(['matmul', 'softmax'])
  })

  it('is null below eight lapses', () => {
    expect(leechRoute(pack, row('c', { sourceId: 'study_attention', lapses: 7 }))).toBeNull()
  })
})

describe('conceptRecall (M7)', () => {
  it('averages recall, or null with no cards', () => {
    expect(conceptRecall([], '2026-07-07')).toBeNull()
    expect(conceptRecall([row('a', { intervalDays: 21, lastReviewedAt: 'x' }), row('b', { intervalDays: 0, repetitions: 0 })], '2026-07-07')).toBe(0.5)
  })
})

