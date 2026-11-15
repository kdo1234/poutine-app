import { describe, expect, it, vi } from 'vitest'
import { noteRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { upsertObjectEmbeddings } from './readModel/embeddings'
import { upsertReadModelRows } from './readModel/indexer'
import { searchRowsWithSemantic, semanticSearchRows } from './semanticSearchService'
import { nodeTestIndex, testReadModelDb } from '../test/readModelTestDb'
import { testReadModelReader } from '../test/readModelTestClient'
import { embeddingModelProfile } from '../domain/onDeviceModels'
import { at } from '../test/at';

async function seededIndex() {
  const index = nodeTestIndex()
  upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
  upsertReadModelRows(testReadModelDb(index), 'note', noteRecordFixture({ id: 'note_1', body: 'Travel ideas and destinations' }), '/vault/notes/note_1.toml')
  upsertObjectEmbeddings(testReadModelDb(index), 'test-embed', [
    { kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[0.95, 0.3]] },
    { kind: 'note', id: 'note_1', sourceHash: 'h2', vectors: [[1, 0]] },
  ])
  return testReadModelReader(index)
}

/** The embedding Ollama on this device: no consent needed (J6-1). */
const onDevice = { ollamaBaseUrl: 'http://localhost:11434', remoteEmbeddingConsentHost: null, modelDigest: async () => undefined }

describe('semanticSearchRows service', () => {
  it('embeds the query with the configured model and returns cosine top-K rows', async () => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => [[1, 0]])
    const rows = await semanticSearchRows({ readModel, embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'vacation planning', { limit: 5 })
    expect(embedTexts).toHaveBeenCalledWith('test-embed', ['vacation planning'], undefined)
    expect(rows.map((row) => row.id)).toEqual(['note_1', 'task_1'])
  })

  it.each([
    ['another machine without consent', 'http://192.168.1.20:11434', null, false],
    ['another machine with consent for a different host', 'http://192.168.1.20:11434', '192.168.1.99:11434', false],
    ['an unparseable URL', 'not a url', null, false],
    ['another machine with consent naming it', 'http://192.168.1.20:11434', '192.168.1.20:11434', true],
  ])('embeds a typed query at %s only with consent for that host (J6-1)', async (_label, ollamaBaseUrl, remoteEmbeddingConsentHost, embeds) => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => [[1, 0]])
    const deps = { readModel, embeddingModel: 'test-embed', embedTexts, ollamaBaseUrl, remoteEmbeddingConsentHost, modelDigest: async () => undefined }
    const semantic = await semanticSearchRows(deps, 'vacation planning')
    const hybrid = await searchRowsWithSemantic(deps, 'offsite')
    expect(embedTexts).toHaveBeenCalledTimes(embeds ? 2 : 0)
    expect(semantic.length > 0).toBe(embeds)
    // Keyword rows never wait on consent: the hybrid search still finds the task by name.
    expect(hybrid.map((row) => row.id)).toContain('task_1')
  })

  it('prefixes the query with the catalog query prefix and searches the model identity\'s vectors (AI6)', async () => {
    const index = nodeTestIndex()
    upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
    upsertObjectEmbeddings(testReadModelDb(index), embeddingModelProfile('nomic-embed-text').identity, [{ kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[1, 0]] }])
    const embedTexts = vi.fn(async () => [[1, 0]])
    const rows = await semanticSearchRows({ readModel: testReadModelReader(index), embeddingModel: 'nomic-embed-text', embedTexts, ...onDevice }, 'offsite')
    expect(embedTexts).toHaveBeenCalledWith('nomic-embed-text', ['search_query: offsite'], undefined)
    expect(rows.map((row) => row.id)).toEqual(['task_1'])
  })

  it('keys a model the catalog does not know by the digest its server lists, so new weights under the same name find no old vectors (AI6)', async () => {
    const index = nodeTestIndex()
    upsertReadModelRows(testReadModelDb(index), 'task', taskRecordFixture({ id: 'task_1', name: 'Plan the offsite' }), '/vault/tasks/task_1.toml')
    upsertObjectEmbeddings(testReadModelDb(index), embeddingModelProfile('custom-embed', undefined, 'aaaaaaaaaaaaaaaa1111').identity, [{ kind: 'task', id: 'task_1', sourceHash: 'h1', vectors: [[1, 0]] }])
    const embedTexts = vi.fn(async () => [[1, 0]])
    const search = (digest: string) => semanticSearchRows({ readModel: testReadModelReader(index), embeddingModel: 'custom-embed', embedTexts, ...onDevice, modelDigest: async () => digest }, 'offsite')
    expect((await search('aaaaaaaaaaaaaaaa1111')).map((row) => row.id)).toEqual(['task_1'])
    expect(await search('bbbbbbbbbbbbbbbb2222')).toEqual([])
  })

  it('returns [] without calling the embedder when the model is unset or the query is blank', async () => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => [[1, 0]])
    expect(await semanticSearchRows({ readModel, embeddingModel: '', embedTexts, ...onDevice }, 'query')).toEqual([])
    expect(await semanticSearchRows({ readModel, embeddingModel: 'test-embed', embedTexts, ...onDevice }, '   ')).toEqual([])
    expect(await semanticSearchRows({ readModel: null, embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'query')).toEqual([])
    expect(embedTexts).not.toHaveBeenCalled()
    // A read model with no index loaded answers nothing.
    expect(await semanticSearchRows({ readModel: testReadModelReader(null), embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'query')).toEqual([])
    expect(await searchRowsWithSemantic({ readModel: testReadModelReader(null), embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'query')).toEqual([])
  })

  it('returns [] when the embedder fails (Ollama down)', async () => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => {
      throw new Error('connection refused')
    })
    expect(await semanticSearchRows({ readModel, embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'query')).toEqual([])
  })
})

describe('searchRowsWithSemantic', () => {
  it('ranks FTS keyword hits first, then semantic-only hits', async () => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => [[1, 0]])
    const rows = await searchRowsWithSemantic({ readModel, embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'offsite', { limit: 10 })
    // 'offsite' keyword-matches task_1; note_1 arrives via semantic similarity only.
    expect(rows.map((row) => row.id)).toEqual(['task_1', 'note_1'])
    expect('similarity' in at(rows, 0)).toBe(false)
    expect('similarity' in at(rows, 1)).toBe(true)
  })

  it('falls back to FTS-only results when semantic search is unavailable', async () => {
    const readModel = await seededIndex()
    const embedTexts = vi.fn(async () => {
      throw new Error('down')
    })
    const rows = await searchRowsWithSemantic({ readModel, embeddingModel: 'test-embed', embedTexts, ...onDevice }, 'offsite', { limit: 10 })
    expect(rows.map((row) => row.id)).toEqual(['task_1'])
  })
})
