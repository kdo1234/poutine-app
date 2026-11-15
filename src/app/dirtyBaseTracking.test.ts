import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { dirtyBaseChangesForIncomingObjects, objectHasDirtyDraft } from './dirtyBaseTracking'
import type { PersonRecord, ProjectRecord, TaskRecord } from '../domain/types'

describe('dirtyBaseTracking', () => {
  const task: TaskRecord = recordWithDefaults('task', {
    id: 'task_alpha',
    name: 'Alpha',
    status: 'new',
    assignees: [],
    dueDate: '',
    urgent: false,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  })

  it('marks a changed incoming full object when the current object has a dirty draft', () => {
    expect(dirtyBaseChangesForIncomingObjects({
      currentObjects: [task],
      incomingObjects: [{ ...task, name: 'External rename', updatedAt: '2026-06-01T00:01:00.000Z' }],
      draftFieldsByKey: { [task.id]: { name: 'Local draft' } },
      vaultPath: '/vault',
    })).toEqual([{ objectId: task.id, kind: 'task' }])
  })

  it('does not mark clean panels or equivalent incoming objects', () => {
    expect(dirtyBaseChangesForIncomingObjects({
      currentObjects: [task],
      incomingObjects: [{ ...task, name: 'External rename' }],
      draftFieldsByKey: {},
      vaultPath: '/vault',
    })).toEqual([])
    expect(dirtyBaseChangesForIncomingObjects({
      currentObjects: [task],
      incomingObjects: [task],
      draftFieldsByKey: { [task.id]: { name: 'Local draft' } },
      vaultPath: '/vault',
    })).toEqual([])
  })

  it('keys person and project drafts by object id, never by name (APP-2)', () => {
    const person: PersonRecord = recordWithDefaults('person', {
      id: 'person_alex',
      firstName: 'Alex',
      lastName: 'Example',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    })
    const project: ProjectRecord = recordWithDefaults('project', {
      id: 'project_alpha',
      name: 'Alpha',
      description: '',
      members: [],
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    })
    // Person drafts are keyed by id: a same-name person's draft never marks this one dirty.
    expect(objectHasDirtyDraft(person, { person_alex: { firstName: 'Local' } }, '/vault')).toBe(true)
    expect(objectHasDirtyDraft(person, { 'Alex Example': { firstName: 'Other Alex' } }, '/vault')).toBe(false)
    expect(objectHasDirtyDraft(project, { project_alpha: { description: 'Local' } }, '/vault')).toBe(true)
    expect(objectHasDirtyDraft(project, { Alpha: { description: 'Other Alpha' } }, '/vault')).toBe(false)
  })
})
