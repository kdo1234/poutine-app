import { describe, expect, it } from 'vitest'
import { objectSchemas } from '../../domain/objectSchemas'
import { nodeTestIndex, sqlRows, testReadModelDb } from '../../test/readModelTestDb'
import { noteRecordFixture, sourceRecordFixture, transcriptRecordFixture } from '../../test/recordFixtures'
import { queryListRows } from './queries'
import { deriveReadModelSchemaSql } from './schema'
import { sqlIdentifier, tableColumnNames } from './sqlConnection'

/**
 * A full free-text field (a note body, a transcript, a source's readable text) is stored once
 * in the index: the raw mirror table does not copy it, the FTS table indexes the owner row's
 * text (external content) instead of keeping its own, and no B-tree index holds whole bodies.
 */
describe('full text is stored once in the index', () => {
  function seeded() {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [
      noteRecordFixture({ id: 'note_once', body: 'Marker-note-body unique text\nsecond line' }),
      transcriptRecordFixture({ id: 'transcript_once', transcript: 'Marker-transcript-body unique text' }),
      sourceRecordFixture({ id: 'source_once', readableText: 'Marker-readable-text unique text' }),
    ], '/vault')
    return testReadModelDb(index)
  }

  /**
   * The stored tables whose text columns hold `marker`: every real table, an FTS5 table's
   * `_content` shadow table included (its other shadow tables hold index blobs), never the
   * FTS5 virtual table itself (it reads its text from `_content` or the owner table).
   */
  function tablesHolding(db: ReturnType<typeof seeded>, marker: string) {
    const tables = sqlRows(db, "SELECT name, sql FROM sqlite_master WHERE type = 'table'")
      .filter((row) => !/^CREATE VIRTUAL TABLE/iu.test(String(row.sql)) && !/_fts_(data|idx|docsize|config)$/u.test(String(row.name)))
      .map((row) => String(row.name))
    return tables.filter((table) => {
      const columns = tableColumnNames(db, table)
      if (columns.length === 0) return false
      return db.get(`SELECT 1 AS found FROM ${sqlIdentifier(table)} WHERE ${columns.map((column) => `instr(CAST(${sqlIdentifier(column)} AS TEXT), ?) > 0`).join(' OR ')} LIMIT 1`, columns.map(() => marker)) !== undefined
    })
  }

  it('keeps a note body and a transcript only in their owner rows', () => {
    const db = seeded()
    expect(tablesHolding(db, 'Marker-note-body')).toEqual(['note'])
    expect(tablesHolding(db, 'Marker-transcript-body')).toEqual(['transcript'])
  })

  it('keeps an fts-only readable text only in its FTS table', () => {
    const db = seeded()
    expect(tablesHolding(db, 'Marker-readable-text')).toEqual(['source_fts_content'])
  })

  it('mirrors no full-text field the read model owns, and keeps the ones it excludes', () => {
    const db = seeded()
    expect(tableColumnNames(db, objectSchemas.note.tableName)).not.toContain('body')
    expect(tableColumnNames(db, objectSchemas.transcript.tableName)).not.toContain('transcript')
    expect(tableColumnNames(db, objectSchemas.source.tableName)).not.toContain('readableText')
    // Excluded from the read model: the raw mirror is its only copy in the index.
    expect(tableColumnNames(db, objectSchemas.note.tableName)).toContain('sourceQuoteText')
    expect(tableColumnNames(db, objectSchemas.card.tableName)).toContain('reviewLog')
  })

  it('indexes no whole body in a B-tree and makes the owner-backed FTS tables external content', () => {
    const ddl = deriveReadModelSchemaSql()
    expect(ddl.filter((statement) => /^CREATE INDEX .* \("vault_id", "(body|transcript|readableText|description|prompt|notebook|front|back)"/u.test(statement))).toEqual([])
    expect(ddl.find((statement) => statement.includes('"note_fts"'))).toContain("content='note'")
    expect(ddl.find((statement) => statement.includes('"source_fts"'))).not.toContain('content=')
    const db = seeded()
    expect(sqlRows(db, "SELECT name FROM sqlite_master WHERE name = 'note_fts_content'")).toEqual([])
  })

  it('still reindexes an object whose only change is its body (the source hash covers unmirrored fields)', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_edit', body: 'First text' })], '/vault')
    const logs = index.indexWorkspaceDelta({ root: '/vault', objects: [noteRecordFixture({ id: 'note_edit', body: 'Second text' })] })
    expect(logs.map((log) => log.action)).toEqual(['update'])
    const db = testReadModelDb(index)
    expect(queryListRows(db, { kind: 'note', search: 'second', page: { limit: 5, offset: 0 } }).rows.map((row) => row.id)).toEqual(['note_edit'])
    expect(queryListRows(db, { kind: 'note', search: 'first', page: { limit: 5, offset: 0 } }).rows).toEqual([])
  })
})
