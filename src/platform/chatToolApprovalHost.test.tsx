import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatToolApprovalRearmMs } from '../components/ChatToolApprovalDialog'
import { type ApprovalDecision } from '../domain/chatToolApproval'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { chatToolApprovalGate, ensureWriteApproval, registerChatToolApprovalPrompt } from '../services/chatToolWrite'
import { presentChatToolApproval, registerQueuedWriteFailureNotice, resetChatToolApprovalHostForTests, setChatToolApprovalRearmMsForTests } from './chatToolApprovalHost'

afterEach(() => {
  vi.useRealTimers()
  chatToolApprovalGate.releaseAll()
  resetChatToolApprovalHostForTests()
  cleanup()
  document.body.replaceChildren()
})

function mountShell() {
  const shell = document.createElement('div')
  shell.className = 'app-shell'
  const inside = document.createElement('button')
  inside.textContent = 'Panels'
  shell.append(inside)
  const outside = document.createElement('button')
  outside.textContent = 'Elsewhere'
  document.body.append(shell, outside)
  return { shell, inside, outside }
}

function mountAppRoot() {
  const root = document.createElement('div')
  root.id = 'root'
  const shell = document.createElement('div')
  shell.className = 'app-shell'
  const inside = document.createElement('button')
  inside.textContent = 'Panels'
  const other = document.createElement('div')
  other.className = 'popup-backdrop'
  const palette = document.createElement('button')
  palette.textContent = 'Palette'
  other.append(palette)
  shell.append(inside, other)
  root.append(shell)
  document.body.append(root)
  return { root, shell, inside, other, palette }
}

async function settledDecision(decision: Promise<ApprovalDecision>): Promise<ApprovalDecision | 'pending'> {
  return await Promise.race([decision, Promise.resolve('pending' as const)])
}

/** Lets the shown dialog's re-arm guard run out (the test uses fake timers). */
async function rearmDialog() {
  await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs) })
}

