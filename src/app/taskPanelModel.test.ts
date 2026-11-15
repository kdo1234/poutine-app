import { describe, expect, it } from 'vitest'
import { kindFormErrors } from './objectFormModel'
import { selectFormFields } from '../domain/objectFormFields'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import {
  taskInNotesSection,
  taskNoteBacklinkRows,
  taskPanelFieldRules,
  taskParentReferenceModel,
  taskReferenceFieldRules,
  taskRelatedCreateOptions,
  taskRelatedSectionModels,
  taskStatusPanelDraftPatch,
} from './taskPanelModel'
import type { TaskEditorDraft } from './types'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import { readModelReferenceResolution, unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { taskRecord, noteRecord, transcriptRecord, sourceRecord } from '../test/recordFixtures'

describe('task panel field and reference rules', () => {
  it('keeps the status rule and the parent rule', () => {
    expect(taskPanelFieldRules.status).toEqual({ field: 'status', transform: 'taskStatusDraftPatch' })
    expect(taskReferenceFieldRules.parentTask).toMatchObject({
      field: 'parentTaskId',
      draftFieldName: 'parentTaskId',
      blockedMessage: 'Parent task cannot be this task or one of its subtasks.',
    })
  })

  it('shows Completed only when done and the next-occurrence stamp only on a repeating task that has one', () => {
    const keys = (values: Record<string, unknown>) => selectFormFields('task', { values, device: 'mac', today: '2026-11-01' }).map((field) => field.key)
    expect(keys({ status: 'new' })).not.toContain('completedAt')
    expect(keys({ status: 'new' })).not.toContain('recurrenceSuccessorDate')
    expect(keys({ status: 'done', recurrenceSuccessorDate: '2026-11-02' })).toContain('completedAt')
    expect(keys({ status: 'done', recurrenceSuccessorDate: '2026-11-02' })).not.toContain('recurrenceSuccessorDate')
    expect(keys({ recurrence: 'daily' })).not.toContain('recurrenceSuccessorDate')
    expect(keys({ recurrence: 'daily', recurrenceSuccessorDate: '2026-11-02' })).toContain('recurrenceSuccessorDate')
    expect(keys({ recurrence: '   ', recurrenceSuccessorDate: '2026-11-02' })).not.toContain('recurrenceSuccessorDate')
    expect(keys({ status: 'new' })).toContain('name')
    expect(keys({ status: 'new' })).not.toContain('sourceQuoteText')
  })

  it('drafts the project as its id (KIND-3): unpicked text gets no format error (it shows as unresolved)', () => {
    const task = taskRecord({ id: 'task_1', name: 'Task', status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', projectId: 'project_launch' })
    const shown = (_key: string, message: string) => message
    expect(kindFormErrors('task', task, { ...task, projectId: 'project_launch' }, shown).projectId).toBe('')
    expect(kindFormErrors('task', task, { ...task, projectId: 'Launch' }, shown).projectId).toBe('')
  })

  it('shows a field the file holds out of shape as invalid until it is edited (FR33)', () => {
    const task = taskRecord({ id: 'task_1', name: 'Task', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', status: 'new', invalidFields: { status: { message: 'Invalid enum value for status: blocked', shown: 'new' }, dueDate: { message: 'Invalid date for dueDate: 2026-02-30' } } })
    const shown = (_key: string, message: string) => message
    const errors = kindFormErrors('task', task, { ...task, status: 'new', dueDate: '' }, shown)
    expect(errors.status).toBe('Invalid enum value for status: blocked')
    expect(errors.dueDate).toBe('Invalid date for dueDate: 2026-02-30')
    const edited = kindFormErrors('task', task, { ...task, status: 'open', dueDate: '2026-03-01' }, shown)
    expect(edited.status).toBe('')
    expect(edited.dueDate).toBe('')
  })

  it('blocks parent-task cycles found in the read model; the parent draft is the picked id', async () => {
    const current = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_current', name: 'Current' })
    const child = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_child', name: 'Child', parentTaskId: 'task_current' })
    const grandchild = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_grandchild', name: 'Grandchild', parentTaskId: 'task_child' })
    const sibling = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_sibling', name: 'Sibling' })
    const references = await readModelReferenceResolution([current, child, grandchild, sibling])

    const model = taskParentReferenceModel(current, taskDraft({ parentTaskId: 'task_grandchild' }), references)

    expect(model).toEqual({
      value: 'task_grandchild',
      parentTaskId: 'task_grandchild',
      blockedParentTaskIds: new Set(['task_current', 'task_child', 'task_grandchild']),
      blocked: true,
    })
    expect(taskParentReferenceModel(current, taskDraft({ parentTaskId: 'task_sibling' }), references)).toMatchObject({ parentTaskId: 'task_sibling', blocked: false })
    // A name is never matched: unpicked text holds no parent.
    expect(taskParentReferenceModel(current, taskDraft({ parentTaskId: 'Sibling' }), references)).toMatchObject({ value: 'Sibling', parentTaskId: '', blocked: false })
    // No read model: a new parent can't be checked, so it is blocked.
    expect(taskParentReferenceModel(current, taskDraft({ parentTaskId: 'task_sibling' }), unavailableReferenceResolution())).toMatchObject({ parentTaskId: 'task_sibling', blocked: true })
  })

  it('keeps status changes aligned with save transforms', () => {
    expect(taskStatusPanelDraftPatch('open', {
      previousStatus: 'new',
      assignees: [],
      currentUserId: 'person_alex',
    })).toMatchObject({
      status: 'open',
      completedAt: '',
      assignees: ['person_alex'],
    })
    // A team-owned task stays the team's: opening it assigns nobody personally.
    expect(taskStatusPanelDraftPatch('open', {
      previousStatus: 'new',
      assignees: [],
      assigneeTeams: ['team_platform'],
      currentUserId: 'person_alex',
    })).not.toHaveProperty('assignees')
    expect(taskStatusPanelDraftPatch('done', {
      previousStatus: 'open',
      assignees: ['person_alex'],
      currentUserId: 'person_alex',
    }).status).toBe('done')
  })

  it('labels transcripts by date and name, beyond any list cap', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => transcriptRecord({ participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: `transcript_t${position}`, name: `Sync ${position}`, date: '2026-05-01' }))
    const transcript = transcriptRecord({ participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_260605_120000', name: 'Planning', date: '2026-06-05' })
    const transcripts = (await readModelReferenceResolution([...crowd, transcript])).forKind('transcript')
    expect(transcripts.labelFor(transcript.id)).toBe('Fri, Jun 5, 26 · Planning')
  })
})

describe('taskRelatedSectionModels', () => {
  it('uses task related section rules for indexed records and create defaults (a real read model: the relation and the search filter)', async () => {
    const task = taskRecord({ name: 'Task', status: 'new', urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_parent', projectId: 'project_launch', assignees: ['person_alex'] })
    const note = noteRecord({ people: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'note_1', taskId: task.id, sequence: 2, body: 'Second memo' })
    const firstNote = noteRecord({ people: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'note_0', taskId: task.id, sequence: 1, body: 'First memo' })
    const unmatchedNote = noteRecord({ people: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'note_2', taskId: task.id, sequence: 3, body: 'Shopping list' })
    const otherTaskNote = noteRecord({ people: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'note_9', taskId: 'task_other', body: 'Memo elsewhere' })
    const subtask = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_child', parentTaskId: task.id, sequence: 1, name: 'Open question' })
    const unrelatedTask = taskRecord({ status: 'new', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'task_unrelated', name: 'Open elsewhere' })
    const transcript = transcriptRecord({ participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_1', name: 'Client call', taskId: task.id, date: '2026-06-05' })
    const otherTranscript = transcriptRecord({ participants: [], transcript: '', taskSuggestions: [], createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', id: 'transcript_2', name: 'Other call', taskId: 'task_other', date: '2026-06-05' })
    const taskSources = [
      sourceRecord({ id: 'source_chart', name: 'Chart', mediaType: 'image', taskId: task.id }),
      sourceRecord({ id: 'source_zip', name: 'Bundle', mediaType: 'other', taskId: task.id }),
      sourceRecord({ id: 'source_other_task', name: 'Chart elsewhere', mediaType: 'image', taskId: 'task_other' }),
    ]
    const index = await testVaultReadModelOf([task, note, firstNote, unmatchedNote, otherTaskNote, subtask, unrelatedTask, transcript, otherTranscript, ...taskSources])

    const models = taskRelatedSectionModels({
      task,
      readModel: testReadModelView(index),
      filtersByKind: {
        note: { [task.id]: 'memo' },
        task: { [task.id]: 'open' },
        transcript: { [task.id]: 'call' },
        source: { [task.id]: 'chart' },
      },
      configs: [
        { relatedKind: 'note', heading: 'Notes', filterLabel: 'Filter notes' },
        { relatedKind: 'task', heading: 'Tasks', filterLabel: 'Filter tasks' },
        { relatedKind: 'transcript', heading: 'Transcripts', filterLabel: 'Filter transcripts' },
        { relatedKind: 'source', heading: 'Sources', filterLabel: 'Filter sources' },
      ],
      compareNotesByTaskSequence: (left, right) => (left.sequence ?? 0) - (right.sequence ?? 0),
      compareTasksBySequence: (left, right) => (left.sequence ?? 0) - (right.sequence ?? 0),
    })

    // `total` counts every related object (unsearched); `records` are the search matches.
    expect(models.map((model) => [model.relatedKind, model.label, model.filterValue, model.records.map((record) => record.id), model.total])).toEqual([
      ['task', 'Subtasks', 'open', ['task_child'], 1],
      ['note', 'Notes about this task', 'memo', ['note_0', 'note_1'], 3],
      ['transcript', 'Transcripts', 'call', ['transcript_1'], 1],
      ['source', 'Sources', 'chart', ['source_chart'], 2],
    ])
    expect(models.find((model) => model.relatedKind === 'task')?.taskRows?.map((row) => row.id)).toEqual(['task_child'])
    expect(models.find((model) => model.relatedKind === 'note')?.reorderTaskId).toBe(task.id)
    expect(models.find((model) => model.relatedKind === 'task')?.reorderContext).toEqual({ kind: 'parentTask', id: task.id })
    expect(taskRelatedCreateOptions('note', task)).toEqual({ taskId: task.id, projectId: 'project_launch' })
    expect(taskRelatedCreateOptions('task', task)).toEqual({ parentTaskId: task.id, projectId: 'project_launch' })
    expect(taskRelatedCreateOptions('transcript', task)).toEqual({ taskId: task.id, projectId: 'project_launch', participants: ['person_alex'] })
  })
})

describe('task In notes rows', () => {
  it('uses the kind backlink section and the first stored line of each note', () => {
    expect(taskInNotesSection(objectPanelDefinition('task').panel.relatedSections)).toMatchObject({
      id: 'in-notes',
      title: 'In notes',
      action: 'Show in note',
      backlinks: true,
    })
    expect(taskNoteBacklinkRows([
      { noteId: 'note_a', title: 'A', lineIndex: 2 },
      { noteId: 'note_a', title: 'A later', lineIndex: 9 },
      { noteId: 'note_b', title: 'B', lineIndex: 0 },
      { noteId: '', title: 'blank', lineIndex: 1 },
    ])).toEqual([
      { noteId: 'note_a', title: 'A', lineIndex: 2 },
      { noteId: 'note_b', title: 'B', lineIndex: 0 },
    ])
  })
})



function taskDraft(overrides: Partial<TaskEditorDraft> = {}): TaskEditorDraft {
  return {
    name: 'Task',
    status: 'new',
    assignees: [],
    dueDate: '',
    urgent: false,
    projectId: '',
    parentTaskId: '',
    transcriptId: '',
    completedAt: '',
    recurrence: '',
    ...overrides,
  }
}




