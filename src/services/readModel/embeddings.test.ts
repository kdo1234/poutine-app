import { describe, expect, it } from 'vitest'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { seededRandom } from '../../domain/seededRandom'
import { noteRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import {
  cosineScan,
  cosineSimilarity,
  embeddingVectorFromBytes,
  embeddingVectorToBytes,
  ensureObjectEmbeddingSchema,
  objectEmbeddingStats,
  packEmbeddingVectors,
  pendingEmbeddingTargets,
  pruneStaleObjectEmbeddings,
  semanticSearchCandidates,
  topSemanticCandidates,
  type SemanticSearchCandidate,
  upsertObjectEmbeddings,
} from './embeddings'
import { embeddingChunks, embeddingSourceHash, embeddingSourceMaxChars, embeddingSourceTextFromColumns } from './embeddingSource'
import { deleteReadModelRows, upsertReadModelRows } from './indexer'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { at } from '../../test/at';

async function seededDb() {
  const index = nodeTestIndex()
  const db = testReadModelDb(index)
  upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
  upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_2', name: 'Fix login bug' }), '/vault/tasks/task_2.toml')
  upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: 'Travel ideas for the team offsite' }), '/vault/notes/note_1.toml')
  return db
}

describe('embedding vector encoding', () => {
  it('round-trips float32 vectors through BLOB bytes', () => {
    const vector = [0.25, -1.5, 3.75, 0]
    const decoded = embeddingVectorFromBytes(embeddingVectorToBytes(vector))
    expect([...decoded]).toEqual(vector)
  })
})

describe('cosine similarity and top-K', () => {
  it('computes cosine similarity with zero-norm safety', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1)
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0)
    expect(cosineSimilarity([], [])).toBe(0)
  })

  const random = (seed: number) => seededRandom(seed).next

  it('scans one contiguous Float32 block with the same cosine as one vector at a time (SQ11)', () => {
    const next = random(7)
    const query = Array.from({ length: 16 }, () => next() - 0.5)
    const vectors = [...Array.from({ length: 40 }, () => Array.from({ length: 16 }, () => next() - 0.5)), new Array(16).fill(0)]
    // A blob that does not start on a 4-byte boundary of its buffer still packs.
    const blobs = vectors.map((vector) => {
      const bytes = embeddingVectorToBytes(vector)
      const shifted = new Uint8Array(bytes.byteLength + 1)
      shifted.set(bytes, 1)
      return shifted.subarray(1)
    })
    const scanned = cosineScan(packEmbeddingVectors(blobs, query.length), query)
    expect(scanned).toHaveLength(vectors.length)
    vectors.forEach((vector, index) => expect(scanned[index]).toBeCloseTo(cosineSimilarity(query, Float32Array.from(vector)), 6))
    expect(scanned.at(-1)).toBe(0)
  })

  it('keeps the same top K as a brute-force sort of every candidate (SQ11)', () => {
    const next = random(42)
    const candidates: SemanticSearchCandidate[] = Array.from({ length: 500 }, (_, index) => ({
      vaultId: index % 3 ? 'vault_a' : 'vault_b',
      kind: index % 2 ? 'note' : 'task',
      id: `obj_${index}`,
      // Rounded so ties occur and their order (kind, id, vault) is pinned too.
      similarity: Math.round(next() * 200) / 200,
    }))
    const bruteForce = [...candidates].sort((left, right) => right.similarity - left.similarity || compareCodePoints(left.kind, right.kind) || compareCodePoints(left.id, right.id) || compareCodePoints(left.vaultId, right.vaultId))
    for (const k of [1, 7, 50, 499, 500, 600]) {
      expect(topSemanticCandidates(candidates, k), `k=${k}`).toEqual(bruteForce.slice(0, k))
    }
    expect(topSemanticCandidates(candidates, 0)).toEqual([])
  })
})

