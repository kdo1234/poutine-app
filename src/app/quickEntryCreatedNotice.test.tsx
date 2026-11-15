import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { runAppNoticeAction, useAppNoticeWorkspaceOwners, useAppNotices } from './appNoticeStore'
import { persistQuickEntryImport } from './quickEntryActions'
import { okReport } from '../test/recordFixtures'
import type { SaveManyRequest } from './objectMutationCoordinator'
import type { TaskRecord } from '../domain/types'

/** Quick Entry confirms a new task with the shared Created · Open · Undo notice (L1532). */
describe('Quick Entry Created notice', () => {
  it('shows Created · Open · Undo for the saved task, and Undo removes it', async () => {
    const vault = new Map<string, string>()
    const saveManyObjectMutations = vi.fn(async (request: SaveManyRequest) => {
      for (const mutation of request.mutations) if (mutation.type === 'save' && mutation.kind === 'task') vault.set(mutation.object.id, (mutation.object as TaskRecord).name)
      return okReport()
    })
    const openObject = vi.fn()
    const { result } = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), openObject, (ids) => { for (const id of ids) vault.delete(id) })
      return useAppNotices()
    })

    await act(async () => {
      await persistQuickEntryImport({ saveManyObjectMutations, vaultPath: '/vault', writeBinaryFile: vi.fn(), readModel: null, currentUserId: '' }, { kind: 'task', text: 'Call Maya' })
    })

    const [taskId] = [...vault.keys()]
    expect(vault.get(taskId ?? '')).toBe('Call Maya')
    const notice = result.current.find((item) => item.key === `task-created:${taskId}`)
    expect(notice).toMatchObject({ title: 'Created', message: 'Call Maya' })
    expect(notice?.action).toEqual({ kind: 'open-object', objectId: taskId, label: 'Open' })
    act(() => { if (notice?.action) runAppNoticeAction(notice.action) })
    expect(openObject).toHaveBeenCalledWith(taskId)

    act(() => { if (notice?.secondaryAction) runAppNoticeAction(notice.secondaryAction) })
    expect(vault.size).toBe(0)
    expect(result.current.some((item) => item.key === `task-created:${taskId}`)).toBe(false)
  })
})
