import { describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { noteRecordFixture, paperRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { extractObjectReferenceIds, queryDeleteBlockingRefs, queryObjectReferrers } from './objectRefs'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

describe('object_refs reverse-reference index', () => {
  it('extracts ids from scalar fields, id lists, nested rows and markdown links, not the own id', () => {
    expect(extractObjectReferenceIds({
      id: 'note_self',
      taskId: 'task_alpha',
      people: ['person_a'],
      rows: [{ type: 'task', objectId: 'task_beta' }],
      body: 'See [x](poutine://object/task_gamma) and [me](poutine://object/note_self)',
      plain: 'not an id',
    })).toEqual(['person_a', 'task_alpha', 'task_beta', 'task_gamma'])
  })

  it('finds every referrer of a task through the read-model query, any kind, and forgets deleted ones', async () => {
    const index = nodeTestIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        taskRecordFixture({ id: 'task_target', name: 'Target' }),
        taskRecordFixture({ id: 'task_child', parentTaskId: 'task_target' }),
        noteRecordFixture({ id: 'note_linked', taskId: 'task_target' }),
        noteRecordFixture({ id: 'note_body', body: 'see [t](poutine://object/task_target)' }),
        paperRecordFixture({ id: 'paper_rows', rows: [{ rowId: 'row_1', type: 'task', objectId: 'task_target' }] as never }),
        createBlankObjectRecord('team', { id: 'team_other', name: 'Other' }),
        projectRecordFixture({ id: 'project_unrelated', name: 'Unrelated' }),
      ],
    })

    expect(queryObjectReferrers(testReadModelDb(index), ['task_target'])).toEqual([
      { kind: 'note', id: 'note_body' },
      { kind: 'note', id: 'note_linked' },
      { kind: 'paper', id: 'paper_rows' },
      { kind: 'task', id: 'task_child' },
    ])

    index.indexWorkspaceDelta({ root: '', objects: [noteRecordFixture({ id: 'note_linked', taskId: '' })], deletedPaths: ['task/task_child.toml'] })
    expect(queryObjectReferrers(testReadModelDb(index), ['task_target']).map((row) => row.id)).toEqual(['note_body', 'paper_rows'])
  })

  it('indexes the attachment ids a chat holds as chat referrers, and forgets a deleted chat (D5)', () => {
    const index = nodeTestIndex()
    const chat = { remoteId: 'chat_260601_120000_0a0a', title: 'Chat', updatedAt: '2026-06-01T12:00:00.000Z', path: 'chat/chat_260601_120000_0a0a.json' }
    index.indexWorkspaceDelta({ root: '', chats: [{ ...chat, sourceIds: ['source_one', 'source_two'] }] })
    expect(queryObjectReferrers(testReadModelDb(index), ['source_one', 'source_two'])).toEqual([{ kind: 'chat', id: chat.remoteId }])

    // A chat that no longer holds an attachment stops referencing it, even when nothing else changed.
    index.indexWorkspaceDelta({ root: '', chats: [{ ...chat, sourceIds: ['source_two'] }] })
    expect(queryObjectReferrers(testReadModelDb(index), ['source_one'])).toEqual([])
    expect(queryObjectReferrers(testReadModelDb(index), ['source_two'])).toEqual([{ kind: 'chat', id: chat.remoteId }])

    index.indexWorkspaceDelta({ root: '', deletedPaths: [chat.path] })
    expect(queryObjectReferrers(testReadModelDb(index), ['source_two'])).toEqual([])
  })

  describe('which links block a delete (counts)', () => {
    const indexOf = (objects: Parameters<ReturnType<typeof nodeTestIndex>['indexWorkspaceDelta']>[0]['objects']) => {
      const index = nodeTestIndex()
      index.indexWorkspaceDelta({ root: '', objects })
      return testReadModelDb(index)
    }

    it('report routineId counts, its body mention doesn\'t', () => {
      const db = indexOf([
        createBlankObjectRecord('report', { id: 'report_a', routineId: 'routine_a', body: 'see [r](poutine://object/task_mentioned)' }),
      ])
      expect(queryDeleteBlockingRefs(db, ['routine_a', 'task_mentioned'])).toEqual([{ fromKind: 'report', fromId: 'report_a', toId: 'routine_a' }])
      expect(queryObjectReferrers(db, ['task_mentioned'])).toEqual([{ kind: 'report', id: 'report_a' }])
    })

    it('a card\'s fields don\'t count', () => {
      const db = indexOf([createBlankObjectRecord('card', { id: 'card_a', sourceId: 'study_a', front: 'see [t](poutine://object/task_x)' })])
      expect(queryDeleteBlockingRefs(db, ['study_a', 'task_x'])).toEqual([])
    })

    it('a note body link counts', () => {
      const db = indexOf([noteRecordFixture({ id: 'note_body', body: 'see [t](poutine://object/task_target)' })])
      expect(queryDeleteBlockingRefs(db, ['task_target'])).toEqual([{ fromKind: 'note', fromId: 'note_body', toId: 'task_target' }])
    })

    it('a chat\'s projectId counts', () => {
      const index = nodeTestIndex()
      index.indexWorkspaceDelta({ root: '', chats: [{ remoteId: 'chat_260601_120000_0a0a', title: 'Chat', projectId: 'project_a', path: 'chat/chat_260601_120000_0a0a.json' }] })
      expect(queryDeleteBlockingRefs(testReadModelDb(index), ['project_a'])).toEqual([{ fromKind: 'chat', fromId: 'chat_260601_120000_0a0a', toId: 'project_a' }])
    })

    it('a chat\'s sourceIds row exists with counts 0, and objectReferrers still sees it', () => {
      const index = nodeTestIndex()
      index.indexWorkspaceDelta({ root: '', chats: [{ remoteId: 'chat_260601_120000_0a0a', title: 'Chat', sourceIds: ['source_one'], path: 'chat/chat_260601_120000_0a0a.json' }] })
      const db = testReadModelDb(index)
      expect(queryDeleteBlockingRefs(db, ['source_one'])).toEqual([])
      expect(queryObjectReferrers(db, ['source_one'])).toEqual([{ kind: 'chat', id: 'chat_260601_120000_0a0a' }])
    })
  })
})
