// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { noteRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { nextNoteSequenceInTask, nextNoteSequenceInTaskFromView, nextTaskSequenceInContext, nextTaskSequenceInContextFromView, notesInTask, tasksInOrderContext } from './objectSequenceReadModel'
import { fakeReadModelReader, fakeReadModelView, testReadModelReader, testReadModelView } from '../test/readModelTestClient'

describe('next sequence from the read model', () => {
  it('counts every task in the context, not just the loaded ones', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        taskRecordFixture({ id: 'task_loaded', projectId: 'project_x', sequence: 2 }),
        taskRecordFixture({ id: 'task_unloaded', projectId: 'project_x', sequence: 30 }),
        taskRecordFixture({ id: 'task_child', parentTaskId: 'task_loaded', sequence: 7 }),
        taskRecordFixture({ id: 'task_elsewhere', projectId: 'project_y', sequence: 99 }),
      ],
    })
    const loaded = [taskRecordFixture({ id: 'task_loaded', projectId: 'project_x', sequence: 2 })]
    const readModel = testReadModelReader(index)

    expect(await nextTaskSequenceInContext(readModel, { kind: 'project', id: 'project_x' }, loaded)).toBe(31)
    expect(await nextTaskSequenceInContext(readModel, { kind: 'project', id: 'project_x' }, loaded, 'task_unloaded')).toBe(3)
    expect(await nextTaskSequenceInContext(readModel, { kind: 'parentTask', id: 'task_loaded' }, loaded)).toBe(8)
    expect(await nextTaskSequenceInContext(readModel, { kind: 'project', id: 'project_empty' }, [])).toBe(1)
    // The render-time form over a view that has the answers.
    expect(nextTaskSequenceInContextFromView(testReadModelView(index), { kind: 'project', id: 'project_x' }, loaded)).toBe(31)
  })

  it('also counts a loaded object the index has not caught up with yet', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [noteRecordFixture({ id: 'note_a', taskId: 'task_t', sequence: 4 })] })
    const loaded = [noteRecordFixture({ id: 'note_just_saved', taskId: 'task_t', sequence: 5 })]
    expect(await nextNoteSequenceInTask(testReadModelReader(index), 'task_t', loaded)).toBe(6)
    expect(nextNoteSequenceInTaskFromView(testReadModelView(index), 'task_t', loaded)).toBe(6)
  })

  it('falls back to the loaded records when the read model cannot answer', async () => {
    const loaded = [taskRecordFixture({ id: 'task_a', projectId: 'project_x', sequence: 4 })]
    expect(await nextTaskSequenceInContext(null, { kind: 'project', id: 'project_x' }, loaded)).toBe(5)
    const broken = fakeReadModelReader({ maxColumnValue: () => { throw new Error('closed') } })
    expect(await nextTaskSequenceInContext(broken, { kind: 'project', id: 'project_x' }, loaded)).toBe(5)
    expect(nextTaskSequenceInContextFromView(fakeReadModelView({}), { kind: 'project', id: 'project_x' }, loaded)).toBe(5)
  })
})

describe('an order context\'s siblings from the read model (READ-1)', () => {
  it('lists every task of the context and every note of a task, the loaded ones fresher', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        taskRecordFixture({ id: 'task_loaded', projectId: 'project_x', sequence: 2, name: 'Indexed name' }),
        taskRecordFixture({ id: 'task_unloaded', projectId: 'project_x', sequence: 30 }),
        taskRecordFixture({ id: 'task_elsewhere', projectId: 'project_y', sequence: 99 }),
        noteRecordFixture({ id: 'note_unloaded', taskId: 'task_loaded', sequence: 4 }),
        noteRecordFixture({ id: 'note_other', taskId: 'task_unloaded', sequence: 1 }),
      ],
    })
    const loaded = [taskRecordFixture({ id: 'task_loaded', projectId: 'project_x', sequence: 2, name: 'Unsaved name' })]

    const view = testReadModelView(index)
    const tasks = tasksInOrderContext(view, { kind: 'project', id: 'project_x' }, loaded)
    expect(tasks.map((task) => task.id).sort()).toEqual(['task_loaded', 'task_unloaded'])
    expect(tasks.find((task) => task.id === 'task_loaded')?.name).toBe('Unsaved name')
    expect(notesInTask(view, 'task_loaded', []).map((note) => note.id)).toEqual(['note_unloaded'])
  })
})
