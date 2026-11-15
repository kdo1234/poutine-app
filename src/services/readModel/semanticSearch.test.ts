import { describe, expect, it } from 'vitest'
import { noteRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { upsertObjectEmbeddings } from './embeddings'
import { upsertReadModelRows } from './indexer'
import { mergeFtsAndSemanticSearchRows, semanticSearchRowsFromDb, type SemanticSearchRow } from './semanticSearch'
import type { ReadModelGlobalSearchRow } from './types'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { at } from '../../test/at';

function searchRow(kind: ReadModelGlobalSearchRow['kind'], id: string, title: string): ReadModelGlobalSearchRow {
  return { kind, id, title, createdAt: undefined, updatedAt: '2026-06-27T10:05:00.000Z', path: `/vault/${id}`, meta: '' }
}

function semanticRow(kind: ReadModelGlobalSearchRow['kind'], id: string, title: string, similarity: number): SemanticSearchRow {
  return { ...searchRow(kind, id, title), similarity }
}

describe('semanticSearchRowsFromDb', () => {
  it('hydrates cosine top-K candidates into global-search rows ordered by similarity', async () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: 'Travel ideas for the offsite' }), '/vault/notes/note_1.toml')
    upsertObjectEmbeddings(db, 'test-embed', [
      { kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[0.95, 0.3]] },
      { kind: 'note', id: 'note_1', sourceHash: 'h2', vectors: [[1, 0]] },
    ])

    const rows = semanticSearchRowsFromDb(db, 'test-embed', [1, 0], { limit: 5 })
    expect(rows.map((row) => row.id)).toEqual(['note_1', 'task_1'])
    expect(at(rows, 0).title).toContain('Travel ideas')
    expect(at(rows, 1).title).toBe('Plan the offsite')
    expect(at(rows, 0).similarity).toBeGreaterThan(at(rows, 1).similarity)
    expect(at(rows, 0).path).toBe('/vault/notes/note_1.toml')
  })

  it('keys every object by its vault: the same id in two vaults keeps its own similarity (SQ3)', () => {
    const index = nodeTestIndex({ vaultId: 'vault_a' })
    for (const [vaultId, vector] of [['vault_a', [1, 0]], ['vault_b', [0.95, 0.3]]] as const) {
      const target = testReadModelDb(index, vaultId)
      upsertReadModelRows(target, 'note', noteRecordFixture({ id: 'note_1', body: `Shared id in ${vaultId}` }), '/vault/notes/note_1.toml')
      upsertObjectEmbeddings(target, 'test-embed', [{ kind: 'note', id: 'note_1', sourceHash: vaultId, vectors: [[...vector]] }])
    }
    const both = { ...testReadModelDb(index), scope: ['vault_a', 'vault_b'] }
    const rows = semanticSearchRowsFromDb(both, 'test-embed', [1, 0], { limit: 5 })
    expect(rows.map((row) => [row.vaultId, row.title, Math.round(row.similarity)])).toEqual([
      ['vault_a', 'Shared id in vault_a', 1],
      ['vault_b', 'Shared id in vault_b', 1],
    ])
    // The merge keeps vault A's keyword row and vault B's semantic row: never deduped across vaults.
    const keyword = { ...searchRow('note', 'note_1', 'Shared id in vault_a'), vaultId: 'vault_a' }
    expect(mergeFtsAndSemanticSearchRows([keyword], rows, 5).map((row) => row.vaultId)).toEqual(['vault_a', 'vault_b'])
  })

  it('leaves archived objects out in SQL before the top K, unless the archive option shows them (SQ4)', () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_old', body: 'Archived twin', archived: true }), '/vault/notes/note_old.toml')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_new', body: 'Active twin' }), '/vault/notes/note_new.toml')
    upsertObjectEmbeddings(db, 'test-embed', [
      { kind: 'note', id: 'note_old', sourceHash: 'h1', vectors: [[1, 0]] },
      { kind: 'note', id: 'note_new', sourceHash: 'h2', vectors: [[0.8, 0.2]] },
    ])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [1, 0], { limit: 1 }).map((row) => row.id)).toEqual(['note_new'])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [1, 0], { limit: 1, archive: 'withArchived' }).map((row) => row.id)).toEqual(['note_old'])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [1, 0], { limit: 5, archive: 'archived' }).map((row) => row.id)).toEqual(['note_old'])
  })

  it('keeps only hits within 0.12 of the best and above the model floor (SQ5)', () => {
    const index = nodeTestIndex()
    const db = testReadModelDb(index)
    for (const id of ['note_best', 'note_near', 'note_far']) upsertReadModelRows(db, 'note', noteRecordFixture({ id, body: id }), `/vault/notes/${id}.toml`)
    upsertObjectEmbeddings(db, 'test-embed', [
      { kind: 'note', id: 'note_best', sourceHash: 'h1', vectors: [[1, 0]] },
      { kind: 'note', id: 'note_near', sourceHash: 'h2', vectors: [[0.95, 0.3]] },
      { kind: 'note', id: 'note_far', sourceHash: 'h3', vectors: [[0.5, 0.87]] },
    ])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [1, 0]).map((row) => row.id)).toEqual(['note_best', 'note_near'])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [1, 0], { minSimilarity: 0.97 }).map((row) => row.id)).toEqual(['note_best'])
    expect(semanticSearchRowsFromDb(db, 'test-embed', [0, -1], { minSimilarity: 0.4 })).toEqual([])
  })

  it('returns [] when there are no embeddings for the model', async () => {
    const index = nodeTestIndex()
    expect(semanticSearchRowsFromDb(testReadModelDb(index), 'test-embed', [1, 0], {})).toEqual([])
  })
})

