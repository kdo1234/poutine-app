import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { computeWorkspacePanelIcon, computeWorkspacePanelNativeIcon, computeWorkspacePanelTitle, type WorkspacePanelTitleDeps } from './workspacePanelTitle'
import type { WorkspacePanel } from './types'
import { formatLocalDate } from '../domain/dateDisplay'
import { newNoteTitle, noteDisplayTitle, paperListTitle, transcriptListTitle } from '../domain/references'
import type { AnyObjectSummary, NoteRecord, ObjectKind, PaperRecord, TranscriptRecord } from '../domain/types'
import { objectKindNativeSymbol, objectKinds } from '../domain/objectKindConfig'

const transcript: TranscriptRecord = {
  id: 'transcript_260531_100000',
  name: 'Planning',
  date: '2026-05-31',
  participants: [],
  transcript: '',
  taskSuggestions: [],
  createdAt: '2026-05-31T10:00:00.000Z',
  updatedAt: '2026-05-31T10:00:00.000Z',
}

const page: PaperRecord = recordWithDefaults('paper', {
  id: 'paper_abc123',
  date: '2026-05-31',
  name: 'Planning',
  projectId: '',
  taskId: '',
  participants: [],
  rows: [],
  createdAt: '2026-05-31T10:00:00.000Z',
  updatedAt: '2026-05-31T10:00:00.000Z',
})

const note: NoteRecord = recordWithDefaults('note', {
  id: 'note_abc123',
  body: 'Original note body',
  people: [],
  createdAt: '2026-05-31T10:00:00.000Z',
  updatedAt: '2026-05-31T10:00:00.000Z',
})

function deps(overrides: Partial<WorkspacePanelTitleDeps> = {}): WorkspacePanelTitleDeps {
  return {
    workspaceSectionMeta: {} as WorkspacePanelTitleDeps['workspaceSectionMeta'],
    tasks: [],
    notes: [note],
    paperById: new Map([[page.id, page]]),
    sourceById: new Map(),
    transcriptRecords: [transcript],
    personRecords: [],
    projectRecords: [],
    draftField: (_id, _field, fallback) => fallback,
    personReferenceLabel: (id) => id,
    panelPersonName: () => '',
    panelProjectName: () => '',
    ...overrides,
  }
}

function objectSummaryProvider(summaries: AnyObjectSummary[]): WorkspacePanelTitleDeps['objectSummary'] {
  return (kind: ObjectKind, id: string) => summaries.find((summary) => summary.kind === kind && summary.id === id) ?? null
}

