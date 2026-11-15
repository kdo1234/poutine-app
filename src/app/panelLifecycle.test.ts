import { afterEach, describe, expect, it, vi } from 'vitest'
import { closePanelActionOverflowsEvent } from './panelActionOverflowEvents'
import { panelSaveHold, resetPanelSaveHoldsForTest } from './panelSaveHold'
import { createActionRegistry } from './actions/actionRegistry'
import { closePanelsAction, makeCloseWorkspacePanels, makeToggleExpandedPanel, registerPanelLifecycleActions, runPanelAction, type CloseWorkspacePanelsDeps } from './panelLifecycle'
import { makeTabNavigationStore } from './tabNavigationHistory'
import type { WorkspacePanel } from './types'

function applySetState<T>(current: T, action: T | ((value: T) => T)) {
  return typeof action === 'function' ? (action as (value: T) => T)(current) : action
}

type ClosePanelTestState = {
  workspacePanels: WorkspacePanel[]
  rightWorkspaceTabGroups: string[][]
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  focusedWorkspacePanelId: string
}

/** State plus the refs a render keeps in step with it (useAppShellLocalState, useObjectDraft). */
function makeDeps(overrides: Partial<CloseWorkspacePanelsDeps> = {}, initialState: Partial<ClosePanelTestState> = {}) {
  let workspacePanels: WorkspacePanel[] = initialState.workspacePanels ?? [
    { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' },
    { id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' },
    { id: 'chat:one', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260525_090000_0a0a' },
  ]
  let rightWorkspaceTabGroups = initialState.rightWorkspaceTabGroups ?? [['task:one', 'note:one', 'chat:one']]
  let activeRightWorkspaceTabIds = initialState.activeRightWorkspaceTabIds ?? ['chat:one']
  let activeWorkspaceTabId = initialState.activeWorkspaceTabId ?? ''
  let focusedWorkspacePanelId = initialState.focusedWorkspacePanelId ?? 'chat:one'
  let inPanelsUpdater = false
  const violations: string[] = []
  const guard = (name: string) => { if (inPanelsUpdater) violations.push(name) }
  const deps: CloseWorkspacePanelsDeps = {
    tabNavigation: makeTabNavigationStore(),
    workspacePanelsRef: { current: workspacePanels },
    rightWorkspaceTabGroupsRef: { current: rightWorkspaceTabGroups },
    activeWorkspaceTabIdRef: { current: activeWorkspaceTabId },
    activeRightWorkspaceTabIdsRef: { current: activeRightWorkspaceTabIds },
    focusedWorkspacePanelIdRef: { current: focusedWorkspacePanelId },
    setRightWorkspaceTabGroups: (action) => {
      guard('setRightWorkspaceTabGroups')
      rightWorkspaceTabGroups = applySetState(rightWorkspaceTabGroups, action)
      deps.rightWorkspaceTabGroupsRef.current = rightWorkspaceTabGroups
    },
    setActiveRightWorkspaceTabIds: (action) => {
      guard('setActiveRightWorkspaceTabIds')
      activeRightWorkspaceTabIds = applySetState(activeRightWorkspaceTabIds, action)
      deps.activeRightWorkspaceTabIdsRef.current = activeRightWorkspaceTabIds
    },
    setWorkspacePanels: (action) => {
      inPanelsUpdater = true
      try { workspacePanels = applySetState(workspacePanels, action) } finally { inPanelsUpdater = false }
      deps.workspacePanelsRef.current = workspacePanels
    },
    setActiveWorkspaceTabId: (action) => {
      guard('setActiveWorkspaceTabId')
      activeWorkspaceTabId = applySetState(activeWorkspaceTabId, action)
      deps.activeWorkspaceTabIdRef.current = activeWorkspaceTabId
    },
    setFocusedWorkspacePanelId: (action) => {
      guard('setFocusedWorkspacePanelId')
      focusedWorkspacePanelId = applySetState(focusedWorkspacePanelId, action)
      deps.focusedWorkspacePanelIdRef.current = focusedWorkspacePanelId
    },
    setWorkspaceGroupShares: vi.fn(),
    setWorkspaceTabContextMenu: vi.fn(),
    requestStopLiveTranscriptIfClosing: vi.fn(),
    stopOneShotRecordingIfClosing: vi.fn(),
    clearWorkspacePanelAutosaveTimers: vi.fn(),
    dismissPanelOwnedPopovers: vi.fn(),
    saveWorkspacePanelBeforeClose: vi.fn(),
    discardWorkspacePanelDrafts: vi.fn(),
    panelsThatLoseEditsOnClose: () => [],
    confirmCloseWithLostEdits: async () => true,
    ...overrides,
  }
  return {
    deps,
    state: () => ({ workspacePanels, rightWorkspaceTabGroups, activeRightWorkspaceTabIds, activeWorkspaceTabId, focusedWorkspacePanelId }),
    /** A later render's layout (the user moved tabs while a save resolved). */
    setLayout: (next: Partial<ClosePanelTestState>) => {
      workspacePanels = next.workspacePanels ?? workspacePanels
      rightWorkspaceTabGroups = next.rightWorkspaceTabGroups ?? rightWorkspaceTabGroups
      activeRightWorkspaceTabIds = next.activeRightWorkspaceTabIds ?? activeRightWorkspaceTabIds
      activeWorkspaceTabId = next.activeWorkspaceTabId ?? activeWorkspaceTabId
      focusedWorkspacePanelId = next.focusedWorkspacePanelId ?? focusedWorkspacePanelId
      deps.workspacePanelsRef.current = workspacePanels
      deps.rightWorkspaceTabGroupsRef.current = rightWorkspaceTabGroups
      deps.activeRightWorkspaceTabIdsRef.current = activeRightWorkspaceTabIds
      deps.activeWorkspaceTabIdRef.current = activeWorkspaceTabId
      deps.focusedWorkspacePanelIdRef.current = focusedWorkspacePanelId
    },
    updaterViolations: () => violations,
  }
}

/**
 * A late save: the first save before close resolves once written (or rejects); the close that
 * follows it finds nothing left to save. `rekey` renames the panel at once, as a new person's save does.
 */
function lateSave(deps: CloseWorkspacePanelsDeps, rekey?: { from: string; to: WorkspacePanel }) {
  let settle: { resolve: (id: string | undefined) => void; reject: (error: Error) => void } = { resolve: () => undefined, reject: () => undefined }
  deps.saveWorkspacePanelBeforeClose = vi.fn<(panel: WorkspacePanel) => unknown>(() => undefined).mockImplementationOnce(() => {
    if (rekey) deps.setWorkspacePanels((current) => current.map((panel) => panel.id === rekey.from ? rekey.to : panel))
    return new Promise<string | undefined>((resolve, reject) => { settle = { resolve, reject } })
  })
  return { resolve: (id: string | undefined) => settle.resolve(id), reject: (error: Error) => settle.reject(error) }
}

const alex: WorkspacePanel = { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' }
const rekeyingPersonSave = (deps: CloseWorkspacePanelsDeps) => lateSave(deps, { from: 'person:', to: alex }).resolve

function closeOne(deps: CloseWorkspacePanelsDeps, id: string) {
  makeCloseWorkspacePanels(deps)([id])
}

describe('makeCloseWorkspacePanels (the one tab-closing owner)', () => {
  it('keeps a tab open and changes nothing while it asks about edits it cannot save, and closes it when told to (A5)', async () => {
    const answers: Array<(close: boolean) => void> = []
    const { deps, state } = makeDeps({
      panelsThatLoseEditsOnClose: (ids) => ids.includes('note:one') ? [{ id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'one' }] : [],
      confirmCloseWithLostEdits: () => new Promise<boolean>((resolve) => { answers.push(resolve) }),
    })
    const before = state().workspacePanels.map((panel) => panel.id)
    closeOne(deps, 'note:one')
    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(before)
    expect(deps.saveWorkspacePanelBeforeClose).not.toHaveBeenCalled()
    expect(deps.discardWorkspacePanelDrafts).not.toHaveBeenCalled()
    answers[0]?.(false)
    await Promise.resolve()
    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(before)
    closeOne(deps, 'note:one')
    answers[1]?.(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(state().workspacePanels.map((panel) => panel.id)).not.toContain('note:one')
    expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledTimes(1)
  })

  it('does not ask when no closing tab loses edits (A5)', () => {
    const confirm = vi.fn(async () => true)
    const { deps, state } = makeDeps({ confirmCloseWithLostEdits: confirm })
    closeOne(deps, 'note:one')
    expect(confirm).not.toHaveBeenCalled()
    expect(state().workspacePanels.map((panel) => panel.id)).not.toContain('note:one')
    expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledTimes(1)
  })

  it('focuses the previous top tab in the same stack when the active iPhone tab closes', () => {
    const { deps, state } = makeDeps()
    const listener = vi.fn()
    window.addEventListener(closePanelActionOverflowsEvent, listener)

    closeOne(deps, 'chat:one')

    window.removeEventListener(closePanelActionOverflowsEvent, listener)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['task:one', 'note:one'])
    expect(state().rightWorkspaceTabGroups).toEqual([['task:one', 'note:one']])
    expect(state().activeRightWorkspaceTabIds).toEqual(['note:one'])
    expect(state().focusedWorkspacePanelId).toBe('note:one')
  })

  it('puts a closed tab on the closed-tab stack for Cmd-Shift-T, most recent first', () => {
    const { deps } = makeDeps()
    closeOne(deps, 'note:one')
    closeOne(deps, 'task:one')
    expect(deps.tabNavigation.popClosed(new Set())?.id).toBe('task:one')
    expect(deps.tabNavigation.popClosed(new Set())?.id).toBe('note:one')
    expect(deps.tabNavigation.popClosed(new Set())).toBeUndefined()
  })

  it('keeps the current focus when closing an inactive tab', () => {
    const { deps, state } = makeDeps()

    closeOne(deps, 'task:one')

    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['note:one', 'chat:one'])
    expect(state().focusedWorkspacePanelId).toBe('chat:one')
  })

  it('removes the retargeted panel id returned by a forced save before close', () => {
    const initialPanels: WorkspacePanel[] = [
      { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' },
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
    ]
    const savedPanels: WorkspacePanel[] = [
      { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' },
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
    ]
    const { deps, state } = makeDeps({
      setWorkspacePanels: (action) => {
        deps.workspacePanelsRef.current = applySetState(savedPanels, action)
      },
      saveWorkspacePanelBeforeClose: vi.fn(() => 'person:person_alex'),
    }, {
      workspacePanels: initialPanels,
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      activeWorkspaceTabId: 'person:',
      focusedWorkspacePanelId: 'person:',
    })

    closeOne(deps, 'person:')

    expect(deps.workspacePanelsRef.current.map((panel) => panel.id)).toEqual(['task:one'])
    expect(state().activeWorkspaceTabId).toBe('task:one')
    expect(deps.dismissPanelOwnedPopovers).toHaveBeenCalledWith(new Set(['person:', 'person:person_alex']))
    expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledWith(
      [{ id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' }],
      { preservePendingTargetsForPanelIds: new Set(['person:']) },
    )
  })

  // W6a: a save still resolving at close keeps its panel and drafts until the edit is on disk.
  it('keeps a panel whose save is still resolving open with its drafts, then closes it and its re-keyed id once written', async () => {
    const initialPanels: WorkspacePanel[] = [
      { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' },
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
    ]
    const { deps, state } = makeDeps({}, {
      workspacePanels: initialPanels,
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      activeWorkspaceTabId: 'person:',
      focusedWorkspacePanelId: 'person:',
    })
    const resolveSave = rekeyingPersonSave(deps)

    closeOne(deps, 'person:')

    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['task:one', 'person:person_alex'])
    expect(deps.discardWorkspacePanelDrafts).not.toHaveBeenCalled()
    resolveSave('person:person_alex')
    await vi.waitFor(() => expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['task:one']))
    expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledWith([alex], { preservePendingTargetsForPanelIds: new Set() })
  })

  it.each([
    ['is written', (save: ReturnType<typeof lateSave>) => save.resolve(undefined), ['note:one', 'chat:one']],
    ['fails', (save: ReturnType<typeof lateSave>) => save.reject(new Error('A save failed.')), ['task:one', 'note:one', 'chat:one']],
  ])('closes a held panel when its save %s, and otherwise leaves it open with its edits', async (_label, settle, openIds) => {
    const { deps, state } = makeDeps()
    const save = lateSave(deps)

    closeOne(deps, 'task:one')
    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['task:one', 'note:one', 'chat:one'])
    settle(save)

    await vi.waitFor(() => expect(state().workspacePanels.map((panel) => panel.id)).toEqual(openIds))
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (openIds.includes('task:one')) expect(deps.discardWorkspacePanelDrafts).not.toHaveBeenCalled()
    else expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledWith([expect.objectContaining({ id: 'task:one' })], { preservePendingTargetsForPanelIds: new Set() })
  })

  it('closes a late re-keyed id against the current layout, never the layout of the render that started the close', async () => {
    const { deps, state, setLayout } = makeDeps({}, {
      workspacePanels: [
        { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
        { id: 'task:r1', vaultId: 'vault_test', type: 'task', taskId: 'task_r1' },
      ],
      rightWorkspaceTabGroups: [['task:r1']],
      activeRightWorkspaceTabIds: ['task:r1'],
      activeWorkspaceTabId: 'person:',
      focusedWorkspacePanelId: 'person:',
    })
    const resolveSave = rekeyingPersonSave(deps)

    closeOne(deps, 'person:')
    // While the save resolves, the user opens a second right group.
    setLayout({
      workspacePanels: [...state().workspacePanels, { id: 'task:r2', vaultId: 'vault_test', type: 'task', taskId: 'task_r2' }],
      rightWorkspaceTabGroups: [['task:r1'], ['task:r2']],
      activeRightWorkspaceTabIds: ['task:r1', 'task:r2'],
      focusedWorkspacePanelId: 'task:r2',
    })
    resolveSave('person:person_alex')

    await vi.waitFor(() => expect(state().workspacePanels.map((panel) => panel.id)).toEqual(['task:r1', 'task:r2']))
    expect(state().rightWorkspaceTabGroups).toEqual([['task:r1'], ['task:r2']])
    expect(state().activeRightWorkspaceTabIds).toEqual(['task:r1', 'task:r2'])
    expect(state().focusedWorkspacePanelId).toBe('task:r2')
  })

  it('never sets other state from inside the panels state updater', () => {
    const { deps, updaterViolations } = makeDeps()
    closeOne(deps, 'chat:one')
    expect(updaterViolations()).toEqual([])
  })
})

describe('a panel held open by its own late save (FEAT-PANEL-SAVING)', () => {
  const openIds = (state: () => { workspacePanels: WorkspacePanel[] }) => state().workspacePanels.map((panel) => panel.id)
  afterEach(() => resetPanelSaveHoldsForTest())

  it('shows Saving while the held write is pending and clears it once the panel closes', async () => {
    const { deps, state } = makeDeps()
    const save = lateSave(deps)
    closeOne(deps, 'task:one')
    expect(panelSaveHold('task:one')).toEqual({ status: 'saving' })
    expect(panelSaveHold('note:one')).toBeUndefined()
    save.resolve(undefined)
    await vi.waitFor(() => expect(openIds(state)).not.toContain('task:one'))
    expect(panelSaveHold('task:one')).toBeUndefined()
  })

  it('keeps the panel open with the reason when its own save failed, and Retry saves and closes it', async () => {
    const { deps, state } = makeDeps()
    const save = lateSave(deps)
    closeOne(deps, 'task:one')
    save.reject(new Error('EACCES: permission denied'))
    await vi.waitFor(() => expect(panelSaveHold('task:one')?.status).toBe('failed'))
    const hold = panelSaveHold('task:one')
    expect(hold).toMatchObject({ status: 'failed', reason: 'EACCES: permission denied' })
    expect(openIds(state)).toContain('task:one')
    if (hold?.status === 'failed') hold.retry()
    await vi.waitFor(() => expect(openIds(state)).not.toContain('task:one'))
    expect(deps.saveWorkspacePanelBeforeClose).toHaveBeenCalledTimes(2)
    expect(panelSaveHold('task:one')).toBeUndefined()
  })

  it('Close anyway closes the failed panel without saving it again and discards its drafts', async () => {
    const { deps, state } = makeDeps()
    const save = lateSave(deps)
    closeOne(deps, 'task:one')
    save.reject(new Error('disk full'))
    await vi.waitFor(() => expect(panelSaveHold('task:one')?.status).toBe('failed'))
    const hold = panelSaveHold('task:one')
    if (hold?.status === 'failed') hold.closeAnyway()
    expect(openIds(state)).not.toContain('task:one')
    expect(deps.saveWorkspacePanelBeforeClose).toHaveBeenCalledTimes(1)
    expect(deps.discardWorkspacePanelDrafts).toHaveBeenCalledWith([expect.objectContaining({ id: 'task:one' })], { preservePendingTargetsForPanelIds: new Set() })
    expect(panelSaveHold('task:one')).toBeUndefined()
  })
})

describe('panel lifecycle actions on the registry (AR-4; APP-2, UI-2, UI-4)', () => {
  function registered(overrides: Partial<Parameters<typeof registerPanelLifecycleActions>[1]> = {}, notify = vi.fn()) {
    const actions = createActionRegistry({ notify })
    const handlers = { close: vi.fn(), focus: vi.fn(), expand: vi.fn(), replace: vi.fn(), ...overrides }
    registerPanelLifecycleActions(actions, handlers)
    return { actions, handlers, notify }
  }

  it('closes many panels through panel.close-many, carrying the discard option only when set', () => {
    const close = vi.fn()
    const { actions } = registered({ close })
    closePanelsAction(actions, ['a', 'b'])
    closePanelsAction(actions, ['c'], { discard: true })
    expect(close.mock.calls).toEqual([[['a', 'b'], undefined], [['c'], { discard: true }]])
  })

  it('runs close, focus and expand on the panel its target names and replace with its source panel', async () => {
    const replace = vi.fn()
    const { actions, handlers } = registered({ replace })
    await actions.run('panel.close', { kind: 'panel', panelId: 'chat:two' })
    await actions.run('panel.focus', { kind: 'panel', panelId: 'chat:two' })
    await actions.run('panel.expand', { kind: 'panel', panelId: 'chat:two' })
    await actions.run('panel.replace', { kind: 'panel', panelId: 'eval:a' }, { tab: 'pairs', path: '/p.json' })
    runPanelAction(actions, 'panel.replace', undefined, { tab: 'eval', path: '/q.json' })
    await Promise.resolve()
    expect(handlers.close).toHaveBeenCalledWith(['chat:two'])
    expect(handlers.focus).toHaveBeenCalledWith('chat:two')
    expect(handlers.expand).toHaveBeenCalledWith('chat:two')
    expect(replace.mock.calls).toEqual([['pairs', '/p.json', 'eval:a'], ['eval', '/q.json', undefined]])
  })

  it('does nothing for a target that names no panel', async () => {
    const { actions, handlers } = registered()
    await actions.run('panel.close', { kind: 'none' })
    expect(handlers.close).not.toHaveBeenCalled()
  })

  it('notifies once and does not reject when a handler fails', async () => {
    const error = new Error('close failed')
    const { actions, notify } = registered({ close: () => { throw error } })
    await expect(actions.run('panel.close', { kind: 'panel', panelId: 'chat:one' })).resolves.toEqual({ status: 'failed', error })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(error)
  })

  it('closing one panel through the registry leaves another panel open and keeps its expanded state', () => {
    const { deps, state } = makeDeps()
    const before = state().workspacePanels.map((panel) => panel.id)
    expect(before.length).toBeGreaterThan(1)
    let expanded = before[1] ?? ''
    const { actions } = registered({
      close: makeCloseWorkspacePanels(deps),
      expand: makeToggleExpandedPanel({ setFocusedWorkspacePanelId: vi.fn(), setExpandedWorkspacePanelId: (action) => { expanded = applySetState(expanded, action) } }),
    })
    runPanelAction(actions, 'panel.close', before[0] ?? '')
    expect(state().workspacePanels.map((panel) => panel.id)).toEqual(before.slice(1))
    expect(expanded).toBe(before[1])
    runPanelAction(actions, 'panel.expand', before[1] ?? '')
    expect(expanded).toBe('')
  })
})
