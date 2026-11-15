import { describe, expect, it } from 'vitest'
import { createBlankCardRecord } from '../../domain/cards'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { installReadModelSchema, queryListRows, upsertReadModelRows } from './index'
import { nodeTestIndex, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'

async function seededCardDb() {
  const index = nodeTestIndex()
  const db = testReadModelDb(index)
  installReadModelSchema(db)
  const seed = (id: string, patch: Parameters<typeof createBlankCardRecord>[0]) => {
    upsertReadModelRows(db, 'card', createBlankCardRecord({ id, ...patch }), `card/${id}.toml`)
  }
  seed('card_overdue', { front: 'Overdue front', back: 'Answer', dueDate: '2026-07-01' })
  seed('card_today', { front: 'Due today', dueDate: '2026-07-07' })
  seed('card_future', { front: 'Future card', dueDate: '2026-07-20' })
  seed('card_suspended', { front: 'Suspended card', dueDate: '2026-07-01', suspended: true })
  seed('card_archived', { front: 'Archived card', dueDate: '2026-07-01', archived: true })
  seed('card_undated', { front: 'No due date yet', dueDate: '' })
  return db
}

function dueQuery(db: TestReadModelDb, todayKey: string) {
  return queryListRows(db, {
    kind: 'card',
    filters: { archive: 'active', suspended: false, dueOnOrBefore: todayKey },
    sort: [{ field: 'dueDate', direction: 'asc' }],
    page: { limit: 50, offset: 0 },
  })
}

describe('card read-model due queries', () => {
  it('returns due, non-suspended, active cards ordered by due date and counts them', async () => {
    const db = await seededCardDb()
    const result = dueQuery(db, '2026-07-07')
    expect(result.rows.map((row) => row.id)).toEqual(['card_undated', 'card_overdue', 'card_today'])
    expect(result.totalCount).toBe(3)
  })

  it('excludes future cards until their due day arrives', async () => {
    const db = await seededCardDb()
    expect(dueQuery(db, '2026-07-19').rows.map((row) => row.id)).not.toContain('card_future')
    expect(dueQuery(db, '2026-07-20').rows.map((row) => row.id)).toContain('card_future')
  })

  it('filters by suspended and sourceId and searches front/back text', async () => {
    const db = await seededCardDb()
    const suspended = queryListRows(db, {
      kind: 'card',
      filters: { archive: 'active', suspended: true },
      page: { limit: 10, offset: 0 },
    })
    expect(suspended.rows.map((row) => row.id)).toEqual(['card_suspended'])

    upsertReadModelRows(db, 'card', createBlankCardRecord({ id: 'card_sourced', front: 'Sourced', sourceId: 'note_origin' }), 'card/card_sourced.toml')
    const bySource = queryListRows(db, {
      kind: 'card',
      filters: { sourceId: 'note_origin' },
      page: { limit: 10, offset: 0 },
    })
    expect(bySource.rows.map((row) => row.id)).toEqual(['card_sourced'])

    const search = queryListRows(db, {
      kind: 'card',
      search: 'overdue',
      filters: { archive: 'withArchived' },
      page: { limit: 10, offset: 0 },
    })
    expect(search.rows.map((row) => row.id)).toEqual(['card_overdue'])
  })

  it('maps schedule fields onto card list rows with a first-line title', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({
      id: 'card_state',
      front: 'First line\nSecond line',
      intervalDays: 6,
      repetitions: 2,
      dueDate: '2026-07-13',
      lastReviewedAt: '2026-07-07T09:00:00.000Z',
    }), 'card/card_state.toml')
    const result = queryListRows(db, {
      kind: 'card',
      filters: { id: 'card_state' },
      page: { limit: 1, offset: 0 },
    })
    expect(result.rows[0]).toMatchObject({
      id: 'card_state',
      title: 'First line',
      intervalDays: 6,
      repetitions: 2,
      dueDate: '2026-07-13',
      lastReviewedAt: '2026-07-07T09:00:00.000Z',
      suspended: false,
    })
  })

  it('a wrong answer on the card file reaches the row that shows it, and stays out of search', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({ id: 'card_wrong', front: 'Shape?', dueDate: '2026-07-01', lastWrongAnswer: '(zebra)', lastWrongAt: '2026-07-01T09:00:00.000Z' }), 'card/card_wrong.toml')
    const row = dueQuery(db, '2026-07-07').rows.find((item) => item.id === 'card_wrong')
    expect(row).toMatchObject({ lastWrongAnswer: '(zebra)', lastWrongAt: '2026-07-01T09:00:00.000Z' })
    expect(queryListRows(db, { kind: 'card', search: 'zebra', filters: { archive: 'active' }, page: { limit: 50, offset: 0 } }).rows).toEqual([])
  })

  it('filters by cardType and learnRef, and maps them onto card list rows', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({
      id: 'card_learn',
      front: 'Who introduced softmax?',
      cardType: 'fact',
      learnRef: 'softmax#card:c0',
    }), 'card/card_learn.toml')

    const byCardType = queryListRows(db, {
      kind: 'card',
      filters: { cardType: 'fact' },
      page: { limit: 10, offset: 0 },
    })
    expect(byCardType.rows.map((row) => row.id)).toEqual(['card_learn'])

    const byLearnRef = queryListRows(db, {
      kind: 'card',
      filters: { learnRef: 'softmax#card:c0' },
      page: { limit: 10, offset: 0 },
    })
    expect(byLearnRef.rows[0]).toMatchObject({ id: 'card_learn', cardType: 'fact', learnRef: 'softmax#card:c0' })

    const nonLearnCard = queryListRows(db, {
      kind: 'card',
      filters: { id: 'card_overdue' },
      page: { limit: 1, offset: 0 },
    })
    expect(nonLearnCard.rows[0]).toMatchObject({ cardType: undefined, learnRef: undefined })
  })

  it('filters by sourceIdPrefix / excludeSourceIdPrefix (review Learn filter, design §6)', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({
      id: 'card_learn_1',
      front: 'Learn card',
      sourceId: 'study_softmax',
    }), 'card/card_learn_1.toml')
    upsertReadModelRows(db, 'card', createBlankCardRecord({
      id: 'card_learn_2',
      front: 'Another learn card',
      sourceId: 'study_underscore',
    }), 'card/card_learn_2.toml')

    const learnOnly = queryListRows(db, {
      kind: 'card',
      filters: { sourceIdPrefix: 'study_' },
      page: { limit: 10, offset: 0 },
    })
    expect(new Set(learnOnly.rows.map((row) => row.id))).toEqual(new Set(['card_learn_1', 'card_learn_2']))

    const otherOnly = queryListRows(db, {
      kind: 'card',
      filters: { excludeSourceIdPrefix: 'study_', id: undefined },
      page: { limit: 50, offset: 0 },
    })
    expect(otherOnly.rows.map((row) => row.id)).not.toContain('card_learn_1')
    expect(otherOnly.rows.map((row) => row.id)).not.toContain('card_learn_2')
    expect(otherOnly.rows.map((row) => row.id)).toContain('card_overdue')

    // The literal underscore in "study_" must be escaped — it should not act
    // as a single-character LIKE wildcard and match an unrelated prefix.
    upsertReadModelRows(db, 'card', createBlankCardRecord({ id: 'card_studyx', front: 'Not a study card', sourceId: 'studyXfoo' }), 'card/card_studyx.toml')
    const strictPrefix = queryListRows(db, {
      kind: 'card',
      filters: { sourceIdPrefix: 'study_' },
      page: { limit: 10, offset: 0 },
    })
    expect(strictPrefix.rows.map((row) => row.id)).not.toContain('card_studyx')
  })

  it('maps the v9 memory fields (lapses, FSRS state) onto card list rows', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({
      id: 'card_fsrs',
      front: 'FSRS card',
      sourceId: 'study_softmax',
      lapses: 3,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: '2026-07-07T09:00:00.000Z',
    }), 'card/card_fsrs.toml')
    const result = queryListRows(db, { kind: 'card', filters: { id: 'card_fsrs' }, page: { limit: 1, offset: 0 } })
    expect(result.rows[0]).toMatchObject({
      lapses: 3,
      fsrsStability: 10.7389,
      fsrsDifficulty: 5.273,
      fsrsState: 'review',
      fsrsLastReview: '2026-07-07T09:00:00.000Z',
    })
    const legacy = queryListRows(db, { kind: 'card', filters: { id: 'card_overdue' }, page: { limit: 1, offset: 0 } })
    expect(legacy.rows[0]).toMatchObject({ lapses: 0, fsrsStability: 0, fsrsState: undefined })
  })

  it('reachedLearnCardsOnly drops Learn cards whose concept has no study object yet (M7)', async () => {
    const db = await seededCardDb()
    upsertReadModelRows(db, 'card', createBlankCardRecord({ id: 'card_reached', front: 'Reached', sourceId: 'study_softmax', dueDate: '2026-07-01' }), 'card/card_reached.toml')
    upsertReadModelRows(db, 'card', createBlankCardRecord({ id: 'card_unreached', front: 'Not reached', sourceId: 'study_bpe', dueDate: '2026-07-01' }), 'card/card_unreached.toml')
    upsertReadModelRows(db, 'study', createBlankObjectRecord('study', { id: 'study_softmax', slug: 'softmax', state: 'in-progress' }), 'study/study_softmax.md')
    const result = queryListRows(db, {
      kind: 'card',
      filters: { archive: 'active', suspended: false, dueOnOrBefore: '2026-07-07', reachedLearnCardsOnly: true },
      page: { limit: 50, offset: 0 },
    })
    const ids = result.rows.map((row) => row.id)
    expect(ids).toContain('card_reached')
    expect(ids).not.toContain('card_unreached')
    expect(ids).toContain('card_overdue')
    expect(result.totalCount).toBe(ids.length)
  })
})
