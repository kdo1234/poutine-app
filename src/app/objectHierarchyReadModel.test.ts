// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fakeReadModelView, testReadModelView } from '../test/readModelTestClient'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { taskRecordFixture } from '../test/recordFixtures'
import { blockedParentIdsFromReadModel, parentAssignmentCheck } from './objectHierarchyReadModel'

describe('parent cycle checks from the read model', () => {
  it('blocks the object itself and everything below it, beyond any loaded list', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        taskRecordFixture({ id: 'task_root', name: 'Root' }),
        taskRecordFixture({ id: 'task_mid', name: 'Mid', parentTaskId: 'task_root' }),
        taskRecordFixture({ id: 'task_leaf', name: 'Leaf', parentTaskId: 'task_mid' }),
        taskRecordFixture({ id: 'task_other', name: 'Other' }),
      ],
    })
    const view = testReadModelView(index)

    expect(parentAssignmentCheck(view, 'task', 'task_root', 'task_leaf')).toBe('cycle')
    expect(parentAssignmentCheck(view, 'task', 'task_root', 'task_root')).toBe('cycle')
    expect(parentAssignmentCheck(view, 'task', 'task_leaf', 'task_root')).toBe('ok')
    expect(parentAssignmentCheck(view, 'task', 'task_root', 'task_other')).toBe('ok')
    expect(parentAssignmentCheck(view, 'task', 'task_root', '')).toBe('ok')
    expect([...(blockedParentIdsFromReadModel(view, 'task', 'task_root') ?? [])].sort()).toEqual(['task_leaf', 'task_mid', 'task_root'])
  })

  it('is unknown without a read model (callers block the change)', () => {
    expect(parentAssignmentCheck(null, 'task', 'task_root', 'task_leaf')).toBe('unknown')
    expect(parentAssignmentCheck(fakeReadModelView({ objectAncestorIds: () => { throw new Error('closed') } }), 'task', 'task_root', 'task_leaf')).toBe('unknown')
    expect(parentAssignmentCheck(null, 'task', 'task_root', 'task_root')).toBe('cycle')
    expect(blockedParentIdsFromReadModel(null, 'task', 'task_root')).toBeNull()
  })
})
