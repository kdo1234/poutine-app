import { programmaticOpen } from './openModeForClick'
import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makeCreateWorkspaceTask } from './createWorkspaceTask'
import type { TaskRecord } from '../domain/types'
import type { WorkspacePanel } from './types'
import { failedObjectMutationReport, okObjectMutationReport } from '../test/objectMutationReportFixtures'
import { at } from '../test/at';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'New task',
    status: 'new',
    createdAt: '2026-06-30T10:00:00.000Z',
    updatedAt: '2026-06-30T10:00:00.000Z',
    pinned: false,
    archived: false,
    urgent: false,
    assignees: [],
    sequence: 0,
    ...overrides,
  })
}

describe('makeCreateWorkspaceTask', () => {
  it('removes the optimistic task when the initial save fails', async () => {
    const record = task()
    const saveObjectMutation = vi.fn(async () => failedObjectMutationReport({
      message: 'save failed',
      kind: 'task',
      objectId: 'task_one',
      source: 'orchestrator',
    }))
    const setSelectedObjectId = vi.fn()
    const setActiveWorkspaceSection = vi.fn()
    const openObjectPanel = vi.fn()
    const setWorkspacePanels = vi.fn()

    const createWorkspaceTask = makeCreateWorkspaceTask({
      sessionVaultId: 'vault_test',
      nextTaskSequenceForContext: vi.fn(() => 0),
      saveObjectMutation,
      setSelectedObjectId,
      setActiveWorkspaceSection,
      openObjectPanel,
      setWorkspacePanels,
    })

    await expect(createWorkspaceTask(record)).rejects.toThrow('save failed')

    expect(saveObjectMutation).toHaveBeenCalledWith({
      kind: 'task',
      object: record,
      source: 'orchestrator',
      errorPath: 'task/task_one.toml',
    })
    expect(setSelectedObjectId).not.toHaveBeenCalled()
    expect(setActiveWorkspaceSection).not.toHaveBeenCalled()
    expect(openObjectPanel).not.toHaveBeenCalled()
    expect(setWorkspacePanels).not.toHaveBeenCalled()
  })

  it('opens the task after persistence succeeds', async () => {
    const record = task({ id: 'task_saved' })
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const setSelectedObjectId = vi.fn()
    const setActiveWorkspaceSection = vi.fn()
    const openObjectPanel = vi.fn()
    const setWorkspacePanels = vi.fn()

    const createWorkspaceTask = makeCreateWorkspaceTask({
      sessionVaultId: 'vault_test',
      nextTaskSequenceForContext: vi.fn(() => 0),
      saveObjectMutation,
      setSelectedObjectId,
      setActiveWorkspaceSection,
      openObjectPanel,
      setWorkspacePanels,
    })

    await createWorkspaceTask(record, { focus: true })

    expect(saveObjectMutation).toHaveBeenCalledWith({
      kind: 'task',
      object: record,
      source: 'orchestrator',
      errorPath: 'task/task_saved.toml',
    })
    expect(setSelectedObjectId).toHaveBeenCalledWith('task', record.id)
    expect(setActiveWorkspaceSection).toHaveBeenCalledWith('tasks')
    expect(openObjectPanel).toHaveBeenCalledWith({ id: `task:${record.id}`, vaultId: 'vault_test', type: 'task', taskId: record.id }, undefined, 'push', { moveFocus: undefined })
    expect(setWorkspacePanels).toHaveBeenCalledTimes(1)
    const updatePanels = at(setWorkspacePanels.mock.calls, 0)[0] as (current: WorkspacePanel[]) => WorkspacePanel[]
    expect(updatePanels([])).toEqual([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: `task:${record.id}`, vaultId: 'vault_test', type: 'task', taskId: record.id },
    ])
  })

  it('does not switch to Tasks when focus is false, and reports the created task', async () => {
    const record = task({ id: 'task_background', projectId: 'project_alpha' })
    const setActiveWorkspaceSection = vi.fn()
    const openObjectPanel = vi.fn()
    const setWorkspacePanels = vi.fn()
    const onCreated = vi.fn()
    const createWorkspaceTask = makeCreateWorkspaceTask({
      sessionVaultId: 'vault_test',
      nextTaskSequenceForContext: vi.fn(() => 4),
      saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
      setSelectedObjectId: vi.fn(),
      setActiveWorkspaceSection,
      openObjectPanel,
      setWorkspacePanels,
      onCreated,
    })

    await createWorkspaceTask(record, { focus: false, notShownHere: true })

    expect(setActiveWorkspaceSection).not.toHaveBeenCalled()
    expect(openObjectPanel).not.toHaveBeenCalled()
    expect(setWorkspacePanels).not.toHaveBeenCalled()
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'task_background', projectId: 'project_alpha' }), { notShownHere: true })
  })

  it('opens the saved task with the focus intent it was given (L2139)', async () => {
    const openObjectPanel = vi.fn()
    const create = (options?: Parameters<ReturnType<typeof makeCreateWorkspaceTask>>[1]) => makeCreateWorkspaceTask({
      sessionVaultId: 'vault_test',
      nextTaskSequenceForContext: vi.fn(() => 0),
      saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
      setSelectedObjectId: vi.fn(),
      setActiveWorkspaceSection: vi.fn(),
      openObjectPanel,
      setWorkspacePanels: vi.fn(),
    })(task({ id: 'task_one' }), options)
    await create()
    await create(programmaticOpen)
    expect(openObjectPanel.mock.calls.map((call) => call[3])).toEqual([{ moveFocus: undefined }, { moveFocus: false }])
  })
})
