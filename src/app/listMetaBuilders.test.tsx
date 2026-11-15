import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it, vi } from 'vitest'
import type { SourceListRow, NoteListRow, PaperListRow, PersonListRow, ProjectListRow, TranscriptListRow } from '../services/readModel'
import type { NoteRecord, PaperRecord, TaskRecord } from '../domain/types'
import { formatLocalDate } from '../domain/dateDisplay'
import { transcriptDurationLabel } from '../domain/transcriptText'
import { transcriptListRowFromRecord } from '../test/readModelRowFixtures'
import { transcriptRecordFixture } from '../test/recordFixtures'
import { objectRecordFromConfiguredReadModelRow } from './readModelListRows'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import {
  chatPreviewMetaItems,
  sourceListRowMetaItems,
  noteListMetaItems,
  noteListRowMetaItems,
  paperRecordPreviewMetaItems,
  paperListRowMetaItems,
  personListRowMetaItems,
  projectListMetaItems,
  projectListRowMetaItems,
  searchResultRowMeta,
  searchResultRowTitle,
  transcriptListRowMetaItems,
  transcriptRecordPreviewMetaItems,
  type ListMetaDeps,
} from './listMetaBuilders'

describe('list meta builders', () => {
  it('measures a row-built transcript record\'s duration from its row\'s length, not the excerpt it carries (PF2)', () => {
    const text = 'word '.repeat(1800)
    const row = transcriptListRowFromRecord(transcriptRecordFixture({ id: 'transcript_long', name: 'Long', transcript: text }))
    const record = objectRecordFromConfiguredReadModelRow('transcript', row)
    expect(record.transcript.length).toBeLessThan(text.length)
    const deps = { previewPersonRefs: () => [] }
    const duration = expect.arrayContaining([expect.objectContaining({ id: 'duration', label: transcriptDurationLabel(text) })])
    expect(transcriptRecordPreviewMetaItems(record, deps)).toEqual(duration)
    expect(transcriptRecordPreviewMetaItems(transcriptRecordFixture({ transcript: text }), deps)).toEqual(duration)
  })

  it('counts project preview refs from the project read-model row', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const filters = filterRecord(input.filters)
      const rows = input.kind === 'project' && filters.id === 'project_1'
        ? [{ id: 'project_1', taskCount: 4, openSubtaskCount: 0, subprojectCount: 0, transcriptCount: 3 } as never]
        : []
      return readModelListResult(input, rows, { totalCount: rows.length })
    })
    const deps: ListMetaDeps = {
      projectRecords: [recordWithDefaults('project', {
        id: 'project_1',
        name: 'Engine',
        description: '',
        members: [],
        createdAt: '2026-06-05T12:00:00.000Z',
        updatedAt: '2026-06-05T12:00:00.000Z',
      })],
      projectById: new Map([['project_1', recordWithDefaults('project', {
        id: 'project_1',
        name: 'Engine',
        description: '',
        members: [],
        createdAt: '2026-06-05T12:00:00.000Z',
        updatedAt: '2026-06-05T12:00:00.000Z',
      })]]),
      tasks: [],
      vaultSettings: {},
      readModel: readModelQuerySource(queryListRows, { countRowsWhereEquals: vi.fn(() => 0) }),
      personReferenceLabel: (value: string) => value,
      previewPersonNames: () => [],
      previewPersonRefs: () => [],
    }

    const personRow = {
      kind: 'person',
      id: 'person_alex',
      title: 'Alex Example',
      name: 'Alex Example',
      firstName: 'Alex',
      lastName: 'Example',
      pinned: true,
      favorite: false,
      taskCount: 1,
      projectCount: 2,
      transcriptCount: 3,
      archived: false,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: 'person/person_alex.toml',
      fields: {},
    } satisfies PersonListRow

    expect((personListRowMetaItems(personRow) ?? []).map((item) => item?.id)).toEqual(['pinned', 'tasks', 'projects', 'transcripts'])
    expect((projectListMetaItems('project_1', deps) ?? []).map((item) => item?.label)).toEqual(['4 tasks', '3 transcripts'])
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'project',
      filters: expect.objectContaining({ id: 'project_1', archive: 'withArchived' }),
    }))
  })

  it('builds person reference meta items consistently for list row previews', () => {
    const personRow = {
      kind: 'person',
      id: 'person_1',
      title: 'Person',
      name: 'Person',
      firstName: 'Person',
      lastName: '',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/person/person_1.toml',
      pinned: false,
      archived: false,
      fields: {},
      favorite: false,
      taskCount: 2,
      projectCount: 1,
      transcriptCount: 3,
    } satisfies PersonListRow
    const projectRow = {
      kind: 'project',
      id: 'project_1',
      title: 'Project',
      name: 'Project',
      description: '',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/project/project_1.toml',
      pinned: false,
      archived: false,
      fields: {},
      favorite: false,
      ownerId: 'person_owner',
      owner: { id: 'person_owner', name: 'Owner Person', exists: true },
      members: [
        { id: 'person_owner', name: 'Owner Person', exists: true },
        { id: 'person_member', name: 'Member Person', exists: true },
        { id: 'person_second', name: 'Second Member', exists: true },
      ],
      parentProjectId: 'project_parent',
      parentProject: { id: 'project_parent', name: 'Parent Project', exists: true },
    } satisfies ProjectListRow
    const noteRow = {
      kind: 'note',
      id: 'note_1',
      title: 'Note',
      excerpt: 'Note',
      bodyLength: 4,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/note/note_1.toml',
      pinned: false,
      archived: false,
      fields: {},
      taskId: 'task_note',
      task: { id: 'task_note', name: 'Note Task', exists: true },
      projectId: undefined,
      people: [{ id: 'person_note', name: 'Note Person', exists: true }],
      sequence: 0,
      transcriptId: undefined,
    } satisfies NoteListRow
    const noteRecord = recordWithDefaults('note', {
      id: 'note_2',
      body: 'Note record',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      pinned: false,
      taskId: 'task_note',
      people: ['person_note'],
    }) satisfies NoteRecord
    const noteTask = recordWithDefaults('task', {
      id: 'task_note',
      name: 'Note Task',
      status: 'open',
      assignees: [],
      urgent: false,
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
    }) satisfies TaskRecord
    const transcriptRow = {
      kind: 'transcript',
      id: 'transcript_1',
      title: 'Transcript',
      name: 'Transcript',
      date: '2026-06-05',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/transcript/transcript_1.toml',
      pinned: false,
      archived: false,
      fields: {},
      participants: [{ id: 'person_transcript', name: 'Transcript Person', exists: true }],
      projectId: undefined,
      taskId: undefined,
      excerpt: 'hello',
      bodyLength: 5,
    } satisfies TranscriptListRow
    const transcriptRecordPreview = {
      id: 'transcript_1',
      name: 'Transcript',
      date: '2026-06-05',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      participants: ['person_transcript'],
      transcript: 'hello',
      taskSuggestions: [],
      pinned: false,
    }
    const paperRow = {
      kind: 'paper',
      id: 'paper_1',
      title: 'Paper',
      name: 'Paper',
      date: '2026-06-05',
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/paper/paper_1.toml',
      pinned: false,
      archived: false,
      fields: {},
      participants: [{ id: 'person_paper', name: 'Paper Person', exists: true }],
      projectId: 'project_paper',
      project: { id: 'project_paper', name: 'Paper Project', exists: true },
      taskId: 'task_paper',
      task: { id: 'task_paper', name: 'Paper Task', exists: true },
    } satisfies PaperListRow
    const paperRecordPreview = recordWithDefaults('paper', {
      id: 'paper_1',
      name: 'Paper',
      date: '2026-06-05',
      participants: ['person_paper'],
      rows: [
        { rowId: 'row_task', type: 'task', objectId: 'task_paper', height: 80 },
        { rowId: 'row_note', type: 'note', objectId: 'note_paper', height: 80 },
      ],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      pinned: false,
      archived: false,
    }) satisfies PaperRecord
    const sourceRow = {
      kind: 'source',
      id: 'source_1',
      title: 'Source',
      name: 'Source',
      uri: 'https://example.test/raw',
      canonicalUri: 'https://example.test/canonical',
      mediaType: 'web',
      projectId: undefined,
      people: [],
      createdAt: '2026-06-05T12:00:00.000Z',
      updatedAt: '2026-06-05T12:00:00.000Z',
      path: '/vault/source/source_1.toml',
      pinned: false,
      archived: false,
      fields: {},
    } satisfies SourceListRow

    expect(projectListRowMetaItems(projectRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'owner', label: 'Owner Person', personId: 'person_owner' }),
      expect.objectContaining({ id: 'participant:person_member', label: 'Member Person + 1', personId: 'person_member' }),
    ]))
    expect(projectListRowMetaItems(projectRow, { hiddenPreviewContext: { kind: 'person', id: 'person_member' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_member' }),
    ]))
    expect(projectListRowMetaItems(projectRow, { hiddenPreviewContext: { kind: 'person', id: 'person_member' } })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_second', label: 'Second Member' }),
    ]))
    expect(projectListRowMetaItems(projectRow, { currentUserId: 'person_owner' })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'owner' }),
    ]))
    expect(projectListRowMetaItems(projectRow)).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_owner' }),
    ]))
    expect(projectListRowMetaItems(projectRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'parentProject', label: 'Parent Project' }),
    ]))
    expect(projectListRowMetaItems(projectRow, { hiddenPreviewContext: { kind: 'project', id: 'project_parent' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'parentProject' }),
    ]))
    expect(noteListRowMetaItems(noteRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'person:person_note', label: 'Note Person', personId: 'person_note' }),
      expect.objectContaining({ id: 'task', label: 'Task: Note Task' }),
      expect.objectContaining({ id: 'updated' }),
    ]))
    expect(noteListRowMetaItems(noteRow, { hiddenPreviewContext: { kind: 'task', id: 'task_note' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'task' }),
    ]))
    expect(noteListMetaItems(noteRecord, {
      tasks: [noteTask],
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_note' ? 'Note Person' : id })),
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'task', label: 'Task: Note Task' }),
      expect.objectContaining({ id: 'person:person_note', label: 'Note Person' }),
    ]))
    expect(noteListMetaItems(noteRecord, {
      tasks: [noteTask],
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_note' ? 'Note Person' : id })),
    }, { hiddenPreviewContext: { kind: 'task', id: 'task_note' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'task' }),
    ]))
    expect(transcriptListRowMetaItems(transcriptRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_transcript', label: 'Transcript Person', personId: 'person_transcript' }),
      expect.objectContaining({ id: 'duration' }),
    ]))
    expect(transcriptListRowMetaItems(transcriptRow, { hiddenPreviewContext: { kind: 'person', id: 'person_transcript' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_transcript' }),
    ]))
    expect(transcriptListRowMetaItems(transcriptRow, { includeDate: true })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
    ]))
    expect(transcriptListRowMetaItems(transcriptRow)).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
    ]))
    expect(transcriptRecordPreviewMetaItems(transcriptRecordPreview, {
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_transcript' ? 'Transcript Person' : id })),
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_transcript', label: 'Transcript Person', personId: 'person_transcript' }),
      expect.objectContaining({ id: 'duration' }),
    ]))
    expect(transcriptRecordPreviewMetaItems(transcriptRecordPreview, {
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_transcript' ? 'Transcript Person' : id })),
    })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
    ]))
    expect(transcriptRecordPreviewMetaItems(transcriptRecordPreview, {
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_transcript' ? 'Transcript Person' : id })),
    }, { includeDate: true })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
    ]))
    expect(transcriptRecordPreviewMetaItems(transcriptRecordPreview, {
      previewPersonRefs: (ids) => ids.map((id) => ({ id, label: id === 'person_transcript' ? 'Transcript Person' : id })),
    }, { hiddenPreviewContext: { kind: 'person', id: 'person_transcript' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_transcript' }),
    ]))
    expect(paperListRowMetaItems(paperRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
      expect.objectContaining({ id: 'participant:person_paper', label: 'Paper Person', personId: 'person_paper' }),
      expect.objectContaining({ id: 'project', label: 'Paper Project' }),
      expect.objectContaining({ id: 'task', label: 'Paper Task' }),
    ]))
    expect(paperListRowMetaItems(paperRow, { hiddenPreviewContext: { kind: 'person', id: 'person_paper' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'participant:person_paper' }),
    ]))
    expect(paperListRowMetaItems(paperRow, { hiddenPreviewContext: { kind: 'project', id: 'project_paper' } })).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'project' }),
    ]))
    expect(paperRecordPreviewMetaItems(paperRecordPreview)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'date' }),
      expect.objectContaining({ id: 'tasks', label: '1 task' }),
      expect.objectContaining({ id: 'notes', label: '1 note' }),
      expect.objectContaining({ id: 'participants', label: '1 participant' }),
    ]))
    expect(sourceListRowMetaItems(sourceRow)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'mediaType', label: 'Web' }),
      expect.objectContaining({ id: 'uri', label: 'https://example.test/canonical' }),
    ]))
    expect(sourceListRowMetaItems({ ...sourceRow, mediaType: 'pdf', originalFileName: 'guide.pdf', canonicalUri: undefined, uri: '' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'mediaType', label: 'PDF' }),
      expect.objectContaining({ id: 'fileName', label: 'guide.pdf' }),
    ]))
    expect(sourceListRowMetaItems({ ...sourceRow, chatId: 'chat_1' }, 'Trip plan')).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'fromChat', label: 'From chat ▸ Trip plan' }),
    ]))
    expect(sourceListRowMetaItems({ ...sourceRow, chatId: 'chat_1' })).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'fromChat', label: 'From chat' })]))
    expect(sourceListRowMetaItems(sourceRow)?.some((item) => item.id === 'fromChat')).toBe(false)
    expect(chatPreviewMetaItems({
      updatedAt: '2026-06-05T12:00:00.000Z',
      messageCount: 2,
      projectId: 'project_chat',
      pinned: true,
    }, 'Matched chat text', 'Chat Project')).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'pinned' }),
      expect.objectContaining({ id: 'updated' }),
      expect.objectContaining({ id: 'project', label: 'Chat Project' }),
      expect.objectContaining({ id: 'messages', label: '2 messages' }),
      expect.objectContaining({ id: 'preview', label: 'Matched chat text' }),
    ]))
    expect(searchResultRowTitle({ kind: 'transcript', id: 'transcript_1', title: 'transcript_1' })).toBe('Untitled')
    expect(searchResultRowMeta({ kind: 'transcript', meta: '2026-06-05' })).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(searchResultRowMeta({ kind: 'paper', meta: '2026-06-05' })).toBe(formatLocalDate('2026-06-05', 'compactWeekdayDate'))
    expect(searchResultRowMeta({ kind: 'note', meta: 'Body match' })).toBe('Body match')
    expect((personListRowMetaItems(personRow) ?? []).map((item) => item?.label)).toEqual(['2 tasks', '1 project', '3 transcripts'])
  })
})

function filterRecord(filters: unknown): Record<string, unknown> {
  return filters && typeof filters === 'object' ? filters as Record<string, unknown> : {}
}
