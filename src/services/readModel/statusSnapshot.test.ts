import { recordWithDefaults } from '../../domain/newRecord'
import { describe, expect, it } from 'vitest'
import { configuredReadModelStatusSnapshotFromDb } from './statusSnapshot'
import { configuredReadModelStatusSnapshot, deriveKindSchema, readModelKindConfigs, upsertReadModelRows } from './index'
import type { SourceRecord, NoteRecord, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../../domain/types'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

describe('configuredReadModelStatusSnapshot', () => {
  it('reports unavailable index status without fallback rows', () => {
    const snapshot = configuredReadModelStatusSnapshot('/vault', null)
    const configuredTableNames = readModelKindConfigs.flatMap((config) => {
      const schema = deriveKindSchema(config.kind)
      return [
        schema.tableName,
        ...schema.joins.map((join) => join.tableName),
        ...(schema.fts ? [schema.fts.tableName] : []),
      ]
    })

    expect(snapshot.status.ready).toBe(false)
    expect(snapshot.status.lastError).toBe('SQLite index is unavailable.')
    expect(snapshot.status.counters.fallbackAttemptCount).toBe(0)
    expect(Object.keys(snapshot.counts).sort()).toEqual(configuredTableNames.sort())
    expect(Object.values(snapshot.counts).every((count) => count === 0)).toBe(true)
    expect(snapshot.validation.ok).toBe(false)
    expect(snapshot.explain).toBeNull()
  })

  it('reports configured row counts, validation, and explain output', async () => {
    const index = nodeTestIndex()
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_00000001',
      name: 'Status task',
      status: 'open',
      assignees: ['person_00000001'],
      dueDate: '2026-06-05',
      urgent: true,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    index.indexWorkspace([], [], [task, recordWithDefaults('person', {
      id: 'person_00000001',
      firstName: 'Alex',
      lastName: 'Example',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })], '/vault')

    const snapshot = configuredReadModelStatusSnapshot('/vault', configuredReadModelStatusSnapshotFromDb(testReadModelDb(index)))

    expect(snapshot.status.ready).toBe(true)
    expect(snapshot.counts).toMatchObject({ task: 1, task_fts: 1, task_assignees: 1 })
    expect(snapshot.validation.ok).toBe(true)
    expect(snapshot.explain?.queryName).toBe('task.list')
    expect(snapshot.explain?.plan.length).toBeGreaterThan(0)
  })

  it('reports configured table counts across remaining kinds from runtime schema metadata', async () => {
    const index = nodeTestIndex()
    const person: PersonRecord = recordWithDefaults('person', {
      id: 'person_00000001',
      firstName: 'Alex',
      lastName: 'Example',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    const project: ProjectRecord = recordWithDefaults('project', {
      id: 'project_00000001',
      name: 'Status project',
      description: '',
      ownerId: person.id,
      members: [person.id],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    const task: TaskRecord = recordWithDefaults('task', {
      id: 'task_00000001',
      name: 'Status task',
      status: 'open',
      assignees: [person.id],
      projectId: project.id,
      dueDate: '2026-06-05',
      urgent: false,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    const note: NoteRecord = recordWithDefaults('note', {
      id: 'note_00000001',
      body: 'Status note',
      people: [person.id],
      projectId: project.id,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    const transcript: TranscriptRecord = {
      id: 'transcript_00000001',
      name: 'Status transcript',
      date: '2026-06-05',
      participants: [person.id],
      projectId: project.id,
      transcript: 'Status transcript body',
      taskSuggestions: [],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    }
    const paper: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      name: 'Status paper',
      date: '2026-06-05',
      participants: [person.id],
      projectId: project.id,
      rows: [],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    const source: SourceRecord = recordWithDefaults('source', {
      id: 'source_00000001',
      name: 'Status document',
      mediaType: 'web',
      uri: 'https://example.test/status',
      projectId: project.id,
      readableText: 'Status document body',
      pinned: false,
      archived: false,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    })
    upsertReadModelRows(testReadModelDb(index), 'person', person, 'person/person_00000001.toml')
    upsertReadModelRows(testReadModelDb(index), 'project', project, 'project/project_00000001.toml')
    upsertReadModelRows(testReadModelDb(index), 'task', task, 'task/task_00000001.toml')
    upsertReadModelRows(testReadModelDb(index), 'note', note, 'note/note_00000001.md')
    upsertReadModelRows(testReadModelDb(index), 'transcript', transcript, 'transcript/transcript_00000001.toml')
    upsertReadModelRows(testReadModelDb(index), 'paper', paper, 'paper/paper_00000001.toml')
    upsertReadModelRows(testReadModelDb(index), 'source', source, 'source/source_00000001.toml')
    index.db.run('INSERT INTO "chats" ("vault_id", "id", "name", "updatedAt", "path", "messageText", "messageCount", "projectId") VALUES (\'vault_test\', ?, ?, ?, ?, ?, ?, ?)', [
      'chat_00000001',
      'Status chat',
      '2026-06-05T12:00:00.000Z',
      '/vault/chat/chat_00000001.json',
      'Status chat body',
      1,
      project.id,
    ])
    index.db.run('INSERT INTO "chat_fts" (rowid, "vault_id", "id", "name", "messageText") SELECT "index_rowid", "vault_id", "id", "name", "messageText" FROM "chats"')

    const snapshot = configuredReadModelStatusSnapshot('/vault', configuredReadModelStatusSnapshotFromDb(testReadModelDb(index)))

    expect(snapshot.status.ready).toBe(true)
    expect(snapshot.counts).toMatchObject({
      person: 1,
      person_fts: 1,
      project: 1,
      project_members: 1,
      project_fts: 1,
      task: 1,
      task_assignees: 1,
      task_fts: 1,
      note: 1,
      note_people: 1,
      note_fts: 1,
      transcript: 1,
      transcript_participants: 1,
      transcript_fts: 1,
      paper: 1,
      paper_participants: 1,
      paper_fts: 1,
      source: 1,
      source_fts: 1,
      chats: 1,
      chat_fts: 1,
    })
    const configuredTableNames = readModelKindConfigs.flatMap((config) => {
      const schema = deriveKindSchema(config.kind)
      return [
        schema.tableName,
        ...schema.joins.map((join) => join.tableName),
        ...(schema.fts ? [schema.fts.tableName] : []),
      ]
    })
    expect(Object.keys(snapshot.counts).sort()).toEqual(configuredTableNames.sort())
    expect(snapshot.validation.ok).toBe(true)
    expect(snapshot.explain?.queryName).toBe('task.list')
  })
})
