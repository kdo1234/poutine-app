import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeOverlayOpenCount, resetNativeOverlayRegistryForTests } from '../app/nativeOverlayRegistry'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { ChatToolApprovalDialog, chatToolApprovalRearmMs } from './ChatToolApprovalDialog'
import { presentChatToolApproval, resetChatToolApprovalHostForTests } from '../platform/chatToolApprovalHost'
import { chatToolApprovalGate } from '../services/chatToolWrite'

afterEach(() => {
  vi.useRealTimers()
  chatToolApprovalGate.releaseAll()
  resetChatToolApprovalHostForTests()
  resetNativeOverlayRegistryForTests()
  cleanup()
  document.body.replaceChildren()
})

describe('ChatToolApprovalDialog', () => {
  it('registers one native overlay while one dialog is shown, even when another write is queued', async () => {
    vi.useFakeTimers()
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    document.body.append(shell)
    const remove = chatToolByName('delete_object')!
    const update = chatToolByName('update_object')!
    const first = chatToolApprovalGate.submit(remove, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    const second = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    await act(async () => {
      presentChatToolApproval(first)
      presentChatToolApproval(second)
    })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(nativeOverlayOpenCount()).toBe(1)
  })

  it('says who asks to do what, what it acts on and the changes, with no countdown', async () => {
    const create = chatToolByName('create_object')!
    const pending = chatToolApprovalGate.submit(create, { kind: 'task', fields: { name: 'agent test 2' } }, { kind: 'task', path: 'task/task_1.toml', label: 'agent test 2' }, 'run-1', {
      origin: { source: 'agent', runId: 'abc33f57-50f8-49bb', agentLabel: 'Claude Code' },
    })
    render(<ChatToolApprovalDialog pending={pending} onDecide={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: 'Claude Code wants to create a task' })
    expect(dialog).toHaveTextContent('agent test 2')
    expect(dialog).toHaveTextContent('Task · task/task_1.toml')
    expect(screen.getByRole('region', { name: 'Changes' })).toHaveTextContent('+ name: "agent test 2"')
    // A chat's dialog has no countdown: it waits until answered.
    expect(screen.queryByLabelText('Approval queue')).toBeNull()
    // The run id is not shown: it means nothing to the person approving.
    expect(dialog).not.toHaveTextContent('abc33f57')
  })

  it('ignores a click before it is armed and keeps the first decision final afterwards', async () => {
    vi.useFakeTimers()
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    document.body.append(shell)
    const pending = chatToolApprovalGate.submit(chatToolByName('delete_object')!, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    const onDecide = vi.fn()
    render(<ChatToolApprovalDialog pending={pending} onDecide={onDecide} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onDecide).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs) })
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs * 4) })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onDecide.mock.calls).toEqual([['deny']])
  })

  it('keeps the production re-arm wait at 500 ms and applies it when no wait is passed (FR41)', async () => {
    expect(chatToolApprovalRearmMs).toBe(500)
    vi.useFakeTimers()
    const pending = chatToolApprovalGate.submit(chatToolByName('delete_object')!, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    const onDecide = vi.fn()
    render(<ChatToolApprovalDialog pending={pending} onDecide={onDecide} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs - 1) })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onDecide).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onDecide.mock.calls).toEqual([['approve']])
  })
})
