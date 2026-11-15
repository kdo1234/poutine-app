import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { StudyRecord } from '../../domain/types'
import { installReadModelSchema, queryListRows, upsertReadModelRows } from './index'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

describe('study read model: Up next (Learn listening mode)', () => {
  it('lists queued concepts oldest first with their read-later flag, and only those', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    installReadModelSchema(db)
    const now = new Date('2026-10-01T00:00:00.000Z')
    const seed = (slug: string, patch: Partial<StudyRecord>) => {
      const record = { ...createBlankObjectRecord('study', { id: `study_${slug}`, slug, state: 'in-progress' }, now), ...patch }
      upsertReadModelRows(db, 'study', record, `study/study_${slug}.md`)
    }
    seed('softmax', { upNextAt: '2026-10-03T00:00:00.000Z' })
    seed('bpe', { upNextAt: '2026-10-02T00:00:00.000Z', upNextReadLater: true })
    seed('tokens', {})

    const queued = queryListRows(db, {
      kind: 'study',
      filters: { archive: 'active', upNextQueued: true },
      sort: [{ field: 'upNextAt', direction: 'asc' }],
      page: { limit: 10, offset: 0 },
    })
    expect(queued.rows.map((row) => [row.slug, row.upNextAt, row.upNextReadLater])).toEqual([
      ['bpe', '2026-10-02T00:00:00.000Z', true],
      ['softmax', '2026-10-03T00:00:00.000Z', false],
    ])
    const notQueued = queryListRows(db, { kind: 'study', filters: { upNextQueued: false }, page: { limit: 10, offset: 0 } })
    expect(notQueued.rows.map((row) => row.slug)).toEqual(['tokens'])
  })
})