describe('embedding source text, chunks and hash (AI6)', () => {
  it('builds trimmed joined source text from columns', () => {
    expect(embeddingSourceTextFromColumns(['  Title  ', '', 'Body text'])).toBe('Title\nBody text')
  })

  it('cuts 1500-character windows that overlap by 200, at most 8 per object', () => {
    const text = Array.from({ length: 20_000 }, (_, n) => String.fromCharCode(97 + (n % 26))).join('')
    const chunks = embeddingChunks(text)
    expect(chunks).toHaveLength(8)
    expect(chunks.every((chunk) => chunk.length === 1500)).toBe(true)
    expect(at(chunks, 1).slice(0, 200)).toBe(at(chunks, 0).slice(1300))
    expect(chunks[7]).toBe(text.slice(7 * 1300, 7 * 1300 + 1500))
    expect(embeddingChunks('short')).toEqual(['short'])
    expect(embeddingChunks('')).toEqual([])
    expect(embeddingChunks('x'.repeat(1600))).toEqual(['x'.repeat(1500), 'x'.repeat(300)])
  })

  it('hashes the embedded text with sha256 and changes when the text changes', () => {
    expect(embeddingSourceHash('alpha')).toMatch(/^[0-9a-f]{64}$/u)
    expect(embeddingSourceHash('alpha')).toBe(embeddingSourceHash('alpha'))
    expect(embeddingSourceHash('alpha')).not.toBe(embeddingSourceHash('beta'))
    // Text past the last window is not embedded, so it does not change the hash.
    const long = 'w'.repeat(embeddingSourceMaxChars)
    expect(embeddingSourceHash(`${long}tail one`)).toBe(embeddingSourceHash(`${long}tail two`))
  })

  it('stores the source hash on the owner row at index time (no hash at read time)', async () => {
    const db = await seededDb()
    const row = db.conn.get('SELECT "embedding_hash" FROM "task" WHERE "id" = ?', ['task_1'])
    expect(row?.embedding_hash).toBe(embeddingSourceHash('Plan the offsite'))
  })
})

