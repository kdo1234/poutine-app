import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../domain/types'
import { createPromotedChecklistTask, type ChecklistTaskCreateRequest, type PromotedChecklistTask } from './promotedChecklistTask'

const fixedToday = new Date(2026, 9, 27)

const ctx = vi.hoisted(() => ({
  taskById: new Map<string, unknown>(),
  readModelTasks: new Map<string, unknown>(),
  saveObjectMutation: vi.fn(),
  deleteObjectWithoutConfirm: vi.fn(),
  removeJustCreated: vi.fn(),
  taskCreateFromChecklist: vi.fn(),
  missingTasks: new Set<string>(),
  readModelView: { scope: 'vault_test' } as unknown,
}))

vi.mock('./contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({
    byId: { task: ctx.taskById },
  }),
}))
vi.mock('./actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => ctx.deleteObjectWithoutConfirm }))
vi.mock('./contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({
    saveObjectMutation: ctx.saveObjectMutation,
    removeJustCreated: ctx.removeJustCreated,
    taskCreateFromChecklist: ctx.taskCreateFromChecklist,
  }),
}))
vi.mock('./contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({ vaultSettings: { currentUserId: '' }, workspaceReady: true, vaultPath: '/vault' }),
}))
vi.mock('./readModel/hooks', () => ({
  useReadModelView: () => ctx.readModelView,
}))
vi.mock('./contexts/ReferencesContextHooks', () => ({
  useReferences: () => ({ personNamesForIds: (ids: readonly string[]) => ids.map((id) => `Name ${id}`) }),
}))
vi.mock('./readModelListRows', () => ({
  objectRecordForIdFromReadModel: (view: unknown, target: { id: string }) => (view === ctx.readModelView ? ctx.readModelTasks.get(target.id) ?? null : null),
  objectMissingFromReadModel: (view: unknown, target: { id: string }) => view === ctx.readModelView && ctx.missingTasks.has(target.id),
}))

import { isNoteCheckboxProjectionClaimed, rewriteNoteBody } from './noteCheckboxProjection'
import { useNoteCheckboxTaskMirror } from './useNoteCheckboxTaskMirror'
import { okReport } from '../test/recordFixtures'



function task(patch: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    name: 'Task',
    status: 'open',
    assignees: [],
    pinned: false,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  } as TaskRecord
}

function renderMirror(body: string, options: { onBodyChange?: (next: string) => void; onError?: (message: string) => void; projectId?: string } = {}) {
  const onBodyChange = vi.fn(options.onBodyChange)
  const onError = vi.fn(options.onError)
  const view = renderHook((props: { body: string }) => useNoteCheckboxTaskMirror({
    noteId: 'note_1',
    body: props.body,
    projectId: options.projectId,
    enabled: true,
    onBodyChange,
    onError,
  }), { initialProps: { body } })
  return { ...view, onBodyChange, onError }
}

const linked = (checked: boolean, id = 'task_1', title = 'Pay rent') => `- [${checked ? 'x' : ' '}] [${title}](poutine://object/${id})`

beforeEach(() => {
  ctx.taskById = new Map()
  ctx.readModelTasks = new Map()
  ctx.missingTasks = new Set()
  ctx.saveObjectMutation.mockReset().mockResolvedValue(okReport())
  ctx.deleteObjectWithoutConfirm.mockReset()
  ctx.removeJustCreated.mockReset()
  ctx.taskCreateFromChecklist.mockReset().mockImplementation(async (request: ChecklistTaskCreateRequest): Promise<PromotedChecklistTask> => (
    createPromotedChecklistTask({ ...request, today: fixedToday, people: [], currentUserId: '' })
  ))
})

