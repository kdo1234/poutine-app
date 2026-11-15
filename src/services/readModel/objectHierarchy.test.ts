import { describe, expect, it } from 'vitest'
import { projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import type { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { queryObjectAncestorIds, queryObjectDescendantIds, selfParentColumn } from './objectHierarchy'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'

async function indexWith(objects: Parameters<Awaited<ReturnType<typeof createSqliteIndex>>['indexWorkspaceDelta']>[0]['objects']) {
  const index = nodeTestIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return index
}

describe('read-model object hierarchy', () => {
  it('takes the parent column from the schema (the field that references its own kind)', () => {
    expect(selfParentColumn('task')).toBe('parentTaskId')
    expect(selfParentColumn('project')).toBe('parentProjectId')
    expect(selfParentColumn('note')).toBeNull()
    expect(selfParentColumn('chat')).toBeNull()
  })

  it('walks ancestors and descendants over the whole vault, archived included', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => taskRecordFixture({ id: `task_c${position}`, name: `Crowd ${position}` }))
    const index = await indexWith([
      ...crowd,
      taskRecordFixture({ id: 'task_root', name: 'Root' }),
      taskRecordFixture({ id: 'task_mid', name: 'Mid', parentTaskId: 'task_root' }),
      taskRecordFixture({ id: 'task_leaf', name: 'Leaf', parentTaskId: 'task_mid', archived: true }),
      taskRecordFixture({ id: 'task_sibling', name: 'Sibling', parentTaskId: 'task_root' }),
      projectRecordFixture({ id: 'project_a', name: 'A' }),
      projectRecordFixture({ id: 'project_b', name: 'B', parentProjectId: 'project_a' }),
    ])

    expect(queryObjectAncestorIds(testReadModelDb(index), 'task', 'task_leaf')).toEqual(['task_mid', 'task_root'])
    expect(queryObjectAncestorIds(testReadModelDb(index), 'task', 'task_root')).toEqual([])
    expect(queryObjectDescendantIds(testReadModelDb(index), 'task', 'task_root')).toEqual(['task_leaf', 'task_mid', 'task_sibling'])
    expect(queryObjectDescendantIds(testReadModelDb(index), 'task', 'task_c1')).toEqual([])
    expect(queryObjectAncestorIds(testReadModelDb(index), 'project', 'project_b')).toEqual(['project_a'])
    expect(queryObjectDescendantIds(testReadModelDb(index), 'project', 'project_a')).toEqual(['project_b'])
    expect(queryObjectAncestorIds(testReadModelDb(index), 'note', 'note_x')).toEqual([])
  })

  it('stops on a cycle that synced files can produce', async () => {
    const index = await indexWith([
      taskRecordFixture({ id: 'task_x', parentTaskId: 'task_y' }),
      taskRecordFixture({ id: 'task_y', parentTaskId: 'task_z' }),
      taskRecordFixture({ id: 'task_z', parentTaskId: 'task_x' }),
    ])

    expect(queryObjectAncestorIds(testReadModelDb(index), 'task', 'task_x')).toEqual(['task_y', 'task_z'])
    expect(queryObjectDescendantIds(testReadModelDb(index), 'task', 'task_x')).toEqual(['task_y', 'task_z'])
    expect(queryObjectDescendantIds(testReadModelDb(index), 'task', 'task_x')).not.toContain('task_x')
  })
})
