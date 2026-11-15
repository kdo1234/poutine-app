import { describe, expect, it } from 'vitest'
import { paperRecordFixture, personRecordFixture, transcriptRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { queryListRows } from './queries'
import { readModelStoredSortKeys } from './schema'
import { markdownBodyExcerpt } from '../../domain/references'
import { transcriptDurationLabel, transcriptLengthDurationLabel } from '../../domain/transcriptText'

// A list sort computed from the row is stored as a column the indexer writes (schema.ts
// `readModelStoredSortKeys`), so the list orders by an indexed column. Its value must be
// exactly what the SQL expression it replaced computed — SQLite's ASCII-only `lower()` and
// space-only `trim()` — so every list keeps its order.

const people = [
  // Non-ASCII capitals stay as they are (SQLite's lower() folds ASCII only): 'Éxample' sorts after 'example'.
  { firstName: 'Éxample', lastName: 'Núñez' },
  { firstName: 'example', lastName: 'Cásey' },
  { firstName: '  Bob', lastName: '' },
  { firstName: 'bob', lastName: 'TEST  ' },
  { firstName: '\tAlex', lastName: 'Morgan' },
  { firstName: 'José', lastName: '王' },
  { firstName: 'Riley', lastName: undefined },
]

describe('stored sort keys', () => {
  it('declares the People name, the transcript and paper recorded date, a note\'s title, a body field\'s excerpt and length, and the embedding hash', () => {
    const keys = (kind: Parameters<typeof readModelStoredSortKeys>[0]) => readModelStoredSortKeys(kind).map((key) => [key.field, key.column])
    expect(keys('person')).toEqual([['name', 'name_sort'], [undefined, 'embedding_hash']])
    expect(keys('transcript')).toEqual([['date', 'date_sort'], [undefined, 'excerpt'], [undefined, 'body_length'], [undefined, 'embedding_hash']])
    expect(keys('paper')).toEqual([['date', 'date_sort'], [undefined, 'embedding_hash']])
    expect(keys('note')).toEqual([['body', 'title'], [undefined, 'excerpt'], [undefined, 'body_length'], [undefined, 'embedding_hash']])
  })

  it('person name_sort equals lower(trim(firstName || \' \' || lastName)) for every row, and the list order is the expression\'s', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], people.map((person, n) => personRecordFixture({ id: `person_${n}`, ...person } as never)), '/vault')
    const mismatches = index.db.all(`SELECT id, name_sort, lower(trim(coalesce("firstName", '') || ' ' || coalesce("lastName", ''))) AS expected FROM person WHERE name_sort IS NOT lower(trim(coalesce("firstName", '') || ' ' || coalesce("lastName", '')))`)
    expect(mismatches).toEqual([])
    const expressionOrder = index.db.all(`SELECT id FROM person ORDER BY "pinned" DESC, lower(trim(coalesce("firstName", '') || ' ' || coalesce("lastName", ''))) ASC, id ASC`).map((row) => row.id)
    for (const direction of ['asc', 'desc'] as const) {
      const listed = queryListRows(testReadModelDb(index), { kind: 'person', filters: { archive: 'active' }, sort: [{ field: 'name', direction }], page: { limit: 50, offset: 0 } }).rows.map((row) => row.id)
      const expected = direction === 'asc' ? expressionOrder : index.db.all(`SELECT id FROM person ORDER BY "pinned" DESC, lower(trim(coalesce("firstName", '') || ' ' || coalesce("lastName", ''))) DESC, id ASC`).map((row) => row.id)
      expect(listed).toEqual(expected)
    }
  })

  it('date_sort equals coalesce(nullif(date, \'\'), substr(createdAt, 1, 10)), and the range filters and sort follow it', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [
      transcriptRecordFixture({ id: 'transcript_a', name: 'Dated', date: '2026-03-04', createdAt: '2026-05-01T10:00:00.000Z' }),
      transcriptRecordFixture({ id: 'transcript_b', name: 'Undated', date: '', createdAt: '2026-04-02T23:30:00.000Z' }),
      transcriptRecordFixture({ id: 'transcript_c', name: 'Missing', date: undefined, createdAt: '2026-02-01T00:00:00.000Z' } as never),
      paperRecordFixture({ id: 'paper_a', name: 'Paper', date: '', createdAt: '2026-01-09T08:00:00.000Z' }),
    ], '/vault')
    for (const table of ['transcript', 'paper']) {
      expect(index.db.all(`SELECT id FROM "${table}" WHERE date_sort IS NOT coalesce(nullif("date", ''), substr("createdAt", 1, 10))`)).toEqual([])
    }
    const db = testReadModelDb(index)
    expect(queryListRows(db, { kind: 'transcript', filters: { archive: 'active' }, sort: [{ field: 'date', direction: 'desc' }], page: { limit: 10, offset: 0 } }).rows.map((row) => row.id)).toEqual(['transcript_b', 'transcript_a', 'transcript_c'])
    expect(queryListRows(db, { kind: 'transcript', filters: { archive: 'active', dateFrom: '2026-03-01', dateTo: '2026-04-30' }, page: { limit: 10, offset: 0 } }).rows.map((row) => row.id).sort()).toEqual(['transcript_a', 'transcript_b'])
  })

  it('a transcript row carries the excerpt and the text length, never the text (PF2), and the duration reads the length', () => {
    const index = nodeTestIndex()
    const long = `${'word '.repeat(600)}end`
    index.indexWorkspace([], [], [
      transcriptRecordFixture({ id: 'transcript_long', name: 'Long', transcript: long }),
      transcriptRecordFixture({ id: 'transcript_blank', name: 'Blank', transcript: '  \n ' }),
    ], '/vault')
    const rows = queryListRows(testReadModelDb(index), { kind: 'transcript', filters: { archive: 'active' }, page: { limit: 10, offset: 0 } }).rows
    const byId = new Map(rows.map((row) => [row.id, row as unknown as Record<string, unknown>]))
    const longRow = byId.get('transcript_long')
    expect(longRow).not.toHaveProperty('transcript')
    expect(longRow?.excerpt).toBe(markdownBodyExcerpt(long))
    expect(String(longRow?.excerpt).length).toBeLessThan(long.length)
    expect(longRow?.bodyLength).toBe(long.length)
    expect(transcriptLengthDurationLabel(Number(longRow?.bodyLength))).toBe(transcriptDurationLabel(long))
    expect(byId.get('transcript_blank')?.bodyLength).toBe(0)
  })
})
