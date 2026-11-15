import { describe, expect, it } from 'vitest'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import { projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { objectSummaryForIdFromReadModel } from './objectSummaryReadModel'

describe('object summary read-model lookup', () => {
  it('loads object summaries by kind and id from a real read model', async () => {
    const index = await testVaultReadModelOf([
      taskRecordFixture({ id: 'task_current', name: 'Task title', assignees: ['person_alex'], dueDate: '2026-06-10', urgent: true, sequence: 3, projectId: 'project_launch', pinned: true }),
      taskRecordFixture({ id: 'task_other', name: 'Other task' }),
    ])

    expect(objectSummaryForIdFromReadModel(testReadModelView(index), 'task', 'task_current', '2026-06-27')).toMatchObject({
      kind: 'task',
      id: 'task_current',
      name: 'Task title',
      assignees: ['person_alex'],
      projectId: 'project_launch',
      pinned: true,
    })
  })

  it('flattens related read-model arrays for summary-compatible shapes', async () => {
    const index = await testVaultReadModelOf([
      projectRecordFixture({ id: 'project_current', name: 'Project title', ownerId: 'person_owner', members: ['person_alex', 'person_grace'] }),
    ])

    expect(objectSummaryForIdFromReadModel(testReadModelView(index), 'project', 'project_current', '2026-06-27')).toMatchObject({
      kind: 'project',
      id: 'project_current',
      name: 'Project title',
      members: ['person_alex', 'person_grace'],
    })
  })

  it('returns null for unavailable, blank, or missing summary lookups', async () => {
    const index = await testVaultReadModelOf([taskRecordFixture({ id: 'task_current' })])

    expect(objectSummaryForIdFromReadModel(null, 'task', 'task_current', '2026-06-27')).toBeNull()
    expect(objectSummaryForIdFromReadModel(testReadModelView(index), 'task', '', '2026-06-27')).toBeNull()
    expect(objectSummaryForIdFromReadModel(testReadModelView(index), 'task', 'task_missing', '2026-06-27')).toBeNull()
  })
})
