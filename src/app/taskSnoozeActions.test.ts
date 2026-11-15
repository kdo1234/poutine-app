import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
const publishAppNotice = vi.hoisted(() => vi.fn())
const reportUiPromiseFailure = vi.hoisted(() => vi.fn())
vi.mock('./appNoticeStore', () => ({ publishAppNotice, reportUiPromiseFailure }))

import { makeTaskSnoozeActions, taskSnoozeDate, taskSnoozeTomorrowDate } from './taskSnoozeActions'
import type { TaskRecord } from '../domain/types'
import { okReport, taskSnoozeFailedReport } from '../test/recordFixtures'

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Follow up',
    status: 'open',
    assignees: [],
    urgent: false,
    dueDate: '2026-06-06',
    createdAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  })
}

async function flushPromises() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('task snooze actions', () => {
  it('computes tomorrow as a local date string', () => {
    expect(taskSnoozeTomorrowDate(new Date(2026, 5, 6, 10, 0, 0))).toBe('2026-06-07')
  })

  it('pushes existing due dates by one day and assigns tomorrow when missing', () => {
    const now = new Date('2026-06-06T14:30:00.000Z')

    expect(taskSnoozeDate(task({ dueDate: '2026-06-10' }), now)).toBe('2026-06-11')
    expect(taskSnoozeDate(task({ dueDate: undefined }), now)).toBe('2026-06-07')
  })

  it('snoozes persisted tasks, patches open drafts, and dedupes bulk ids', async () => {
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const patchDraft = vi.fn()
    const actions = makeTaskSnoozeActions({
      workspaceReady: true,
      taskRecords: [task(), task({ id: 'task_two', dueDate: undefined }), task({ id: 'task_future', dueDate: '2026-06-10' })],
      isWorkspaceObjectPersisted: (id) => id === 'task_one' || id === 'task_future',
      saveManyObjectMutations,
      patchDraft,
      now: () => new Date('2026-06-06T14:30:00.000Z'),
    })

    actions.snoozeTasksToTomorrow(['task_one', 'task_one', 'task_two', 'task_future', 'missing'])
    await flushPromises()

    expect(saveManyObjectMutations).toHaveBeenCalledTimes(1)
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'orchestrator',
      mutations: [
        {
          type: 'save',
          kind: 'task',
          object: expect.objectContaining({
            id: 'task_one',
            dueDate: '2026-06-07',
            updatedAt: '2026-06-06T14:30:00.000Z',
          }),
          previous: expect.objectContaining({ id: 'task_one', dueDate: '2026-06-06' }),
          errorPath: 'task/task_one.toml',
        },
        {
          type: 'save',
          kind: 'task',
          object: expect.objectContaining({
            id: 'task_future',
            dueDate: '2026-06-11',
            updatedAt: '2026-06-06T14:30:00.000Z',
          }),
          previous: expect.objectContaining({ id: 'task_future', dueDate: '2026-06-10' }),
          errorPath: 'task/task_future.toml',
        },
      ],
    })
    expect(patchDraft).toHaveBeenCalledWith('task_one', 'dueDate', '2026-06-07')
    expect(patchDraft).toHaveBeenCalledWith('task_future', 'dueDate', '2026-06-11')
  })

  it('lazy-loads persisted tasks before snoozing when they are not in memory', async () => {
    const resolvedTask = task({ id: 'task_lazy', dueDate: '2026-06-08' })
    const resolveTask = vi.fn(async () => resolvedTask)
    const saveManyObjectMutations = vi.fn(async () => okReport())
    const patchDraft = vi.fn()
    const actions = makeTaskSnoozeActions({
      workspaceReady: true,
      taskRecords: [],
      resolveTask,
      isWorkspaceObjectPersisted: (id) => id === 'task_lazy',
      saveManyObjectMutations,
      patchDraft,
      now: () => new Date('2026-06-06T14:30:00.000Z'),
    })

    actions.snoozeTaskToTomorrow('task_lazy')
    await flushPromises()

    expect(resolveTask).toHaveBeenCalledWith('task_lazy')
    expect(saveManyObjectMutations).toHaveBeenCalledWith({
      source: 'orchestrator',
      mutations: [
        expect.objectContaining({
          type: 'save',
          kind: 'task',
          object: expect.objectContaining({ id: 'task_lazy', dueDate: '2026-06-09' }),
          previous: resolvedTask,
        }),
      ],
    })
    expect(patchDraft).toHaveBeenCalledWith('task_lazy', 'dueDate', '2026-06-09')
  })

  it('reverts draft due dates when the coordinator reports failure', async () => {
    const taskOne = task({ id: 'task_one', dueDate: '2026-06-06' })
    const taskTwo = task({ id: 'task_two', dueDate: '2026-06-05' })
    const patchDraft = vi.fn()
    const saveManyObjectMutations = vi.fn(async () => taskSnoozeFailedReport('task_two'))
    const actions = makeTaskSnoozeActions({
      workspaceReady: true,
      taskRecords: [taskOne, taskTwo],
      isWorkspaceObjectPersisted: () => true,
      saveManyObjectMutations,
      patchDraft,
      now: () => new Date('2026-06-06T14:30:00.000Z'),
    })

    actions.snoozeTasksToTomorrow(['task_one', 'task_two'])
    await flushPromises()

    expect(patchDraft).toHaveBeenCalledWith('task_one', 'dueDate', '2026-06-06')
    expect(patchDraft).toHaveBeenCalledWith('task_two', 'dueDate', '2026-06-05')
    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      mutations: [
        expect.objectContaining({ object: expect.objectContaining({ id: 'task_one', dueDate: '2026-06-07' }) }),
        expect.objectContaining({ object: expect.objectContaining({ id: 'task_two', dueDate: '2026-06-06' }) }),
      ],
    }))
    expect(publishAppNotice).toHaveBeenCalledWith(expect.objectContaining({ title: "The snooze wasn't saved" }))
  })

  it('Z6: a save that throws reverts the drafts and says so', async () => {
    publishAppNotice.mockClear()
    const patchDraft = vi.fn()
    const actions = makeTaskSnoozeActions({
      workspaceReady: true,
      taskRecords: [task({ id: 'task_one', dueDate: '2026-06-06' })],
      isWorkspaceObjectPersisted: () => true,
      saveManyObjectMutations: vi.fn(async () => { throw new Error('disk full') }),
      patchDraft,
      now: () => new Date('2026-06-06T14:30:00.000Z'),
    })

    actions.snoozeTaskToTomorrow('task_one')
    await flushPromises()

    expect(patchDraft).toHaveBeenLastCalledWith('task_one', 'dueDate', '2026-06-06')
    expect(publishAppNotice).toHaveBeenCalledWith(expect.objectContaining({ title: "The snooze wasn't saved", message: expect.stringContaining('disk full') }))
  })
})




