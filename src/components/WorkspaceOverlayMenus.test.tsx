import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { kindMapFixture } from '../test/kindMapFixture'
import type { KindActions } from '../app/kindHooks/kindHooks'
import { describe, expect, it, vi } from 'vitest'
import { OpenPanelMenu, WorkspaceOverlayMenus, type WorkspaceOverlayMenusDeps } from './WorkspaceOverlayMenus'
import { ReadModelProvider } from '../app/readModel/ReadModelContext'
import { testProviderTransport } from '../test/readModelTestClient'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { seededTask } from '../test/testVaultFactory'
import type { WorkspaceObject } from '../domain/types'
import { spyChatDeleteConfirm } from '../test/chatDeleteConfirmSpy'
import { ChatDeleteTestProvider } from '../test/chatDeleteTestProvider'
import { setVaultChatPinned } from '../services/chatVault'
import { resetAppNoticesForTest, useAppNotices } from '../app/appNoticeStore'
import { panelActionSpies } from '../app/panelActions.testkit'
import { objectActionSpies } from '../test/objectActions.testkit'

vi.mock(import('../services/chatVault'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    loadVaultChatMetadata: vi.fn(async () => null),
    setVaultChatPinned: vi.fn(async () => true),
    setVaultChatArchived: vi.fn(async () => true),
  }
})

function overlayDeps(overrides: Partial<WorkspaceOverlayMenusDeps> = {}): WorkspaceOverlayMenusDeps {
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    objectContextMenu: {
      ownerPanelId: 'list:tasks',
      kind: 'task',
      id: 'task_lazy',
      title: 'Task from read model',
      x: 10,
      y: 20,
      saved: true,
      pinned: false,
      archived: false,
      onGo: vi.fn(),
    },
    setObjectContextMenu: vi.fn(),
    objectChatMenu: null,
    setObjectChatMenu: vi.fn(),
    idPopover: null,
    setIdPopover: vi.fn(),
    objectBulkDeleteAction: () => ({ saved: true, disabledReason: '', onDelete: vi.fn() }),
    objectPinAction: () => ({ pinned: false, saved: false, onToggle: vi.fn() }),
    setObjectPinned: vi.fn(),
    objectArchiveAction: () => ({ archived: false, saved: true, onToggle: vi.fn() }),
    setObjectArchived: vi.fn(),
    snoozeTasksToTomorrow: vi.fn(),
    getTaskRecord: () => undefined,
    markTaskUrgent: vi.fn(),
    navActions: panelActionSpies().navActions,
    copyText: vi.fn(),
    kindActions: kindMapFixture<KindActions>(() => ({}) as never),
    cardCreateFromCapture: vi.fn(async () => null),
    ...overrides,
  }
}

function menuTarget(kind: 'task' | 'note' | 'chat', id: string) {
  return { kind, id, title: id, saved: true, pinned: false, archived: false, onGo: vi.fn() }
}

describe('WorkspaceOverlayMenus', () => {
  it('marks every selected task done or urgent, not only the first (Y10)', () => {
    const { navActions, markTaskDone } = objectActionSpies()
    const markTaskUrgent = vi.fn()
    render(<WorkspaceOverlayMenus deps={overlayDeps({
      navActions,
      markTaskUrgent,
      objectContextMenu: {
        ownerPanelId: 'list:tasks',
        kind: 'task',
        id: 'task_a',
        title: 'A',
        x: 10,
        y: 20,
        saved: true,
        pinned: false,
        archived: false,
        onGo: vi.fn(),
        targets: [menuTarget('task', 'task_a'), menuTarget('task', 'task_b')],
      },
    })} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Done' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Urgent' }))
    expect(markTaskDone).toHaveBeenCalledTimes(2)
    expect(markTaskDone).toHaveBeenCalledWith('task_a')
    expect(markTaskDone).toHaveBeenCalledWith('task_b')
    expect(markTaskUrgent).toHaveBeenCalledWith('task_a')
    expect(markTaskUrgent).toHaveBeenCalledWith('task_b')
  })

  const twoTasksMenu = {
    ownerPanelId: 'list:tasks',
    kind: 'task' as const,
    id: 'task_a',
    title: 'A',
    x: 10,
    y: 20,
    saved: true,
    pinned: false,
    archived: false,
    onGo: vi.fn(),
    targets: [menuTarget('task', 'task_a'), menuTarget('task', 'task_b')],
  }

  it("a merge runs through the kind's mergeObjects", () => {
    const mergeTasks = vi.fn(async () => {})
    render(<WorkspaceOverlayMenus deps={overlayDeps({
      objectContextMenu: twoTasksMenu,
      kindActions: kindMapFixture<KindActions>(() => ({}) as never, { task: { mergeObjects: mergeTasks } as never }),
    })} />)
    fireEvent.click(screen.getByRole('menuitem', { name: /merge/i }))
    expect(mergeTasks).toHaveBeenCalledWith(['task_a', 'task_b'])
  })

  it('a kind with no merge shows no merge entry', () => {
    render(<WorkspaceOverlayMenus deps={overlayDeps({ objectContextMenu: twoTasksMenu })} />)
    expect(screen.getByRole('menuitem', { name: 'Done' })).toBeTruthy()
    expect(screen.queryAllByRole('menuitem', { name: /merge/i })).toHaveLength(0)
  })

  it('pins every selected object, chats included, and hides task-only actions for a mixed selection', () => {
    const setObjectPinned = vi.fn()
    render(<WorkspaceOverlayMenus deps={overlayDeps({
      setObjectPinned,
      objectContextMenu: {
        ownerPanelId: 'list:tasks',
        kind: 'task',
        id: 'task_a',
        title: 'A',
        x: 10,
        y: 20,
        saved: true,
        pinned: false,
        archived: false,
        onGo: vi.fn(),
        targets: [menuTarget('task', 'task_a'), menuTarget('note', 'note_b'), menuTarget('chat', 'chat_c')],
      },
    })} />)
    expect(screen.queryByRole('menuitem', { name: 'Done' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Urgent' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Snooze' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }))
    expect(setObjectPinned).toHaveBeenCalledWith('task', 'task_a', true)
    expect(setObjectPinned).toHaveBeenCalledWith('note', 'note_b', true)
    expect(setVaultChatPinned).toHaveBeenCalledWith('/vault', 'chat_c', true)
  })

  it('keeps Snooze enabled for saved task rows that are not hydrated in memory', () => {
    render(<WorkspaceOverlayMenus deps={overlayDeps()} />)

    expect(screen.getByRole('menuitem', { name: /^snooze$/i })).toBeEnabled()
  })

  it('reads a task the window has not loaded from the read model, so a done task offers no "Done" (READ-1)', async () => {
    const done = seededTask({ id: 'task_lazy', name: 'Already done', status: 'done' })
    const index = await testVaultReadModelOf([done] as WorkspaceObject[])
    render(
      <ReadModelProvider primaryVaultId={index.vaultId} transport={testProviderTransport({ [index.vaultId]: index })}>
        <WorkspaceOverlayMenus deps={overlayDeps()} />
      </ReadModelProvider>,
    )

    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Done' })).not.toBeInTheDocument())
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeInTheDocument()
  })
})

