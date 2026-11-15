import { describe, expect, it } from 'vitest'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { readModelReferenceResolution, unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { createBlankCardRecord } from './cards'
import { cardEditorState, noteEditorState, taskEditorState, taskToEditorDraft } from './objectEditorState'
import type { TaskRecord } from './types'

type TaskStateDeps = Omit<Parameters<typeof taskEditorState>[1], 'draftField'>
/** The task's draft stub, read back through the draft reader the change check uses. */
function taskStateOver(task: TaskRecord, deps: TaskStateDeps) {
  const draft = deps.taskEditorDraft(task) as unknown as Record<string, unknown>
  return taskEditorState(task, { ...deps, draftField: (_key, field, fallback) => (field in draft ? draft[field] : fallback) as never })
}

// 300 tasks and projects: more than any capped reference list ever held.
const crowd = [
  ...Array.from({ length: 300 }, (_, position) => taskRecordFixture({ id: `task_t${position}`, name: `Task ${position}` })),
  ...Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` })),
]

function draftsReader(drafts: Record<string, Record<string, unknown>>) {
  return <T,>(key: string, field: string, fallback: T) => (drafts[key]?.[field] as T | undefined) ?? fallback
}

describe('object editor states read the ids reference drafts hold (KIND-3)', () => {
  it('makes a note dirty when its tags draft differs, case aside', () => {
    const note = noteRecordFixture({ id: 'note_n', tags: ['home'] })
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader({ note_n: { tags: ['Home'] } }) }).dirty).toBe(false)
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader({ note_n: { tags: ['home', 'garden'] } }) }).dirty).toBe(true)
  })

  it('accepts a picked id of an object that is not loaded, and refuses typed text that was never picked', () => {
    const note = noteRecordFixture({ id: 'note_n', taskId: undefined, projectId: undefined })
    const drafts: Record<string, Record<string, unknown>> = { note_n: { taskId: 'task_t299', projectId: 'project_p298' } }
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader(drafts) })).toEqual({ dirty: true, valid: true })

    // A typed name is unresolved: never matched by name, so the save is refused.
    drafts.note_n = { projectId: 'Project 298' }
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader(drafts) })).toEqual({ dirty: true, valid: false })
    drafts.note_n = { people: ['person_alex'], peopleInput: 'Riley' }
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader(drafts) }).valid).toBe(false)
    drafts.note_n = { people: ['Alex Example'] }
    expect(noteEditorState(note, { noteRecords: [note], draftField: draftsReader(drafts) }).valid).toBe(false)
  })

  it('keeps an unchanged reference valid by id, and refuses parent cycles found in the read model', async () => {
    const root = taskRecordFixture({ id: 'task_root', name: 'Root', projectId: 'project_p299' })
    const child = taskRecordFixture({ id: 'task_child', name: 'Child', parentTaskId: 'task_root' })
    const grandchild = taskRecordFixture({ id: 'task_grandchild', name: 'Grandchild', parentTaskId: 'task_child' })
    const references = await readModelReferenceResolution([...crowd, root, child, grandchild])
    const stateFor = (draft: ReturnType<typeof taskToEditorDraft>) => taskStateOver(root, { taskRecords: [root], references, objectFieldDrafts: {}, taskEditorDraft: () => draft })

    expect(stateFor(taskToEditorDraft(root))).toEqual({ dirty: false, valid: true })
    expect(stateFor({ ...taskToEditorDraft(root), parentTaskId: 'task_t3' }).valid).toBe(true)
    expect(stateFor({ ...taskToEditorDraft(root), parentTaskId: 'task_grandchild' }).valid).toBe(false)
    expect(stateFor({ ...taskToEditorDraft(root), parentTaskId: 'task_root' }).valid).toBe(false)
    expect(stateFor({ ...taskToEditorDraft(root), projectId: 'Project 299' }).valid).toBe(false)
    // No read model: a parent can't be checked, so it is not valid.
    expect(taskStateOver(root, { taskRecords: [root], references: unavailableReferenceResolution(), objectFieldDrafts: {}, taskEditorDraft: () => ({ ...taskToEditorDraft(root), project: '', parentTaskId: 'task_t3' }) }).valid).toBe(false)
  })
})

describe('a task recurrence draft', () => {
  const taskState = (recurrence: string | undefined, draft: string) => {
    const task = taskRecordFixture({ id: 'task_r', ...(recurrence === undefined ? {} : { recurrence }) })
    return taskStateOver(task, {
      taskRecords: [task],
      references: unavailableReferenceResolution(),
      objectFieldDrafts: {},
      taskEditorDraft: (record) => ({ ...taskToEditorDraft(record), recurrence: draft }),
    })
  }

  it('reads as a change on its own, and clean when it holds the saved rule', () => {
    expect(taskState(undefined, 'weekly:mon')).toEqual({ dirty: true, valid: true })
    expect(taskState('weekly:mon', 'weekly:mon')).toEqual({ dirty: false, valid: true })
  })

  it('holds back a rule that does not read, but never a stored one nobody touched', () => {
    expect(taskState(undefined, 'every so often')).toEqual({ dirty: true, valid: false })
    expect(taskState('every so often', 'every so often')).toEqual({ dirty: false, valid: true })
  })
})

describe('object editor states keep untouched references (STORE-4)', () => {
  it('a task with an unindexed project, parent and transcript stays valid with no read model or a lagging one', async () => {
    const task = taskRecordFixture({ id: 'task_edit', name: 'Edit me', projectId: 'project_unindexed', parentTaskId: 'task_unindexed', transcriptId: 'transcript_unindexed' })
    const lagging = await readModelReferenceResolution([projectRecordFixture({ id: 'project_other', name: 'Other' })])
    for (const references of [unavailableReferenceResolution(), lagging]) {
      const state = taskStateOver(task, { taskRecords: [task], references, objectFieldDrafts: {}, taskEditorDraft: () => ({ ...taskToEditorDraft(task), name: 'Edited' }) })
      expect(state).toEqual({ dirty: true, valid: true })
    }
  })

  it('a note with unindexed task, project and transcript stays valid and clean', () => {
    const note = noteRecordFixture({ id: 'note_edit', taskId: 'task_unindexed', projectId: 'project_unindexed', transcriptId: 'transcript_unindexed' })
    const state = noteEditorState(note, { noteRecords: [note], draftField: (_key, _field, fallback) => fallback })
    expect(state).toEqual({ dirty: false, valid: true })
  })
})

describe('card editor state', () => {
  it("a card's tag edit alone is dirty", () => {
    const card = createBlankCardRecord({ id: 'card_tags', front: 'Q', tags: ['a'] })
    const state = (tags: string[]) => cardEditorState(card, { cardRecords: [card], draftField: <T,>(_key: string, field: string, fallback: T): T => (field === 'tags' ? tags as T : fallback) })
    expect(state(['a'])).toEqual({ dirty: false, valid: true })
    expect(state(['a', 'b'])).toEqual({ dirty: true, valid: true })
  })
})
