// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ObjectKind } from '../domain/types'
import type { ChatListRow, ReadModelListKind, ReadModelListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { fakeReadModelView } from '../test/readModelTestClient'
import { kindMapFixture } from '../test/kindMapFixture'
import { localIntegrityIndexSnapshot } from './localIntegrityIndexRows'

describe('localIntegrityIndexRows', () => {
  it('returns an empty snapshot when the index is unavailable', () => {
    expect(localIntegrityIndexSnapshot(null)).toEqual({
      chatRows: [],
      indexedObjectCount: 0,
      available: false,
    })
    // A read model that answers nothing (no index loaded): unavailable, not an empty index.
    expect(localIntegrityIndexSnapshot(fakeReadModelView({ listRows: () => undefined }))).toEqual({
      chatRows: [],
      indexedObjectCount: 0,
      available: false,
    })
  })


  it('counts object rows through read-model list counts and fetches chat ids through chat rows', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const countByKind: Record<ReadModelListKind, number> = {
        ...kindMapFixture<Record<ObjectKind, number>>(() => 0, { task: 2, note: 1, project: 1, person: 1 }),
        chat: 2,
      }
      const rows = input.kind === 'chat'
        ? [
          chatRow('chat_one', 'Chat one'),
          chatRow('chat_two', 'Chat two'),
        ].slice(input.page.offset, input.page.offset + input.page.limit)
        : []
      return readModelListResult(input, rows as unknown as ReadModelListRow<typeof input.kind>[], {
        totalCount: countByKind[input.kind],
      })
    })

    expect(localIntegrityIndexSnapshot(readModelQuerySource(queryListRows))).toEqual({
      available: true,
      indexedObjectCount: 5,
      chatRows: [
        expect.objectContaining({ kind: 'chat', id: 'chat_one', title: 'Chat one' }),
        expect.objectContaining({ kind: 'chat', id: 'chat_two', title: 'Chat two' }),
      ],
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      filters: { archive: 'withArchived' },
      page: { limit: 1, offset: 0 },
    }))
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'chat',
      filters: expect.objectContaining({ archive: 'withArchived' }),
      page: { limit: 2, offset: 0 },
    }))
  })
})

function chatRow(id: string, title: string): ChatListRow {
  return {
    id,
    title,
    name: title,
    createdAt: '2026-06-01T10:00:00.000Z',
    messageCount: 1,
    messageText: `${title} body`,
    projectId: undefined,
    updatedAt: '2026-06-01T10:00:00.000Z',
    path: `chat/${id}.json`,
    archived: false,
    pinned: false,
  }
}