describe('presentChatToolApproval', () => {
  it('shows one dialog inside the app shell, focuses Deny, and holds the rest off screen', async () => {
    vi.useFakeTimers()
    const { shell, inside, outside } = mountShell()
    const remove = chatToolByName('delete_object')!
    const update = chatToolByName('update_object')!
    const first = chatToolApprovalGate.submit(remove, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    const second = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    const resolve = vi.spyOn(chatToolApprovalGate, 'resolve')
    await act(async () => {
      presentChatToolApproval(first)
      presentChatToolApproval(second)
    })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog').closest('.app-shell')).toBe(shell)
    expect(screen.getByRole('dialog').closest('.popup-backdrop')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: /^Chat wants to change an? \w+$/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Deny' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveClass('button-danger')
    expect(inside).toHaveAttribute('inert')
    expect(outside).toHaveAttribute('inert')
    expect(screen.getByLabelText('Approval queue')).toHaveTextContent('Request 1 of 2')
    const approve = screen.getByRole('button', { name: 'Approve' })
    await rearmDialog()
    await act(async () => {
      approve.click()
      approve.click()
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: /^Chat wants to change an? \w+$/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve' })).not.toHaveClass('button-danger')
    // Alone in the queue it names no position, and its own time is counted from the moment it reached the front.
    expect(screen.queryByLabelText('Approval queue')).toBeNull()
  })

  it('denies on Escape, including a document-level Escape, and does not pass that key on', async () => {
    vi.useFakeTimers()
    mountShell()
    const remove = chatToolByName('delete_object')!
    const pending = chatToolApprovalGate.submit(remove, { id: 'task_9' }, { kind: 'task', path: 'task/task_9.toml' })
    const sawWindow = vi.fn()
    window.addEventListener('keydown', sawWindow)
    await act(async () => { presentChatToolApproval(pending) })
    await rearmDialog()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await expect(pending.decision).resolves.toBe('deny')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sawWindow).not.toHaveBeenCalled()
    window.removeEventListener('keydown', sawWindow)
  })

  it('approves a real click when the shell lives under #root and leaves other popups inert', async () => {
    vi.useFakeTimers()
    const { root, shell, inside, other } = mountAppRoot()
    const update = chatToolByName('update_object')!
    const pending = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    await act(async () => { presentChatToolApproval(pending) })
    const approve = screen.getByRole('button', { name: 'Approve' })
    const backdrop = approve.closest('.popup-backdrop')
    expect(root).not.toHaveAttribute('inert')
    expect(shell).not.toHaveAttribute('inert')
    expect(approve.closest('[inert]')).toBeNull()
    expect(backdrop).not.toHaveAttribute('inert')
    expect(inside).toHaveAttribute('inert')
    expect(other).toHaveAttribute('inert')
    await rearmDialog()
    await act(async () => { approve.click() })
    await expect(pending.decision).resolves.toBe('approve')
  })

  it('ignores Approve, Deny and Escape for the first 500 ms of a freshly mounted dialog, not only a queued one (FR41)', async () => {
    vi.useFakeTimers()
    mountAppRoot()
    const remove = chatToolByName('delete_object')!
    const pending = chatToolApprovalGate.submit(remove, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    await act(async () => { presentChatToolApproval(pending) })
    await act(async () => {
      screen.getByRole('button', { name: 'Approve' }).click()
      screen.getByRole('button', { name: 'Deny' }).click()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs - 1) })
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    expect(await settledDecision(pending.decision)).toBe('pending')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    await expect(pending.decision).resolves.toBe('approve')
  })

  it('ignores a second click that lands on the next write until the dialog rearms', async () => {
    vi.useFakeTimers()
    mountAppRoot()
    const remove = chatToolByName('delete_object')!
    const update = chatToolByName('update_object')!
    const first = chatToolApprovalGate.submit(remove, { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' })
    const second = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    await act(async () => {
      presentChatToolApproval(first)
      presentChatToolApproval(second)
    })
    await rearmDialog()
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    await expect(first.decision).resolves.toBe('approve')
    expect(screen.getByRole('dialog', { name: /^Chat wants to change an? \w+$/ })).toBeTruthy()
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    expect(await settledDecision(second.decision)).toBe('pending')
    await act(async () => { await vi.advanceTimersByTimeAsync(chatToolApprovalRearmMs) })
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    await expect(second.decision).resolves.toBe('approve')
  })

  it('does not deny when Escape was already handled by another popup', async () => {
    const { palette } = mountAppRoot()
    const update = chatToolByName('update_object')!
    const pending = chatToolApprovalGate.submit(update, { id: 'note_1', fields: { body: 'x' } }, { kind: 'note', path: 'note/note_1.md', label: 'Notes' })
    await act(async () => { presentChatToolApproval(pending) })
    palette.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') event.preventDefault()
    })
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { palette.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(await settledDecision(pending.decision)).toBe('pending')
    expect(screen.getByRole('dialog', { name: /^Chat wants to change an? \w+$/ })).toBeTruthy()
  })

  it('reports an approved morning write that does not save', async () => {
    vi.useFakeTimers()
    mountAppRoot()
    const reported = vi.fn()
    registerQueuedWriteFailureNotice(reported)
    const remove = chatToolByName('delete_object')!
    const pending = chatToolApprovalGate.submit(remove, { id: 'task_1' }, { label: 'Harbor' }, 'agentrun_q', { delivery: 'queued' })
    await act(async () => { presentChatToolApproval(pending) })
    await rearmDialog()
    await act(async () => { screen.getByRole('button', { name: 'Approve' }).click() })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(reported).toHaveBeenCalledWith('Delete an object', "Couldn't save the approved write. The vault is not open for chat writes.")
  })
  it('clears the shown dialog when the run is cancelled while the write is pending (AI11, ledger L1222)', async () => {
    const controller = new AbortController()
    registerChatToolApprovalPrompt(presentChatToolApproval)
    try {
      let asked!: Promise<string | null>
      await act(async () => {
        asked = ensureWriteApproval('delete_object', { id: 'task_1' }, { kind: 'task', path: 'task/task_1.toml', label: 'Harbor' }, 'agentrun_c', controller.signal)
      })
      expect(screen.getByRole('dialog')).toBeTruthy()
      await act(async () => { controller.abort() })
      await expect(asked).resolves.toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.querySelector('.popup-backdrop')).toBeNull()
    } finally {
      registerChatToolApprovalPrompt(null)
    }
  })

  it('draws a chat\'s dialog over that chat\'s panel only: other panels and tabs stay usable', async () => {
    setChatToolApprovalRearmMsForTests(0)
    const shell = mountShell().shell
    const panel = (chatId: string, label: string) => {
      const section = document.createElement('section')
      section.dataset.chatPanelId = chatId
      const button = document.createElement('button')
      button.textContent = label
      section.append(button)
      shell.append(section)
      return { section, button }
    }
    const asking = panel('chat_a', 'Send in chat A')
    const other = panel('chat_b', 'Send in chat B')
    const create = chatToolByName('create_object')!
    const pending = chatToolApprovalGate.submit(create, { kind: 'task', fields: { name: 'x' } }, { kind: 'task', label: 'x' }, 'run-1', {
      origin: { source: 'agent', agentLabel: 'Claude Code', chatId: 'chat_a' },
    })
    await act(async () => { presentChatToolApproval(pending) })
    const dialog = screen.getByRole('dialog', { name: 'Claude Code wants to create a task' })
    expect(asking.section.contains(dialog)).toBe(true)
    // Only the asking chat's own content is blocked.
    expect(asking.button.inert).toBe(true)
    expect(other.button.inert).toBe(false)
    expect(other.section.inert).toBe(false)
    const clicked = vi.fn()
    other.button.addEventListener('click', clicked)
    other.button.click()
    expect(clicked).toHaveBeenCalled()
    // Escape inside the dialog denies it, once it has armed (the re-arm wait is shortened for the test).
    const deny = within(dialog).getByRole('button', { name: 'Deny' })
    deny.focus()
    await vi.waitFor(() => {
      fireEvent.keyDown(deny, { key: 'Escape' })
      expect(chatToolApprovalGate.findPending('create_object', { kind: 'task', fields: { name: 'x' } }, 'run-1', 'chat_a')).toBeNull()
    })
    await expect(pending.decision).resolves.toBe('deny')
    await act(async () => {})
    expect(asking.button.inert).toBe(false)
  })

  it('falls back to an app-wide dialog when the asking chat is not open', async () => {
    mountShell()
    const create = chatToolByName('create_object')!
    const pending = chatToolApprovalGate.submit(create, { kind: 'task', fields: { name: 'y' } }, { kind: 'task', label: 'y' }, 'run-2', {
      origin: { source: 'chat', chatId: 'chat_closed' },
    })
    await act(async () => { presentChatToolApproval(pending) })
    expect(screen.getByRole('dialog', { name: 'Chat wants to create a task' }).closest('.popup-backdrop-panel')).toBeNull()
  })

  it('SEC: a panel-scoped dialog goes app-wide when its chat panel closes and returns when the panel reopens', async () => {
    setChatToolApprovalRearmMsForTests(0)
    const shell = mountShell().shell
    const open = () => {
      const section = document.createElement('section')
      section.dataset.chatPanelId = 'chat_a'
      shell.append(section)
      return section
    }
    let section = open()
    const create = chatToolByName('create_object')!
    const pending = chatToolApprovalGate.submit(create, { kind: 'task', fields: { name: 'z' } }, { kind: 'task', label: 'z' }, 'run-3', {
      origin: { source: 'agent', agentLabel: 'Claude Code', chatId: 'chat_a' },
    })
    await act(async () => { presentChatToolApproval(pending) })
    const name = 'Claude Code wants to create a task'
    expect(section.contains(screen.getByRole('dialog', { name }))).toBe(true)
    await act(async () => { section.remove(); await Promise.resolve() })
    await vi.waitFor(() => {
      expect(screen.getByRole('dialog', { name }).closest('.popup-backdrop-panel')).toBeNull()
    })
    expect(document.body.contains(screen.getByRole('dialog', { name }))).toBe(true)
    await act(async () => { section = open(); await Promise.resolve() })
    await vi.waitFor(() => {
      expect(section.contains(screen.getByRole('dialog', { name }))).toBe(true)
    })
    chatToolApprovalGate.resolve(pending.id, 'deny')
  })
})