describe('mergeFtsAndSemanticSearchRows (rank fusion, k = 60)', () => {
  it('fuses by reciprocal rank: a row in both lists first, then ties FTS before semantic-only', () => {
    const ftsRows = [searchRow('task', 'task_1', 'Alpha'), searchRow('note', 'note_1', 'Beta')]
    const semanticRows = [
      semanticRow('task', 'task_9', 'Gamma', 0.9),
      semanticRow('note', 'note_1', 'Beta', 0.99),
      semanticRow('task', 'task_5', 'Delta', 0.4),
    ]
    const merged = mergeFtsAndSemanticSearchRows(ftsRows, semanticRows, 10)
    expect(merged.map((row) => row.id)).toEqual(['note_1', 'task_1', 'task_9', 'task_5'])
  })

  it('dedupes by (kind, id) with the FTS occurrence winning', () => {
    const ftsRows = [searchRow('task', 'shared', 'Keyword title')]
    const semanticRows = [semanticRow('task', 'shared', 'Semantic title', 1)]
    const merged = mergeFtsAndSemanticSearchRows(ftsRows, semanticRows, 10)
    expect(merged).toHaveLength(1)
    expect(at(merged, 0).title).toBe('Keyword title')
    expect('similarity' in at(merged, 0)).toBe(false)
  })

  it('does not let a strong cosine outrank keyword order: scores come from ranks only', () => {
    const ftsRows = [searchRow('task', 'task_1', 'A'), searchRow('task', 'task_2', 'B')]
    const semanticRows = [semanticRow('note', 'note_1', 'C', 0.99), semanticRow('task', 'task_2', 'B', 0.2)]
    expect(mergeFtsAndSemanticSearchRows(ftsRows, semanticRows, 10).map((row) => row.id)).toEqual(['task_2', 'task_1', 'note_1'])
  })

  it('weighs ranks by k = 60: a deep row in both lists stays behind the early rows of one', () => {
    const fts = [searchRow('task', 'top', 'T'), searchRow('task', 'second', 'S'), ...Array.from({ length: 97 }, (_, i) => searchRow('task', `fts_${i}`, 'F')), searchRow('task', 'deep', 'D')]
    const semantic = [semanticRow('note', 'sem_first', 'N', 0.9), ...Array.from({ length: 98 }, (_, i) => semanticRow('note', `sem_${i}`, 'M', 0.5)), semanticRow('task', 'deep', 'D', 0.1)]
    const ids = mergeFtsAndSemanticSearchRows(fts, semantic, 200).map((row) => row.id)
    expect(ids.slice(0, 3)).toEqual(['top', 'sem_first', 'second'])
    expect(ids.indexOf('deep')).toBeGreaterThan(ids.indexOf('second'))
    expect(ids.indexOf('deep')).toBeGreaterThan(4)
  })

  it('truncates the merged list to the limit', () => {
    const ftsRows = [searchRow('task', 'task_1', 'A'), searchRow('task', 'task_2', 'B')]
    const semanticRows = [semanticRow('note', 'note_1', 'C', 0.5)]
    expect(mergeFtsAndSemanticSearchRows(ftsRows, semanticRows, 2).map((row) => row.id)).toEqual(['task_1', 'note_1'])
    expect(mergeFtsAndSemanticSearchRows([], semanticRows, 0)).toEqual([])
  })
})
