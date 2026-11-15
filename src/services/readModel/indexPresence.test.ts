import { describe, expect, it } from 'vitest'
import { taskRecordFixture } from '../../test/recordFixtures'
import { indexHasObject, indexHasObjectInView } from './indexPresence'
import { nodeTestIndex } from '../../test/readModelTestDb'
import { fakeReadModelReader, fakeReadModelView, testReadModelReader, testReadModelView } from '../../test/readModelTestClient'

function indexWithTasks() {
  const index = nodeTestIndex()
  index.indexWorkspaceDelta({ root: '', objects: [taskRecordFixture({ id: 'task_here' }), taskRecordFixture({ id: 'task_archived', archived: true })] })
  return index
}

describe('indexHasObject (READ-2)', () => {
  it('answers true or false from the real index, archived included', async () => {
    const reader = testReadModelReader(indexWithTasks())
    expect(await indexHasObject(reader, 'task', 'task_here')).toBe(true)
    expect(await indexHasObject(reader, 'task', 'task_archived')).toBe(true)
    expect(await indexHasObject(reader, 'task', 'task_absent')).toBe(false)
    expect(await indexHasObject(reader, 'note', 'task_here')).toBe(false)
  })

  it('is null (unknown) without a read model, or when the read is unavailable or fails', async () => {
    expect(await indexHasObject(null, 'task', 'task_here')).toBeNull()
    expect(await indexHasObject(undefined, 'task', 'task_here')).toBeNull()
    expect(await indexHasObject(testReadModelReader(null), 'task', 'task_here')).toBeNull()
    expect(await indexHasObject(fakeReadModelReader({}), 'task', 'task_here')).toBeNull()
    expect(await indexHasObject(fakeReadModelReader({ existingObjectIds: () => { throw new Error('db closed') } }), 'task', 'task_here')).toBeNull()
  })
})

describe('indexHasObjectInView (READ-2)', () => {
  it('answers true or false from the real index, archived included', () => {
    const view = testReadModelView(indexWithTasks())
    expect(indexHasObjectInView(view, 'task', 'task_here')).toBe(true)
    expect(indexHasObjectInView(view, 'task', 'task_archived')).toBe(true)
    expect(indexHasObjectInView(view, 'task', 'task_absent')).toBe(false)
    expect(indexHasObjectInView(view, 'note', 'task_here')).toBe(false)
  })

  it('is null (unknown) without a view, while the answer is loading, or when the read fails', () => {
    expect(indexHasObjectInView(null, 'task', 'task_here')).toBeNull()
    expect(indexHasObjectInView(testReadModelView(null), 'task', 'task_here')).toBeNull()
    // No handler: the answer has not arrived yet.
    expect(indexHasObjectInView(fakeReadModelView({}), 'task', 'task_here')).toBeNull()
    expect(indexHasObjectInView(fakeReadModelView({ existingObjectIds: () => { throw new Error('db closed') } }), 'task', 'task_here')).toBeNull()
  })
})
