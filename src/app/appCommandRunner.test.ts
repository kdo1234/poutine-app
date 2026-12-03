import { describe, expect, it, vi } from 'vitest'
import { vaultActionSpies } from '../test/vaultActions.testkit'
import { chatActionSpies } from '../test/chatActions.testkit'
import { setWindowOllamaState } from './windowComponentStates'
import { appActionForCommandId } from './appActions'
import { makeRunAppCommand, appCommandRunnerHandledCommandIds, type AppCommandRunnerContext } from './appCommandRunner'
import { poutineCommandDefinitions } from './commandDefinitions'
import type { PoutineAppCommandId } from '../platform/appCommandTypes'
import type { WorkspacePanel } from './types'
import { VaultSwitchRefusedError } from './vaultSwitchGuard'
import { renderHook } from '@testing-library/react'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { registerPanelFindRunner } from './panelFindCommands'
import { subscribeModelPickerRequests } from './modelPickerRequests'
import { at } from '../test/at'
import { createActionRegistry, type ActionRegistry } from './actions/actionRegistry'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { answerRendererFlush } from '../tests/answerRendererFlush'

function ref<T>(current: T) {
  return { current }
}

/** The nav actions the runner reaches: a real runtime whose handlers record the action they receive. */
const ranNavActions = new WeakMap<ActionRegistry, ReturnType<typeof vi.fn>>()
const chatOpened = new WeakMap<ActionRegistry, ReturnType<typeof vi.fn>>()
const shellRan = new WeakMap<ActionRegistry, ReturnType<typeof vi.fn>>()
/** The `[id, args]` of every shell and close-many action the runner ran. */
function shellCalls(ctx: AppCommandRunnerContext) {
  return shellRan.get(ctx.navActions)!
}
const focusedPanels = new WeakMap<ActionRegistry, ReturnType<typeof vi.fn>>()
const vaultOps = new WeakMap<ActionRegistry, ReturnType<typeof vaultActionSpies>>()
/** The `vault.*` spies the runner's registry holds. */
function vaultSpies(ctx: AppCommandRunnerContext) {
  return vaultOps.get(ctx.navActions)!
}
/** The panel ids the runner focused through `panel.focus`. */
function panelFocused(ctx: AppCommandRunnerContext) {
  return focusedPanels.get(ctx.navActions)!
}
function recordingNavActions() {
  const ran = vi.fn()
  const focused = vi.fn()
  const actions = createActionRegistry()
  for (const id of ['nav.open-list', 'nav.open-object', 'nav.new-object', 'nav.open-utility', 'nav.open-eval', 'nav.open-browser', 'nav.toggle-alerts'] as const) {
    actions.register(id, (_target, args) => { ran(args) })
  }
  const shell = vi.fn()
  for (const id of ['panel.close-many', 'shell.move-focused-tab', 'shell.open-focused-raw', 'shell.open-focused-history', 'shell.toggle-focused-pinned', 'shell.open-vault-search'] as const) {
    actions.register(id, (_target, args) => { shell(id, args) })
  }
  shellRan.set(actions, shell)
  actions.register('panel.focus', (target) => { if (target.kind === 'panel') focused(target.panelId) })
  ranNavActions.set(actions, ran)
  chatOpened.set(actions, chatActionSpies(actions).open)
  vaultOps.set(actions, vaultActionSpies(actions))
  focusedPanels.set(actions, focused)
  return actions
}
function navRan(ctx: AppCommandRunnerContext) {
  return ranNavActions.get(ctx.navActions)!
}