describe('incremental embedding decisions (sourceHash gating)', () => {
  const embedAll = (db: Awaited<ReturnType<typeof seededDb>>, model: string, targets: ReturnType<typeof pendingEmbeddingTargets>) =>
    upsertObjectEmbeddings(db, model, targets.map((target) => ({ kind: target.kind, id: target.id, sourceHash: target.sourceHash, vectors: target.chunks.map(() => [1, 0]) })))

  it('reports all rows pending when nothing is embedded, with their chunks', async () => {
    const db = await seededDb()
    const targets = pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task', 'note'] })
    expect(targets.map((target) => `${target.kind}:${target.id}`).sort()).toEqual(['note:note_1', 'task:task_1', 'task:task_2'])
    expect(targets.find((target) => target.id === 'task_1')?.chunks).toEqual(['Plan the offsite'])
  })

  it('skips rows whose stored sourceHash matches and re-embeds changed rows only', async () => {
    const db = await seededDb()
    embedAll(db, 'test-embed', pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task'] }))
    expect(pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task'] })).toEqual([])

    upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the summer offsite' }), '/vault/tasks/task_1.toml')
    const pending = pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task'] })
    expect(pending.map((target) => target.id)).toEqual(['task_1'])
  })

  it('treats a model change as pending for every row', async () => {
    const db = await seededDb()
    embedAll(db, 'model-a', pendingEmbeddingTargets(db, 'model-a', { kinds: ['task'] }))
    expect(pendingEmbeddingTargets(db, 'model-a', { kinds: ['task'] })).toEqual([])
    expect(pendingEmbeddingTargets(db, 'model-b', { kinds: ['task'] })).toHaveLength(2)
  })

  it('returns nothing when the model is blank and honors the batch limit', async () => {
    const db = await seededDb()
    expect(pendingEmbeddingTargets(db, '  ', { kinds: ['task'] })).toEqual([])
    expect(pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task', 'note'], limit: 2 })).toHaveLength(2)
  })

  it('prunes embeddings for deleted objects', async () => {
    const db = await seededDb()
    embedAll(db, 'test-embed', pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task'] }))
    deleteReadModelRows(db, 'task', { id: 'task_2' })
    expect(pruneStaleObjectEmbeddings(db)).toBe(1)
    expect(objectEmbeddingStats(db, 'test-embed').embedded).toBe(1)
  })

  it('reports embedded/pending/total stats per model', async () => {
    const db = await seededDb()
    embedAll(db, 'test-embed', pendingEmbeddingTargets(db, 'test-embed', { kinds: ['task'] }))
    expect(objectEmbeddingStats(db, 'test-embed')).toEqual({ embedded: 2, pending: 1, total: 3 })
  })

  it('stores one row per chunk and replaces an object\'s chunks when it is embedded again', async () => {
    const db = await seededDb()
    upsertObjectEmbeddings(db, 'm', [{ kind: 'note', id: 'note_1', sourceHash: 'h', vectors: [[1, 0], [0, 1], [1, 1]] }])
    upsertObjectEmbeddings(db, 'm', [{ kind: 'note', id: 'note_1', sourceHash: 'h2', vectors: [[1, 0]] }])
    expect(db.conn.all('SELECT "chunk", "sourceHash" FROM "object_embeddings" WHERE "id" = ? ORDER BY "chunk"', ['note_1'])).toEqual([{ chunk: 0, sourceHash: 'h2' }])
  })
})

describe('the embeddings table is derived data: an old shape is dropped and rebuilt', () => {
  it('drops a table without the chunk column and creates the chunked one', () => {
    const index = nodeTestIndex()
    const conn = testReadModelDb(index).conn
    conn.exec('DROP TABLE "object_embeddings"; CREATE TABLE "object_embeddings" ("vault_id" TEXT, "kind" TEXT, "id" TEXT, "model" TEXT, "sourceHash" TEXT, "embedding" BLOB, PRIMARY KEY ("vault_id", "kind", "id"))')
    ensureObjectEmbeddingSchema(conn)
    expect(conn.all('PRAGMA table_info("object_embeddings")').map((row) => row.name)).toContain('chunk')
    expect(conn.all('PRAGMA index_list("object_embeddings")').length).toBeGreaterThan(0)
  })
})

describe('semantic search candidates', () => {
  it('returns cosine top-K restricted to model and kinds', async () => {
    const db = await seededDb()
    upsertObjectEmbeddings(db, 'test-embed', [
      { kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[1, 0]] },
      { kind: 'task', id: 'task_2', sourceHash: 'h2', vectors: [[0, 1]] },
      { kind: 'note', id: 'note_1', sourceHash: 'h3', vectors: [[0.9, 0.1]] },
    ])
    const all = semanticSearchCandidates(db, 'test-embed', [1, 0], { limit: 2 })
    expect(all.map((candidate) => candidate.id)).toEqual(['task_1', 'note_1'])
    expect(at(all, 0).similarity).toBeGreaterThan(at(all, 1).similarity)

    const notesOnly = semanticSearchCandidates(db, 'test-embed', [1, 0], { kinds: ['note'] })
    expect(notesOnly.map((candidate) => candidate.id)).toEqual(['note_1'])
    expect(semanticSearchCandidates(db, 'missing-model', [1, 0], {})).toEqual([])
  })

  it('scores an object by its best chunk and returns it once', async () => {
    const db = await seededDb()
    upsertObjectEmbeddings(db, 'm', [
      { kind: 'note', id: 'note_1', sourceHash: 'h', vectors: [[0, 1], [1, 0], [0.5, 0.5]] },
      { kind: 'task', id: 'task_1', sourceHash: 'h', vectors: [[0.8, 0.2]] },
    ])
    const candidates = semanticSearchCandidates(db, 'm', [1, 0], { limit: 5 })
    expect(candidates.map((candidate) => candidate.id)).toEqual(['note_1', 'task_1'])
    expect(at(candidates, 0).similarity).toBeCloseTo(1)
  })

  it('keeps each model\'s vectors apart', async () => {
    const db = await seededDb()
    upsertObjectEmbeddings(db, 'model-a', [{ kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[1, 0]] }])
    upsertObjectEmbeddings(db, 'model-b', [{ kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[0, 1]] }])
    expect(semanticSearchCandidates(db, 'model-a', [1, 0], {}).map((candidate) => candidate.id)).toEqual(['task_1'])
    expect(semanticSearchCandidates(db, 'model-b', [0, 1], {}).map((candidate) => candidate.id)).toEqual(['task_1'])
  })
})
