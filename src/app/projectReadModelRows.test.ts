// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultProjectListFilters } from '../domain/objectListConfig'
import type { ListQueryInput, ProjectListRow } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { queryProjectReadModelRows } from './projectReadModelRows'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'

describe('project read-model row adapter', () => {
  it('returns empty-with-error when the project read model is unavailable', () => {
    const result = queryProjectReadModelRows(null, { today: '2026-06-27', limit: 25 })

    expect(result.rows).toEqual([])
    expect(result.totalCount).toBe(0)
    expect(result.page).toEqual({ limit: 25, offset: 0 })
    expect(result.error).toBe(readModelUnavailableMessage)
  })

  it('delegates project filters, search, sort, and pagination to the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy()

    queryProjectReadModelRows(readModelQuerySource(queryListRows), {
      search: 'alpha',
      filters: {
        ...defaultProjectListFilters,
        sort: 'activity',
        direction: 'desc',
        personId: 'person_riley',
        hasOpenTasks: 'yes',
        hasOverdueTasks: 'yes',
      },
      extraFilters: { parentProjectId: 'project_parent' },
      today: '2026-06-27',
      limit: 25,
      offset: 50,
    })

    expect(queryListRows).toHaveBeenCalledWith({
      kind: 'project',
      search: 'alpha',
      filters: expect.objectContaining({
        archive: 'active',
        personId: 'person_riley',
        hasOpenTasks: 'yes',
        hasOverdueTasks: 'yes',
        parentProjectId: 'project_parent',
        today: '2026-06-27',
      }),
      sort: [{ field: 'activity', direction: 'desc' }],
      page: { limit: 25, offset: 50 },
    })
  })

  it('hydrates a project record by id through the SQL read model', () => {
    const queryListRows = readModelQueryListRowsSpy((input) => (
      readModelListResult(input as ListQueryInput<'project'>, [{
        kind: 'project',
        id: 'project_current',
        title: 'Current',
        name: 'Current',
        description: 'Indexed description',
        favorite: true,
        ownerId: 'person_owner',
        owner: { id: 'person_owner', name: 'Owner', exists: true },
        members: [{ id: 'person_member', name: 'Member', exists: true }],
        parentProjectId: 'project_parent',
        parentProject: { id: 'project_parent', name: 'Parent', exists: true },
        createdAt: '2026-06-05T12:00:00.000Z',
        updatedAt: '2026-06-05T12:10:00.000Z',
        path: 'project/project_current.toml',
        pinned: true,
        archived: true,
        fields: { system: true },
      } as ProjectListRow]) as never
    ))

    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'project',
      id: 'project_current',
      today: '2026-06-27',
    })).toMatchObject({
      id: 'project_current',
      name: 'Current',
      description: 'Indexed description',
      favorite: true,
      ownerId: 'person_owner',
      members: ['person_member'],
      parentProjectId: 'project_parent',
      system: true,
      pinned: true,
      archived: true,
    })
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'project',
      search: '',
      filters: expect.objectContaining({
        id: 'project_current',
        archive: 'withArchived',
        today: '2026-06-27',
      }),
      page: { limit: 1, offset: 0 },
    }))
    expect(objectRecordForIdFromReadModel(null, {
      kind: 'project',
      id: 'project_current',
      today: '2026-06-27',
    })).toBeNull()
    expect(objectRecordForIdFromReadModel(readModelQuerySource(queryListRows), {
      kind: 'project',
      id: '',
      today: '2026-06-27',
    })).toBeNull()
  })
})
