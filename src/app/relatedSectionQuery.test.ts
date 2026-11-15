import { describe, expect, it } from 'vitest'
import type { ObjectKind } from '../domain/types'
import { relatedNoteListFilters, relatedProjectListFilters, relatedTaskListFilters } from './relatedListFilters'
import { queryRelatedSections, type RelatedSectionQuery } from './relatedSectionQuery'
import { queryObjectReadModelListRows, type ObjectReadModelListQueryResult } from './readModelListRows'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { testReadModelView } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { at } from '../test/at';

function queryRows(kind: ObjectKind): RelatedSectionQuery['queryRows'] {
  return (readModel, input) => queryObjectReadModelListRows(readModel, input, {
    kind,
    ...(input.today ? { today: input.today } : {}),
    ...(input.currentUserId ? { currentUserId: input.currentUserId } : {}),
  }) as ObjectReadModelListQueryResult<ObjectKind>
}

const today = '2026-07-01'

describe('queryRelatedSections', () => {
  it('applies assignee, project, parent, reorder and list limit in one call', async () => {
    const index = await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_mine', name: 'Mine open', assignees: ['person_alex'] }),
      taskRecordFixture({ id: 'task_mine_two', name: 'Mine also', assignees: ['person_alex'] }),
      taskRecordFixture({ id: 'task_other', name: 'Other open', assignees: ['person_other'] }),
      taskRecordFixture({ id: 'task_child', name: 'Child open', parentTaskId: 'task_parent', projectId: 'project_current' }),
      taskRecordFixture({ id: 'task_in_project', name: 'Project open', projectId: 'project_current' }),
      projectRecordFixture({ id: 'project_child', name: 'Child', parentProjectId: 'project_current' }),
      projectRecordFixture({ id: 'project_away', name: 'Away', parentProjectId: 'project_other' }),
      noteRecordFixture({ id: 'note_mine', body: 'Memo for Alex', people: ['person_alex'] }),
      noteRecordFixture({ id: 'note_away', body: 'Memo elsewhere', people: ['person_other'] }),
    ])
    const readModel = testReadModelView(index)
    const taskFilters = relatedTaskListFilters({}, 'parent')
    const sections: RelatedSectionQuery[] = [
      {
        relatedKind: 'task',
        search: '',
        filters: taskFilters,
        link: { assigneeId: 'person_alex' },
        limit: 1,
        today,
        reorderContext: { kind: 'project', id: 'project_current' },
        queryRows: queryRows('task'),
      },
      {
        relatedKind: 'task',
        search: '',
        filters: taskFilters,
        link: { projectId: 'project_current' },
        limit: 10,
        today,
        queryRows: queryRows('task'),
      },
      {
        relatedKind: 'project',
        search: '',
        filters: relatedProjectListFilters({}, 'parent'),
        link: { parentProjectId: 'project_current' },
        limit: 10,
        today,
        queryRows: queryRows('project'),
      },
      {
        relatedKind: 'task',
        search: 'child',
        filters: taskFilters,
        link: { parentTaskId: 'task_parent' },
        limit: 10,
        today,
        reorderContext: { kind: 'parentTask', id: 'task_parent' },
        queryRows: queryRows('task'),
      },
      {
        relatedKind: 'note',
        search: 'alex',
        filters: relatedNoteListFilters({}, 'parent'),
        link: { personId: 'person_alex' },
        limit: 10,
        reorderTaskId: 'task_parent',
        queryRows: queryRows('note'),
      },
      {
        relatedKind: 'task',
        search: '',
        filters: taskFilters,
        link: null,
        limit: 10,
        today,
        reorderTaskId: 'unsaved',
        queryRows: queryRows('task'),
      },
    ]

    const lists = queryRelatedSections(readModel, sections)

    expect(at(lists, 0).records).toHaveLength(1)
    expect(['task_mine', 'task_mine_two']).toContain(at(lists, 0).records[0]?.id)
    expect(at(lists, 0).total).toBe(2)
    expect(at(lists, 0).rows).toHaveLength(1)
    expect(at(lists, 0).reorderContext).toEqual({ kind: 'project', id: 'project_current' })
    expect(at(lists, 1).records.map((record) => record.id).sort()).toEqual(['task_child', 'task_in_project'])
    expect(at(lists, 2).records.map((record) => record.id)).toEqual(['project_child'])
    expect(at(lists, 3).records.map((record) => record.id)).toEqual(['task_child'])
    expect(at(lists, 3).total).toBe(1)
    expect(at(lists, 3).reorderContext).toEqual({ kind: 'parentTask', id: 'task_parent' })
    expect(at(lists, 4).records.map((record) => record.id)).toEqual(['note_mine'])
    expect(at(lists, 4).total).toBe(1)
    expect(at(lists, 4).reorderTaskId).toBe('task_parent')
    expect(lists[5]).toMatchObject({ records: [], total: 0, settled: false, reorderTaskId: 'unsaved' })
  })
})
