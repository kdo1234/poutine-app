import { describe, expect, it } from 'vitest'
import { noteAttachmentLinks, noteEmbeddedObjectReferences } from './notePanelModel'
import type { ChatListRow, ReadModelListKind, ReadModelListRow, RoutineListRow, LearnpackListRow } from '../services/readModel'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { kindMapFixture } from '../test/kindMapFixture'
import { objectKindForId } from '../domain/objectKindConfig'
import { noteRecordFixture, paperRecordFixture, personRecordFixture, projectRecordFixture, sourceRecordFixture, taskRecordFixture, transcriptRecordFixture, noteRecord } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { createTestVault } from '../test/testVaultFactory'

describe('note panel model', () => {
  it('resolves embedded and metadata references through targeted SQL row queries', async () => {
    const note = noteRecord({ id: 'note_1', createdAt: '2026-06-27T10:00:00.000Z', updatedAt: '2026-06-27T10:05:00.000Z', pinned: false, archived: false, body: [
        '[Task](poutine://object/task_launch)',
        '[Note](poutine://object/note_related)',
        '[Page](poutine://object/paper_board)',
        '[Source](poutine://object/source_brief)',
        '[Chat](poutine://object/chat_260627_100000_0a0a)',
      ].join(' '), projectId: 'project_launch', taskId: 'task_launch', people: ['person_alex'], transcriptId: 'transcript_launch' })
    const later = '2026-08-01T00:00:00.000Z'
    const objects: WorkspaceObject[] = [
      taskRecordFixture({ id: 'task_launch', name: 'Launch task' }),
      taskRecordFixture({ id: 'task_other', name: 'Aaa other task', updatedAt: later }),
      noteRecordFixture({ id: 'note_related', body: 'Related note' }),
      noteRecordFixture({ id: 'note_other', body: 'Aaa other note', updatedAt: later }),
      projectRecordFixture({ id: 'project_launch', name: 'Launch project' }),
      projectRecordFixture({ id: 'project_other', name: 'Aaa other project', updatedAt: later }),
      personRecordFixture({ id: 'person_alex', firstName: 'Alex', lastName: 'Example' }),
      personRecordFixture({ id: 'person_al', firstName: 'Al', lastName: 'Other', updatedAt: later }),
      transcriptRecordFixture({ id: 'transcript_launch', name: 'Launch transcript' }),
      transcriptRecordFixture({ id: 'transcript_other', name: 'Aaa other transcript', updatedAt: later }),
      paperRecordFixture({ id: 'paper_board', name: 'Board notes' }),
      paperRecordFixture({ id: 'paper_other', name: 'Aaa other paper', updatedAt: later }),
      sourceRecordFixture({ id: 'source_brief', name: 'Brief' }),
      sourceRecordFixture({ id: 'source_other', name: 'Aaa other source', updatedAt: later }),
    ]
    // Chats are not workspace objects (testVaultReadModelOf cannot write them).
    const vault = createTestVault({
      objects: objects.map((object) => {
        const kind = objectKindForId(object.id)
        if (!kind) throw new Error(`No object kind for id ${object.id}.`)
        return { kind, object }
      }),
      chats: [
        { format: 'poutine.chat.v1', id: 'chat_260627_100000_0a0a', title: 'Thread', createdAt: '2026-06-27T10:00:00.000Z', updatedAt: '2026-06-27T10:00:00.000Z', messages: [] },
        { format: 'poutine.chat.v1', id: 'chat_260627_120000_0a0a', title: 'Other thread', createdAt: later, updatedAt: later, messages: [] },
      ],
    })
    const { index } = await vault.rebuildIndex({ writeIndex: () => false })

    const references = noteEmbeddedObjectReferences(note, {
      readModel: testReadModelView(index),
      today: '2026-06-27',
    })

    expect(references.people?.map((person) => person.id)).toEqual(['person_alex'])
    expect(references.projects?.map((project) => project.id)).toEqual(['project_launch'])
    expect(references.tasks?.map((task) => task.id)).toEqual(['task_launch'])
    expect(references.notes?.map((linkedNote) => linkedNote.id)).toEqual(['note_related'])
    expect(references.transcripts?.map((transcript) => transcript.id)).toEqual(['transcript_launch'])
    expect(references.papers?.map((paper) => paper.id)).toEqual(['paper_board'])
    expect(references.sources?.map((document) => document.id)).toEqual(['source_brief'])
    expect(references.chats?.map((chat) => chat.id)).toEqual(['chat_260627_100000_0a0a'])
  })

  it('keeps a list-row fixture for every kind the scaffold inserts', () => {
    expect(rowForKind('routine').kind).toBe('routine')
    expect(rowForKind('learnpack').id).toBe('learnpack_brief')
  })
})