describe('WorkspaceOverlayMenus copy link', () => {
  it('copies the object poutine link and tells the user', async () => {
    const writeText = vi.fn(async () => undefined)
    const clipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    resetAppNoticesForTest()
    try {
      render(<WorkspaceOverlayMenus deps={overlayDeps()} />)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to object' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('poutine://object/task_lazy'))
      const { result } = renderHook(() => useAppNotices())
      expect(result.current.some((notice) => notice.title === 'Link copied' && notice.message === 'Link copied')).toBe(true)
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
      resetAppNoticesForTest()
    }
  })
})

describe('WorkspaceOverlayMenus copy link vault', () => {
  it.each([
    ['a row of another mounted vault', 'vault_other', 'poutine://object/task_lazy?vault=vault_other'],
    ['a primary-vault row (no vault id)', undefined, 'poutine://object/task_lazy?vault=vault_primary'],
  ])('copies %s with its own vault, not the primary one', async (_name, rowVault, expected) => {
    const writeText = vi.fn(async () => undefined)
    const clipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      const base = overlayDeps()
      const deps = overlayDeps({ objectContextMenu: { ...base.objectContextMenu!, vaultId: rowVault } })
      render(
        <ReadModelProvider primaryVaultId="vault_primary" transport={testProviderTransport({})}>
          <WorkspaceOverlayMenus deps={deps} />
        </ReadModelProvider>,
      )
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to object' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected))
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
      resetAppNoticesForTest()
    }
  })
})

describe('WorkspaceOverlayMenus chat delete (PV6)', () => {
  it('asks before deleting a saved chat with the chat delete confirm, which names Remote Sync', async () => {
    const { remoteConfirm, chatConfirm, platformConfirm } = spyChatDeleteConfirm()
    const { navActions, close: closeWorkspacePanel } = panelActionSpies()
    render(<WorkspaceOverlayMenus deps={overlayDeps({
      navActions,
      objectContextMenu: { ownerPanelId: 'list:chats', kind: 'chat', id: 'chat_260525_090000_0a0a', title: 'Planning', x: 10, y: 20, saved: true, pinned: false, archived: false, onGo: vi.fn() },
    })} />, { wrapper: ChatDeleteTestProvider })
    fireEvent.click(screen.getByRole('menuitem', { name: /^delete$/i }))

    await waitFor(() => expect(platformConfirm).toHaveBeenCalledWith(remoteConfirm))
    expect(chatConfirm).toHaveBeenCalledWith('chat "Planning"', '/vault')
    expect(closeWorkspacePanel).not.toHaveBeenCalled()
    chatConfirm.mockRestore()
    platformConfirm.mockRestore()
  })
})

describe('OpenPanelMenu', () => {
  it('closes on Escape, like every other app menu', () => {
    const onClose = vi.fn()
    render(<div className="app-shell"><OpenPanelMenu menu={{ x: 10, y: 20, label: 'tabs', onOpen: vi.fn() }} onClose={onClose} onChoose={vi.fn()} /></div>)
    expect(screen.getByRole('menu', { name: 'Open tabs' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Open in new group names the new group, so a full iPad row says so (NOTICE-IPAD)', () => {
    const onChoose = vi.fn()
    render(<div className="app-shell"><OpenPanelMenu menu={{ x: 10, y: 20, label: 'tabs', onOpen: vi.fn() }} onClose={vi.fn()} onChoose={onChoose} /></div>)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in New Group' }))
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ mode: 'new-group-asked' }))
  })
})
