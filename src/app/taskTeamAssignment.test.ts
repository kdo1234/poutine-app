import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { describe, expect, it } from 'vitest'
import type { TaskRecord } from '../domain/types'
import { taskEditorDraftFromField, taskToEditorDraft } from './appHelpers'
import { taskClaimDraftPatch } from './taskTeamAssignment'
import { taskEditorState } from '../domain/objectEditorState'
import type { TaskEditorDraft } from './types'

type TaskStateDeps = Omit<Parameters<typeof taskEditorState>[1], 'draftField'>
/** The task's draft stub, read back through the draft reader the change check uses. */
function taskStateOver(task: TaskRecord, deps: TaskStateDeps) {
  const draft = deps.taskEditorDraft(task) as unknown as Record<string, unknown>
  return taskEditorState(task, { ...deps, draftField: (_key, field, fallback) => (field in draft ? draft[field] : fallback) as never })
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Ship release',
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-09-20T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    ...overrides,
  })
}

describe('task team assignment drafts', () => {
  it('carries owning teams through the editor draft only when present', () => {
    expect(taskToEditorDraft(task()).assigneeTeams).toEqual([])
    expect(taskToEditorDraft(task({ assigneeTeams: ['team_eng'] })).assigneeTeams).toEqual(['team_eng'])
    const drafts: Record<string, unknown> = { assigneeTeams: ['team_eng', 'team_ops'] }
    expect(taskEditorDraftFromField(task(), (_id, key, fallback) => key in drafts ? drafts[key] : fallback).assigneeTeams).toEqual(['team_eng', 'team_ops'])
  })

  it('Claim adds the current user to the assignees and keeps the team', () => {
    const draft = taskToEditorDraft(task({ assigneeTeams: ['team_eng'], assignees: ['person_bo'] }))
    expect(taskClaimDraftPatch(draft, 'person_me')).toEqual({ assignees: ['person_bo', 'person_me'] })
    expect(taskClaimDraftPatch({ ...draft, assignees: ['person_me'] }, 'person_me')).toBeNull()
    expect(taskClaimDraftPatch(taskToEditorDraft(task()), 'person_me')).toBeNull()
    expect(taskClaimDraftPatch(draft, '')).toBeNull()
  })
})

describe('task editor state with owning teams', () => {
  const stateFor = (record: TaskRecord, draft: TaskEditorDraft) => taskStateOver(record, {
    taskRecords: [record], references: unavailableReferenceResolution(), objectFieldDrafts: {},
    taskEditorDraft: () => draft,
  })

  it('is dirty when the teams change and valid only with team ids', () => {
    const record = task({ assigneeTeams: ['team_eng'] })
    expect(stateFor(record, taskToEditorDraft(record)).dirty).toBe(false)
    expect(stateFor(record, { ...taskToEditorDraft(record), assigneeTeams: ['team_eng', 'team_ops'] })).toEqual({ dirty: true, valid: true })
    expect(stateFor(record, { ...taskToEditorDraft(record), assigneeTeams: ['person_bo'] }).valid).toBe(false)
  })
})
