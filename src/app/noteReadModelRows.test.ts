import { describe, expect, it } from 'vitest'
import { testReadModelView } from '../test/readModelTestClient'
import { defaultNoteListFilters } from '../domain/objectListConfig'
import { readModelQueryListRowsSpy, readModelQuerySource, testVaultReadModelOf } from '../test/readModelTestUtils'
import { noteRecordFixture } from '../test/recordFixtures'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { objectRecordForIdFromReadModel, objectRecordFromConfiguredReadModelRow, READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('note read-model row adapter', () => {
  it('returns empty-with-error when the note read model is unavailable', () => {
    const result = queryNoteReadModelRows(null, { limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates note list filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryNoteReadModelRows(readModelQuerySource(queryListRows), {
      search: 'alpha',
      filters: {
        ...defaultNoteListFilters,
        sort: 'title',
        direction: 'asc',
        projectId: 'project_alpha',
        personId: 'person_alpha',
        updatedFrom: '2026-06-01',
      },
      extraFilters: { taskId: 'task_parent', sourceChatId: 'chat_alpha' },
      limit: READ_MODEL_MAIN_LIST_LIMIT,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'note',
      search: 'alpha',
      filters: expect.objectContaining({
        archive: 'active',
        projectId: 'project_alpha',
        personId: 'person_alpha',
        taskId: 'task_parent',
        sourceChatId: 'chat_alpha',
        updatedFrom: '2026-06-01',
      }),
      sort: [{ field: 'body', direction: 'asc' }],
      page: { limit: READ_MODEL_MAIN_LIST_LIMIT, offset: 50 },
    })
  })

  it('converts note list rows to note records without related display fields', () => {
    expect(objectRecordFromConfiguredReadModelRow('note', {
      kind: 'note',
      id: 'note_1',
      title: 'Body',
      excerpt: 'Body',
      bodyLength: 4,
      people: [{ id: 'person_1', name: 'Person One', exists: true }],
      sequence: 2,
      taskId: 'task_1',
      projectId: 'project_1',
      transcriptId: 'transcript_1',
      createdAt: '2026-06-27T10:00:00.000Z',
      updatedAt: '2026-06-27T10:05:00.000Z',
      path: 'note/note_1.md',
      pinned: true,
      archived: false,
      fields: { sourceChatId: 'chat_1', sourceChatMessageId: 'msg_1' },
    })).toMatchObject({
      id: 'note_1',
      // A row carries the body's excerpt (PF2): the record shows it and stays partial until read by id.
      body: 'Body',
      people: ['person_1'],
      taskId: 'task_1',
      projectId: 'project_1',
      transcriptId: 'transcript_1',
      sourceChatId: 'chat_1',
      sourceChatMessageId: 'msg_1',
      pinned: true,
    })
  })

  it('uses targeted SQL note rows for persisted note panel fallbacks (a real read model: the id filter picks the one note, archived included)', async () => {
    const index = testReadModelView(await testVaultReadModelOf([
      noteRecordFixture({ id: 'note_current', body: 'SQL summary', people: ['person_alex'], sequence: 4, taskId: 'task_launch', projectId: 'project_launch', transcriptId: 'transcript_launch', pinned: true, archived: true }),
      noteRecordFixture({ id: 'note_other', body: 'Other note' }),
    ]))

    expect(objectRecordForIdFromReadModel(index, { kind: 'note', id: 'note_current' })).toMatchObject({
      id: 'note_current',
      body: 'SQL summary', // the row's excerpt; the record stays partial (PF2),
      people: ['person_alex'],
      projectId: 'project_launch',
      taskId: 'task_launch',
      transcriptId: 'transcript_launch',
      sequence: 4,
      pinned: true,
      archived: true,
    })
    expect(objectRecordForIdFromReadModel(index, { kind: 'note', id: 'note_missing' })).toBeNull()
  })
})
