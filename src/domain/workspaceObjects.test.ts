import { objectKinds } from './objectKindConfig'
import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import type { WorkspaceObject } from './types'
import { indexById, recordsByKind } from './workspaceObjects'

const task = (id: string) => recordWithDefaults('task', { id, name: id, status: 'open', assignees: [], urgent: false, createdAt: '', updatedAt: '' })

describe('workspace object helpers', () => {
  it('groups records by object id prefix', () => {
    const objects = [
      recordWithDefaults('person', { id: 'person_riley', firstName: 'Riley', lastName: '', createdAt: '', updatedAt: '' }),
      recordWithDefaults('project', { id: 'project_app', name: 'App', description: '', members: [], createdAt: '', updatedAt: '' }),
      recordWithDefaults('task', { id: 'task_review', name: 'Review', status: 'open', assignees: [], urgent: false, createdAt: '', updatedAt: '' }),
      recordWithDefaults('note', { id: 'note_review', body: 'Note', people: [], createdAt: '', updatedAt: '' }),
      { id: 'transcript_260519_0700', name: 'Transcript', date: '2026-05-19', participants: [], transcript: '', taskSuggestions: [], createdAt: '', updatedAt: '' },
      recordWithDefaults('paper', { id: 'paper_00000001', date: '2026-05-19', name: 'Paper', participants: [], rows: [], createdAt: '', updatedAt: '' }),
    ] satisfies WorkspaceObject[]

    const groups = recordsByKind(objects)

    expect(groups.person).toHaveLength(1)
    expect(groups.project).toHaveLength(1)
    expect(groups.task).toHaveLength(1)
    expect(groups.note).toHaveLength(1)
    expect(groups.transcript).toHaveLength(1)
    expect(groups.paper).toHaveLength(1)
  })

  it('recordsByKind groups by the kind of the id, keeping order', () => {
    const objects = [task('task_b'), recordWithDefaults('note', { id: 'note_a', body: 'A', people: [], createdAt: '', updatedAt: '' }), task('task_a')] satisfies WorkspaceObject[]
    expect(recordsByKind(objects).task.map((task) => task.id)).toEqual(['task_b', 'task_a'])
  })

  it('recordsByKind drops an object whose id has no kind', () => {
    const objects = [{ ...task('task_z'), id: 'zzz_unknown' }, task('task_a')] satisfies WorkspaceObject[]
    const grouped = recordsByKind(objects)
    expect(Object.values(grouped).flat()).toHaveLength(1)
  })

  it('every kind has an array', () => {
    const grouped = recordsByKind([])
    expect(Object.keys(grouped).sort()).toEqual([...objectKinds].sort())
    expect(Object.values(grouped).every((list) => Array.isArray(list) && list.length === 0)).toBe(true)
  })

  it('indexes records by id', () => {
    const records = [
      { id: 'task_one', title: 'One' },
      { id: 'task_two', title: 'Two' },
    ]

    expect(indexById(records).get('task_two')).toEqual({ id: 'task_two', title: 'Two' })
  })
})
