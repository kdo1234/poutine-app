import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { createAppSettingsPatchTracker } from '../services/appSettingsPatch'
import { openOverlayLayer } from '../components/modalLayer'
import { useAppShellSideEffects, type UseAppShellSideEffectsDeps } from './useAppShellSideEffects'
import { testPlatformApi } from '../test/testPlatformApi'
import { installUnsavedFlushBridge } from '../platform/unsavedFlushBridge'

const quitLock = vi.hoisted(() => ({ lockInputForQuit: vi.fn() }))
vi.mock(import('./quitInputLock'), async (importOriginal) => ({ ...await importOriginal(), ...quitLock }))

function defaultDeps(overrides: Partial<UseAppShellSideEffectsDeps> = {}): UseAppShellSideEffectsDeps {
  return {
    expandedWorkspacePanelId: '',
    workspacePanels: [],
    setExpandedWorkspacePanelId: vi.fn(),
    runAppCommand: vi.fn(),
    flushUnsavedData: vi.fn(),
    vaultSettingsDirty: true,
    settingsAutosaveKey: 'initial',
    workspaceReady: true,
    saveSystemPromptSetting: vi.fn(),
    appSettingsLoadedRef: { current: false },
    appSettingsPatchTracker: createAppSettingsPatchTracker(),
    tabLayoutPersistenceReady: false,
    theme: 'system',
    layoutDensity: 'dense',
    fontScalePercent: 0,
    selectedModel: { provider: 'openai', model: 'gpt-4.1' },
    ollamaBaseUrl: 'http://localhost:11434',
    embeddingModel: 'nomic-embed-text',
    transcriptBackend: 'whisper-cpp',
    transcriptLanguage: 'en',
    transcriptOnDeviceOnly: false,
    lockEnabled: false,
    lockTimeout: '5m',
    notificationsEnabled: false,
    vaultPath: '/vault',
    windowId: 'window_1',
    vaultId: 'vault_1',
    currentWorkspaceTabLayout: () => ({
      activeWorkspaceTabId: '',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [],
    }),
    activeRightWorkspaceTabIds: [],
    activeWorkspaceTabId: '',
    rightWorkspaceTabGroups: [],
    workspaceGroupShares: [],
    workspaceSplitPercent: 50,
    sidebarWidth: 220,
    sidebarCollapsed: false,
    sidebarSaved: true,
    ...overrides,
  }
}

function installSettingsApi() {
  const writeAppSettings = vi.fn(async () => ({ ok: true as const }))
  const saveWindowTabLayout = vi.fn(async () => ({ ok: true as const }))
  initPlatformApi(testPlatformApi({ writeAppSettings, saveWindowTabLayout }))
  return { writeAppSettings, saveWindowTabLayout }
}

async function expectSavedTabLayout(
  layout: ReturnType<UseAppShellSideEffectsDeps['currentWorkspaceTabLayout']>,
  sidebarDeps: Partial<Pick<UseAppShellSideEffectsDeps, 'sidebarWidth' | 'sidebarCollapsed' | 'sidebarSaved'>> = {},
  sidebar: { width: number; collapsed: boolean } | null = { width: 220, collapsed: false },
) {
  const { writeAppSettings, saveWindowTabLayout } = installSettingsApi()

  renderHook(() => useAppShellSideEffects(defaultDeps({
    appSettingsLoadedRef: { current: true },
    tabLayoutPersistenceReady: true,
    activeWorkspaceTabId: layout.activeWorkspaceTabId,
    activeRightWorkspaceTabIds: layout.activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups: layout.rightWorkspaceTabGroups,
    workspaceGroupShares: layout.workspaceGroupShares,
    workspacePanels: layout.workspacePanels,
    currentWorkspaceTabLayout: () => layout,
    ...sidebarDeps,
  })))

  await waitFor(() => expect(saveWindowTabLayout).toHaveBeenCalledWith({
    sessionId: 'window_1',
    vaultId: 'vault_1',
    layout,
    ...(sidebar ? { sidebar } : {}),
  }))
  expect(writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ windows: expect.anything() }))
}