describe('useNoteCheckboxTaskMirror — open-note ownership', () => {
  it('claims the note while mounted so the closed-note projection leaves it to the panel', () => {
    const { unmount } = renderMirror(linked(false))
    expect(isNoteCheckboxProjectionClaimed('/vault', 'note_1')).toBe(true)
    expect(isNoteCheckboxProjectionClaimed('/other-vault', 'note_1')).toBe(false)
    unmount()
    expect(isNoteCheckboxProjectionClaimed('/vault', 'note_1')).toBe(false)
  })

  it('applies a rewrite of the open note (Make plain checkbox) to its editor body, never its file', async () => {
    const { onBodyChange, unmount } = renderMirror(linked(true, 'task_gone'))
    expect(await rewriteNoteBody('/vault', 'note_1', (body) => body.replace('[Pay rent](poutine://object/task_gone)', 'Pay rent'), null)).toBe(true)
    expect(onBodyChange).toHaveBeenCalledWith('- [x] Pay rent', undefined)
    unmount()
  })
})

describe('useNoteCheckboxTaskMirror — task → note projection', () => {
  it('does not rewrite the note just because it was opened with stale checkboxes', () => {
    ctx.taskById.set('task_1', task({ id: 'task_1', status: 'done' }))
    const { onBodyChange } = renderMirror(linked(false))
    expect(onBodyChange).not.toHaveBeenCalled()
  })

  it('shows the live task name without rewriting a stale cache on open, then rewrites when the task is renamed', () => {
    ctx.taskById.set('task_1', task({ id: 'task_1', name: 'Live name', status: 'open', dueDate: '2026-05-10', assignees: ['person_ada'] }))
    const { rerender, onBodyChange, result } = renderMirror(linked(false, 'task_1', 'Cached'))
    expect(onBodyChange).not.toHaveBeenCalled()
    expect(result.current.linkedTaskLines.get('task_1')).toMatchObject({ name: 'Live name', missing: false, assigneeLabel: 'Name person_ada' })

    ctx.taskById = new Map([['task_1', task({ id: 'task_1', name: 'Renamed', status: 'open' })]])
    rerender({ body: linked(false, 'task_1', 'Cached') })
    expect(onBodyChange).toHaveBeenCalledWith(linked(false, 'task_1', 'Renamed'), 'mechanical')
  })

  it('renames the task from the row and toggles its status', async () => {
    ctx.taskById.set('task_1', task({ id: 'task_1', name: 'Pay rent', status: 'open' }))
    const { result } = renderMirror(linked(false))
    await act(async () => {
      await result.current.renameLinkedTask('task_1', 'Pay the rent')
      await result.current.toggleLinkedTask('task_1')
    })
    const saved = ctx.saveObjectMutation.mock.calls.map((call) => (call[0] as { object: TaskRecord }).object)
    expect(saved.map((record) => record.name)).toContain('Pay the rent')
    expect(saved.map((record) => record.status)).toContain('done')
  })

  it('re-projects a checkbox when its task status changes while the note is open', () => {
    ctx.taskById.set('task_1', task({ id: 'task_1', status: 'open' }))
    const { rerender, onBodyChange } = renderMirror(`Intro\n${linked(false)}`)
    expect(onBodyChange).not.toHaveBeenCalled()

    ctx.taskById = new Map([['task_1', task({ id: 'task_1', status: 'done' })]])
    rerender({ body: `Intro\n${linked(false)}` })

    expect(onBodyChange).toHaveBeenCalledTimes(1)
    expect(onBodyChange).toHaveBeenCalledWith(`Intro\n${linked(true)}`, 'mechanical')
  })

  it('re-projects from the read-model row when a changed answer arrives (a new view), for a task not in memory', () => {
    ctx.readModelTasks.set('task_1', task({ id: 'task_1', status: 'open' }))
    const { rerender, onBodyChange } = renderMirror(linked(false))
    expect(onBodyChange).not.toHaveBeenCalled()

    ctx.readModelTasks = new Map([['task_1', task({ id: 'task_1', status: 'done' })]])
    ctx.readModelView = { scope: 'vault_test' }
    rerender({ body: linked(false) })

    expect(onBodyChange).toHaveBeenCalledWith(linked(true), 'mechanical')
  })
})

