import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import * as modalLayer from '../components/modalLayer'
import { closePanelActionOverflowsEvent } from './panelActionOverflowEvents'
import { useWorkspaceTabMutators, type WorkspaceTabMutatorsContext } from './useWorkspaceTabMutators'
import type { WorkspacePanel } from './types'
import { programmaticOpen } from './openModeForClick'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { at } from '../test/at';
import { closeManySpy } from './panelActions.testkit'

function makeContext(overrides: Partial<WorkspaceTabMutatorsContext> = {}): WorkspaceTabMutatorsContext {
  const workspacePanels: WorkspacePanel[] = [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }]
  return {
    activeWorkspaceTabId: 'task:one',
    activeRightWorkspaceTabIds: [],
    rightWorkspaceTabGroups: [],
    focusedWorkspacePanelId: 'task:one',
    activeWorkspaceTabIdRef: { current: 'task:one' },
    activeRightWorkspaceTabIdsRef: { current: [] },
    rightWorkspaceTabGroupsRef: { current: [] },
    focusedWorkspacePanelIdRef: { current: 'task:one' },
    workspacePanelsRef: { current: workspacePanels },
    setFocusedWorkspacePanelId: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setRightWorkspaceTabGroups: vi.fn(),
    setWorkspacePanels: vi.fn(),
    requestStopLiveTranscriptIfClosing: vi.fn(),
    stopOneShotRecordingIfClosing: vi.fn(),
    clearWorkspacePanelAutosaveTimers: vi.fn(),
    discardWorkspacePanelDrafts: vi.fn(),
    saveWorkspacePanelBeforeClose: vi.fn(),
    actionsRef: { current: undefined },
    panelsThatLoseEditsOnClose: () => [],
    confirmCloseWithLostEdits: async () => true,
    ...overrides,
  }
}

