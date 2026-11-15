// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ChatListRow, ReadModelListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { chatMetadataFromReadModelRow, chatReferenceRecordsFromReadModelRows, chatSearchResultsFromReadModelRows, queryChatReadModelRows, queryChatSearchRows } from './chatReadModelRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('chat read-model row adapter', () => {
  it('returns empty-with-error when the chat read model is unavailable', () => {
    const result = queryChatReadModelRows(null, { limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates chat search, filters, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryChatReadModelRows(readModelQuerySource(queryListRows), {
      search: 'conversation',
      filters: { archive: 'withArchived', projectId: 'project_chat' },
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'chat',
      search: 'conversation',
      filters: {
        archive: 'withArchived',
        projectId: 'project_chat',
      },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('uses configured reference defaults for chat search rows', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input, [{
        id: 'chat_sql',
        title: 'SQL Chat',
        name: 'SQL Chat',
        createdAt: '2026-06-27T10:00:00.000Z',
        updatedAt: '2026-06-27T10:00:00.000Z',
        path: 'chat/chat_260627_100000_0a0a.json',
        pinned: false,
        archived: false,
        messageText: 'SQL chat preview',
        messageCount: 2,
      } as ChatListRow] as unknown as ReadModelListRow<typeof input.kind>[])
    ))

    expect(queryChatSearchRows(readModelQuerySource(queryListRows), { search: 'sql' }).map((row) => row.id)).toEqual(['chat_sql'])
    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'chat',
      search: 'sql',
      filters: { archive: 'withArchived' },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      page: { limit: 500, offset: 0 },
    })
  })

  it('maps chat read-model rows to chat search results in the chat adapter', () => {
    expect(chatSearchResultsFromReadModelRows([{
      id: 'chat_sql',
      title: 'SQL Chat',
      name: 'SQL Chat',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:00:00.000Z',
      path: 'chat/chat_260627_100000_0a0a.json',
      pinned: false,
      archived: false,
      messageText: 'SQL chat preview',
      messageCount: 2,
    }], 'preview')).toEqual([{
      remoteId: 'chat_sql',
      title: 'SQL Chat',
      preview: expect.stringContaining('preview'),
    }])
  })

  it('maps chat read-model rows to object reference records in the chat adapter', () => {
    expect(chatReferenceRecordsFromReadModelRows([{
      id: 'chat_sql',
      title: 'SQL Chat',
      name: 'SQL Chat',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:00:00.000Z',
      path: 'chat/chat_260627_100000_0a0a.json',
      pinned: false,
      archived: false,
      messageText: 'SQL chat preview',
      messageCount: 2,
      projectId: 'project_chat',
    }])).toEqual([{
      id: 'chat_sql',
      remoteId: 'chat_sql',
      title: 'SQL Chat',
      path: 'chat/chat_260627_100000_0a0a.json',
      projectId: 'project_chat',
    }])
  })

  it('a row carries the device', () => {
    const row = { id: 'chat_260601_120000_0a0a', title: 'T', pinned: false, archived: false, updatedAt: 'u', messageCount: 1, path: 'chat/x.json', startedOnDeviceId: 'device_a', startedOnDeviceName: 'Mac A' } as ChatListRow
    expect(chatMetadataFromReadModelRow(row)).toMatchObject({ startedOnDeviceId: 'device_a', startedOnDeviceName: 'Mac A' })
    expect(chatMetadataFromReadModelRow({ ...row, startedOnDeviceId: '', startedOnDeviceName: '' })).not.toHaveProperty('startedOnDeviceId')
  })
})
