import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppSettingsBoot, type UseAppSettingsBootDeps } from './useAppSettingsBoot'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { staleSavedModelNoticeKey, tabRestoreNoticeKey } from '../domain/appNotices'
import { shownAppError } from '../test/shownAppError'

const mocks = vi.hoisted(() => ({
  readAppSettings: vi.fn(),
  onAppSettingsChanged: vi.fn(),
  getModelState: vi.fn(),
  downloadModel: vi.fn(),
  snapshotMemory: vi.fn(async () => ({ availableMemoryBytes: 6 * 1024 ** 3 })),
}))

vi.mock('../platform/platformApi', () => {
  const api = () => ({
    readAppSettings: mocks.readAppSettings,
    onAppSettingsChanged: mocks.onAppSettingsChanged,
  })
  return {
    platformApi: api,
    corePlatformApi: api,
    platformCapability: () => null,
    platformMethod: () => null,
  }
})

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineMLX: {
    getModelState: mocks.getModelState,
    downloadModel: mocks.downloadModel,
  },
  PoutineDiagnostics: {
    snapshotMemory: mocks.snapshotMemory,
  },
}))

function defaultDeps(overrides: Partial<UseAppSettingsBootDeps> = {}): UseAppSettingsBootDeps {
  const deviceClass = overrides.deviceClass ?? 'ipad'
  return {
    deviceClass,
    resolveDeviceClass: () => Promise.resolve(deviceClass),
    setWindowId: vi.fn(),
    setVaultId: vi.fn(),
    setVaultRegistry: vi.fn(),
    setUsageTotals: vi.fn(),
    setTheme: vi.fn(),
    setLayoutDensity: vi.fn(),
    setFontScalePercent: vi.fn(),
    setSelectedModel: vi.fn(),
    setOllamaBaseUrl: vi.fn(),
    setEmbeddingModel: vi.fn(),
    setTranscriptBackend: vi.fn(),
    setTranscriptLanguage: vi.fn(),
    setTranscriptOnDeviceOnly: vi.fn(),
    setNotificationsEnabled: vi.fn(),
    setBrowserExtensionStatus: vi.fn(),
    setMacShareExtensionStatus: vi.fn(),
    setSidebarWidth: vi.fn(),
    restoreSidebarCollapsed: vi.fn(),
    setWorkspaceSplitPercent: vi.fn(),
    showAppError: vi.fn(),
    themeChangedBeforeSettingsLoadRef: { current: false },
    selectedModelChangedBeforeSettingsLoadRef: { current: false },
    transcriptBackendChangedBeforeSettingsLoadRef: { current: false },
    transcriptLanguageChangedBeforeSettingsLoadRef: { current: false },
    transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef: { current: false },
    notificationsChangedBeforeSettingsLoadRef: { current: false },
    applySavedTabLayoutRef: { current: vi.fn() },
    ...overrides,
  }
}

function settingsWithSavedTabs() {
  return {
    windowId: 'window_1',
    windows: {
      window_1: {
        id: 'window_1',
        vaultId: 'vault_1',
        sidebar: { width: 280, collapsed: true },
        groups: [{
          id: 'group_1',
          side: 'left' as const,
          width: 100,
          activeTabId: 'tasks_list',
          tabs: [{ id: 'tasks_list', type: 'tasks-list' }],
        }],
      },
    },
  }
}