describe('useWorkspaceTabMutators', () => {
  const note = (id: string): Exclude<WorkspacePanel, { type: 'list' }> => ({ id: `note:${id}`, vaultId: 'vault_test', type: 'note', noteId: id })
  /** task:one on the left, note:a and note:b in two right groups, `focused` focused. */
  function twoRightGroups(focused: string, overrides: Partial<WorkspaceTabMutatorsContext> = {}) {
    return makeContext({
      activeRightWorkspaceTabIds: ['note:a', 'note:b'],
      rightWorkspaceTabGroups: [['note:a'], ['note:b']],
      focusedWorkspacePanelId: focused,
      activeRightWorkspaceTabIdsRef: { current: ['note:a', 'note:b'] },
      rightWorkspaceTabGroupsRef: { current: [['note:a'], ['note:b']] },
      focusedWorkspacePanelIdRef: { current: focused },
      workspacePanelsRef: { current: [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }, note('a'), note('b')] },
      ...overrides,
    })
  }

  it.each([
    ['the left group', 'task:one', [['note:new'], ['note:a'], ['note:b']], ['note:new', 'note:a', 'note:b']],
    ['the first right group', 'note:a', [['note:a'], ['note:new'], ['note:b']], ['note:a', 'note:new', 'note:b']],
    ['the last right group', 'note:b', [['note:a'], ['note:b'], ['note:new']], ['note:a', 'note:b', 'note:new']],
  ])('opens an open that names no placement in a new group right after %s (plan addendum 4, defaults 2)', (_name, focused, groups, activeIds) => {
    const ctx = twoRightGroups(focused)
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('new')) })
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledWith(groups)
    expect(ctx.setActiveRightWorkspaceTabIds).toHaveBeenCalledWith(activeIds)
    expect(ctx.setFocusedWorkspacePanelId).toHaveBeenCalledWith('note:new')
  })

  it('moves keyboard focus into the panel for a user open and leaves it for a programmatic one (L2139)', () => {
    const focusOpened = vi.spyOn(modalLayer, 'focusOpenedTabPanel').mockImplementation(() => {})
    const { result } = renderHook(() => useWorkspaceTabMutators(twoRightGroups('note:a')))
    act(() => { result.current.openObjectPanel(note('user')) })
    expect(focusOpened.mock.calls).toEqual([['note:user']])
    focusOpened.mockClear()
    act(() => { result.current.openObjectPanel(note('agent'), undefined, 'push', programmaticOpen) })
    act(() => { result.current.openObjectPanel(note('a'), 'new-group', 'push', programmaticOpen) })
    act(() => { result.current.arrangeWorkspacePanelTab('note:b', 'same-group', programmaticOpen) })
    expect(focusOpened.mock.calls).toEqual([])
    focusOpened.mockRestore()
  })

  it('opens a new group from the sidebar, which is no panel, at the far right (the context resolver)', () => {
    const ctx = twoRightGroups('note:a')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    const sidebar = document.createElement('nav')
    document.body.append(sidebar)
    sidebar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    sidebar.remove()
    act(() => { result.current.openObjectPanel(note('new')) })
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledWith([['note:a'], ['note:b'], ['note:new']])
  })

  it.each([
    ['a menu giving focus back keeps the pressed panel', true, [['note:a', 'note:new'], ['note:b']]],
    ['a focus move from outside a popup takes its panel', false, [['note:a'], ['note:b', 'note:new']]],
  ])('reads the open origin when %s (the context resolver, 49c)', (_name, fromMenu, groups) => {
    const ctx = twoRightGroups('note:a')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    const host = document.createElement('div')
    host.innerHTML = '<div data-workspace-group><div data-panel-id="note:a"><button>a</button></div></div>'
      + '<div data-workspace-group><div data-panel-id="note:b"><button>b</button></div></div>'
      + '<div role="menu"><button role="menuitem">Open in Same Group</button></div><button>elsewhere</button>'
    document.body.append(host)
    const inASource = [...host.querySelectorAll('button')]
    const menuItem = at(inASource, 2)
    const elsewhere = at(inASource, 3)
    const inA = at(inASource, 0)
    const inB = at(inASource, 1)
    inA.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    ;(fromMenu ? menuItem : elsewhere).focus()
    inB.focus()

    act(() => { result.current.openObjectPanel(note('new'), 'same-group') })
    const update = vi.mocked(ctx.setRightWorkspaceTabGroups).mock.calls[0]?.[0] as (current: string[][]) => string[][]
    expect(update([['note:a'], ['note:b']])).toEqual(groups)
    host.remove()
  })

  it('focuses an object already open where it is, unless a placement moves it (default 1)', () => {
    const ctx = twoRightGroups('task:one')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('b')) })
    expect(ctx.setRightWorkspaceTabGroups).not.toHaveBeenCalled()
    expect(ctx.setActiveRightWorkspaceTabIds).toHaveBeenCalledWith(expect.any(Function))
    expect(ctx.setFocusedWorkspacePanelId).toHaveBeenCalledWith('note:b')
    act(() => { result.current.openObjectPanel(note('b'), 'same-group') })
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledTimes(1)
  })

  it('moves an open tab into a new group when the user chose "Open in New Group" from a menu', () => {
    const ctx = twoRightGroups('task:one')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('b'), 'new-group-asked') })
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledTimes(1)
  })

  it('opens a Cmd-click in the source group behind its current tab (default 4)', () => {
    const ctx = twoRightGroups('note:a')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('new'), 'same-group-background') })
    const update = vi.mocked(ctx.setRightWorkspaceTabGroups).mock.calls[0]?.[0] as (groups: string[][]) => string[][]
    expect(update([['note:a'], ['note:b']])).toEqual([['note:a', 'note:new'], ['note:b']])
    expect(ctx.setActiveRightWorkspaceTabIds).not.toHaveBeenCalled()
    expect(ctx.setFocusedWorkspacePanelId).not.toHaveBeenCalled()
  })

  it('opens in the source group with a notice when the columns are full, never in the rightmost one (default 3)', () => {
    resetAppNoticesForTest()
    const ctx = twoRightGroups('note:a', { workspaceGroupCapacity: () => 3 })
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('new')) })
    const update = vi.mocked(ctx.setRightWorkspaceTabGroups).mock.calls[0]?.[0] as (groups: string[][]) => string[][]
    expect(update([['note:a'], ['note:b']])).toEqual([['note:a', 'note:new'], ['note:b']])
    const notices = renderHook(() => useAppNotices()).result.current
    expect(notices.map((notice) => notice.key)).toContain('workspace-columns-full')
  })

  it.each([
    ['Mac', 'always' as const, undefined, true],
    ['Mac', 'always' as const, 'new-group-asked' as const, true],
    ['iPad', 'asked' as const, undefined, false],
    ['iPad', 'asked' as const, 'new-group' as const, false],
    ['iPad', 'asked' as const, 'new-group-asked' as const, true],
    ['phone', 'never' as const, undefined, false],
    ['phone', 'never' as const, 'new-group-asked' as const, false],
  ])('on %s, a full row opened with %s says so: %s', (_device, announceColumnsFull, mode, announced) => {
    resetAppNoticesForTest()
    const ctx = twoRightGroups('note:a', { workspaceGroupCapacity: () => 1, announceColumnsFull })
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.openObjectPanel(note('new'), mode) })
    const update = vi.mocked(ctx.setRightWorkspaceTabGroups).mock.calls[0]?.[0] as (groups: string[][]) => string[][]
    expect(update([['note:a'], ['note:b']])).toEqual([['note:a', 'note:new'], ['note:b']])
    const notices = renderHook(() => useAppNotices()).result.current
    expect(notices.map((notice) => notice.key).includes('workspace-columns-full')).toBe(announced)
  })

  it.each([
    ['an open with no placement', undefined, true],
    ['an open in the same group', 'same-group' as const, true],
    ['an open of an object already open', 'already-open' as const, true],
    ['a Cmd-click open behind the current tab', 'same-group-background' as const, false],
  ])('moves keyboard focus into the opened tab\'s panel for %s (49c)', async (_name, mode, focused) => {
    const ctx = twoRightGroups('note:a')
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    const target = mode === 'already-open' ? 'b' : 'new'
    const panel = Object.assign(document.createElement('div'), { className: 'workspace-tab-panel', tabIndex: -1 })
    panel.dataset.panelId = `note:${target}`
    const sidebarButton = document.createElement('button')
    document.body.append(panel, sidebarButton)
    sidebarButton.focus()

    act(() => { result.current.openObjectPanel(note(target), mode === 'already-open' ? undefined : mode) })
    await new Promise((resolve) => requestAnimationFrame(resolve))

    expect(document.activeElement).toBe(focused ? panel : sidebarButton)
    panel.remove()
    sidebarButton.remove()
  })

  it('closes panel action overflow menus when opening another panel', () => {
    const listener = vi.fn()
    window.addEventListener(closePanelActionOverflowsEvent, listener)
    const { result } = renderHook(() => useWorkspaceTabMutators(makeContext()))

    act(() => {
      result.current.openObjectPanel({ id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' })
    })

    window.removeEventListener(closePanelActionOverflowsEvent, listener)
    expect(listener).toHaveBeenCalled()
  })

  it('saves the replaced panel\'s unsaved edits before "Replace Current Tab" discards its drafts', () => {
    const calls: string[] = []
    const saveWorkspacePanelBeforeClose = vi.fn((panel: WorkspacePanel) => { calls.push(`save:${panel.id}`) })
    const discardWorkspacePanelDrafts = vi.fn((panels: WorkspacePanel[]) => { calls.push(`discard:${panels.map((panel) => panel.id).join(',')}`) })
    const { result } = renderHook(() => useWorkspaceTabMutators(makeContext({ saveWorkspacePanelBeforeClose, discardWorkspacePanelDrafts })))

    act(() => {
      result.current.openObjectPanel({ id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' }, 'replace-current')
    })

    expect(saveWorkspacePanelBeforeClose).toHaveBeenCalledWith(expect.objectContaining({ id: 'task:one' }))
    expect(calls).toEqual(['save:task:one', 'discard:task:one'])
  })

  describe('replacing a tab (A5)', () => {
    const losing = (): WorkspacePanel[] => [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }]
    const target: WorkspacePanel = { id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' }

    it('replacing a tab that would lose edits asks, and Keep editing changes nothing', async () => {
      const ctx = makeContext({ panelsThatLoseEditsOnClose: losing, confirmCloseWithLostEdits: vi.fn(async () => false) })
      const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
      await act(async () => { result.current.openObjectPanel(target, 'replace-current') })
      expect(ctx.confirmCloseWithLostEdits).toHaveBeenCalledTimes(1)
      expect(ctx.saveWorkspacePanelBeforeClose).not.toHaveBeenCalled()
      expect(ctx.setWorkspacePanels).not.toHaveBeenCalled()
      expect(ctx.setFocusedWorkspacePanelId).not.toHaveBeenCalled()
    })

    it('answering Close and discard replaces the tab', async () => {
      const ctx = makeContext({ panelsThatLoseEditsOnClose: losing, confirmCloseWithLostEdits: vi.fn(async () => true) })
      const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
      await act(async () => { result.current.openObjectPanel(target, 'replace-current') })
      expect(ctx.saveWorkspacePanelBeforeClose).toHaveBeenCalledWith(expect.objectContaining({ id: 'task:one' }))
      expect(ctx.setFocusedWorkspacePanelId).toHaveBeenCalledWith('note:one')
    })

    it('replacing a tab with nothing to lose doesn\'t ask', () => {
      const confirm = vi.fn(async () => true)
      const ctx = makeContext({ confirmCloseWithLostEdits: confirm })
      const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
      act(() => { result.current.openObjectPanel(target, 'replace-current') })
      expect(confirm).not.toHaveBeenCalled()
      expect(ctx.setFocusedWorkspacePanelId).toHaveBeenCalledWith('note:one')
    })
  })

  // W6a: a replaced panel whose save is still resolving stays open beside the new one until it is written.
  it('opens the new panel beside a replaced panel whose save is still resolving, and closes that panel and its re-keyed id once written', async () => {
    let resolveSave: (id: string) => void = () => undefined
    const saveWorkspacePanelBeforeClose = vi.fn(() => new Promise<string>((resolve) => { resolveSave = resolve }))
    const { navActions, closeMany } = closeManySpy()
    const discardWorkspacePanelDrafts = vi.fn()
    const context = makeContext({ saveWorkspacePanelBeforeClose, actionsRef: { current: navActions }, discardWorkspacePanelDrafts })
    const { result } = renderHook(() => useWorkspaceTabMutators(context))

    act(() => {
      result.current.openObjectPanel({ id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' }, 'replace-current')
    })
    expect(discardWorkspacePanelDrafts).not.toHaveBeenCalled()
    const panels = vi.mocked(context.setWorkspacePanels).mock.calls.reduce<WorkspacePanel[]>((current, [action]) => typeof action === 'function' ? action(current) : action, context.workspacePanelsRef.current)
    expect(panels.map((panel) => panel.id)).toEqual(['task:one', 'note:one'])
    resolveSave('task:task_saved')
    await vi.waitFor(() => expect(closeMany).toHaveBeenCalledWith(['task:one', 'task:task_saved']))
  })
  it.each([
    ['next', 'task:one', [['note:a', 'task:one'], ['note:b']], ['task:one', 'note:b']],
    ['next', 'note:a', [['note:b', 'note:a']], ['note:a']],
    ['previous', 'note:a', [['note:b']], ['note:b']],
  ] as const)('Move Tab to %s Group: %s joins the adjacent group and stays the active tab', (direction, focused, groups, activeIds) => {
    const ctx = twoRightGroups(focused, { workspacePanelsRef: { current: [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }, { id: 'task:two', vaultId: 'vault_test', type: 'task', taskId: 'task_two' }, note('a'), note('b')] } })
    const { result } = renderHook(() => useWorkspaceTabMutators(ctx))
    act(() => { result.current.moveFocusedTabToAdjacentGroup(direction) })
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledWith(groups)
    expect(ctx.setActiveRightWorkspaceTabIds).toHaveBeenCalledWith(activeIds)
    expect(ctx.setFocusedWorkspacePanelId).toHaveBeenCalledWith(focused)
  })

  it('Move Tab to Next Group does nothing in the last group, and Previous does nothing in the first', () => {
    const last = twoRightGroups('note:b')
    const first = twoRightGroups('task:one')
    const lastHook = renderHook(() => useWorkspaceTabMutators(last))
    const firstHook = renderHook(() => useWorkspaceTabMutators(first))
    act(() => { lastHook.result.current.moveFocusedTabToAdjacentGroup('next') })
    act(() => { firstHook.result.current.moveFocusedTabToAdjacentGroup('previous') })
    for (const ctx of [last, first]) {
      expect(ctx.setRightWorkspaceTabGroups).not.toHaveBeenCalled()
      expect(ctx.setFocusedWorkspacePanelId).not.toHaveBeenCalled()
    }
  })
})
