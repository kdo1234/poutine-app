import { recordWithDefaults } from '../domain/newRecord'
import type { DragEvent } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTask } from '../domain/markdown'
import type { NoteRecord, ObjectKind, ProjectRecord, TaskRecord } from '../domain/types'
import { useObjectDragAndDrop, type UseObjectDragAndDropDeps } from './useObjectDragAndDrop'
import { readModelReferenceResolution, unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { testReadModelReader } from '../test/readModelTestClient'
import type { WorkspaceObject } from '../domain/types'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { markPartialRowRecord } from '../services/readModel/partialRowRecords'
import { okReport, dragDropFailedReport } from '../test/recordFixtures'
import { at } from '../test/at';

/** A reader over a real read model holding `objects` (what a drop re-checks through). */
/** The notices the drop published: a drop that saved nothing says so (Z6, UI-4). */
let noticeTray: { result: { current: ReturnType<typeof useAppNotices> } }
function publishedNotices() {
  return noticeTray.result.current.map((notice) => ({ title: notice.title, message: notice.message }))
}

async function readerOf(objects: WorkspaceObject[]) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return testReadModelReader(index)
}

function project(id: string, name: string, patch: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordWithDefaults('project', {
    id,
    name,
    description: '',
    members: [],
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
    archived: false,
    ...patch,
  })
}

function note(id: string, sequence: number): NoteRecord {
  return recordWithDefaults('note', {
    id,
    body: id,
    people: [],
    taskId: 'task_parent',
    sequence,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false,
    archived: false,
  })
}

function eventWithDragData(value: string) {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer: {
      getData: vi.fn(() => value),
      dropEffect: 'move',
    },
    clientY: 0,
    currentTarget: {
      getBoundingClientRect: () => ({ top: 0, height: 100 }),
    },
  } as unknown as React.DragEvent<HTMLButtonElement>
}

function startEvent() {
  return { dataTransfer: { setData: vi.fn(), effectAllowed: '' } } as unknown as React.DragEvent<HTMLButtonElement>
}

/** The objects a drag reads from their files (resolveWorkspaceObject). */
function filesOf(objects: WorkspaceObject[]): UseObjectDragAndDropDeps['resolveWorkspaceObject'] {
  return vi.fn(async (_kind, id) => objects.find((item) => item.id === id) ?? null)
}

function deps(overrides: Partial<UseObjectDragAndDropDeps> = {}): UseObjectDragAndDropDeps {
  const sourceTask = createTask('source', { id: 'task_source', projectId: 'project_one' })
  const targetTask = createTask('target', { id: 'task_target', projectId: 'project_one' })
  const sourceProject = project('project_source', 'Source')
  const targetProject = project('project_target', 'Target')
  const sourceNote = note('note_source', 1)
  const targetNote = note('note_target', 2)
  const tasks = [sourceTask, targetTask]
  const projectRecords = [sourceProject, targetProject]
  const noteRecords = [sourceNote, targetNote]
  return {
    workspaceReady: true,
    references: unavailableReferenceResolution(),
    readModel: testReadModelReader(null),
    objectFieldDrafts: {},
    clearOpenPanelMenuTimer: vi.fn(),
    taskMatchesOrderContext: (task, context) => context.kind === 'project' && task.projectId === context.id,
    sameTaskOrderContext: (left, right) => left.kind === right.kind && left.id === right.id,
    tasksForOrderContext: () => tasks,
    notesForTaskInSequence: () => noteRecords,
    resolveWorkspaceObject: vi.fn(async (kind, id) => {
      if (kind === 'project') return projectRecords.find((item) => item.id === id) ?? null
      if (kind === 'task') return tasks.find((item) => item.id === id) ?? null
      if (kind === 'note') return noteRecords.find((item) => item.id === id) ?? null
      return null
    }),
    saveManyObjectMutations: vi.fn(async () => okReport()),
    patchDraft: vi.fn(),
    vaultPath: '',
    ...overrides,
  }
}

