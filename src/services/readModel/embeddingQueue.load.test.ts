import { describe, expect, it } from 'vitest'
import { cpuMillis } from '../../test/cpuTime'
import { taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, recordingConnection, testReadModelDb } from '../../test/readModelTestDb'
import { objectEmbeddingStats, pendingEmbeddingTargets } from './embeddings'

// PF6 (sweep 19): the embedding queue is SQL over stored hashes. At 40k objects, half of them
// embedded, a batch's pending targets take under 30 ms and read the text of that batch only:
// no statement reads (or JS hashes) every object's text.
describe('embedding queue at 40k objects', () => {
  it('finds a batch of pending targets in under 30 ms and reads only that batch\'s text', () => {
    const recorder = recordingConnection()
    const index = nodeTestIndex({ conn: recorder.conn })
    recorder.pause()
    index.indexWorkspace([], [], Array.from({ length: 40_000 }, (_, n) => taskRecordFixture({ id: `task_${n}`, name: `Task number ${n} about the harbor` })), '/vault')
    const db = testReadModelDb(index)
    db.conn.run(`INSERT INTO "object_embeddings" ("vault_id", "kind", "id", "model", "chunk", "sourceHash", "embedding") SELECT "vault_id", 'task', "id", 'm', 0, "embedding_hash", x'0000803f' FROM "task" WHERE "index_rowid" % 2 = 0`)
    pendingEmbeddingTargets(db, 'm', { kinds: ['task'], limit: 16 })
    recorder.resume()
    let statements: ReturnType<typeof recorder.during> = []
    const cpuMs = cpuMillis(() => {
      statements = recorder.during(() => {
        expect(pendingEmbeddingTargets(db, 'm', { kinds: ['task'], limit: 16 })).toHaveLength(16)
      })
    })
    expect(cpuMs).toBeLessThan(30)
    expect(statements.length).toBeLessThanOrEqual(4)
    expect(statements.every((statement) => statement.params.length <= 16 + 4)).toBe(true)
    expect(objectEmbeddingStats(db, 'm', { kinds: ['task'] })).toEqual({ embedded: 20_000, pending: 20_000, total: 40_000 })
  }, 120_000)
})