describe('useAppSettingsBoot mobile model startup', () => {
  const defaultMobileModelId = 'mlx-community/Qwen3.5-2B-4bit'
  const iPadDefaultModelId = 'mlx-community/Qwen3.5-4B-4bit'

  beforeEach(() => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    mocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 6 * 1024 ** 3 })
    mocks.readAppSettings.mockResolvedValue({
      selectedModel: { provider: 'mlx', model: iPadDefaultModelId },
    })
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'notInstalled' })
    mocks.downloadModel.mockResolvedValue({ ok: true, state: 'downloading' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    resetAppNoticesForTest()
  })

  it('does not download the iPad default when available memory cannot hold it', async () => {
    mocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 1 * 1024 ** 3 })
    mocks.readAppSettings.mockResolvedValue({})
    const deps = defaultDeps()

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-0.8B-4bit',
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mocks.downloadModel).not.toHaveBeenCalled()
  })

  it('starts downloading this device\'s default MLX model on a fresh install', async () => {
    mocks.readAppSettings.mockResolvedValue({})
    const deps = defaultDeps()

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'mlx', model: iPadDefaultModelId }))
    await waitFor(() => expect(mocks.downloadModel).toHaveBeenCalledWith({ modelId: iPadDefaultModelId }))
    expect(mocks.downloadModel).not.toHaveBeenCalledWith({ modelId: defaultMobileModelId })
  })

  it('does not start a duplicate download when the default MLX model is already available', async () => {
    mocks.getModelState.mockResolvedValue({ modelId: iPadDefaultModelId, state: 'installed' })

    renderHook(() => useAppSettingsBoot(defaultDeps()))

    await waitFor(() => expect(mocks.getModelState).toHaveBeenCalledWith({ modelId: iPadDefaultModelId }))
    expect(mocks.downloadModel).not.toHaveBeenCalled()
  })

  it('keeps an iPad\'s saved Qwen3-4B selection on second launch and does not download another default', async () => {
    const savedModelId = 'mlx-community/Qwen3-4B-4bit'
    mocks.readAppSettings.mockResolvedValue({ selectedModel: { provider: 'mlx', model: savedModelId } })
    const deps = defaultDeps({ deviceClass: 'ipad' })

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'mlx', model: savedModelId }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mocks.downloadModel).not.toHaveBeenCalled()
    expect(deps.setSelectedModel).not.toHaveBeenCalledWith({ provider: 'mlx', model: defaultMobileModelId })
    expect(deps.setSelectedModel).not.toHaveBeenCalledWith({ provider: 'mlx', model: iPadDefaultModelId })
  })

  it('leaves a valid saved non-default selection alone — no default download, no replacement', async () => {
    const savedModelId = 'mlx-community/gemma-4-e2b-it-4bit'
    mocks.readAppSettings.mockResolvedValue({ selectedModel: { provider: 'mlx', model: savedModelId } })
    const deps = defaultDeps({ deviceClass: 'iphone' })

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'mlx', model: savedModelId }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mocks.downloadModel).not.toHaveBeenCalled()
    expect(deps.setSelectedModel).toHaveBeenCalledTimes(1)
  })

  it('migrates a stale saved id to the current device\'s default only once the device class is known', async () => {
    mocks.readAppSettings.mockResolvedValue({
      selectedModel: { provider: 'mlx', model: 'mlx-community/Llama-3.2-1B-Instruct-4bit' },
    })
    let settleDeviceClass: (value: 'ipad') => void = () => {}
    const knownDeviceClass = new Promise<'ipad'>((resolve) => { settleDeviceClass = resolve })
    // The screen heuristic guessed "iphone" before native getDeviceKind() answered "ipad".
    const deps = defaultDeps({ deviceClass: 'iphone', resolveDeviceClass: () => knownDeviceClass })

    renderHook(() => useAppSettingsBoot(deps))

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(deps.setSelectedModel).not.toHaveBeenCalled()
    expect(mocks.getModelState).not.toHaveBeenCalled()

    settleDeviceClass('ipad')

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'mlx', model: iPadDefaultModelId }))
    await waitFor(() => expect(mocks.downloadModel).toHaveBeenCalledWith({ modelId: iPadDefaultModelId }))
    expect(deps.setSelectedModel).not.toHaveBeenCalledWith({ provider: 'mlx', model: defaultMobileModelId })
    expect(mocks.downloadModel).not.toHaveBeenCalledWith({ modelId: defaultMobileModelId })
  })

  it('does not restore stale Ollama settings as the selected model on mobile', async () => {
    mocks.readAppSettings.mockResolvedValue({
      selectedModel: { provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' },
    })
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    const deps = defaultDeps({ deviceClass: 'iphone' })

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({
      provider: 'mlx',
      model: defaultMobileModelId,
    }))
    expect(deps.setSelectedModel).not.toHaveBeenCalledWith(expect.objectContaining({ provider: 'ollama' }))
  })

  // The x15 boot-failure repros, inverted (ST2).
  it('keeps the read settings and saves as usual when an extension-status probe fails', async () => {
    mocks.readAppSettings.mockResolvedValue({ theme: 'dark', fontScalePercent: 12, notificationsEnabled: true })
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    vi.stubGlobal('poutine', { browserExtensionStatus: vi.fn().mockRejectedValue(new Error('no helper')) })
    const deps = defaultDeps({ deviceClass: 'mac' })

    const { result } = renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(result.current.tabLayoutPersistenceReady).toBe(true))
    expect(vi.mocked(deps.setTheme).mock.calls).toEqual([['dark']])
    expect(vi.mocked(deps.setFontScalePercent).mock.calls).toEqual([[12]])
    expect(vi.mocked(deps.setNotificationsEnabled).mock.calls).toEqual([[true]])
    expect(result.current.appSettingsLoadedRef.current).toBe(true)
  })

  it('is ready while an extension-status probe has not answered, and applies the other probe meanwhile (S14g)', async () => {
    mocks.readAppSettings.mockResolvedValue({ theme: 'dark' })
    // The clipper status waits on the secret store, which can wait on a Keychain prompt.
    vi.stubGlobal('poutine', { browserExtensionStatus: vi.fn(() => new Promise(() => undefined)), macShareExtensionStatus: vi.fn().mockResolvedValue({ installed: true }) })
    const deps = defaultDeps({ deviceClass: 'mac' })

    const { result } = renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(result.current.tabLayoutPersistenceReady).toBe(true))
    await waitFor(() => expect(deps.setMacShareExtensionStatus).toHaveBeenCalledWith({ installed: true }))
    expect(deps.setBrowserExtensionStatus).not.toHaveBeenCalled()
  })

  it('applies another window\'s settings change through the boot parsers and never sends it back (ST1)', async () => {
    mocks.readAppSettings.mockResolvedValue({ theme: 'light', lockEnabled: false, fontScalePercent: 0 })
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    let broadcast: ((change: { keys: string[]; values: Record<string, unknown> }) => void) | undefined
    mocks.onAppSettingsChanged.mockImplementation((listener: typeof broadcast) => { broadcast = listener; return () => undefined })
    const setLockEnabled = vi.fn()
    const deps = defaultDeps({ deviceClass: 'mac', setLockEnabled })

    const { result } = renderHook(() => useAppSettingsBoot(deps))
    await waitFor(() => expect(broadcast).toBeDefined())
    broadcast?.({ keys: ['theme', 'lockEnabled', 'fontScalePercent', 'vaultPath'], values: { theme: 'dark', lockEnabled: true, fontScalePercent: 200, vaultPath: '/elsewhere' } })

    expect(vi.mocked(deps.setTheme).mock.calls.at(-1)).toEqual(['dark'])
    expect(setLockEnabled).toHaveBeenCalledWith(true)
    expect(vi.mocked(deps.setFontScalePercent).mock.calls.at(-1)).toEqual([50])
    // The window's next save sends only what its own user changes, never the heard values.
    expect(result.current.appSettingsPatchTracker.changed({ theme: 'dark', lockEnabled: true, fontScalePercent: 200, vaultPath: '/elsewhere' })).toEqual({ vaultPath: '/elsewhere' })
  })

  it('saves nothing, shows the error and keeps the lock on when the settings cannot be read', async () => {
    mocks.readAppSettings.mockRejectedValue(new Error('settings.json is unreadable'))
    const onLockSettingsLoaded = vi.fn()
    const deps = defaultDeps({ deviceClass: 'mac', onLockSettingsLoaded })

    const { result } = renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.showAppError).toHaveBeenCalledWith(shownAppError({ message: expect.stringContaining('settings.json is unreadable') }), { supersedes: 'setup' }))
    expect(onLockSettingsLoaded).toHaveBeenCalledWith(true, expect.anything())
    expect(deps.setTheme).not.toHaveBeenCalled()
    expect(deps.setFontScalePercent).not.toHaveBeenCalled()
    expect(result.current.appSettingsLoadedRef.current).toBe(false)
  })

  it('resolves a saved API model id the catalog dropped to the catalog default and says so once (AI9)', async () => {
    mocks.readAppSettings.mockResolvedValue({ selectedModel: { provider: 'anthropic', model: 'claude-sonnet-4-5' } })
    const deps = defaultDeps({ deviceClass: 'mac' })
    const notices = renderHook(() => useAppNotices())

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'anthropic', model: 'claude-sonnet-4-6' }))
    expect(notices.result.current.find((entry) => entry.key === staleSavedModelNoticeKey)?.message)
      .toBe('claude-sonnet-4-5 is no longer offered, so Poutine now uses claude-sonnet-4-6. Choose another model in Settings → Models.')
  })

  it('shows no model notice for a saved model the catalog lists', async () => {
    mocks.readAppSettings.mockResolvedValue({ selectedModel: { provider: 'anthropic', model: 'claude-sonnet-4-6' } })
    const deps = defaultDeps({ deviceClass: 'mac' })
    const notices = renderHook(() => useAppNotices())

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setSelectedModel).toHaveBeenCalledWith({ provider: 'anthropic', model: 'claude-sonnet-4-6' }))
    expect(notices.result.current.some((entry) => entry.key === staleSavedModelNoticeKey)).toBe(false)
  })

  it('loads the local Ollama base URL from app settings', async () => {
    mocks.readAppSettings.mockResolvedValue({
      ollamaBaseUrl: ' http://ollama.test:11434/ ',
    })
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    const deps = defaultDeps({ deviceClass: 'mac' })

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setOllamaBaseUrl).toHaveBeenCalledWith('http://ollama.test:11434'))
  })

  it('loads the Apple Speech on-device setting', async () => {
    mocks.readAppSettings.mockResolvedValue({ transcriptOnDeviceOnly: true })
    const deps = defaultDeps()

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setTranscriptOnDeviceOnly).toHaveBeenCalledWith(true))
  })

  it('respects deliberate Apple Speech on-device opt out values', async () => {
    mocks.readAppSettings.mockResolvedValue({ transcriptOnDeviceOnly: false })
    const deps = defaultDeps()

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(deps.setTranscriptOnDeviceOnly).toHaveBeenCalledWith(false))
  })

  it.each([
    { platform: 'mobile build', deviceClass: undefined, notice: false },
    { platform: 'desktop', deviceClass: 'mac' as const, notice: true },
  ])('opens the saved tabs at once on the $platform, with an Undo notice only on the desktop (D-SJ3)', async ({ platform, deviceClass, notice }) => {
    if (platform === 'desktop') vi.stubGlobal('__PLATFORM__', 'desktop')
    mocks.readAppSettings.mockResolvedValue(settingsWithSavedTabs())
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    const applySavedTabLayout = vi.fn((_layout: unknown, _split: unknown, onRestored: (ids: readonly string[]) => void) => onRestored(['tasks_list']))
    const deps = defaultDeps({ ...(deviceClass ? { deviceClass } : {}), applySavedTabLayoutRef: { current: applySavedTabLayout } })
    const notices = renderHook(() => useAppNotices())

    renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(applySavedTabLayout).toHaveBeenCalledWith(expect.objectContaining({
      activeWorkspaceTabId: 'tasks_list',
      workspacePanels: [{ id: 'tasks_list', vaultId: 'vault_1', type: 'list', section: 'tasks' }],
    }), 50, expect.any(Function)))
    expect(notices.result.current.find((entry) => entry.key === tabRestoreNoticeKey)?.action).toEqual(notice
      ? { kind: 'undo-tab-restore', panelIds: ['tasks_list'], label: 'Undo' }
      : undefined)
  })

  it.each([
    { saved: 'this window\'s sidebar', settings: settingsWithSavedTabs(), width: 280, collapsed: [[true]] },
    { saved: 'no sidebar', settings: { windowId: 'window_1', windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [] } } }, width: 240, collapsed: [] },
  ])('restores $saved at boot (Y7)', async ({ settings, width, collapsed }) => {
    mocks.readAppSettings.mockResolvedValue(settings)
    mocks.getModelState.mockResolvedValue({ modelId: defaultMobileModelId, state: 'installed' })
    const deps = defaultDeps({ deviceClass: 'mac' })

    const { result } = renderHook(() => useAppSettingsBoot(deps))

    await waitFor(() => expect(result.current.tabLayoutPersistenceReady).toBe(true))
    expect(vi.mocked(deps.setSidebarWidth).mock.calls).toEqual([[width]])
    expect(vi.mocked(deps.restoreSidebarCollapsed).mock.calls).toEqual(collapsed)
  })
})