describe('useAppShellSideEffects settings autosave', () => {
  afterEach(() => {
    initPlatformApi(undefined as never)
  })

  it('persists the Apple Speech on-device preference with app settings', async () => {
    const { writeAppSettings } = installSettingsApi()

    renderHook(() => useAppShellSideEffects(defaultDeps({
      appSettingsLoadedRef: { current: true },
      tabLayoutPersistenceReady: true,
      transcriptBackend: 'apple-speech',
      transcriptOnDeviceOnly: true,
    })))

    await waitFor(() => expect(writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      transcriptBackend: 'apple-speech',
      transcriptOnDeviceOnly: true,
    })))
  })

  it('sends only the keys this window changed, so another window\'s edits survive (ST1)', async () => {
    const { writeAppSettings } = installSettingsApi()
    const appSettingsPatchTracker = createAppSettingsPatchTracker()
    const booted = defaultDeps({ appSettingsLoadedRef: { current: true }, tabLayoutPersistenceReady: true, appSettingsPatchTracker })
    const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), { initialProps: booted })
    await waitFor(() => expect(writeAppSettings).toHaveBeenCalledTimes(1))
    // Another window turned the lock on meanwhile; this window heard it, then its user changes the text size.
    appSettingsPatchTracker.remember({ lockEnabled: true })
    rerender({ ...booted, lockEnabled: true, fontScalePercent: 10 })
    await waitFor(() => expect(writeAppSettings).toHaveBeenCalledTimes(2))
    expect(writeAppSettings.mock.calls.at(-1)).toEqual([{ fontScalePercent: 10 }])
  })

  it('persists the local Ollama base URL and stores selected Ollama models without inherited base URLs', async () => {
    const { writeAppSettings } = installSettingsApi()

    renderHook(() => useAppShellSideEffects(defaultDeps({
      appSettingsLoadedRef: { current: true },
      tabLayoutPersistenceReady: true,
      selectedModel: { provider: 'ollama', model: 'qwen3.6:27b' },
      ollamaBaseUrl: 'http://ollama.test:11434',
    })))

    await waitFor(() => expect(writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      ollamaBaseUrl: 'http://ollama.test:11434',
      selectedModel: { provider: 'ollama', model: 'qwen3.6:27b' },
    })))
  })

  it('persists tab layouts through saveWindowTabLayout so window bounds cannot be overwritten', async () => {
    const tabLayout = {
      activeWorkspaceTabId: 'list:tasks',
      activeRightWorkspaceTabIds: ['note:one'],
      rightWorkspaceTabGroups: [['note:one']],
      workspaceGroupShares: [45, 55],
      workspacePanels: [
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list' as const, section: 'tasks' as const },
        { id: 'note:one', vaultId: 'vault_test', type: 'note' as const, noteId: 'note_one' },
      ],
    }

    await expectSavedTabLayout(tabLayout)
  })

  it.each([
    { window: 'a regular window', deps: { sidebarWidth: 264, sidebarCollapsed: true, sidebarSaved: true }, sidebar: { width: 264, collapsed: true } },
    { window: 'an iPad compact window', deps: { sidebarWidth: 264, sidebarCollapsed: true, sidebarSaved: false }, sidebar: null },
  ])('saves the sidebar with the tab layout for $window (Y7)', async ({ deps, sidebar }) => {
    const layout = {
      activeWorkspaceTabId: 'list:tasks',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [{ id: 'list:tasks', vaultId: 'vault_test', type: 'list' as const, section: 'tasks' as const }],
    }

    await expectSavedTabLayout(layout, deps, sidebar)
  })

  it('does not persist an empty startup tab layout before the workspace is ready', async () => {
    const { writeAppSettings } = installSettingsApi()

    renderHook(() => useAppShellSideEffects(defaultDeps({
      appSettingsLoadedRef: { current: true },
      tabLayoutPersistenceReady: true,
      workspaceReady: false,
      workspacePanels: [],
      currentWorkspaceTabLayout: () => ({
        activeWorkspaceTabId: '',
        activeRightWorkspaceTabIds: [],
        rightWorkspaceTabGroups: [],
        workspacePanels: [],
      }),
    })))

    await waitFor(() => expect(writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      selectedModel: expect.objectContaining({ model: 'gpt-4.1' }),
    })))
    expect(writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({
      windows: expect.any(Object),
    }))
  })

  it('clears a saved session when only the welcome fallback tab is open', async () => {
    const tabLayout = {
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'welcome', vaultId: 'vault_test', type: 'welcome' as const },
      ],
    }

    await expectSavedTabLayout(tabLayout)
  })

  it('clears a saved session when the user closes every restorable tab', async () => {
    const tabLayout = {
      activeWorkspaceTabId: '',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [],
    }

    await expectSavedTabLayout(tabLayout)
  })

  it('persists mixed layouts after dropping non-restorable welcome tabs', async () => {
    const tabLayout = {
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: ['note:one'],
      rightWorkspaceTabGroups: [['note:one']],
      workspaceGroupShares: [45, 55],
      workspacePanels: [
        { id: 'welcome', vaultId: 'vault_test', type: 'welcome' as const },
        { id: 'note:one', vaultId: 'vault_test', type: 'note' as const, noteId: 'note_one' },
      ],
    }

    await expectSavedTabLayout(tabLayout)
  })

  it('saves again when the settings snapshot changes while the dirty flag stays true', async () => {
    const save = vi.fn()
    const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
      initialProps: defaultDeps({ saveSystemPromptSetting: save, settingsAutosaveKey: 'system-prompt:a' }),
    })

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))

    rerender(defaultDeps({ saveSystemPromptSetting: save, settingsAutosaveKey: 'system-prompt:ab' }))

    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  })

  it('queues the latest settings snapshot while an immediate save is in flight', async () => {
    let resolveFirstSave: (() => void) | undefined
    const calls: string[] = []
    const firstSave = vi.fn(() => new Promise<void>((resolve) => {
      calls.push('first')
      resolveFirstSave = resolve
    }))
    const latestSave = vi.fn(() => {
      calls.push('latest')
    })
    const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
      initialProps: defaultDeps({ saveSystemPromptSetting: firstSave, settingsAutosaveKey: 'official-extractor:a' }),
    })

    await waitFor(() => expect(firstSave).toHaveBeenCalledTimes(1))

    rerender(defaultDeps({ saveSystemPromptSetting: latestSave, settingsAutosaveKey: 'official-extractor:ab' }))
    expect(latestSave).not.toHaveBeenCalled()

    resolveFirstSave?.()

    await waitFor(() => expect(latestSave).toHaveBeenCalledTimes(1))
    expect(calls).toEqual(['first', 'latest'])
  })

  it('makes exactly one attempt in 5 s for a change whose save fails, and saves again on the next edit (FR57)', async () => {
    vi.useFakeTimers()
    try {
      const save = vi.fn(async () => false)
      const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
        initialProps: defaultDeps({ saveSystemPromptSetting: save, settingsAutosaveKey: 'system-prompt:a' }),
      })
      // What a failed save sets off: re-renders, a vault reload that flips workspaceReady.
      for (let round = 0; round < 50; round += 1) {
        await vi.advanceTimersByTimeAsync(100)
        rerender(defaultDeps({ saveSystemPromptSetting: save, settingsAutosaveKey: 'system-prompt:a', workspaceReady: round % 2 === 0 }))
      }
      expect(save).toHaveBeenCalledTimes(1)

      rerender(defaultDeps({ saveSystemPromptSetting: save, settingsAutosaveKey: 'system-prompt:ab' }))
      await vi.advanceTimersByTimeAsync(100)
      expect(save).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a quit flush asks for the unsavable panels and answers false when one remains (A5)', async () => {
    const flushUnsavedData = vi.fn(async (_reason: string, _options?: unknown) => ({ unsavablePanelIds: ['note:x'], failedWrites: 0 }))
    const flushed = vi.fn()
    window.addEventListener('poutineUnsavedDataFlushed', flushed)
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))
    window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId: 'req_quit_unsavable', reason: 'before-quit' } }))
    await waitFor(() => expect(flushed).toHaveBeenCalledWith(expect.objectContaining({ detail: { requestId: 'req_quit_unsavable', ok: false } })))
    expect(flushUnsavedData).toHaveBeenCalledWith('before-quit', { reportUnsavable: true })
    window.removeEventListener('poutineUnsavedDataFlushed', flushed)
  })

  it('a window close flush also asks for the unsavable panels, and does not lock input (M1)', async () => {
    const flushUnsavedData = vi.fn(async (_reason: string, _options?: unknown) => ({ unsavablePanelIds: ['note:x'], failedWrites: 0 }))
    const flushed = vi.fn()
    window.addEventListener('poutineUnsavedDataFlushed', flushed)
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))
    window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId: 'req_close_unsavable', reason: 'window-close' } }))
    await waitFor(() => expect(flushed).toHaveBeenCalledWith(expect.objectContaining({ detail: { requestId: 'req_close_unsavable', ok: false } })))
    expect(flushUnsavedData).toHaveBeenCalledWith('window-close', { reportUnsavable: true })
    expect(document.querySelector('.app-quit-screen')).toBeNull()
    window.removeEventListener('poutineUnsavedDataFlushed', flushed)
  })

  it('reuses an in-flight lifecycle flush for explicit flush requests', async () => {
    let finishFlush: (() => void) | undefined
    const flushUnsavedData = vi.fn(() => new Promise<void>((resolve) => {
      finishFlush = resolve
    }))
    const flushed = vi.fn()
    window.addEventListener('poutineUnsavedDataFlushed', flushed)
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))

    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId: 'req_1', reason: 'main-process-request' } }))

    expect(flushUnsavedData).toHaveBeenCalledTimes(1)
    finishFlush?.()
    await waitFor(() => expect(flushed).toHaveBeenCalledWith(expect.objectContaining({
      detail: { requestId: 'req_1', ok: false },
    })))
    window.removeEventListener('poutineUnsavedDataFlushed', flushed)
  })

  it('stops edits before the quit flush, which reads the drafts afresh after any flush in flight (STORE-4)', async () => {
    quitLock.lockInputForQuit.mockClear()
    const finishers: Array<() => void> = []
    const flushUnsavedData = vi.fn((_reason: string) => new Promise<void>((resolve) => { finishers.push(resolve) }))
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))

    window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId: 'req_close', reason: 'window-close' } }))
    expect(quitLock.lockInputForQuit).not.toHaveBeenCalled()
    // The window-close flush in flight read the drafts before the lock: the quit flush must not reuse it.
    window.dispatchEvent(new CustomEvent('poutineFlushUnsavedData', { detail: { requestId: 'req_quit', reason: 'before-quit' } }))
    expect(quitLock.lockInputForQuit).toHaveBeenCalledTimes(1)
    finishers[0]?.()
    await waitFor(() => expect(flushUnsavedData).toHaveBeenCalledTimes(2))
    expect(flushUnsavedData).toHaveBeenLastCalledWith('before-quit', { reportUnsavable: true })
    expect(quitLock.lockInputForQuit.mock.invocationCallOrder[0]).toBeLessThan(flushUnsavedData.mock.invocationCallOrder[1]!)
    finishers[1]?.()
  })

  it('locks at mount when the quit started while the window was still loading (QUIT-INPUT)', async () => {
    quitLock.lockInputForQuit.mockClear()
    const complete = vi.fn()
    // Preload's half on this window: the quit request comes before the page has a listener.
    const bridge = installUnsavedFlushBridge({ target: window, complete, timeoutMs: 60_000 })
    bridge.request('req_quit_loading', 'before-quit')
    expect(quitLock.lockInputForQuit).not.toHaveBeenCalled()
    const flushUnsavedData = vi.fn(async (_reason: string) => undefined)
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))

    expect(quitLock.lockInputForQuit).toHaveBeenCalledTimes(1)
    expect(flushUnsavedData).toHaveBeenCalledWith('before-quit', { reportUnsavable: true })
    expect(quitLock.lockInputForQuit.mock.invocationCallOrder[0]).toBeLessThan(flushUnsavedData.mock.invocationCallOrder[0]!)
    // Main, still waiting, gets this page's answer.
    await waitFor(() => expect(complete).toHaveBeenCalledWith('req_quit_loading', expect.any(Boolean)))
  })

  it('does not swallow a recording-stopping flush behind an in-flight hide flush', async () => {
    const finishers: Array<() => void> = []
    const flushUnsavedData = vi.fn((_reason: string) => new Promise<void>((resolve) => {
      finishers.push(resolve)
    }))
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      // willTerminate still stops recording (iOS backgrounding no longer does: E2).
      window.dispatchEvent(new CustomEvent('poutineAppCheckpoint', { detail: { reason: 'willTerminate' } }))
      expect(flushUnsavedData).toHaveBeenCalledTimes(1)
      expect(flushUnsavedData).toHaveBeenLastCalledWith('visibilitychange:hidden')
      finishers[0]?.()
      await waitFor(() => expect(flushUnsavedData).toHaveBeenCalledTimes(2))
      expect(flushUnsavedData).toHaveBeenLastCalledWith('native:willTerminate')
      finishers[1]?.()
    } finally {
      visibility.mockRestore()
    }
  })

  it('marks beforeunload as needing to wait for a checkpoint flush', () => {
    const flushUnsavedData = vi.fn(async () => undefined)
    renderHook(() => useAppShellSideEffects(defaultDeps({ flushUnsavedData })))
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent

    window.dispatchEvent(event)

    expect(flushUnsavedData).toHaveBeenCalledWith('beforeunload')
    expect(event.defaultPrevented).toBe(true)
  })

  it('does not warm the selected Ollama model when the vault opens (warm on first explicit AI use)', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      renderHook(() => useAppShellSideEffects(defaultDeps({
        workspaceReady: true,
        selectedModel: { provider: 'ollama', model: 'qwen3.6:27b' },
      })))
      await vi.advanceTimersByTimeAsync(5_000)
      const ollamaCalls = fetchSpy.mock.calls.filter((call) => String((call as unknown[])[0]).includes('/api/'))
      expect(ollamaCalls).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  describe('expanded panel', () => {
    it('leaves expanded mode when another panel becomes active (random UI walk, desktop seed 1)', () => {
      const setExpandedWorkspacePanelId = vi.fn()
      const panels = [{ id: 'list:notes' }, { id: 'utility:settings' }] as UseAppShellSideEffectsDeps['workspacePanels']
      const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
        initialProps: defaultDeps({ workspacePanels: panels, activeWorkspaceTabId: 'list:notes', expandedWorkspacePanelId: 'list:notes', setExpandedWorkspacePanelId }),
      })
      expect(setExpandedWorkspacePanelId).not.toHaveBeenCalled()
      // Settings opens in a fresh group while Notes is expanded.
      rerender(defaultDeps({ workspacePanels: panels, activeWorkspaceTabId: 'list:notes', activeRightWorkspaceTabIds: ['utility:settings'], expandedWorkspacePanelId: 'list:notes', setExpandedWorkspacePanelId }))
      expect(setExpandedWorkspacePanelId).toHaveBeenCalledWith('')
    })

    it('stays expanded when the expanded panel itself is (re)activated', () => {
      const setExpandedWorkspacePanelId = vi.fn()
      const panels = [{ id: 'list:notes' }, { id: 'utility:settings' }] as UseAppShellSideEffectsDeps['workspacePanels']
      const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
        initialProps: defaultDeps({ workspacePanels: panels, activeWorkspaceTabId: 'utility:settings', expandedWorkspacePanelId: '', setExpandedWorkspacePanelId }),
      })
      rerender(defaultDeps({ workspacePanels: panels, activeWorkspaceTabId: 'list:notes', expandedWorkspacePanelId: 'list:notes', setExpandedWorkspacePanelId }))
      rerender(defaultDeps({ workspacePanels: panels, activeWorkspaceTabId: 'list:notes', expandedWorkspacePanelId: 'list:notes', setExpandedWorkspacePanelId }))
      expect(setExpandedWorkspacePanelId).not.toHaveBeenCalled()
    })
  })
})