function commandContext(overrides: Partial<AppCommandRunnerContext> = {}): AppCommandRunnerContext {
  const workspacePanels: WorkspacePanel[] = [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }]
  return {
    vaultPath: '/vault',
    activeWorkspaceTabIdRef: ref('task:one'),
    activeRightWorkspaceTabIdsRef: ref([]),
    rightWorkspaceTabGroupsRef: ref([]),
    focusedWorkspacePanelIdRef: ref('task:one'),
    workspacePanelsRef: ref(workspacePanels),
    navActions: recordingNavActions(),
    setCommandPaletteOpen: vi.fn(),
    enqueueQuickEntryRequest: vi.fn(),
    setRecoveryMessage: vi.fn(),
    publishJobs: vi.fn(),
    navigationLinks: { openTasksList: vi.fn(), setTaskListFilters: vi.fn(), openObject: vi.fn(), showMessage: vi.fn(), vaultId: 'vault_test', vaultName: () => 'Other' },
    copyFocusedObjectId: vi.fn(),
    setSidebarCollapsed: vi.fn(),
    navigateTab: vi.fn(),
    reopenClosedTab: vi.fn(),
    flushUnsavedData: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('app command runner', () => {
  it('keeps every static Mac command either mapped to an app action or handled by the runner', () => {
    const handled = new Set<PoutineAppCommandId>(appCommandRunnerHandledCommandIds)
    const missing = poutineCommandDefinitions
      .map((command) => command.id)
      .filter((id) => !appActionForCommandId(id) && !handled.has(id))

    expect(missing).toEqual([])
  })

  it('opens every command, key and link in a new group: no command forces a placement (plan addendum 4, KF12)', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    const mapped = poutineCommandDefinitions.map((command) => command.id).filter((id) => appActionForCommandId(id))
    expect(mapped).toContain('new.task')
    for (const id of mapped) await run(id)
    for (const [action] of navRan(ctx).mock.calls) expect(action, action.type).not.toHaveProperty('mode', expect.anything())
    await run('file.openSettings')
    await run({ id: 'open.chat', objectId: 'chat_260101_090000_abcd' })
    expect(navRan(ctx)).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-utility', utility: 'settings' }))
    expect(chatOpened.get(ctx.navActions)).toHaveBeenCalledWith('chat_260101_090000_abcd', undefined)
  })

  it('Choose Model… opens one chat model pill: the failed reply\'s chat, else the focused chat, else says so', async () => {
    const none = commandContext()
    await makeRunAppCommand(none)('chat.chooseModel')
    expect(none.setRecoveryMessage).toHaveBeenCalledWith('Open a chat to choose its model.')
    const openA = vi.fn()
    const openB = vi.fn()
    const unsubscribeA = subscribeModelPickerRequests({ chatId: 'chat_a', open: openA })
    const unsubscribeB = subscribeModelPickerRequests({ chatId: 'chat_b', open: openB })
    const focusedOnB = commandContext({ focusedWorkspacePanelIdRef: ref('chat:chat_b') })
    await makeRunAppCommand(focusedOnB)('chat.chooseModel')
    expect([openA.mock.calls.length, openB.mock.calls.length]).toEqual([0, 1])
    await makeRunAppCommand(focusedOnB)({ id: 'chat.chooseModel', chatId: 'chat_a' })
    expect([openA.mock.calls.length, openB.mock.calls.length]).toEqual([1, 1])
    expect(focusedOnB.setRecoveryMessage).not.toHaveBeenCalled()
    const focusedOnTask = commandContext()
    await makeRunAppCommand(focusedOnTask)('chat.chooseModel')
    expect(focusedOnTask.setRecoveryMessage).toHaveBeenCalledWith('Open a chat to choose its model.')
    unsubscribeA()
    unsubscribeB()
  })

  it('asks for an open note when Insert live table has nowhere to go', async () => {
    const ctx = commandContext()
    await makeRunAppCommand(ctx)('notes.insertLiveTable')
    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Open a note to insert a live table.')
  })

  it('saves through the unsaved-data flush and closes the focused tab', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('file.save')
    await run('navigate.closeTab')
    const wired = makeRunAppCommand(ctx)
    await wired('file.save')
    await wired('navigate.closeTab')

    expect(ctx.flushUnsavedData).toHaveBeenCalledTimes(2)
    expect(ctx.flushUnsavedData).toHaveBeenCalledWith('save', { showFieldErrors: true })
    expect(shellCalls(ctx).mock.calls).toEqual([['panel.close-many', { ids: ['task:one'] }], ['panel.close-many', { ids: ['task:one'] }]])
  })

  it('runs the menu and context-menu commands main sends: Find, Poutine Help, a link in a new group, Search Vault (SM1, SM8)', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    const found: string[] = []
    const unregister = registerPanelFindRunner((id, panelId) => { found.push(panelId ? `${id}@${panelId}` : id); return true })
    try {
      await run('find.open')
      await run('find.previous')
      await run({ id: 'find.open', browserPanelId: 'browser:1' })
      await run('help.open')
      await run({ id: 'browser.open', url: 'https://example.com/' })
      await run({ id: 'search.vault', text: 'pancakes' })
    } finally {
      unregister()
    }
    await run('find.next')

    expect(found).toEqual(['find.open', 'find.previous', 'find.open@browser:1'])
    expect(navRan(ctx)).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-utility', utility: 'docs', mode: 'new-group' }))
    expect(navRan(ctx)).toHaveBeenCalledWith({ type: 'open-browser', url: 'https://example.com/', mode: 'new-group' })
    expect(shellCalls(ctx)).toHaveBeenCalledWith('shell.open-vault-search', { text: 'pancakes' })
  })

  it('tells a vault switch it refused to keep unsaved edits, instead of throwing it away (STORE-4)', async () => {
    const refusal = new VaultSwitchRefusedError('An open panel has changes that can\'t be saved yet.')
    const ctx = commandContext()
    vaultSpies(ctx).openPath.mockRejectedValue(refusal)
    vaultSpies(ctx).choose.mockRejectedValue(refusal)
    const run = makeRunAppCommand(ctx)

    await run({ id: 'file.openVaultPath', path: '/other' })
    await run('file.chooseVault')

    expect(ctx.setRecoveryMessage).toHaveBeenCalledTimes(2)
    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith(refusal.message)
  })

  it('runs focused object menu commands through focused-panel handlers', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('object.raw')
    await run('object.id')
    await run('object.history')
    await run('object.pin')

    expect(shellCalls(ctx).mock.calls.map(([id]) => id)).toEqual(['shell.open-focused-raw', 'shell.open-focused-history', 'shell.toggle-focused-pinned'])
    expect(ctx.copyFocusedObjectId).toHaveBeenCalledTimes(1)
  })

  it('opens a poutine:// link main received from macOS, and refuses one of another vault', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    await run({ id: 'open.link', url: 'poutine://object/task_abc123' })
    await run({ id: 'open.link', url: 'poutine://object/task_abc123?vault=vault_other' })
    await run({ id: 'open.link' })
    expect(ctx.navigationLinks.openObject).toHaveBeenCalledTimes(1)
    expect(ctx.navigationLinks.openObject).toHaveBeenCalledWith('task_abc123')
    expect(ctx.navigationLinks.showMessage).toHaveBeenCalledWith('This link is for Other. Open that vault to follow it.')
  })

  it('closes an open command palette for every command but the two that open it', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    await run('commandPalette.open')
    await run('navigate.newTab')
    expect(vi.mocked(ctx.setCommandPaletteOpen).mock.calls).toEqual([[true], [true]])
    await run('file.openSettings')
    await run('view.toggleSidebar')
    expect(vi.mocked(ctx.setCommandPaletteOpen).mock.calls.slice(2)).toEqual([[false], [false]])
  })

  it('View ▸ Show/Hide Sidebar flips the sidebar (SM5)', async () => {
    const ctx = commandContext()
    await makeRunAppCommand(ctx)('view.toggleSidebar')
    const flip = vi.mocked(ctx.setSidebarCollapsed).mock.calls[0]?.[0] as (collapsed: boolean) => boolean
    expect([flip(false), flip(true)]).toEqual([true, false])
  })

  it('routes generated source creation commands through app actions', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('new.source')

    expect(navRan(ctx)).toHaveBeenCalledWith({ type: 'new-object', kind: 'source' })
  })

  it('prefills manual Quick Entry from clipboard text when no payload text is provided', async () => {
    const clipboard = { readText: vi.fn(async () => 'Clipboard note') }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('quickEntry.open')

    expect(clipboard.readText).toHaveBeenCalledTimes(1)
    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'Clipboard note',
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'mac-clipboard',
    })
  })

  it('opens blank manual Quick Entry when clipboard text is unavailable', async () => {
    const clipboard = { readText: vi.fn(async () => '') }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('quickEntry.open')

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: undefined,
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'manual',
    })
  })

  it('opens manual Quick Entry and reports when clipboard access is denied', async () => {
    const clipboard = { readText: vi.fn(async () => { throw new Error('denied') }) }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('quickEntry.open')

    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Clipboard access was denied. Allow clipboard access, or paste into Quick Entry manually.')
    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: undefined,
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'manual',
    })
  })

  it('opens image Quick Entry payloads as notes', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', imageDataUrl: 'data:image/png;base64,YWJj', source: 'mac-clipboard' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: undefined,
      imageDataUrl: 'data:image/png;base64,YWJj',
      suggestedKind: 'note',
      source: 'mac-clipboard',
    })
  })

  it('does not replace explicit Quick Entry payload text with clipboard text', async () => {
    const clipboard = { readText: vi.fn(async () => 'Clipboard note') }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', text: 'Selected text', source: 'mac-selection' })

    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'Selected text',
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'mac-selection',
    })
  })

  it('plans explicit smart-add command text before opening Quick Entry', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', text: 'Email Jamie tomorrow', source: 'smart-add' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'Email Jamie tomorrow',
      imageDataUrl: undefined,
      suggestedKind: 'task',
      source: 'smart-add',
    })
  })

  it('preserves explicit Quick Entry project overrides from source commands', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', text: 'Email Jamie tomorrow', source: 'smart-add', projectId: 'project_alpha' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'Email Jamie tomorrow',
      imageDataUrl: undefined,
      projectId: 'project_alpha',
      suggestedKind: 'task',
      source: 'smart-add',
    })
  })

  it('opens a share holding only files in Quick Entry, and shows what a share could not keep in the notice tray (SM3)', async () => {
    resetAppNoticesForTest()
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    const files = [{ name: 'Photo.heic', mimeType: 'image/heic', bytes: new Uint8Array([1]) }]

    await run({ id: 'quickEntry.open', source: 'share', shareId: '1-A.json', files })
    await run({ id: 'share.failed', shareId: '1-A.json', text: "Part of a share wasn't saved: Clip.mov could not be copied." })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith(expect.objectContaining({ shareId: '1-A.json', files, suggestedKind: 'note' }))
    expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
    const { result } = renderHook(() => useAppNotices())
    expect(result.current).toEqual([expect.objectContaining({ key: 'share-failed:1-A.json', message: "Part of a share wasn't saved: Clip.mov could not be copied." })])
    resetAppNoticesForTest()
  })

  it('runs a palette command through the registry nav action, and a failing handler notifies once without rejecting', async () => {
    resetAppNoticesForTest()
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('new.task')
    expect(navRan(ctx)).toHaveBeenCalledWith({ type: 'new-object', kind: 'task' })

    const failing = createActionRegistry()
    failing.register('nav.new-object', () => { throw new Error('create failed') })
    await expect(makeRunAppCommand({ ...ctx, navActions: failing })('new.task')).resolves.toBeUndefined()
    const { result } = renderHook(() => useAppNotices())
    expect(result.current.filter((notice) => notice.key === 'ui-promise-failure')).toHaveLength(1)
    resetAppNoticesForTest()
  })

  it('does nothing for empty smart-add payloads', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', source: 'smart-add', text: '' })

    expect(ctx.enqueueQuickEntryRequest).not.toHaveBeenCalled()
    expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
  })

  it('normalizes share URL payloads before opening Quick Entry', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', url: 'https://example.com/story', source: 'share' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'https://example.com/story',
      url: 'https://example.com/story',
      imageDataUrl: undefined,
      suggestedKind: 'note',
      source: 'share',
    })
  })

  it('normalizes share image payloads before opening Quick Entry', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', text: 'Shared screenshot', imageDataUrl: 'data:image/png;base64,YWJj', source: 'share' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith({
      text: 'Shared screenshot',
      imageDataUrl: 'data:image/png;base64,YWJj',
      suggestedKind: 'note',
      source: 'share',
    })
  })

  it('queues a Mac share with its share id and keeps its text and URL together', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', source: 'share', shareId: '1.5-ABC.json', text: 'Read later', url: 'https://example.com/story' })

    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith(expect.objectContaining({
      shareId: '1.5-ABC.json',
      text: 'Read later\n\nhttps://example.com/story',
      url: 'https://example.com/story',
      suggestedKind: 'note',
      source: 'share',
    }))
  })

  it('opens an HTML-only share as its readable text instead of refusing it as empty', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', source: 'share', shareId: '2-DEF.json', html: '<p>Rich <b>shared</b> text</p>' })

    expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
    expect(ctx.enqueueQuickEntryRequest).toHaveBeenCalledWith(expect.objectContaining({ shareId: '2-DEF.json', text: 'Rich shared text' }))
  })

  it('reports unsupported share payloads without opening Quick Entry', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run({ id: 'quickEntry.open', source: 'share', text: '' })

    expect(ctx.enqueueQuickEntryRequest).not.toHaveBeenCalled()
    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Share payload was empty or unsupported. Share text, a URL, or an image to add it to Poutine.')
  })

  it('runs Mac Send to Inbox through the Electron quick-entry bridge', async () => {
    const poutine = { captureSelectionToInbox: vi.fn(async () => undefined) }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('inbox.captureSelection')

    expect(poutine.captureSelectionToInbox).toHaveBeenCalledTimes(1)
  })

  it('reports Mac Send to Inbox bridge failures', async () => {
    const poutine = { captureSelectionToInbox: vi.fn(async () => { throw new Error('Accessibility permission is required.') }) }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('inbox.captureSelection')

    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Accessibility permission is required.')
  })

  it('runs sync and file utility commands through their native handlers', async () => {
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('sync.reindex')
    await run('file.chooseVault')
    await run({ id: 'file.openVaultPath', path: '/vaults/example' })

    expect(vaultSpies(ctx).reindex).toHaveBeenCalledTimes(1)
    expect(vaultSpies(ctx).choose).toHaveBeenCalledTimes(1)
    expect(vaultSpies(ctx).openPath).toHaveBeenCalledWith('/vaults/example', undefined)
  })

  it('creates a desktop vault at the default location (or a chosen folder) and opens it', async () => {
    const createVault = vi.fn(async (request: { location: 'default' | 'choose' }) => (
      request.location === 'choose'
        ? { ok: false as const, reason: 'cancelled' }
        : { ok: true as const, path: '/Users/me/Documents/Poutine' }
    ))
    ;(window as unknown as { poutine: unknown }).poutine = { createVault }
    try {
      const ctx = commandContext()
      const run = makeRunAppCommand(ctx)

      await run('file.createVault')
      expect(createVault).toHaveBeenCalledWith({ location: 'default' })
      expect(vaultSpies(ctx).openPath).toHaveBeenCalledWith('/Users/me/Documents/Poutine', undefined)

      await run({ id: 'file.createVault', location: 'choose' })
      expect(createVault).toHaveBeenLastCalledWith({ location: 'choose' })
      expect(vaultSpies(ctx).openPath).toHaveBeenCalledTimes(1)
      expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(window, 'poutine')
    }
  })

  it('copies the vault through Back Up Vault, leaving success to the system notification', async () => {
    const poutine = {
      backupVault: vi.fn(async (): Promise<{ ok: true; path: string } | { ok: false; reason: 'cancelled' }> => ({ ok: true, path: '/backups/Notes backup 260602-123456' })),
    }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    try {
      const ctx = commandContext()
      const run = makeRunAppCommand(ctx)

      await run('file.backupVault')

      expect(poutine.backupVault).toHaveBeenCalledWith('/vault')
      poutine.backupVault.mockResolvedValueOnce({ ok: false as const, reason: 'cancelled' })
      await run('file.backupVault')
      expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()

      poutine.backupVault.mockRejectedValueOnce(new Error('Choose a folder outside the vault. Nothing was written.'))
      await run('file.backupVault')
      expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Choose a folder outside the vault. Nothing was written.')
    } finally {
      Reflect.deleteProperty(window, 'poutine')
    }
  })

  it('runs diagnostic export and Ollama restart through platform APIs', async () => {
    const poutine = {
      exportDiagnosticBundle: vi.fn(async () => ({ ok: true, path: '/diagnostics/poutine.zip' })),
      restartOllama: vi.fn(async () => ({ ok: true })),
    }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    setWindowOllamaState({ state: 'running', checkedAt: '2026-11-09T10:00:00.000Z' })

    await run('file.exportDiagnostics')
    await run('sync.restartOllama')
    setWindowOllamaState(undefined)

    expect(poutine.exportDiagnosticBundle).toHaveBeenCalledWith('/vault', { ollama: { state: 'running', checkedAt: '2026-11-09T10:00:00.000Z' } })
    expect(poutine.restartOllama).toHaveBeenCalledTimes(1)
    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Diagnostic bundle saved to /diagnostics/poutine.zip.')
    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Ollama restart requested.')
    poutine.restartOllama.mockRejectedValueOnce(new Error('brew: no such service'))
    await run('sync.restartOllama')
    expect(ctx.setRecoveryMessage).toHaveBeenLastCalledWith('brew: no such service')
  })

  it('shares the diagnostics bundle when the host has no save dialog', async () => {
    Reflect.deleteProperty(window, 'poutine')
    const shareText = vi.fn(async (_text: string): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true }))
    initPlatformApi(testPlatformApi({
      shareText,
      readFileTail: vi.fn(async () => ({ content: '', truncated: false })),
      flushVaultGitCommits: vi.fn(async () => ({ ok: true as const })),
    }))
    const stop = answerRendererFlush(true)
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)
    try {
      await run('file.exportDiagnostics')
      expect(shareText).toHaveBeenCalledTimes(1)
      expect(String(shareText.mock.calls[0]?.[0])).toContain('"appVersion"')
      expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('Diagnostics shared.')
      shareText.mockResolvedValueOnce({ ok: false as const, reason: 'cancelled' })
      await run('file.exportDiagnostics')
      expect(ctx.setRecoveryMessage).toHaveBeenCalledTimes(1)
      shareText.mockResolvedValueOnce({ ok: false as const, reason: 'share failed' })
      await run('file.exportDiagnostics')
      expect(ctx.setRecoveryMessage).toHaveBeenLastCalledWith('share failed')
    } finally {
      stop()
      initPlatformApi(null as never)
    }
  })

  it('opens a new native window through the Electron bridge', async () => {
    const poutine = { newWindow: vi.fn(async () => ({ ok: true as const })) }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('file.newWindow')

    expect(poutine.newWindow).toHaveBeenCalledTimes(1)
    expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
  })

  it('restarts the native app through the Electron bridge command', async () => {
    const poutine = { reopenApp: vi.fn(async () => ({ ok: true as const })) }
    ;(window as unknown as { poutine: typeof poutine }).poutine = poutine
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('file.restart')

    expect(poutine.reopenApp).toHaveBeenCalledTimes(1)
    expect(ctx.setRecoveryMessage).not.toHaveBeenCalled()
  })

  it('reports when New Window is unavailable in the current app build', async () => {
    ;(window as unknown as { poutine?: undefined }).poutine = undefined
    const ctx = commandContext()
    const run = makeRunAppCommand(ctx)

    await run('file.newWindow')

    expect(ctx.setRecoveryMessage).toHaveBeenCalledWith('New Window is not available in this app build.')
  })
})

