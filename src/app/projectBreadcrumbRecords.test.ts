import { describe, expect, it } from 'vitest'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import { completeProjectBreadcrumbRecords } from './projectBreadcrumbRecords'
import { projectRecord } from '../test/recordFixtures'

describe('completeProjectBreadcrumbRecords', () => {
  it('keeps a complete in-memory breadcrumb chain without querying SQLite', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })
    const index = await testVaultReadModelOf([
      projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_parent', name: 'From index' }),
      projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_child', name: 'From index child', parentProjectId: parent.id }),
    ])

    const records = completeProjectBreadcrumbRecords(child.id, [child, parent], {
      readModel: testReadModelView(index),
      today: '2026-06-21',
    })

    // The index stores different names; a complete in-memory chain is not replaced from SQL.
    expect(records.map((record) => record.id)).toEqual(['project_child', 'project_parent'])
    expect(records.map((record) => record.name)).toEqual(['Child', 'Parent'])
  })

  it('fetches missing ancestor records by exact id from the read model', async () => {
    const grandparent = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_grandparent', name: 'Grandparent' })
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_parent', name: 'Parent', parentProjectId: grandparent.id })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })
    const index = await testVaultReadModelOf([grandparent, parent, child, projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_unrelated', name: 'Unrelated' })])

    const records = completeProjectBreadcrumbRecords(child.id, [child], { readModel: testReadModelView(index), today: '2026-06-21' })

    expect(records.map((record) => record.id)).toEqual(['project_child', 'project_parent', 'project_grandparent'])
    expect(records[2]).toMatchObject({ name: 'Grandparent' })
  })

  it('fetches the linked project itself when the caller only has an id', async () => {
    const parent = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_parent', name: 'Parent' })
    const child = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_child', name: 'Child', parentProjectId: parent.id })
    const index = await testVaultReadModelOf([parent, child])

    const records = completeProjectBreadcrumbRecords(child.id, [], { readModel: testReadModelView(index), today: '2026-06-21' })

    expect(records.map((record) => record.id)).toEqual(['project_child', 'project_parent'])
  })

  it('does not loop forever on project parent cycles', () => {
    const first = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_first', name: 'First', parentProjectId: 'project_second' })
    const second = projectRecord({ description: '', members: [], createdAt: '2026-06-21T12:00:00.000Z', updatedAt: '2026-06-21T12:00:00.000Z', id: 'project_second', name: 'Second', parentProjectId: 'project_first' })

    const records = completeProjectBreadcrumbRecords(first.id, [first, second], {
      readModel: null,
    })

    expect(records.map((record) => record.id)).toEqual(['project_first', 'project_second'])
  })
})


