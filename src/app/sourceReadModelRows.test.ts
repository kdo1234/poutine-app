import { describe, expect, it } from 'vitest'
import { defaultSourceListFilters } from '../domain/objectListConfig'
import type { SourceListRow, ListQueryInput } from '../services/readModel'
import { sourceRecord } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf, readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { querySourceReadModelRows } from './sourceReadModelRows'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('source read-model row adapter', () => {
  it('returns empty-with-error when the source read model is unavailable', () => {
    const result = querySourceReadModelRows(null, { limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates source filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    querySourceReadModelRows(readModelQuerySource(queryListRows), {
      search: 'source',
      filters: {
        ...defaultSourceListFilters,
        archive: 'withArchived',
      },
      extraFilters: { projectId: 'project_docs', mediaType: 'pdf' },
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'source',
      search: 'source',
      filters: {
        archive: 'withArchived',
        projectId: 'project_docs',
        mediaType: 'pdf',
        fromChats: 'all',
      },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('hydrates a document record by id through the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input as ListQueryInput<'source'>, [{
        kind: 'source',
        id: 'source_1',
        title: 'Indexed document',
        name: 'Indexed document',
        mediaType: 'web',
        uri: 'https://example.test/indexed',
        canonicalUri: 'https://example.test/canonical',
        originalFileName: 'indexed.pdf',
        pageCount: 12,
        projectId: 'project_indexed',
        createdAt: '2026-06-05T12:00:00.000Z',
        updatedAt: '2026-06-05T12:00:00.000Z',
        path: 'source/source_1.toml',
        pinned: true,
        archived: true,
        fields: {},
      } as SourceListRow]) as never
    ))

    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'source',
      id: 'source_1',
    })).toMatchObject({
      id: 'source_1',
      name: 'Indexed document',
      mediaType: 'web',
      uri: 'https://example.test/indexed',
      canonicalUri: 'https://example.test/canonical',
      originalFileName: 'indexed.pdf',
      pageCount: 12,
      projectId: 'project_indexed',
      pinned: true,
      archived: true,
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'source',
      search: '',
      filters: expect.objectContaining({
        id: 'source_1',
        archive: 'withArchived',
      }),
      page: { limit: 1, offset: 0 },
    }))
    expect(objectRecordForIdFromReadModel(null, {
      kind: 'source',
      id: 'source_1',
    })).toBeNull()
    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'source',
      id: '',
    })).toBeNull()
  })

  it('lists the sources of one chat or one project and sorts by file name in SQL (SRC-U7, READ-1)', async () => {
    const view = testReadModelView(await testVaultReadModelOf([
      sourceRecord({ id: 'source_b', name: 'Alpha', mediaType: 'other', originalFileName: 'b.zip', chatId: 'chat_260601_120000_0a0a', projectId: 'project_one' }),
      sourceRecord({ id: 'source_a', name: 'Zulu', mediaType: 'text', originalFileName: 'a.txt', chatId: 'chat_260601_120000_0a0a' }),
      sourceRecord({ id: 'source_c', name: 'Mid', mediaType: 'image', originalFileName: 'c.png', chatId: 'chat_260601_120000_0b0b' }),
    ]))
    const ids = (input: Parameters<typeof querySourceReadModelRows>[1]) => querySourceReadModelRows(view, input).rows.map((row) => row.id)
    expect(ids({ extraFilters: { chatId: 'chat_260601_120000_0a0a' }, filters: { ...defaultSourceListFilters, sort: 'fileName', direction: 'asc' }, limit: 10 })).toEqual(['source_a', 'source_b'])
    expect(ids({ extraFilters: { projectId: 'project_one' }, limit: 10 })).toEqual(['source_b'])
  })
})