describe('workspace panel titles', () => {
  it('uses the transcript preview title helper for transcript panels', () => {
    expect(computeWorkspacePanelTitle({ id: `transcript:${transcript.id}`, vaultId: 'vault_test', type: 'transcript', transcriptId: transcript.id }, deps())).toBe(transcriptListTitle(transcript))
  })

  it('uses draft values when computing transcript panel titles', () => {
    const draft = { name: 'Draft transcript', date: '2026-06-01' }
    expect(computeWorkspacePanelTitle({ id: `transcript:${transcript.id}`, vaultId: 'vault_test', type: 'transcript', transcriptId: transcript.id }, deps({
      draftField: (_id, field, fallback) => field in draft ? draft[field as keyof typeof draft] : fallback,
    }))).toBe(transcriptListTitle({ ...transcript, ...draft }))
  })

  it('uses draft note body text when computing note panel titles', () => {
    const body = 'Draft note title\nSecond line'
    expect(computeWorkspacePanelTitle({ id: `note:${note.id}`, vaultId: 'vault_test', type: 'note', noteId: note.id }, deps({
      draftField: (_id, field, fallback) => field === 'body' ? body : fallback,
    }))).toBe(noteDisplayTitle(body, newNoteTitle))
  })

  it('uses the page preview title helper for page panels', () => {
    expect(computeWorkspacePanelTitle({ id: `page:${page.id}`, vaultId: 'vault_test', type: 'paper', paperId: page.id }, deps())).toBe(paperListTitle(page))
  })

  it('uses draft values when computing page panel titles', () => {
    const draft = { name: 'Draft page', date: '2026-06-02' }
    expect(computeWorkspacePanelTitle({ id: `page:${page.id}`, vaultId: 'vault_test', type: 'paper', paperId: page.id }, deps({
      draftField: (_id, field, fallback) => field in draft ? draft[field as keyof typeof draft] : fallback,
    }))).toBe(paperListTitle({ ...page, ...draft }))
  })

  it('uses object summaries for reopened object panel titles before full records are materialized', () => {
    const createdAt = '2026-05-31T10:00:00.000Z'
    const updatedAt = '2026-05-31T11:00:00.000Z'
    const objectSummary = objectSummaryProvider([
      {
        kind: 'task', id: 'task_summary', title: 'Summary task', name: 'Summary task',
        status: 'open', dueDate: '', assignees: [], urgent: false, projectId: undefined,
        parentTaskId: undefined, sequence: 0, transcriptId: undefined,
        createdAt, updatedAt, path: 'task/task_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'note', id: 'note_summary', title: 'Summary note', excerpt: 'Summary note\nMore text', bodyLength: 22,
        taskId: undefined, projectId: undefined, people: [], sequence: 0, transcriptId: undefined,
        createdAt, updatedAt, path: 'note/note_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'person', id: 'person_summary', title: 'Dude Person', firstName: 'Dude', lastName: 'Person',
        favorite: false, createdAt, updatedAt, path: 'person/person_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'project', id: 'project_summary', title: 'Summary project', name: 'Summary project',
        description: '', favorite: false, parentProjectId: undefined, ownerId: undefined, members: [],
        createdAt, updatedAt, path: 'project/project_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'transcript', id: 'transcript_summary', title: 'Summary transcript', name: 'Summary transcript',
        date: '2026-06-04', participants: [], projectId: undefined, taskId: undefined,
        createdAt, updatedAt, path: 'transcript/transcript_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'paper', id: 'paper_summary', title: 'Summary paper', name: 'Summary paper',
        date: '2026-06-05', participants: [], projectId: undefined, taskId: undefined,
        createdAt, updatedAt, path: 'paper/paper_summary.toml', pinned: false, archived: false, fields: {},
      },
      {
        kind: 'source', id: 'source_summary', title: 'Summary source', name: 'Summary source',
        uri: 'https://example.test/doc', mediaType: 'web', projectId: undefined, people: [],
        createdAt, updatedAt, path: 'source/source_summary.toml', pinned: false, archived: false, fields: {},
      },
    ])
    const titleDeps = deps({
      notes: [],
      paperById: new Map(),
      sourceById: new Map(),
      transcriptRecords: [],
      objectSummary,
    })

    expect(computeWorkspacePanelTitle({ id: 'task:task_summary', vaultId: 'vault_test', type: 'task', taskId: 'task_summary' }, titleDeps)).toBe('Summary task')
    expect(computeWorkspacePanelTitle({ id: 'note:note_summary', vaultId: 'vault_test', type: 'note', noteId: 'note_summary' }, titleDeps)).toBe('Summary note')
    expect(computeWorkspacePanelTitle({ id: 'person:person_summary', vaultId: 'vault_test', type: 'person', personId: 'person_summary' }, titleDeps)).toBe('Dude Person')
    expect(computeWorkspacePanelTitle({ id: 'project:project_summary', vaultId: 'vault_test', type: 'project', projectId: 'project_summary' }, titleDeps)).toBe('Summary project')
    expect(computeWorkspacePanelTitle({ id: 'transcript:transcript_summary', vaultId: 'vault_test', type: 'transcript', transcriptId: 'transcript_summary' }, titleDeps)).toBe(transcriptListTitle({
      id: 'transcript_summary',
      name: 'Summary transcript',
      date: '2026-06-04',
      participants: [],
      transcript: '',
      taskSuggestions: [],
      createdAt,
      updatedAt,
      pinned: false,
    }))
    expect(computeWorkspacePanelTitle({ id: 'paper:paper_summary', vaultId: 'vault_test', type: 'paper', paperId: 'paper_summary' }, titleDeps)).toBe(paperListTitle({
      id: 'paper_summary',
      name: 'Summary paper',
      date: '2026-06-05',
      participants: [],
      rows: [],
      createdAt,
      updatedAt,
      pinned: false,
      archived: false,
    }))
    expect(computeWorkspacePanelTitle({ id: 'source:source_summary', vaultId: 'vault_test', type: 'source', sourceId: 'source_summary' }, titleDeps)).toBe('Summary source')
  })

  it('names an untitled routine New routine', () => {
    expect(computeWorkspacePanelTitle({ id: 'routine:routine_new', vaultId: 'vault_test', type: 'routine', routineId: 'routine_new' }, deps())).toBe('New routine')
  })

  it('includes the active month in calendar list panel titles', () => {
    const calendarAnchor = new Date('2026-06-14T12:00:00')
    expect(computeWorkspacePanelTitle({ id: 'list:calendar', vaultId: 'vault_test', type: 'list', section: 'calendar' }, deps({
      calendarAnchor,
      workspaceSectionMeta: {
        calendar: { title: 'Calendar' },
      } as WorkspacePanelTitleDeps['workspaceSectionMeta'],
    }))).toBe(`Calendar · ${formatLocalDate(calendarAnchor, 'monthYear')}`)
  })

  it('uses native iOS title icons that match the workspace tab icon kind', () => {
    expect(computeWorkspacePanelNativeIcon({ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }, deps())).toBe('info.circle')
    expect(computeWorkspacePanelNativeIcon({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }, deps())).toBe('list.bullet.clipboard')
    expect(computeWorkspacePanelNativeIcon({ id: 'eval:eval', vaultId: 'vault_test', type: 'eval', evalTab: 'eval' }, deps())).toBe('questionmark')
    expect(computeWorkspacePanelNativeIcon({ id: 'eval:model-comparison', vaultId: 'vault_test', type: 'eval', evalTab: 'model-comparison' }, deps())).toBe('vs')
    expect(computeWorkspacePanelNativeIcon({ id: 'utility:tabs', vaultId: 'vault_test', type: 'utility', utility: 'tabs' }, deps())).toBe('poutine.tabs.stack')
    expect(computeWorkspacePanelNativeIcon({ id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' }, deps({
      objectSummary: (kind, id) => (kind === 'task' && id === 'task_1' ? { kind: 'task', id, status: 'done' } as unknown as AnyObjectSummary : null),
    }))).toBe('checkmark.square')
    expect(computeWorkspacePanelNativeIcon({ id: 'task:task_2', vaultId: 'vault_test', type: 'task', taskId: 'task_2' }, deps({
      draftField: (id, field, fallback) => (id === 'task_2' && field === 'status' ? 'open' : fallback),
    }))).toBe('dot.square')
    expect(computeWorkspacePanelNativeIcon({ id: `page:${page.id}`, vaultId: 'vault_test', type: 'paper', paperId: page.id }, deps())).toBe('book.pages')
  })

  it('uses configured native symbols for ordinary object panel kinds', () => {
    for (const kind of objectKinds) {
      if (kind === 'task') continue
      const idKey = `${kind}Id`
      const panel = { id: `${kind}:${kind}_1`, type: kind, [idKey]: `${kind}_1` } as WorkspacePanel
      expect(computeWorkspacePanelNativeIcon(panel, deps())).toBe(objectKindNativeSymbol(kind))
    }
  })

  it('uses question mark and compare glyphs for eval workspace tab icons', () => {
    const evalIcon = render(<>{computeWorkspacePanelIcon({ id: 'eval:eval', vaultId: 'vault_test', type: 'eval', evalTab: 'eval' }, deps())}</>)
    expect(evalIcon.container.querySelector('.sidebar-eval-question-icon')).toHaveAttribute('data-symbol', '?')
    evalIcon.unmount()

    const compareIcon = render(<>{computeWorkspacePanelIcon({ id: 'eval:model-comparison', vaultId: 'vault_test', type: 'eval', evalTab: 'model-comparison' }, deps())}</>)
    expect(compareIcon.container.querySelector('.sidebar-compare-vs-icon')).toHaveAttribute('data-symbol', 'V')
    compareIcon.unmount()
  })

  it('uses a monochrome icon for welcome workspace tabs', () => {
    const icon = render(<>{computeWorkspacePanelIcon({ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }, deps())}</>)
    expect(icon.container.textContent).not.toContain('👋')
    expect(icon.container.querySelector('svg')).toBeInTheDocument()
    icon.unmount()
  })
})
