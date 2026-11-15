import { describe, expect, it } from 'vitest'
import { cardDisplayTitle, createBlankCardRecord } from './cards'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'
import { vaultPathForObject } from './objectSchemas'
import type { CardRecord } from './types'

describe('card creation', () => {
  it('creates blank cards due today', () => {
    const now = new Date(2026, 6, 7, 9, 30)
    const record = createBlankCardRecord({}, now)
    expect(record.id.startsWith('card_')).toBe(true)
    expect(record.intervalDays).toBe(0)
    expect(record.repetitions).toBe(0)
    expect(record.dueDate).toBe('2026-07-07')
    expect(record.suspended).toBe(false)
    expect(record.front).toBe('')
    expect(record.back).toBe('')
    expect(record.cardType).toBe('')
    expect(record.learnRef).toBe('')
    expect(record.lapses).toBe(0)
    expect(record.fsrsStability).toBe(0)
  })

  it('derives the display title from the first non-empty front line', () => {
    expect(cardDisplayTitle({ id: 'card_x', front: '' })).toBe('New card')
    expect(cardDisplayTitle({ id: 'card_x', front: '\n  \nMitochondria\nDetails' })).toBe('Mitochondria')
    const long = 'x'.repeat(120)
    expect(cardDisplayTitle({ id: 'card_x', front: long }).length).toBeLessThanOrEqual(80)
  })
})

describe('card kind round trip', () => {
  it('serializes to TOML in card/ and parses back to the same record', () => {
    const record: CardRecord = createBlankCardRecord({
      id: 'card_round1',
      front: 'What does SM-2 stand for?',
      back: 'SuperMemo algorithm version 2',
      sourceId: 'note_origin1',
      intervalDays: 6,
      repetitions: 2,
      dueDate: '2026-07-13',
      lastReviewedAt: '2026-07-07T09:00:00.000Z',
      suspended: false,
      createdAt: '2026-07-01T10:00:00.000Z',
      updatedAt: '2026-07-07T09:00:00.000Z',
    })
    expect(vaultPathForObject('card', record.id)).toBe('card/card_round1.toml')
    const raw = serializeWorkspaceObject('card', record, { preserveUnknownFrom: null })
    expect(raw).toContain('poutine.card.v1')
    const parsed = parseWorkspaceObjectForKind(raw, 'card')
    expect(parsed).toMatchObject({
      id: 'card_round1',
      front: 'What does SM-2 stand for?',
      back: 'SuperMemo algorithm version 2',
      sourceId: 'note_origin1',
      intervalDays: 6,
      repetitions: 2,
      dueDate: '2026-07-13',
      lastReviewedAt: '2026-07-07T09:00:00.000Z',
      suspended: false,
    })
  })

  it('round-trips optional Learn fields (cardType, learnRef)', () => {
    const record = createBlankCardRecord({
      id: 'card_learn1',
      front: 'Who introduced the name softmax, and when?',
      back: 'Introduced in a 1990 paper on classification network outputs.',
      cardType: 'fact',
      learnRef: 'softmax#card:c0',
    })
    const raw = serializeWorkspaceObject('card', record, { preserveUnknownFrom: null })
    const parsed = parseWorkspaceObjectForKind(raw, 'card')
    expect(parsed).toMatchObject({ cardType: 'fact', learnRef: 'softmax#card:c0' })
  })

  it('round-trips the v9 memory fields (lapses, FSRS state)', () => {
    const record = createBlankCardRecord({
      id: 'card_fsrs1',
      front: 'Why does softmax subtract the max?',
      back: 'So exp never overflows.',
      lapses: 2,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: '2026-07-07T09:00:00.000Z',
    })
    const parsed = parseWorkspaceObjectForKind(serializeWorkspaceObject('card', record, { preserveUnknownFrom: null }), 'card')
    expect(parsed).toMatchObject({
      lapses: 2,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: '2026-07-07T09:00:00.000Z',
    })
  })

  it('reads a card file that omits memory fields', () => {
    const raw = 'format = "poutine.card.v1"\nid = "card_old1"\nfront = "Q?"\nback = "A"\nintervalDays = 6\nrepetitions = 2\ndueDate = "2026-07-13"\nsuspended = false\ncreatedAt = "2026-07-01T00:00:00.000Z"\nupdatedAt = "2026-07-01T00:00:00.000Z"\npinned = false\n'
    const parsed = parseWorkspaceObjectForKind(raw, 'card') as CardRecord
    expect(parsed.lapses ?? 0).toBe(0)
    expect(parsed.fsrsStability ?? 0).toBe(0)
  })

  it('round-trips a suspended card with multiline front/back text', () => {
    const record = createBlankCardRecord({
      id: 'card_round2',
      front: 'Line one\nLine two',
      back: 'Answer\nwith detail',
      suspended: true,
    })
    const parsed = parseWorkspaceObjectForKind(serializeWorkspaceObject('card', record, { preserveUnknownFrom: null }), 'card')
    expect(parsed).toMatchObject({ front: 'Line one\nLine two', back: 'Answer\nwith detail', suspended: true })
  })
})