describe('useAppShellSideEffects app-command listener', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('subscribes once per page and runs the latest runAppCommand (each subscription makes main read the Mac share folder)', () => {
    let deliver: ((command: unknown) => void) | null = null
    const onAppCommand = vi.fn((callback: (command: unknown) => void) => {
      deliver = callback
      return () => undefined
    })
    Object.defineProperty(window, 'poutine', { value: { onAppCommand }, configurable: true, writable: true })
    const first = vi.fn()
    const latest = vi.fn()
    const { rerender } = renderHook((deps: UseAppShellSideEffectsDeps) => useAppShellSideEffects(deps), {
      initialProps: defaultDeps({ runAppCommand: first }),
    })
    rerender(defaultDeps({ runAppCommand: first }))
    rerender(defaultDeps({ runAppCommand: latest }))
    expect(onAppCommand).toHaveBeenCalledTimes(1)
    deliver!({ id: 'quickEntry.open' })
    expect(latest).toHaveBeenCalledWith({ id: 'quickEntry.open' })
    expect(first).not.toHaveBeenCalled()
  })

  it('holds a key forwarded from a browser panel while a modal is open (KF1)', () => {
    let deliver: ((command: unknown) => void) | null = null
    Object.defineProperty(window, 'poutine', { value: { onAppCommand: (callback: (command: unknown) => void) => { deliver = callback; return () => undefined } }, configurable: true, writable: true })
    const run = vi.fn()
    renderHook(() => useAppShellSideEffects(defaultDeps({ runAppCommand: run })))
    const dialog = document.createElement('div')
    document.body.append(dialog)
    const close = openOverlayLayer({ root: () => dialog, modal: true })
    deliver!({ id: 'file.newWindow', browserPanelId: 'browser:1' })
    expect(run).not.toHaveBeenCalled()
    deliver!({ id: 'file.newWindow' })
    expect(run).toHaveBeenCalledTimes(1)
    close()
    dialog.remove()
    deliver!({ id: 'file.newWindow', browserPanelId: 'browser:1' })
    expect(run).toHaveBeenCalledTimes(2)
  })
})
