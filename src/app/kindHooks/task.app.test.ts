import { describe, expect, it, vi } from 'vitest'
import { taskAppHooks } from './task.app'
import type { TaskHookContext } from './task.app'

const factory = vi.hoisted(() => ({ merge: vi.fn(async (_ids: string[]) => {}), clone: vi.fn(), create: vi.fn() }))
vi.mock('../orchestrators/taskOrchestrators', () => ({
  makeTaskOrchestrators: () => ({ ...Object.fromEntries(['taskCreateFromSuggestion', 'taskCreateFromChecklist', 'tasksCreateFromChatSuggestions', 'taskCreateFromChatMessage', 'taskWithNoteCreateFromChatMessage', 'taskCreateAndRemoveSuggestion'].map((n) => [n, n])), taskMergeTasks: factory.merge, taskDraftClone: factory.clone, taskCreateFromButton: factory.create }),
}))

const ctx = {} as TaskHookContext

describe('task app hooks', () => {
  it("mergeObjects calls the kind's merge with a copy of the ids", async () => {
    const ids = ['a', 'b']
    await taskAppHooks.mergeObjects(ids, ctx)
    expect(factory.merge).toHaveBeenCalledWith(['a', 'b'])
    expect(factory.merge.mock.calls[0]?.[0]).not.toBe(ids)
  })

  it("cloneDraft calls the kind's clone with the record", () => {
    const record = { id: 'x' } as Parameters<typeof taskAppHooks.cloneDraft>[0]
    taskAppHooks.cloneDraft(record, ctx)
    expect(factory.clone).toHaveBeenCalledWith(record)
  })

  describe('planDelete', () => {
    const task = (patch: Record<string, unknown> = {}) => ({ id: 'task_a', name: 'Water', ...patch }) as Parameters<typeof taskAppHooks.planDelete>[0]
    const ports = (members: string[], picked: number | null) => ({
      chainMembers: vi.fn(async () => members),
      showMessage: vi.fn(),
      choose: vi.fn(async () => picked),
      archive: vi.fn(async () => {}),
      runSeries: vi.fn(async () => {}),
    })
    const withPorts = (deleteSeries: ReturnType<typeof ports>) => ({ ...({} as TaskHookContext), deleteSeries })

    it('plain proceeds', async () => {
      const p = ports(['task_a'], null)
      expect(await taskAppHooks.planDelete(task(), withPorts(p))).toBe('proceed')
      expect(p.choose).not.toHaveBeenCalled()
    })

    it('first occurrence offers series and archive', async () => {
      const p = ports(['task_a', 'task_a_2'], 1)
      expect(await taskAppHooks.planDelete(task(), withPorts(p))).toBe('handled')
      expect(p.choose).toHaveBeenCalledWith(expect.objectContaining({ choices: ['Whole series (2)', 'Archive instead'] }))
      expect(p.archive).toHaveBeenCalledWith('task_a')
      expect(p.runSeries).not.toHaveBeenCalled()
      const all = ports(['task_a', 'task_a_2'], 0)
      await taskAppHooks.planDelete(task(), withPorts(all))
      expect(all.runSeries).toHaveBeenCalledWith({ id: 'task_a', recurrenceSourceId: undefined, title: 'Water' })
    })

    it('later occurrence offers both', async () => {
      const later = task({ id: 'task_a_2', recurrenceSourceId: 'task_a' })
      const alone = ports(['task_a', 'task_a_2'], 0)
      expect(await taskAppHooks.planDelete(later, withPorts(alone))).toBe('proceed')
      expect(alone.choose).toHaveBeenCalledWith(expect.objectContaining({ choices: ['This occurrence', 'Whole series (2)'] }))
      const series = ports(['task_a', 'task_a_2'], 1)
      expect(await taskAppHooks.planDelete(later, withPorts(series))).toBe('handled')
      expect(series.runSeries).toHaveBeenCalledWith({ id: 'task_a_2', recurrenceSourceId: 'task_a', title: 'Water' })
    })

    it('cancel does nothing', async () => {
      const p = ports(['task_a', 'task_a_2'], null)
      expect(await taskAppHooks.planDelete(task(), withPorts(p))).toBe('handled')
      expect(p.archive).not.toHaveBeenCalled()
      expect(p.runSeries).not.toHaveBeenCalled()
    })

    it('an index that cannot answer refuses', async () => {
      const p = ports([], null)
      p.chainMembers.mockRejectedValueOnce(new Error('no index'))
      expect(await taskAppHooks.planDelete(task(), withPorts(p))).toBe('handled')
      expect(p.showMessage).toHaveBeenCalledTimes(1)
    })
  })
})
describe('task createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    taskAppHooks.createObject(options, ctx)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})

describe('task extras', () => {
  it('extras holds exactly the listed names', () => {
    const extras = taskAppHooks.extras({} as TaskHookContext)
    expect(Object.keys(extras).sort()).toEqual(['taskCreateFromSuggestion', 'taskCreateFromChecklist', 'tasksCreateFromChatSuggestions', 'taskCreateFromChatMessage', 'taskWithNoteCreateFromChatMessage', 'taskCreateAndRemoveSuggestion'].sort())
    expect(extras).toEqual(Object.fromEntries(['taskCreateFromSuggestion', 'taskCreateFromChecklist', 'tasksCreateFromChatSuggestions', 'taskCreateFromChatMessage', 'taskWithNoteCreateFromChatMessage', 'taskCreateAndRemoveSuggestion'].map((n) => [n, n])))
  })
})