describe('useNoteCheckboxTaskMirror — promote to task', () => {
  it('links the promoted item in the latest editor body even if lines were added during the save', async () => {
    let resolveSave: (created: PromotedChecklistTask) => void = () => undefined
    ctx.taskCreateFromChecklist.mockImplementation(() => new Promise<PromotedChecklistTask>((resolve) => { resolveSave = resolve }))
    const flushed = '- [ ] Buy milk'
    const { result, onBodyChange } = renderMirror('')
    const draft = createPromotedChecklistTask({ text: 'Buy milk', label: 'Buy milk', checked: false, people: [], today: fixedToday })

    let pending: Promise<((markdown: string) => string) | null> = Promise.resolve(null)
    act(() => {
      pending = result.current.promoteCheckboxToTask({ checkboxIndex: 0, markdown: flushed })
    })
    await act(async () => {
      resolveSave(draft)
      await pending
    })
    const rewrite = await pending
    expect(draft.task).toMatchObject({ name: 'Buy milk' })
    expect(rewrite).toBeTypeOf('function')
    expect(rewrite!('- [ ] Typed meanwhile\n- [ ] Buy milk')).toBe(`- [ ] Typed meanwhile\n- [ ] [Buy milk](poutine://object/${draft.task.id})`)
    // The link is applied by the editor to its own latest markdown, not pushed as an external value.
    expect(onBodyChange).not.toHaveBeenCalled()
  })

  it('creates only one task when Promote is triggered twice while the first save is pending', async () => {
    const resolvers: Array<(created: PromotedChecklistTask) => void> = []
    const resolveSave = (created: PromotedChecklistTask) => resolvers.forEach((resolve) => resolve(created))
    ctx.taskCreateFromChecklist.mockImplementation(() => new Promise<PromotedChecklistTask>((resolve) => { resolvers.push(resolve) }))
    const { result } = renderMirror('')
    const request = { checkboxIndex: 0, markdown: '- [ ] Buy milk' }
    const draft = createPromotedChecklistTask({ text: 'Buy milk', label: 'Buy milk', checked: false, people: [], today: fixedToday })

    let first: Promise<unknown> = Promise.resolve(null)
    let second: Promise<unknown> = Promise.resolve(null)
    act(() => {
      first = result.current.promoteCheckboxToTask(request)
      second = result.current.promoteCheckboxToTask(request)
    })
    await act(async () => {
      resolveSave(draft)
      await Promise.all([first, second])
    })

    expect(ctx.taskCreateFromChecklist).toHaveBeenCalledTimes(1)
    expect(await second).toBeNull()
    expect(await first).toBeTypeOf('function')
  })

  it('shows an error instead of failing silently when the task save fails', async () => {
    ctx.taskCreateFromChecklist.mockRejectedValue(new Error('disk full'))
    const { result, onError } = renderMirror('')

    let rewrite: unknown
    await act(async () => {
      rewrite = await result.current.promoteCheckboxToTask({ checkboxIndex: 0, markdown: '- [ ] Buy milk' })
    })

    expect(rewrite).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('disk full'))
  })

  it('shows an error when a thrown save rejects', async () => {
    ctx.taskCreateFromChecklist.mockRejectedValue(new Error('vault offline'))
    const { result, onError } = renderMirror('')

    await act(async () => {
      await result.current.promoteCheckboxToTask({ checkboxIndex: 0, markdown: '- [ ] Buy milk' })
    })

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('vault offline'))
  })

  async function promotedTask(index = 0): Promise<TaskRecord | undefined> {
    const result = ctx.taskCreateFromChecklist.mock.results[index]
    if (!result || result.type !== 'return') return undefined
    return (await result.value as PromotedChecklistTask).task
  }

  async function promote(markdown: string, options: { projectId?: string; withSubItems?: boolean } = {}) {
    const { result, onError } = renderMirror(markdown, { projectId: options.projectId })
    let rewrite: ((current: string) => string) | null = null
    await act(async () => {
      rewrite = await result.current.promoteCheckboxToTask({ checkboxIndex: 0, markdown, withSubItems: options.withSubItems })
    })
    return { result, onError, rewrite: rewrite as ((current: string) => string) | null, created: await promotedTask() }
  }

  it('J3-1b: removes the new task again when its line changed before it could be linked (no orphan task)', async () => {
    const { rewrite, created, onError } = await promote('- [ ] Buy milk')
    expect(rewrite!('- [ ] Buy oat milk')).toBe('- [ ] Buy oat milk')
    expect(ctx.removeJustCreated).toHaveBeenCalledWith('task', [created!.id])
    expect(ctx.deleteObjectWithoutConfirm).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('the new task was removed'))
  })

  it('a failed promote removes the parent and subtasks together with no undo', async () => {
    const markdown = '- [ ] Buy milk tomorrow\n  - [x] Child urgent'
    const { rewrite, created } = await promote(markdown, { withSubItems: true })
    const child = await promotedTask(1)
    expect(rewrite!('- [ ] Something else')).toBe('- [ ] Something else')
    expect(ctx.removeJustCreated).toHaveBeenCalledTimes(1)
    expect(ctx.removeJustCreated).toHaveBeenCalledWith('task', [created!.id, child!.id])
    expect(ctx.deleteObjectWithoutConfirm).not.toHaveBeenCalled()
  })

  it('TIN9: a successful promote keeps the task until its link is undone', async () => {
    const { result, rewrite, created } = await promote('- [ ] Buy milk')
    expect(rewrite!('- [ ] Buy milk')).toContain(`poutine://object/${created!.id}`)
    expect(ctx.deleteObjectWithoutConfirm).not.toHaveBeenCalled()
    act(() => result.current.undoPromotedTask(created!.id))
    expect(ctx.deleteObjectWithoutConfirm).toHaveBeenCalledWith('task', created!.id)
  })

  it('TIN5: reports a deleted task link as missing and promotes it again, replacing the dead link', async () => {
    ctx.missingTasks.add('task_gone')
    const dead = linked(false, 'task_gone', 'Buy milk')
    const { result, rewrite, created } = await promote(dead)
    expect([...result.current.missingTaskIds]).toEqual(['task_gone'])
    expect(ctx.taskCreateFromChecklist).toHaveBeenCalledWith(expect.objectContaining({ deadLink: true, label: 'Buy milk', text: '[Buy milk](poutine://object/task_gone)' }))
    expect(rewrite!(`Intro\n${dead}`)).toBe(`Intro\n- [ ] [Buy milk](poutine://object/${created!.id})`)
    expect(ctx.deleteObjectWithoutConfirm).not.toHaveBeenCalled()
  })

  it('parses a dated line and its sub-items through the checklist owner and links them in one rewrite', async () => {
    const markdown = '- [ ] Buy milk tomorrow\n  - [x] Child urgent'
    const { rewrite, created } = await promote(markdown, { withSubItems: true, projectId: 'project_note' })
    expect(ctx.taskCreateFromChecklist).toHaveBeenCalledTimes(2)
    const requests = ctx.taskCreateFromChecklist.mock.calls.map((call) => call[0] as ChecklistTaskCreateRequest)
    expect(requests[0]).toMatchObject({ text: 'Buy milk tomorrow', label: 'Buy milk tomorrow', checked: false, projectId: 'project_note', deadLink: false })
    expect(requests[1]).toMatchObject({ text: 'Child urgent', label: 'Child urgent', checked: true, projectId: 'project_note', parentTaskId: created!.id })
    const child = await promotedTask(1)
    expect(created).toMatchObject({ name: 'Buy milk', dueDate: '2026-10-28', status: 'new', projectId: 'project_note' })
    expect(child).toMatchObject({ name: 'Child', urgent: true, status: 'done', completedAt: '2026-10-27', parentTaskId: created!.id })
    expect(rewrite!(markdown)).toBe(`- [ ] [Buy milk](poutine://object/${created!.id})\n  - [x] [Child](poutine://object/${child!.id})`)
  })

  it('does not promote a line whose task exists (a live link)', async () => {
    const { rewrite } = await promote(linked(false, 'task_live', 'Buy milk'))
    expect(rewrite).toBeNull()
    expect(ctx.taskCreateFromChecklist).not.toHaveBeenCalled()
    expect(ctx.saveObjectMutation).not.toHaveBeenCalled()
  })
})
