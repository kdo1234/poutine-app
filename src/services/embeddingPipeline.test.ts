import { describe, expect, it, vi } from 'vitest'
import { taskRecordFixture } from '../test/recordFixtures'
import { ServerConnectionError } from './ai'
import { createEmbeddingPipeline, type EmbeddingPipelineStatus } from './embeddingPipeline'
import { upsertReadModelRows } from './readModel/indexer'
import { type PoutineIndex } from './sqliteIndex'
import { nodeTestIndex, testReadModelDb } from '../test/readModelTestDb'
import { testReadModelReader } from '../test/readModelTestClient'
import { objectEmbeddingStats } from './readModel/embeddings'
import { embeddingModelProfile } from '../domain/onDeviceModels'

async function seededIndex(): Promise<PoutineIndex> {
  const index = nodeTestIndex()
  upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
  upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_2', name: 'Fix login bug' }), '/vault/tasks/task_2.toml')
  return index
}

const fakeEmbedder = () => vi.fn(async (_model: string, texts: string[]) => texts.map((text) => [text.length, 1]))

describe('embedding pipeline', () => {
  it('embeds all pending rows in batches and persists once at the end', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const persist = vi.fn()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      persist,
      batchSize: 1,
      yieldBetweenBatches: async () => {},
    })

    const summary = await pipeline.run()
    expect(summary.state).toBe('idle')
    expect(summary.embeddedCount).toBeGreaterThanOrEqual(2)
    expect(embedTexts.mock.calls.every(([, texts]) => texts.length <= 1)).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(objectEmbeddingStats(testReadModelDb(index), 'test-embed').pending).toBe(0)
  })

  it('is incremental: a second run embeds nothing when sourceHashes are unchanged', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      yieldBetweenBatches: async () => {},
    })
    await pipeline.run()
    embedTexts.mockClear()

    const summary = await pipeline.run()
    expect(summary.embeddedCount).toBe(0)
    expect(embedTexts).not.toHaveBeenCalled()

    upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the winter offsite' }), '/vault/tasks/task_1.toml')
    const changed = await pipeline.run()
    expect(changed.embeddedCount).toBe(1)
    expect(embedTexts).toHaveBeenCalledTimes(1)
  })

  it('embeds a long object as its windows with the catalog document prefix, under the model identity, reading stats once per run (AI6, PF6)', async () => {
    const index = await seededIndex()
    upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_long', name: 'L'.repeat(3000) }), '/vault/tasks/task_long.toml')
    const embedTexts = fakeEmbedder()
    const reader = testReadModelReader(index)
    const query = vi.spyOn(reader, 'query')
    const pipeline = createEmbeddingPipeline({ index: () => index, readModel: () => reader, embeddingModel: () => 'nomic-embed-text', embedTexts, batchSize: 1, yieldBetweenBatches: async () => {} })
    await pipeline.run()
    const texts = embedTexts.mock.calls.flatMap(([, batch]) => batch)
    expect(texts.every((text) => text.startsWith('search_document: '))).toBe(true)
    expect(texts.filter((text) => text.includes('LLLL'))).toHaveLength(3)
    expect(query.mock.calls.filter(([name]) => name === 'objectEmbeddingStats')).toHaveLength(1)
    const identity = embeddingModelProfile('nomic-embed-text').identity
    expect(identity).toMatch(/^nomic-embed-text@sha256:[0-9a-f]{16}\/768$/u)
    expect(objectEmbeddingStats(testReadModelDb(index), identity)).toEqual({ embedded: 3, pending: 0, total: 3 })
    expect(objectEmbeddingStats(testReadModelDb(index), 'nomic-embed-text').embedded).toBe(0)
  })

  it('re-embeds a model the catalog does not know when its server lists a new digest for it (AI6)', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    let digest = 'sha256:aaaaaaaaaaaaaaaa1111'
    const modelDigest = vi.fn(async () => digest)
    const pipeline = createEmbeddingPipeline({ index: () => index, readModel: () => testReadModelReader(index), embeddingModel: () => 'custom-embed', embedTexts, modelDigest, yieldBetweenBatches: async () => {} })
    const first = await pipeline.run()
    expect(first.embeddedCount).toBeGreaterThan(0)
    expect(modelDigest).toHaveBeenCalledWith('custom-embed', expect.anything())
    const firstIdentity = embeddingModelProfile('custom-embed', undefined, digest).identity
    expect(firstIdentity).toBe('custom-embed@ollama:aaaaaaaaaaaaaaaa')
    expect((await pipeline.run()).embeddedCount).toBe(0)
    digest = 'bbbbbbbbbbbbbbbb2222'
    expect((await pipeline.run()).embeddedCount).toBe(first.embeddedCount)
    expect(objectEmbeddingStats(testReadModelDb(index), embeddingModelProfile('custom-embed', undefined, digest).identity).pending).toBe(0)
  })

  it('pause cancels a scheduled background run without disabling later runs', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      scheduleDelayMs: 5,
      yieldBetweenBatches: async () => {},
    })
    pipeline.schedule()
    pipeline.pause()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(embedTexts).not.toHaveBeenCalled()

    pipeline.schedule()
    await vi.waitFor(() => expect(embedTexts).toHaveBeenCalled())
  })

  it('is a graceful no-op when no embedding model is configured', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const statuses: EmbeddingPipelineStatus[] = []
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => '',
      embedTexts,
      onStatus: (status) => statuses.push(status),
    })

    const summary = await pipeline.run()
    expect(summary).toEqual({ state: 'disabled', embeddedCount: 0 })
    expect(embedTexts).not.toHaveBeenCalled()
    expect(statuses.at(-1)?.state).toBe('disabled')
  })

  it('is idle, embedding nothing, while the read model has no index loaded', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(null),
      embeddingModel: () => 'test-embed',
      embedTexts,
      yieldBetweenBatches: async () => {},
    })

    expect(await pipeline.run()).toEqual({ state: 'idle', embeddedCount: 0 })
    expect(embedTexts).not.toHaveBeenCalled()
  })

  it('stops quietly when Ollama is unreachable and reports unavailable', async () => {
    const index = await seededIndex()
    const embedTexts = vi.fn(async () => {
      throw new ServerConnectionError('Ollama', 'http://localhost:11434', new Error('ECONNREFUSED'))
    })
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      yieldBetweenBatches: async () => {},
    })

    const summary = await pipeline.run()
    expect(summary.state).toBe('unavailable')
    expect(summary.embeddedCount).toBe(0)
    expect(pipeline.status().state).toBe('unavailable')
  })

  it('surfaces non-connection failures as errors', async () => {
    const index = await seededIndex()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts: vi.fn(async () => {
        throw new Error('bad model response')
      }),
      yieldBetweenBatches: async () => {},
    })

    const summary = await pipeline.run()
    expect(summary.state).toBe('error')
    expect(summary.message).toContain('bad model response')
  })

  it('rebuild clears stored vectors and re-embeds everything', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      yieldBetweenBatches: async () => {},
    })
    await pipeline.run()
    embedTexts.mockClear()

    const summary = await pipeline.rebuild()
    expect(summary.embeddedCount).toBe(2)
    expect(embedTexts).toHaveBeenCalled()
  })

  it('coalesces concurrent run requests into a single flight', async () => {
    const index = await seededIndex()
    const embedTexts = fakeEmbedder()
    const pipeline = createEmbeddingPipeline({
      index: () => index,
      readModel: () => testReadModelReader(index),
      embeddingModel: () => 'test-embed',
      embedTexts,
      yieldBetweenBatches: async () => {},
    })

    const [first, second] = await Promise.all([pipeline.run(), pipeline.run()])
    expect(first).toBe(second)
    expect(objectEmbeddingStats(testReadModelDb(index), 'test-embed').pending).toBe(0)
  })
})
