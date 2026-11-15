import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { StudyRecord } from '../../domain/types'
import { deriveReadModelSchemaSql, installReadModelSchema, queryListRows, upsertReadModelRows } from './index'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

describe('study read model: listening resume position (Learn listening mode)', () => {
  async function seeded(studies: Array<[string, Partial<StudyRecord>]>) {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    const now = new Date('2026-10-01T00:00:00.000Z')
    for (const [slug, patch] of studies) {
      const record = { ...createBlankObjectRecord('study', { id: `study_${slug}`, slug, state: 'in-progress' }, now), ...patch }
      upsertReadModelRows(db, 'study', record, `study/study_${slug}.md`)
    }
    return db
  }

  it('picks the study listened to most recently, across studies, with its unit and sentence', async () => {
    const db = await seeded([
      ['softmax', { listenedAt: '2026-10-03T08:00:00.000Z', listenedUnit: 'section:softmax:how', listenedSentence: 2 }],
      // Pinned studies sort first in lists; the latest-listened filter must not care.
      ['bpe', { listenedAt: '2026-10-02T08:00:00.000Z', listenedUnit: 'section:bpe:why', listenedSentence: 0, pinned: true }],
      ['attention', { listenedAt: '2026-10-04T09:30:00.000Z', listenedUnit: 'section:attention:picture', listenedSentence: 1 }],
      ['tokens', {}],
    ])
    const latest = queryListRows(db, { kind: 'study', filters: { archive: 'active', listenedLatest: true }, page: { limit: 1, offset: 0 } })
    expect(latest.rows.map((row) => [row.slug, row.listenedAt, row.listenedUnit, row.listenedSentence])).toEqual([
      ['attention', '2026-10-04T09:30:00.000Z', 'section:attention:picture', 1],
    ])
  })

  it('finds nothing when no study has been listened to', async () => {
    const db = await seeded([['tokens', {}]])
    const latest = queryListRows(db, { kind: 'study', filters: { archive: 'active', listenedLatest: true }, page: { limit: 1, offset: 0 } })
    expect(latest.rows).toEqual([])
  })

  it('ignores archived studies', async () => {
    const db = await seeded([
      ['softmax', { listenedAt: '2026-10-03T08:00:00.000Z', listenedUnit: 'section:softmax:how', listenedSentence: 0 }],
      ['bpe', { listenedAt: '2026-10-04T08:00:00.000Z', listenedUnit: 'section:bpe:how', listenedSentence: 0, archived: true }],
    ])
    const latest = queryListRows(db, { kind: 'study', filters: { archive: 'active', listenedLatest: true }, page: { limit: 1, offset: 0 } })
    expect(latest.rows.map((row) => row.slug)).toEqual(['softmax'])
  })

  it('indexes listenedAt so the latest is a cheap MAX', () => {
    expect(deriveReadModelSchemaSql().some((sql) => sql.includes('ON "study" ("vault_id", "listenedAt")'))).toBe(true)
  })
})