function rowForKind<K extends ReadModelListKind>(kind: K): ReadModelListRow<K> {
  if (kind === 'chat') return chatListRow({ id: 'chat_thread', title: 'Thread' }) as ReadModelListRow<K>
  const rows = kindMapFixture<Record<ObjectKind, ReadModelListRow<ObjectKind>>>((objectKind) => ({
    kind: objectKind,
    id: `${objectKind}_brief`,
  }) as ReadModelListRow<ObjectKind>, {
    routine: routineListRow({ id: 'routine_brief', name: 'Briefing' }),
    learnpack: learnpackListRow({ id: 'learnpack_brief' }),
  })
  return rows[kind as ObjectKind] as ReadModelListRow<K>
}



function routineListRow(overrides: Partial<RoutineListRow> = {}): RoutineListRow {
  const id = overrides.id ?? 'routine_1'
  return {
    kind: 'routine',
    id,
    title: overrides.name ?? 'Schedule',
    name: 'Schedule',
    cron: '0 5 * * *',
    enabled: true,
    actionType: 'prompt',
    createdAt: '2026-06-27T10:00:00.000Z',
    updatedAt: '2026-06-27T10:00:00.000Z',
    path: `routine/${id}.toml`,
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function learnpackListRow(overrides: Partial<LearnpackListRow> = {}): LearnpackListRow {
  const id = overrides.id ?? 'learnpack_1'
  return {
    kind: 'learnpack',
    id,
    title: overrides.packId ?? 'Learnpack',
    packId: 'Learnpack',
    version: '',
    installedAt: undefined,
    createdAt: '2026-06-27T10:00:00.000Z',
    updatedAt: '2026-06-27T10:00:00.000Z',
    path: `learnpack/${id}.toml`,
    pinned: false,
    archived: false,
    fields: {},
    ...overrides,
  }
}

function chatListRow(overrides: Partial<ChatListRow> = {}): ChatListRow {
  return {
    id: 'chat_1',
    title: 'Chat',
    name: 'Chat',
    messageText: '',
    messageCount: 0,
    projectId: undefined,
    createdAt: '2026-06-27T10:00:00.000Z',
    updatedAt: '2026-06-27T10:05:00.000Z',
    path: 'chat/chat_1.json',
    pinned: false,
    archived: false,
    ...overrides,
  }
}

describe('note attachment links', () => {
  it('links a file attached in the editor to the task and project the note\'s draft holds, not the saved ones', () => {
    const saved = noteRecord({ id: 'note_1', body: 'Note body', people: [], createdAt: '2026-06-27T10:00:00.000Z', updatedAt: '2026-06-27T10:05:00.000Z', pinned: false, archived: false, taskId: 'task_saved', projectId: 'project_saved' })
    const drafts: Record<string, unknown> = { taskId: 'task_picked', projectId: 'project_picked' }
    const draftField = <T,>(_key: string, field: string, fallback: T): T => (field in drafts ? drafts[field] as T : fallback)
    expect(noteAttachmentLinks(saved, draftField)).toEqual({ taskId: 'task_picked', projectId: 'project_picked' })
    // A cleared field links nothing; unpicked text is no id.
    drafts.taskId = ''
    drafts.projectId = 'Unpicked project name'
    expect(noteAttachmentLinks(saved, draftField)).toEqual({ taskId: undefined, projectId: undefined })
  })
})
