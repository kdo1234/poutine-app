import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { parseQueuedWriteGrants } from '../domain/queuedWriteGrants'
import {
  chatToolApprovalGate,
  ensureWriteApproval,
  presentQueuedApprovals,
  registerChatToolApprovalPrompt,
  registerRunWritePolicy,
  resetRunWritePoliciesForTests,
} from '../services/chatToolWrite'
import {
  loadQueuedWriteGrants,
  queuedWriteGrantsSettled,
  registerQueuedGrantIo,
  resetQueuedWriteGrantsForTests,
} from '../services/queuedWriteGrantStore'
import { armMorningApprovalDialog, resetMorningApprovalDialogsForTests, restoreMorningApprovalDialogs } from './morningApprovalDialog'

afterEach(() => {
  vi.useRealTimers()
  chatToolApprovalGate.releaseAll()
  registerChatToolApprovalPrompt(null)
  resetRunWritePoliciesForTests()
  resetMorningApprovalDialogsForTests()
  resetQueuedWriteGrantsForTests()
})

describe('morning approval dialog', () => {
  it('fires at 08:00, once, and a due time already past fires on the next turn', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const show = vi.fn()
    const again = vi.fn()
    armMorningApprovalDialog('vault\u0000run', now + 1000, show, now)
    armMorningApprovalDialog('vault\u0000run', now + 1000, again, now)
    await vi.advanceTimersByTimeAsync(999)
    expect(show).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(show).toHaveBeenCalledTimes(1)
    expect(again).not.toHaveBeenCalled()

    const late = vi.fn()
    armMorningApprovalDialog('vault\u0000late', now - 1, late, now)
    await vi.advanceTimersByTimeAsync(0)
    expect(late).toHaveBeenCalledTimes(1)
  })

  it('a reset cancels a dialog that has not fired', async () => {
    vi.useFakeTimers()
    const show = vi.fn()
    armMorningApprovalDialog('vault\u0000run', Date.now() + 1000, show)
    resetMorningApprovalDialogsForTests()
    await vi.advanceTimersByTimeAsync(1000)
    expect(show).not.toHaveBeenCalled()
  })

  it('after a quit, the queued grant is shown at 08:00 and the grants file is not rewritten', async () => {
    vi.useFakeTimers()
    const root = '/vaults/quit'
    const report = 'status: needs-approval'
    let text: string | null = null
    registerQueuedGrantIo(root, {
      read: async () => text,
      write: async (next) => { text = next },
    })
    await loadQueuedWriteGrants(root)
    registerRunWritePolicy('agentrun_q', {
      origin: { source: 'routine', routineName: 'Morning briefing', runId: 'agentrun_q' },
      choice: 'queue',
      unattended: true,
      vaultRoot: root,
      routineId: 'routine_1',
      dueAt: 1_000,
    })
    await expect(ensureWriteApproval('delete_object', { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_q')).rejects.toThrow(/8:00 AM/)
    await queuedWriteGrantsSettled(root)
    const saved = text
    expect(parseQueuedWriteGrants(saved ?? '')?.[0]?.owner).toBe('agentrun_q')

    chatToolApprovalGate.releaseAll()
    resetRunWritePoliciesForTests()
    resetQueuedWriteGrantsForTests()
    resetMorningApprovalDialogsForTests()

    let writesAfterQuit = 0
    registerQueuedGrantIo(root, {
      read: async () => saved,
      write: async () => { writesAfterQuit += 1 },
    })
    const prompt = vi.fn()
    registerChatToolApprovalPrompt(prompt)
    const noticed = vi.fn()
    await restoreMorningApprovalDialogs(root, noticed, 5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(noticed).toHaveBeenCalledTimes(1)
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt.mock.calls[0]?.[0].delivery).toBe('queued')
    expect(prompt.mock.calls[0]?.[0].owner).toBe('agentrun_q')
    expect(writesAfterQuit).toBe(0)
    expect(report).toBe('status: needs-approval')
    expect(chatToolByName('delete_object')).toBeTruthy()
    presentQueuedApprovals('agentrun_q')
    expect(prompt).toHaveBeenCalledTimes(2)
  })
})
