// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import type { ObjectKind } from '../domain/types'
import type { ObjectHydrationResult } from '../services/objectRepository'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { makeLearnObjectLookups } from './learnObjectLookups'

// What the real object repository returns when a vault file does not exist:
// readFile rejects, so the result is an error with cause 'read' (not 'missing').
const fileAbsent = async (kind: ObjectKind, id: string): Promise<ObjectHydrationResult> =>
  ({ status: 'error', kind, id, path: id, error: 'ENOENT: no such file or directory', cause: 'read' })

describe('makeLearnObjectLookups.objectById', () => {
  it('treats an absent file as a new object when the read model confirms there is no such object', async () => {
    const index = await createSqliteIndex()
    const lookups = makeLearnObjectLookups({ readModel: () => testReadModelReader(index), getObjectResult: fileAbsent })
    expect(await lookups.objectById('learnpack', 'learnpack_ai')).toBeNull()
  })

  it('stays unavailable when the file cannot be read but the read model has the object', async () => {
    const index = await createSqliteIndex()
    const pack = createBlankObjectRecord('learnpack', { id: 'learnpack_ai', packId: 'ai' })
    index.indexWorkspaceDelta({ root: '', objects: [pack] })
    const lookups = makeLearnObjectLookups({ readModel: () => testReadModelReader(index), getObjectResult: fileAbsent })
    expect(await lookups.objectById('learnpack', 'learnpack_ai')).toBe('unavailable')
  })

  it('stays unavailable without a read model to confirm', async () => {
    const lookups = makeLearnObjectLookups({ readModel: () => null, getObjectResult: fileAbsent })
    expect(await lookups.objectById('learnpack', 'learnpack_ai')).toBe('unavailable')
  })

  it('never treats an existing but invalid file as new', async () => {
    const index = await createSqliteIndex()
    const lookups = makeLearnObjectLookups({
      readModel: testReadModelReader(index),
      getObjectResult: async (kind, id) => ({ status: 'error', kind, id, path: id, error: 'Invalid TOML', cause: 'parse' }),
    })
    expect(await lookups.objectById('learnpack', 'learnpack_ai')).toBe('unavailable')
  })
})

describe('makeLearnObjectLookups.cardsForSource', () => {
  it('is unavailable, not an empty list, when the read model cannot answer (READ-2)', async () => {
    const loadedCard = async (kind: ObjectKind, id: string): Promise<ObjectHydrationResult> =>
      ({ status: 'loaded', kind, id, path: id, object: createBlankObjectRecord('card', { id }) } as ObjectHydrationResult)
    expect(await makeLearnObjectLookups({ readModel: null, getObjectResult: loadedCard }).cardsForSource('source_1')).toBe('unavailable')
    // The read model has no index for the vault (the read rejects as unavailable).
    expect(await makeLearnObjectLookups({ readModel: testReadModelReader(null), getObjectResult: loadedCard }).cardsForSource('source_1')).toBe('unavailable')
    const failing = fakeReadModelReader({ listRows: () => ({ rows: [], totalCount: 0, page: { limit: 500, offset: 0 }, diagnostics: { queryName: 'card.list', durationMs: 0, rowCount: 0 }, error: 'database is locked' }) })
    expect(await makeLearnObjectLookups({ readModel: failing, getObjectResult: loadedCard }).cardsForSource('source_1')).toBe('unavailable')
  })

  it('hydrates each matching card from its file, in read-model order', async () => {
    const index = await createSqliteIndex()
    const first = createBlankObjectRecord('card', { id: 'card_1', sourceId: 'source_1', createdAt: '2026-01-01T00:00:00.000Z' })
    const other = createBlankObjectRecord('card', { id: 'card_other', sourceId: 'source_2' })
    index.indexWorkspaceDelta({ root: '', objects: [first, other] })
    const loadedCard = async (kind: ObjectKind, id: string): Promise<ObjectHydrationResult> =>
      ({ status: 'loaded', kind, id, path: id, object: createBlankObjectRecord('card', { id }) } as ObjectHydrationResult)
    const cards = await makeLearnObjectLookups({ readModel: testReadModelReader(index), getObjectResult: loadedCard }).cardsForSource('source_1')
    expect(cards).not.toBe('unavailable')
    expect((cards as Array<{ id: string }>).map((card) => card.id)).toEqual(['card_1'])
  })
})