describe('Control-Tab / Control-Shift-Tab (next / previous tab in the focused group)', () => {
  const panel = (id: string): WorkspacePanel => ({ id, vaultId: 'vault_test', type: 'task', taskId: id.replace('task:', '') })
  function layout(focused: string, options: { left?: string[]; right?: string[][]; activeLeft?: string; activeRight?: string[] } = {}) {
    const left = options.left ?? ['task:l1', 'task:l2', 'task:l3']
    const right = options.right ?? [['task:r1', 'task:r2']]
    return commandContext({
      workspacePanelsRef: ref([...left, ...right.flat()].map(panel)),
      activeWorkspaceTabIdRef: ref(options.activeLeft ?? left[0] ?? ''),
      rightWorkspaceTabGroupsRef: ref(right),
      activeRightWorkspaceTabIdsRef: ref(options.activeRight ?? right.map((group) => at(group, 0))),
      focusedWorkspacePanelIdRef: ref(focused),
      })
  }

  it('moves to the next and previous tab of the focused group, wrapping at its ends', async () => {
    const next = layout('task:l2', { activeLeft: 'task:l2' })
    await makeRunAppCommand(next)('navigate.nextTab')
    expect(panelFocused(next)).toHaveBeenCalledWith('task:l3')

    const wrap = layout('task:l3', { activeLeft: 'task:l3' })
    await makeRunAppCommand(wrap)('navigate.nextTab')
    expect(panelFocused(wrap)).toHaveBeenCalledWith('task:l1')

    const previous = layout('task:l1')
    await makeRunAppCommand(previous)('navigate.previousTab')
    expect(panelFocused(previous)).toHaveBeenCalledWith('task:l3')

    const right = layout('task:r1')
    await makeRunAppCommand(right)('navigate.nextTab')
    expect(panelFocused(right)).toHaveBeenCalledWith('task:r2')
  })

  it('works when the left group is empty, never focusing an empty id', async () => {
    const ctx = layout('task:r2', { left: [], right: [['task:r1', 'task:r2']], activeLeft: '', activeRight: ['task:r2'] })
    await makeRunAppCommand(ctx)('navigate.nextTab')
    expect(panelFocused(ctx)).toHaveBeenCalledWith('task:r1')

    const unfocused = layout('', { left: [], right: [['task:r1', 'task:r2']], activeLeft: '', activeRight: ['task:r1'] })
    await makeRunAppCommand(unfocused)('navigate.nextTab')
    expect(panelFocused(unfocused)).toHaveBeenCalledWith('task:r2')
    expect(panelFocused(unfocused)).not.toHaveBeenCalledWith('')
  })

  it('runs Move Tab to Next / Previous Group through the workspace tab owner', async () => {
    const ctx = layout('task:l2', { activeLeft: 'task:l2' })
    await makeRunAppCommand(ctx)('navigate.moveTabNextGroup')
    await makeRunAppCommand(ctx)('navigate.moveTabPreviousGroup')
    expect(shellCalls(ctx).mock.calls).toEqual([['shell.move-focused-tab', { direction: 'next' }], ['shell.move-focused-tab', { direction: 'previous' }]])
  })

  it('does nothing in a group with one tab, or with no tabs', async () => {
    const single = layout('task:r1', { left: ['task:l1'], right: [['task:r1']] })
    await makeRunAppCommand(single)('navigate.nextTab')
    expect(panelFocused(single)).not.toHaveBeenCalled()
    const empty = layout('', { left: [], right: [] })
    await makeRunAppCommand(empty)('navigate.previousTab')
    expect(panelFocused(empty)).not.toHaveBeenCalled()
  })

  it('runs reopen closed tab, back and forward through the workspace tab owner (F12)', async () => {
    const context = commandContext()
    const run = makeRunAppCommand(context)
    await run('navigate.reopenClosedTab')
    await run('navigate.back')
    await run('navigate.forward')
    expect(context.reopenClosedTab).toHaveBeenCalledTimes(1)
    expect(vi.mocked(context.navigateTab).mock.calls).toEqual([['back'], ['forward']])
  })
})