describe('useObjectDragAndDrop', () => {
  beforeEach(() => {
    resetAppNoticesForTest()
    noticeTray = renderHook(() => useAppNotices())
  })

  it('refuses to reparent onto a descendant found in the read model, and refuses when it cannot check', async () => {
    const root = createTask('root', { id: 'task_root', projectId: 'project_one' })
    const child = createTask('child', { id: 'task_child', projectId: 'project_one', parentTaskId: 'task_root' })
    const grandchild = createTask('grandchild', { id: 'task_grandchild', projectId: 'project_one', parentTaskId: 'task_child' })
    const other = createTask('other', { id: 'task_other', projectId: 'project_one' })
    // The dragged task is read from its file; the hierarchy below it is in the read model.
    const files = filesOf([root, grandchild, other])
    const references = await readModelReferenceResolution([root, child, grandchild, other])
    const dropEffect = async (hookDeps: Partial<UseObjectDragAndDropDeps>, source: string, target: string) => {
      const { result } = renderHook(() => useObjectDragAndDrop(deps({ resolveWorkspaceObject: files, ...hookDeps })))
      act(() => result.current.beginTaskRowDrag(startEvent(), source, source))
      await act(async () => { await Promise.resolve() })
      const event = eventWithDragData(source)
      act(() => result.current.dragTaskOverTask(event, target))
      return event.dataTransfer.dropEffect
    }
    expect(await dropEffect({ references }, root.id, grandchild.id)).toBe('none')
    expect(await dropEffect({ references }, root.id, other.id)).toBe('move')
    expect(await dropEffect({ references: unavailableReferenceResolution() }, root.id, other.id)).toBe('none')
  })

  it('drags any task of the vault: the dragged task is read from its file, never looked up in a capped page (READ-1)', async () => {
    // Neither task is loaded, nor in any page of records the window holds.
    const far = createTask('far down the list', { id: 'task_far', projectId: 'project_one' })
    const target = createTask('target', { id: 'task_target_far', projectId: 'project_one' })
    let readFile: (object: WorkspaceObject | null) => void = () => undefined
    const resolveWorkspaceObject = vi.fn(() => new Promise<WorkspaceObject | null>((resolve) => { readFile = resolve }))
    const references = await readModelReferenceResolution([far, target])
    const { result } = renderHook(() => useObjectDragAndDrop(deps({ references, resolveWorkspaceObject })))
    const over = () => {
      const event = eventWithDragData(far.id)
      act(() => result.current.dragTaskOverTask(event, target.id))
      return event.dataTransfer.dropEffect
    }

    act(() => result.current.beginTaskRowDrag(startEvent(), far.id, far.name))
    expect(resolveWorkspaceObject).toHaveBeenCalledWith('task', far.id)
    // Until the file answers, a drag-over offers no drop.
    expect(over()).toBe('none')
    await act(async () => { readFile(far) })
    expect(over()).toBe('move')
    expect(resolveWorkspaceObject).toHaveBeenCalledTimes(1)
  })

  it('re-checks a drop through the client: a cycle the render answers missed writes nothing', async () => {
    const root = createTask('root', { id: 'task_root', projectId: 'project_one' })
    const child = createTask('child', { id: 'task_child', projectId: 'project_one', parentTaskId: 'task_root' })
    const grandchild = createTask('grandchild', { id: 'task_grandchild', projectId: 'project_one', parentTaskId: 'task_child' })
    const other = createTask('other', { id: 'task_other', projectId: 'project_one' })
    const saveManyObjectMutations = vi.fn(async () => okReport())
    // Render answers that predate the hierarchy (the drag-over allowed the drop).
    const lagging = await readModelReferenceResolution([root, grandchild, other])
    const readModel = await readerOf([root, child, grandchild, other])
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references: lagging,
      readModel,
      resolveWorkspaceObject: filesOf([root, grandchild, other]),
      saveManyObjectMutations,
    })))

    act(() => result.current.dropTaskOnTask(eventWithDragData(root.id), grandchild.id))
    act(() => result.current.dropTaskOnTask(eventWithDragData(root.id), other.id))
    // Only the drop the client checked as cycle-free writes.
    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalledTimes(1))
    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      mutations: [expect.objectContaining({ object: expect.objectContaining({ id: root.id, parentTaskId: other.id }) })],
    }))
  })

  it('writes the task its file holds, never the read-model row the drag showed (STORE-4)', async () => {
    const onDisk = createTask('source', { id: 'task_source', projectId: 'project_one', sourceQuoteText: 'quoted from the meeting' })
    const targetTask = createTask('target', { id: 'task_target', projectId: 'project_one' })
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const references = await readModelReferenceResolution([onDisk, targetTask])
    const readModel = await readerOf([onDisk, targetTask])
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references,
      readModel,
      resolveWorkspaceObject: vi.fn(async (_kind: ObjectKind, id: string) => [onDisk, targetTask].find((task) => task.id === id) ?? null),
      saveManyObjectMutations,
    })))

    act(() => result.current.dropTaskOnTask(eventWithDragData(onDisk.id), targetTask.id))

    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalled())
    const written = at((saveManyObjectMutations.mock.calls[0] as unknown as [{ mutations: Array<{ object: TaskRecord; previous: TaskRecord }> }])[0].mutations, 0)
    expect(written.object).toMatchObject({ parentTaskId: targetTask.id, sourceQuoteText: 'quoted from the meeting' })
    expect(written.previous).toBe(onDisk)
  })

  it('restores task reparenting when the coordinated write fails', async () => {
    const sourceTask = createTask('source', { id: 'task_source', projectId: 'project_one' })
    const targetTask = createTask('target', { id: 'task_target', projectId: 'project_one' })
    const patchDraft = vi.fn()
    const saveManyObjectMutations = vi.fn(async () => dragDropFailedReport('disk full', 'task_source'))
    const references = await readModelReferenceResolution([sourceTask, targetTask])
    const readModel = await readerOf([sourceTask, targetTask])
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references,
      readModel,
      resolveWorkspaceObject: filesOf([sourceTask, targetTask]),
      objectFieldDrafts: { [sourceTask.id]: { parentTaskId: '' } },
      saveManyObjectMutations,
      patchDraft,
    })))

    act(() => result.current.dropTaskOnTask(eventWithDragData(sourceTask.id), targetTask.id))

    await waitFor(() => {
      expect(patchDraft).toHaveBeenCalledWith(sourceTask.id, 'parentTaskId', '')
    })
    expect(publishedNotices()).toEqual([{ title: "The move wasn't saved", message: 'disk full.' }])
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'drag-drop',
      allOrNothing: true,
      mutations: [expect.objectContaining({
        type: 'save',
        kind: 'task',
        previous: sourceTask,
        object: expect.objectContaining({
          id: sourceTask.id,
          parentTaskId: targetTask.id,
        }),
        errorPath: 'task/task_source.toml',
      })],
    })
    expect(patchDraft).toHaveBeenCalledWith(sourceTask.id, 'parentTaskId', targetTask.id)
  })

  it('a reorder is all or nothing: a failed write rolls back every write and says so (Z6)', async () => {
    const taskOne = createTask('one', { id: 'task_one', projectId: 'project_one', sequence: 1 })
    const taskTwo = createTask('two', { id: 'task_two', projectId: 'project_one', sequence: 2 })
    const taskThree = createTask('three', { id: 'task_three', projectId: 'project_one', sequence: 3 })
    const tasks: TaskRecord[] = [taskOne, taskTwo, taskThree]
    const saveManyObjectMutations = vi.fn(async () => dragDropFailedReport('write failed', 'task_one'))
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      resolveWorkspaceObject: filesOf(tasks),
      tasksForOrderContext: () => tasks,
      saveManyObjectMutations,
    })))

    act(() => result.current.dropTaskNearTask(eventWithDragData(taskThree.id), taskOne.id, { kind: 'project', id: 'project_one' }))

    await waitFor(() => expect(publishedNotices()).toEqual([{ title: "The move wasn't saved", message: 'write failed.' }]))
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'drag-drop',
      allOrNothing: true,
      mutations: [
        expect.objectContaining({ type: 'save', kind: 'task', previous: taskThree, object: expect.objectContaining({ id: taskThree.id, sequence: 1 }) }),
        expect.objectContaining({ type: 'save', kind: 'task', previous: taskOne, object: expect.objectContaining({ id: taskOne.id, sequence: 2 }) }),
        expect.objectContaining({ type: 'save', kind: 'task', previous: taskTwo, object: expect.objectContaining({ id: taskTwo.id, sequence: 3 }) }),
      ],
    })
  })

  it('a reorder whose row file cannot be read writes nothing and says so (Z6)', async () => {
    const taskOne = createTask('one', { id: 'task_one', projectId: 'project_one', sequence: 1 })
    const taskTwo = markPartialRowRecord(createTask('two', { id: 'task_two', projectId: 'project_one', sequence: 2 }), ['sourceQuoteText'])
    const taskThree = createTask('three', { id: 'task_three', projectId: 'project_one', sequence: 3 })
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      resolveWorkspaceObject: filesOf([taskOne, taskThree]),
      tasksForOrderContext: () => [taskOne, taskTwo, taskThree],
      saveManyObjectMutations,
    })))

    act(() => result.current.dropTaskNearTask(eventWithDragData(taskThree.id), taskOne.id, { kind: 'project', id: 'project_one' }))

    await waitFor(() => expect(publishedNotices()).toEqual([{ title: "The move wasn't saved", message: expect.stringContaining("couldn't be read") }]))
    expect(saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('moves, indents and outdents a task from the keyboard with the drag\'s own writes (X8, J12-1)', async () => {
    const parent = createTask('parent', { id: 'task_parent', projectId: 'project_one', parentTaskId: 'task_grand' })
    const taskOne = createTask('one', { id: 'task_one', projectId: 'project_one', sequence: 1 })
    const taskTwo = createTask('two', { id: 'task_two', projectId: 'project_one', sequence: 2 })
    const child = createTask('child', { id: 'task_child', projectId: 'project_one', parentTaskId: 'task_parent' })
    const tasks: TaskRecord[] = [taskOne, taskTwo]
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const all = [parent, taskOne, taskTwo, child]
    const references = await readModelReferenceResolution(all)
    const readModel = await readerOf(all)
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references,
      readModel,
      resolveWorkspaceObject: filesOf(all),
      tasksForOrderContext: () => tasks,
      saveManyObjectMutations,
    })))
    const project = { kind: 'project', id: 'project_one' } as const
    const siblings = [taskOne.id, taskTwo.id]

    expect(result.current.moveTaskWithKeyboard(taskOne.id, project, siblings, 'up')).toBe(false)
    expect(result.current.moveTaskWithKeyboard(taskTwo.id, project, siblings, 'up')).toBe(true)
    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalledTimes(1))
    expect(saveManyObjectMutations).toHaveBeenLastCalledWith({
      source: 'drag-drop',
      allOrNothing: true,
      mutations: [
        expect.objectContaining({ object: expect.objectContaining({ id: taskTwo.id, sequence: 1 }) }),
        expect.objectContaining({ object: expect.objectContaining({ id: taskOne.id, sequence: 2 }) }),
      ],
    })

    expect(result.current.moveTaskWithKeyboard(taskTwo.id, project, siblings, 'indent')).toBe(true)
    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalledTimes(2))
    expect(saveManyObjectMutations).toHaveBeenLastCalledWith(expect.objectContaining({ mutations: [expect.objectContaining({ object: expect.objectContaining({ id: taskTwo.id, parentTaskId: taskOne.id }) })] }))

    expect(result.current.moveTaskWithKeyboard(taskOne.id, project, siblings, 'outdent')).toBe(false)
    expect(result.current.moveTaskWithKeyboard(child.id, { kind: 'parentTask', id: parent.id }, [child.id], 'outdent')).toBe(true)
    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalledTimes(3))
    expect(saveManyObjectMutations).toHaveBeenLastCalledWith(expect.objectContaining({ mutations: [expect.objectContaining({ object: expect.objectContaining({ id: child.id, parentTaskId: 'task_grand' }) })] }))
  })

  it('restores project reparenting when persistence fails; an open panel\'s Parent draft holds ids, never names (KIND-3)', async () => {
    const root = project('project_root', 'Root')
    const source = project('project_source', 'Source', { parentProjectId: root.id })
    const target = project('project_target', 'Target')
    const projectRecords = [root, source, target]
    const patchDraft = vi.fn()
    const saveManyObjectMutations = vi.fn(async () => dragDropFailedReport('project write failed', source.id, 'project'))
    const references = await readModelReferenceResolution(projectRecords)
    const readModel = await readerOf(projectRecords)
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references,
      readModel,
      resolveWorkspaceObject: filesOf(projectRecords),
      objectFieldDrafts: { [source.id]: { parentProjectId: root.id } },
      saveManyObjectMutations,
      patchDraft,
    })))

    act(() => result.current.dropProjectOnProject(eventWithDragData(source.id), target.id))

    await waitFor(() => {
      expect(patchDraft).toHaveBeenLastCalledWith(source.id, 'parentProjectId', root.id)
    })
    expect(publishedNotices()).toEqual([{ title: "The move wasn't saved", message: 'project write failed.' }])
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'drag-drop',
      allOrNothing: true,
      mutations: [expect.objectContaining({
        type: 'save',
        kind: 'project',
        previous: source,
        object: expect.objectContaining({
          id: source.id,
          parentProjectId: target.id,
        }),
        errorPath: 'project/project_source.toml',
      })],
    })
    expect(patchDraft).toHaveBeenCalledWith(source.id, 'parentProjectId', target.id)
  })

  it('leaves a project with no open draft without one after a drop', async () => {
    const source = project('project_source', 'Source')
    const target = project('project_target', 'Target')
    const patchDraft = vi.fn()
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const references = await readModelReferenceResolution([source, target])
    const readModel = await readerOf([source, target])
    const { result } = renderHook(() => useObjectDragAndDrop(deps({
      references,
      readModel,
      resolveWorkspaceObject: filesOf([source, target]),
      saveManyObjectMutations,
      patchDraft,
    })))

    act(() => result.current.dropProjectOnProject(eventWithDragData(source.id), target.id))

    await waitFor(() => expect(saveManyObjectMutations).toHaveBeenCalled())
    expect(patchDraft).not.toHaveBeenCalled()
  })

  it.each([
    ['task row', 'task', 'task_source', (drag: ReturnType<typeof useObjectDragAndDrop>, event: DragEvent<HTMLElement>) => drag.beginTaskRowDrag(event, 'task_source', 'Source')],
    ['project row', 'project', 'project_source', (drag: ReturnType<typeof useObjectDragAndDrop>, event: DragEvent<HTMLElement>) => drag.beginProjectRowDrag(event, 'project_source', 'Source')],
    ['note row', 'note', 'note_source', (drag: ReturnType<typeof useObjectDragAndDrop>, event: DragEvent<HTMLElement>) => drag.beginNoteRowDrag(event, 'note_source', 'Source')],
    ['object reference', 'task', 'task_source', (drag: ReturnType<typeof useObjectDragAndDrop>, event: DragEvent<HTMLElement>) => drag.beginObjectReferenceDrag(event, { id: 'task_source', kind: 'task', title: 'Source' })],
  ] as const)('%s offers the object file to the Mac drag and keeps the in-app drag (SM15)', async (_label, kind, id, start) => {
    const dragObjectFile = vi.fn()
    const previous = window.poutine
    window.poutine = { dragObjectFile } as unknown as typeof window.poutine
    try {
      const { result } = renderHook(() => useObjectDragAndDrop(deps({ vaultPath: '/vault/one' })))
      const preventDefault = vi.fn()
      const setData = vi.fn()
      const event = { preventDefault, dataTransfer: { setData, effectAllowed: '' } } as unknown as DragEvent<HTMLElement>
      await act(async () => { start(result.current, event) })
      expect(dragObjectFile).toHaveBeenCalledWith({ root: '/vault/one', kind, id })
      expect(setData).toHaveBeenCalled()
      expect(preventDefault).not.toHaveBeenCalled()
    } finally {
      window.poutine = previous
    }
  })

  it('does not offer a file drag without a vault, or for a kind that has no object file', async () => {
    const dragObjectFile = vi.fn()
    const previous = window.poutine
    window.poutine = { dragObjectFile } as unknown as typeof window.poutine
    try {
      const { result } = renderHook(() => useObjectDragAndDrop(deps({ vaultPath: '' })))
      await act(async () => { result.current.beginTaskRowDrag(startEvent(), 'task_source', 'Source') })
      const withVault = renderHook(() => useObjectDragAndDrop(deps({ vaultPath: '/vault/one' })))
      await act(async () => { withVault.result.current.beginObjectReferenceDrag(startEvent(), { id: 'chat_1', kind: 'chat', title: 'Chat' }) })
      expect(dragObjectFile).not.toHaveBeenCalled()
    } finally {
      window.poutine = previous
    }
  })
})




