import type * as DeviceClassModule from './deviceClass'
import { recordWithDefaults } from '../domain/newRecord'
import { shownAppError } from '../test/shownAppError'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestVaultConfigReload } from './vaultConfigFileErrors'
import { useMountedVaultBoot, type MountedVaultRef, type VaultBootContext } from './useVaultBoot'
import { createLocalObjectMergeHints, markLocalObjectWriteConfirmed, markLocalObjectWriteStarted, markObjectDeletedHere, objectDeletedLocally } from '../services/localObjectMergeHints'
import type { TaskRecord, VaultChangeEvent, WorkspaceObject } from '../domain/types'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { VaultWatchResult } from '../domain/vaultWatch'
import { chatListChangedEvent } from '../services/chatVault'
import { setRuntimeDiagnosticsEnabledForTests, setRuntimeDiagnosticsVaultRoot } from '../services/runtimeDiagnostics'
import { fakeReadModelReader } from '../test/readModelTestClient'
import { deviceIndexTransport, resetDeviceIndexTransportForTests } from '../services/deviceIndexService'
import { CopiedVaultError } from '../domain/vaultPathIdentity'
import type { VaultRecord } from '../platform/vaultIdentity'
import type { WorkspacePanel } from './types'
import { vaultRecordForPath } from '../platform/vaultIdentity'
import { VaultSwitchRefusedError } from './vaultSwitchGuard'
import { at } from '../test/at';

const mocks = vi.hoisted(() => ({
  loadVault: vi.fn(),
  loadVaultSettings: vi.fn(),
  loadOfficialTaskExtractorConfig: vi.fn(),
  serializeOfficialTaskExtractorConfig: vi.fn(),
  platformApi: vi.fn(),
  getDeviceClass: vi.fn(),
  isMacDeviceClass: vi.fn(),
  isWorkspaceObjectContentPath: vi.fn((_root: string, _path: string) => false),
  applyScopedVaultReindex: vi.fn(async () => true),
  giveVaultNewIdentity: vi.fn(),
}))

vi.mock('../services/vault', () => ({
  loadFullVaultForReindex: mocks.loadVault,
  loadVaultFiles: vi.fn(async () => ({ root: '/vault', sessions: [], objects: [], errors: [], invalidWorkspacePaths: [] })),
  isWorkspaceObjectContentPath: mocks.isWorkspaceObjectContentPath,
  // The boot's Inbox bootstrap (resolvePrimaryVaultIdentity): the vault already has it.
  ensureInboxProject: vi.fn(async () => ({ path: '/vault/project/project_inbox.toml', created: false })),
}))

vi.mock('../services/scopedVaultReindex', () => ({
  applyScopedVaultReindex: mocks.applyScopedVaultReindex,
}))

vi.mock(import('../services/vaultSettings'), async (importOriginal) => ({
  ...await importOriginal(),
  loadVaultSettings: mocks.loadVaultSettings,
}))

// Boot uses the identity service; tests keep the plain settings passthrough so
// stamping/migration behavior stays covered by vaultIdentityService.test.ts.
vi.mock(import('../services/vaultIdentityService'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ensureVaultIdentity: mocks.loadVaultSettings,
    loadEffectiveVaultSettings: mocks.loadVaultSettings,
    giveVaultNewIdentity: mocks.giveVaultNewIdentity,
  }
})

vi.mock('../services/taskExtractorConfig', () => ({
  loadOfficialTaskExtractorConfig: mocks.loadOfficialTaskExtractorConfig,
  serializeOfficialTaskExtractorConfig: mocks.serializeOfficialTaskExtractorConfig,
}))

vi.mock('../platform/platformApi', () => ({
  platformApi: mocks.platformApi,
  corePlatformApi: () => mocks.platformApi(),
  platformCapability: () => mocks.platformApi(),
  platformMethod: (name: string) => {
    const api = mocks.platformApi() as Record<string, unknown> | null
    const value = api?.[name]
    return typeof value === 'function' ? value.bind(api) : null
  },
}))

vi.mock('./deviceClass', async (importOriginal) => {
  const actual = await importOriginal<typeof DeviceClassModule>()
  return {
    ...actual,
    getDeviceClass: mocks.getDeviceClass,
    isMacDeviceClass: mocks.isMacDeviceClass,
  }
})

const vaultBootTaskTimestamp = '2026-06-01T00:00:00.000Z'

function taskObject(patch: Partial<TaskRecord> & Pick<TaskRecord, 'id' | 'name'>): TaskRecord {
  return recordWithDefaults('task', {
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: vaultBootTaskTimestamp,
    updatedAt: vaultBootTaskTimestamp,
    ...patch,
  })
}

function mutableState<T>(initial: T) {
  const state = { current: initial }
  const set = vi.fn((action: T | ((current: T) => T)) => {
    state.current = typeof action === 'function' ? (action as (current: T) => T)(state.current) : action
  })
  return { state, set }
}

function mutablePanels(initial: WorkspacePanel[]) {
  return mutableState<WorkspacePanel[]>(initial)
}

function vaultLoadResult(objectName: string) {
  return {
    root: '/vault',
    sessions: [],
    objects: [taskObject({
      id: `task_${objectName}`,
      name: objectName,
    })],
    errors: [],
  }
}

function extractorConfig() {
  return {
    format: 'poutine.official_task_extractor.v1' as const,
    createdAt: '2026-05-17T00:00:00.000Z',
    updatedAt: '2026-05-17T00:00:00.000Z',
    extractorPrompt: '',
    runtimeContract: '',
    datePolicy: '',
    peopleToolContextTemplate: '',
  }
}

const testVaultRef: MountedVaultRef = { vaultId: 'vault_test', path: '/vault' }

function defaultContext(overrides: Partial<VaultBootContext> = {}): VaultBootContext {
  return {
    reindexStatusPhase: 'idle',
    showAppError: vi.fn(),
    resolveAppErrors: vi.fn(),
    setVaultConfigFileErrors: vi.fn(),
    setVaultSettings: vi.fn(),
    setSystemPromptDraft: vi.fn(),
    setCurrentUserDraft: vi.fn(),
    setOfficialTaskExtractorConfig: vi.fn(),
    setOfficialTaskExtractorTomlDraft: vi.fn(),
    setSettingsSavedMessage: vi.fn(),
    setWorkspaceObjects: vi.fn(),
    setPersistedObjectIds: vi.fn(),
    setSession: vi.fn(),
    setMarkdownDraft: vi.fn(),
    setReindexStatus: vi.fn(),
    setWorkspaceReady: vi.fn(),
    setVaultId: vi.fn(),
    setVaultRegistry: vi.fn(),
    localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
    flushUnsavedData: vi.fn(),
    readModel: fakeReadModelReader({ persistedObjectIds: () => [] }),
    ...overrides,
  }
}

/** The window's device index (READ-6): the owner has every vault built and caught up. */
const deviceIndex = {
  indexServiceVaultReady: vi.fn<NonNullable<PlatformApi['indexServiceVaultReady']>>(),
  indexServiceIndexed: vi.fn<NonNullable<PlatformApi['indexServiceIndexed']>>(),
  rebuildVaultInIndexService: vi.fn<NonNullable<PlatformApi['rebuildVaultInIndexService']>>(),
  openIndexServicePort: vi.fn(() => ({ postMessage: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, close: () => undefined })),
}

function deviceIndexApi() {
  return deviceIndex
}

type VaultChangedCallback = (root: string, change?: VaultChangeEvent) => void
type VaultReplacedCallback = (event: { root: string; reason: 'backup-restore'; backupPath?: string }) => void
type LanSyncCallback = Parameters<NonNullable<PlatformApi['onLanSyncEvent']>>[0]

function installVaultChangedApi(overrides: Partial<PlatformApi> = {}) {
  let vaultChanged: VaultChangedCallback | undefined
  const api = {
    onVaultChanged: vi.fn((callback: VaultChangedCallback) => {
      vaultChanged = callback
      return () => undefined
    }),
    ...deviceIndexApi(),
    ...overrides,
  }
  mocks.platformApi.mockReturnValue(api)
  return {
    api,
    emitVaultChanged(root: string, change?: VaultChangeEvent) {
      vaultChanged?.(root, change)
    },
  }
}

function installVaultReplacedApi(overrides: Partial<PlatformApi> = {}) {
  let vaultReplaced: VaultReplacedCallback | undefined
  const api = {
    onVaultChanged: vi.fn(() => () => undefined),
    onVaultReplaced: vi.fn((callback: VaultReplacedCallback) => {
      vaultReplaced = callback
      return () => undefined
    }),
    ...deviceIndexApi(),
    ...overrides,
  }
  mocks.platformApi.mockReturnValue(api)
  return {
    api,
    emitVaultReplaced(event: Parameters<VaultReplacedCallback>[0]) {
      vaultReplaced?.(event)
    },
  }
}

function installVaultChangedAndReplacedApi(overrides: Partial<PlatformApi> = {}) {
  let vaultChanged: VaultChangedCallback | undefined
  let vaultReplaced: VaultReplacedCallback | undefined
  const api = {
    onVaultChanged: vi.fn((callback: VaultChangedCallback) => {
      vaultChanged = callback
      return () => undefined
    }),
    onVaultReplaced: vi.fn((callback: VaultReplacedCallback) => {
      vaultReplaced = callback
      return () => undefined
    }),
    ...deviceIndexApi(),
    ...overrides,
  }
  mocks.platformApi.mockReturnValue(api)
  return {
    api,
    emitVaultChanged(root: string, change?: VaultChangeEvent) {
      vaultChanged?.(root, change)
    },
    emitVaultReplaced(event: Parameters<VaultReplacedCallback>[0]) {
      vaultReplaced?.(event)
    },
  }
}

function installLanSyncApi() {
  let syncEvent: LanSyncCallback | undefined
  mocks.platformApi.mockReturnValue({
    onVaultChanged: vi.fn(() => () => undefined),
    ...deviceIndexApi(),
    onLanSyncEvent: vi.fn((callback: LanSyncCallback) => {
      syncEvent = callback
      return () => undefined
    }),
  })
  return {
    emitSyncEvent(event: Parameters<LanSyncCallback>[0]) {
      syncEvent?.(event)
    },
  }
}

function installNoopVaultApi(overrides: Partial<PlatformApi> = {}) {
  const api = {
    onVaultChanged: vi.fn(() => () => undefined),
    ...deviceIndexApi(),
    ...overrides,
  }
  mocks.platformApi.mockReturnValue(api)
  return api
}

/** The setters a boot calls when it closes panels and discards their drafts (restore, vault switch). */
function panelDiscardSetters(objectFieldDraftsRef: { current: Record<string, Record<string, unknown>> }) {
  return {
    setFocusedWorkspacePanelId: vi.fn(),
    setExpandedWorkspacePanelId: vi.fn(),
    setSelectedObjectIds: vi.fn(),
    setObjectFieldDrafts: vi.fn(),
    objectFieldDraftsRef,
    clearWorkspacePanelAutosaveTimers: vi.fn(),
    resetListPanelState: vi.fn(),
  }
}

async function advanceVaultRefreshDebounce() {
  await act(async () => {
    vi.advanceTimersByTime(80)
    await flushAsyncWork()
  })
}

function applyLoadedVaultPreservingObjects(
  result: ReturnType<typeof renderHook<ReturnType<typeof useMountedVaultBoot>, unknown>>['result'],
) {
  act(() => {
    result.current.applyLoadedVault(
      { root: '/vault', sessions: [], objects: [], errors: [] },
      { systemPrompt: '', currentUserId: '' },
      extractorConfig(),
      { preserveObjects: true, persistedObjectIds: [] },
    )
  })
}

async function bootVault(ctx: VaultBootContext) {
  const rendered = renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
  for (let turn = 0; turn < 10; turn += 1) await act(async () => { await flushAsyncWork() })
  return rendered
}

async function flushAsyncWork() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('useMountedVaultBoot vault refresh merging', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.loadVault.mockReset()
    mocks.loadVaultSettings.mockReset()
    mocks.loadOfficialTaskExtractorConfig.mockReset()
    mocks.serializeOfficialTaskExtractorConfig.mockReset()
    mocks.platformApi.mockReset()
    mocks.getDeviceClass.mockReset()
    mocks.isMacDeviceClass.mockReset()
    mocks.loadVaultSettings.mockResolvedValue({ systemPrompt: '', currentUserId: '' })
    mocks.loadOfficialTaskExtractorConfig.mockResolvedValue({})
    mocks.serializeOfficialTaskExtractorConfig.mockReturnValue('')
    mocks.getDeviceClass.mockReturnValue('iphone')
    mocks.isMacDeviceClass.mockReturnValue(false)
    mocks.isWorkspaceObjectContentPath.mockReset().mockImplementation((_root: string, path: string) => path.startsWith('task/'))
    mocks.applyScopedVaultReindex.mockReset().mockResolvedValue(true)
    mocks.giveVaultNewIdentity.mockReset()
    deviceIndex.indexServiceVaultReady.mockReset().mockResolvedValue({ ok: true, vaultId: 'vault_test' })
    deviceIndex.indexServiceIndexed.mockReset().mockResolvedValue(null)
    deviceIndex.rebuildVaultInIndexService.mockReset().mockResolvedValue(null)
    resetDeviceIndexTransportForTests()
    window.poutine = { watchVault: vi.fn(), unwatchVault: vi.fn() } as unknown as typeof window.poutine
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete window.poutine
  })

  it('routes chat file changes through the chat delta event without reloading the workspace', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    const onIncomingWorkspaceObjects = vi.fn()
    const ctx = defaultContext({ onIncomingWorkspaceObjects })
    const chatEvents: unknown[] = []
    const listener = vi.fn((event: Event) => chatEvents.push((event as CustomEvent).detail))
    window.addEventListener(chatListChangedEvent, listener)

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    expect(mocks.loadVault).not.toHaveBeenCalled()

    emitVaultChanged('/vault', {
      root: '/vault',
      relativePath: 'chat/chat_260619_202544_0a0a.json',
      event: 'change',
      source: 'external',
    })
    await advanceVaultRefreshDebounce()

    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(chatEvents).toContainEqual({ remoteId: 'chat_260619_202544_0a0a', action: 'upsert' })
    expect(ctx.setWorkspaceReady).not.toHaveBeenCalledWith(false)
    window.removeEventListener(chatListChangedEvent, listener)
  })

  it('ignores owner-marked local vault change events instead of reindexing them in the renderer', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    const ctx = defaultContext()

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitVaultChanged('/vault', {
      root: '/vault',
      relativePath: 'task/task_00000001.toml',
      event: 'change',
      source: 'local-ui',
    })
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('a (folder-prefixed) diagnostics change event causes no diagnostics write — no write→event→log loop', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    const { emitVaultChanged } = installVaultChangedApi({ appendFile, writeFile })
    const ctx = defaultContext()
    setRuntimeDiagnosticsVaultRoot('/vault')
    setRuntimeDiagnosticsEnabledForTests(true)
    try {
      renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
      await act(async () => { await vi.runAllTimersAsync() })
      for (const relativePath of [
        '.poutine/diagnostics/runtime-debug.jsonl',
        '.poutine/diagnostics/runtime-debug-tail.jsonl',
        'PoutineVault/.poutine/diagnostics/runtime-debug.jsonl',
      ]) {
        emitVaultChanged('/vault', { root: '/vault', relativePath, event: 'change', source: 'local-native' })
      }
      await advanceVaultRefreshDebounce()
      await act(async () => { await vi.runAllTimersAsync() })

      // Boot's own entries (refresh_start/done) are fine; nothing may be logged about the
      // diagnostics files themselves — that entry would be written, reported, logged, …
      const written = [...appendFile.mock.calls, ...writeFile.mock.calls].map((call) => String((call as unknown[])[1]))
      expect(written.filter((content) => content.includes('.poutine/diagnostics/'))).toEqual([])
      expect(written.filter((content) => content.includes('refresh_ignored'))).toEqual([])
      expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
      expect(mocks.loadVault).not.toHaveBeenCalled()
    } finally {
      setRuntimeDiagnosticsEnabledForTests(false)
      setRuntimeDiagnosticsVaultRoot('')
    }
  })

  it('a change event with nothing relevant left after filtering does not refresh the vault — no refresh → diagnostics write → event → refresh loop', async () => {
    const appendFile = vi.fn(async () => ({ ok: true as const }))
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    const { emitVaultChanged } = installVaultChangedApi({ appendFile, writeFile })
    const ctx = defaultContext()
    setRuntimeDiagnosticsVaultRoot('/vault')
    setRuntimeDiagnosticsEnabledForTests(true)
    const refreshes = () => appendFile.mock.calls.filter((call) => String((call as unknown[])[1]).includes('"refresh_done"')).length
    try {
      renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
      await act(async () => { await vi.runAllTimersAsync() })
      const afterBoot = refreshes()
      expect(afterBoot).toBeGreaterThan(0)
      // A bridge that reports the app's own diagnostics writes (the web harness, an older
      // native build): the event is filtered to nothing and must not start a refresh,
      // whose refresh_done entry is another diagnostics write, reported again, …
      emitVaultChanged('/vault', { root: '/vault', relativePath: '.poutine/diagnostics/runtime-debug-tail.jsonl', event: 'change', source: 'local-ui' })
      await advanceVaultRefreshDebounce()
      await act(async () => { await vi.runAllTimersAsync() })
      expect(refreshes()).toBe(afterBoot)
    } finally {
      setRuntimeDiagnosticsEnabledForTests(false)
      setRuntimeDiagnosticsVaultRoot('')
    }
  })

  it('routes watched object file changes through scoped reindex without a full vault read', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    mocks.isWorkspaceObjectContentPath.mockImplementation((_root: string, path: string) => path.startsWith('task/'))
    const onIncomingWorkspaceObjects = vi.fn()
    const ctx = defaultContext({ onIncomingWorkspaceObjects })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    expect(mocks.loadVault).not.toHaveBeenCalled()

    emitVaultChanged('/vault', { root: '/vault', relativePath: 'task/task_x.toml', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(
      expect.objectContaining({ root: '/vault', onIncomingWorkspaceObjects }),
      [{ path: 'task/task_x.toml', status: 'M' }],
    )
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(ctx.setWorkspaceReady).not.toHaveBeenCalledWith(false)
  })

  it('routes vault change events only to the mounted runtime that owns that root (per-vault boot)', async () => {
    // Phase 8 step 3: two boot instances with distinct vault refs must watch
    // and refresh independently — a change under one root never touches the
    // other runtime's records or index.
    const callbacks: VaultChangedCallback[] = []
    mocks.platformApi.mockReturnValue({
      onVaultChanged: vi.fn((callback: VaultChangedCallback) => {
        callbacks.push(callback)
        return () => undefined
      }),
      ...deviceIndexApi(),
    })
    const ctxA = defaultContext()
    const ctxB = defaultContext()

    renderHook(() => useMountedVaultBoot({ vaultId: 'vault_a', path: '/vault-a' }, ctxA))
    renderHook(() => useMountedVaultBoot({ vaultId: 'vault_b', path: '/vault-b' }, ctxB))
    await act(async () => { await flushAsyncWork() })
    mocks.applyScopedVaultReindex.mockClear()
    mocks.loadVault.mockClear()

    for (const callback of callbacks) {
      callback('/vault-b', { root: '/vault-b', relativePath: 'task/task_x.toml', event: 'change', source: 'external' })
    }
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledTimes(1)
    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(
      expect.objectContaining({ root: '/vault-b' }),
      [{ path: 'task/task_x.toml', status: 'M' }],
    )
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('reloads config (no index op) when the real settings/settings.yaml changes externally', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    const setVaultSettings = vi.fn()
    const setWorkspaceObjects = vi.fn()
    const ctx = defaultContext({ setVaultSettings, setWorkspaceObjects })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    mocks.loadVault.mockClear()
    mocks.applyScopedVaultReindex.mockClear()
    setVaultSettings.mockClear()

    emitVaultChanged('/vault', { root: '/vault', relativePath: 'settings/settings.yaml', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(setVaultSettings).toHaveBeenCalled()
    expect(setWorkspaceObjects).not.toHaveBeenCalled()
  })

  it('reloads only the config files (no index op) when Settings asks to reload an unreadable config file of this vault', async () => {
    installVaultChangedApi()
    const setVaultSettings = vi.fn()
    const setWorkspaceObjects = vi.fn()
    const ctx = defaultContext({ setVaultSettings, setWorkspaceObjects })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    mocks.loadVault.mockClear()
    mocks.applyScopedVaultReindex.mockClear()
    setVaultSettings.mockClear()

    await act(async () => {
      requestVaultConfigReload('/other-vault')
      await flushAsyncWork()
    })
    expect(setVaultSettings).not.toHaveBeenCalled()
    await act(async () => {
      requestVaultConfigReload('/vault')
      await flushAsyncWork()
    })
    expect(setVaultSettings).toHaveBeenCalled()
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(setWorkspaceObjects).not.toHaveBeenCalled()

    // FR60: a broken settings file is Settings' problem (not a notice of its own here); fixed, it clears.
    mocks.loadVaultSettings.mockRejectedValueOnce(new Error('settings.yaml has a wrong value'))
    vi.mocked(ctx.showAppError).mockClear()
    await act(async () => {
      requestVaultConfigReload('/vault')
      await flushAsyncWork()
    })
    expect(ctx.setVaultConfigFileErrors).toHaveBeenLastCalledWith([shownAppError({ path: expect.stringMatching(/settings\/settings\.yaml$/u), message: 'settings.yaml has a wrong value' })])
    expect(ctx.showAppError).not.toHaveBeenCalled()
    await act(async () => {
      requestVaultConfigReload('/vault')
      await flushAsyncWork()
    })
    expect(ctx.setVaultConfigFileErrors).toHaveBeenLastCalledWith([])
  })

  it('boots from the device index: waits for the vault, reads its persisted ids through the read model, scans nothing', async () => {
    mocks.getDeviceClass.mockReturnValue('mac')
    installNoopVaultApi()
    const setWorkspaceObjects = vi.fn()
    const persistedObjectIds = mutableState(new Set<string>())
    const ctx = defaultContext({ readModel: fakeReadModelReader({ persistedObjectIds: () => ['task_00000001'] }), setWorkspaceObjects, setPersistedObjectIds: persistedObjectIds.set })

    await bootVault(ctx)

    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledWith('/vault')
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(setWorkspaceObjects).not.toHaveBeenCalled()
    expect(persistedObjectIds.state.current.has('task_00000001')).toBe(true)
    expect(deviceIndex.rebuildVaultInIndexService).not.toHaveBeenCalled()
    expect(ctx.setWorkspaceReady).toHaveBeenCalledWith(true)
  })

  // A file that reached the vault while the app was closed is indexed after the boot listed the ids.
  it('adds the ids a later index batch indexed to the persisted ids, and only the batch\'s own', async () => {
    mocks.getDeviceClass.mockReturnValue('mac')
    const listeners = new Set<(event: { data: unknown }) => void>()
    const port = { postMessage: () => undefined, addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => { listeners.add(listener) }, removeEventListener: (_type: string, listener: (event: { data: unknown }) => void) => { listeners.delete(listener) }, close: () => undefined }
    installNoopVaultApi({ openIndexServicePort: () => port } as unknown as Partial<PlatformApi>)
    let indexed = ['task_00000001']
    const persistedObjectIds = mutableState(new Set<string>())
    const ctx = defaultContext({ readModel: fakeReadModelReader({ persistedObjectIds: () => indexed }), setPersistedObjectIds: persistedObjectIds.set })
    await bootVault(ctx)
    expect(persistedObjectIds.state.current).toEqual(new Set(['task_00000001']))

    indexed = ['task_00000001', 'routine_00000002', 'note_00000003']
    const broadcast = (changed: Array<{ kind: string; id?: string }>) => act(async () => {
      for (const listener of [...listeners]) listener({ data: { type: 'changed', vaultId: testVaultRef.vaultId, indexVersion: 2, changed, source: 'catch-up' } })
      await flushAsyncWork()
    })
    await broadcast([{ kind: 'routine', id: 'routine_00000002' }])
    expect(persistedObjectIds.state.current).toEqual(new Set(['task_00000001', 'routine_00000002']))

    await broadcast([{ kind: '*' }])
    expect(persistedObjectIds.state.current).toEqual(new Set(['task_00000001', 'routine_00000002', 'note_00000003']))
  })

  it('marks the persisted ids unknown (never "none") when the read model cannot list them, and known once it can', async () => {
    mocks.getDeviceClass.mockReturnValue('mac')
    installNoopVaultApi()
    const known = vi.fn()
    const down = defaultContext({ readModel: fakeReadModelReader({ persistedObjectIds: () => { throw new Error('read model down') } }), setPersistedObjectIdsKnown: known })
    await bootVault(down)
    expect(known).toHaveBeenLastCalledWith(false)

    known.mockClear()
    const up = defaultContext({ readModel: fakeReadModelReader({ persistedObjectIds: () => ['task_00000001'] }), setPersistedObjectIdsKnown: known })
    await bootVault(up)
    expect(known).toHaveBeenLastCalledWith(true)
  })

  it.each([
    ['is gone', 'missing', async (): Promise<VaultWatchResult> => ({ ok: false, reason: 'missing' })],
    ['has no permission', 'permission', async (): Promise<VaultWatchResult> => ({ ok: false, reason: 'permission' })],
    ['refuses to open (main threw)', 'io', async (): Promise<VaultWatchResult> => { throw new Error('EIO: i/o error') }],
  ] as const)('never boots a primary whose folder %s, names the reason, and offers Try again and Remove from list (SE2, SE3)', async (_case, reason, refusal) => {
    mocks.getDeviceClass.mockReturnValue('mac')
    const watchVault = vi.fn<() => Promise<VaultWatchResult>>(refusal)
    const record = { id: testVaultRef.vaultId, name: 'vault', path: testVaultRef.path }
    const settings = { lastActiveVaultId: record.id, vaults: { [record.id]: record }, recentVaults: [record.path] }
    const writeAppSettings = vi.fn(async () => ({ ok: true }))
    const lanSyncForgetRepo = vi.fn(async () => ({ ok: true as const }))
    installNoopVaultApi({ readAppSettings: vi.fn(async () => settings), writeAppSettings, lanSyncForgetRepo } as Partial<PlatformApi>)
    // The desktop host opens the folder (main's vault:watch).
    window.poutine = { watchVault, unwatchVault: vi.fn(async () => ({ ok: true })) } as unknown as typeof window.poutine
    try {
      const ctx = defaultContext()
      const rendered = await bootVault(ctx)

      expect(rendered.result.current.unavailableVaultFolder).toMatchObject({ path: '/vault', reason })
      expect(mocks.loadVaultSettings).not.toHaveBeenCalled()
      expect(deviceIndex.indexServiceVaultReady).not.toHaveBeenCalled()
      expect(ctx.setWorkspaceReady).not.toHaveBeenCalledWith(true)

      // Remove from list: the registry entry and the recent folder go, and the window has no vault.
      await act(async () => { await rendered.result.current.unavailableVaultFolder?.forget() })
      expect(writeAppSettings).toHaveBeenCalledWith({ vaults: {}, lastActiveVaultId: '', recentVaults: [] })
      expect(ctx.setVaultId).toHaveBeenLastCalledWith('')
      // L2321: the helper / iOS plugin also removes the vault's device-local vault-id.yaml.
      expect(lanSyncForgetRepo).toHaveBeenCalledWith('/vault')

      // The folder is back (a disk was connected): Try again opens and boots it.
      watchVault.mockImplementation(async () => ({ ok: true }))
      act(() => { rendered.result.current.unavailableVaultFolder?.retry() })
      for (let turn = 0; turn < 10; turn += 1) await act(async () => { await flushAsyncWork() })
      expect(rendered.result.current.unavailableVaultFolder).toBeNull()
      expect(watchVault).toHaveBeenCalledTimes(2)
      expect(ctx.setWorkspaceReady).toHaveBeenCalledWith(true)
    } finally {
      Reflect.deleteProperty(window, 'poutine')
    }
  })

  it('reports a folder the device index refuses as a copy of another vault', async () => {
    installNoopVaultApi()
    deviceIndex.indexServiceVaultReady.mockResolvedValue({ ok: false, code: 'vault-root-conflict', vaultId: 'vault_test', existingRoot: '/original-vault' })
    const onPrimaryCopy = vi.fn()
    const ctx = defaultContext({ onPrimaryCopy })

    await bootVault(ctx)

    const errors = vi.mocked(ctx.showAppError).mock.calls.map(([entry]) => entry)
    expect(errors).toContainEqual(shownAppError({ path: '.poutine/device-index' }))
    // The owner's refusal starts the same copied-vault flow: the window leaves the copy's id.
    expect(onPrimaryCopy).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/vault', originalPath: '/original-vault', primary: true }))
    expect(ctx.setVaultId).toHaveBeenLastCalledWith(vaultRecordForPath('/vault').id)
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('a primary vault that is a copy of a known folder keeps its path id, refuses its reads and offers its own identity', async () => {
    // The vault registry knows the id from another folder that still carries it.
    const knownVaults = { vault_original: { id: 'vault_original', name: 'Original', path: '/original-vault' } }
    const readAppSettings = vi.fn(async (): Promise<Record<string, unknown>> => ({ vaults: knownVaults }))
    const trustKnownVault = vi.fn(async (root: string) => ({ ok: true as const, root, vaultId: 'vault_original' }))
    installNoopVaultApi({ readAppSettings, trustKnownVault } as Partial<PlatformApi>)
    mocks.loadVaultSettings.mockResolvedValue({ systemPrompt: '', currentUserId: '', vaultId: 'vault_original' })
    const onPrimaryCopy = vi.fn()
    const registry = mutableState<Record<string, VaultRecord>>({ vault_original: { id: 'vault_original', name: 'Original', path: '/vault' } })
    const ctx = defaultContext({ onPrimaryCopy, setVaultRegistry: registry.set })
    const fallbackId = vaultRecordForPath('/vault').id

    const { result } = await bootVault(ctx)

    expect(trustKnownVault).toHaveBeenCalledWith('/original-vault')
    expect(onPrimaryCopy).toHaveBeenLastCalledWith({ path: '/vault', originalPath: '/original-vault', name: 'vault', primary: true })
    // The copy's id (the original's) is never adopted, and the original's record keeps its folder.
    expect(ctx.setVaultId).not.toHaveBeenCalledWith('vault_original')
    expect(ctx.setVaultId).toHaveBeenLastCalledWith(fallbackId)
    expect(at(registry.state.current, 'vault_original').path).toBe('/original-vault')
    expect(registry.state.current[fallbackId]?.path).toBe('/vault')
    // Nothing of it is read: its id would answer the original's rows.
    expect(deviceIndex.indexServiceVaultReady).not.toHaveBeenCalled()
    await expect(deviceIndexTransport()!.execute({ op: 'persistedObjectIds', args: {}, scope: fallbackId })).rejects.toBeInstanceOf(CopiedVaultError)
    const errors = vi.mocked(ctx.showAppError).mock.calls.map(([entry]) => entry)
    expect(errors).toContainEqual(shownAppError({ path: '.poutine/device-index', message: expect.stringContaining('/original-vault') }))

    // Given its own identity: the boot runs again under the new id, the copy flow ends.
    mocks.giveVaultNewIdentity.mockResolvedValue({ systemPrompt: '', currentUserId: '', vaultId: 'vault_copy_own' })
    mocks.loadVaultSettings.mockResolvedValue({ systemPrompt: '', currentUserId: '', vaultId: 'vault_copy_own' })
    readAppSettings.mockResolvedValue({ vaults: {} })
    deviceIndex.indexServiceVaultReady.mockResolvedValue({ ok: true, vaultId: 'vault_copy_own', readErrors: [] })
    vi.mocked(ctx.showAppError).mockClear()
    await act(async () => { await result.current.givePrimaryOwnIdentity() })

    expect(mocks.giveVaultNewIdentity).toHaveBeenCalledWith('/vault')
    expect(onPrimaryCopy).toHaveBeenLastCalledWith(null)
    expect(ctx.setVaultId).toHaveBeenLastCalledWith('vault_copy_own')
    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledWith('/vault')
    expect(ctx.resolveAppErrors).toHaveBeenCalledWith('.poutine/device-index')
  })

  it('switching to a just-stamped id holds its reads until the owner answers for that id (no unavailable flash)', async () => {
    let answerReady!: (value: { ok: true; vaultId: string; readErrors: [] }) => void
    deviceIndex.indexServiceVaultReady.mockReturnValue(new Promise((resolve) => { answerReady = resolve }))
    const sent: Array<Record<string, unknown>> = []
    deviceIndex.openIndexServicePort.mockReturnValueOnce({ postMessage: (message: Record<string, unknown>) => { sent.push(message) }, addEventListener: () => undefined, removeEventListener: () => undefined, close: () => undefined } as never)
    installNoopVaultApi()
    mocks.loadVaultSettings.mockResolvedValue({ systemPrompt: '', currentUserId: '', vaultId: 'vault_stamped' })
    const ctx = defaultContext()

    renderHook(() => useMountedVaultBoot({ vaultId: vaultRecordForPath('/vault').id, path: '/vault' }, ctx))
    for (let turn = 0; turn < 6; turn += 1) await act(async () => { await flushAsyncWork() })

    expect(ctx.setVaultId).toHaveBeenCalledWith('vault_stamped')
    void deviceIndexTransport()!.execute({ op: 'persistedObjectIds', args: {}, scope: 'vault_stamped' }).catch(() => undefined)
    await act(async () => { await flushAsyncWork() })
    // Held: the owner may still hold the path id (it re-keys the vault on the stamp first).
    const readsOfStamped = () => sent.filter((message) => message.type === 'read' && message.scope === 'vault_stamped')
    expect(readsOfStamped()).toHaveLength(0)
    expect(deviceIndex.indexServiceIndexed).toHaveBeenCalledWith('/vault')
    await act(async () => {
      answerReady({ ok: true, vaultId: 'vault_stamped', readErrors: [] })
      for (let turn = 0; turn < 4; turn += 1) await flushAsyncWork()
    })
    expect(readsOfStamped().length).toBeGreaterThan(0)
  })

  it('bringing a mounted vault forward switches straight to its known durable id: no path-id reads, no hold', async () => {
    // The owner holds Beta under its durable id already (it was mounted): its vaultReady may
    // still be pending for the boot, but the window's reads go out under that id at once.
    deviceIndex.indexServiceVaultReady.mockReturnValue(new Promise(() => undefined))
    deviceIndex.indexServiceIndexed.mockClear()
    const sent: Array<Record<string, unknown>> = []
    deviceIndex.openIndexServicePort.mockReturnValueOnce({ postMessage: (message: Record<string, unknown>) => { sent.push(message) }, addEventListener: () => undefined, removeEventListener: () => undefined, close: () => undefined } as never)
    installNoopVaultApi()
    mocks.loadVaultSettings.mockImplementation(async (root: string) => ({ systemPrompt: '', currentUserId: '', vaultId: root === '/vault/beta' ? 'vault_beta' : 'vault_test' }))
    const registry = mutableState<Record<string, VaultRecord>>({ vault_beta: { id: 'vault_beta', name: 'Beta', path: '/vault/beta' } })
    const ctx = defaultContext({ setVaultRegistry: registry.set })
    const { result, rerender } = renderHook((vaultRef: MountedVaultRef) => useMountedVaultBoot(vaultRef, ctx), { initialProps: testVaultRef })
    for (let turn = 0; turn < 6; turn += 1) await act(async () => { await flushAsyncWork() })
    vi.mocked(ctx.setVaultId).mockClear()
    deviceIndex.indexServiceIndexed.mockClear()

    await act(async () => { await result.current.openVaultPath('/vault/beta', { knownVaultId: 'vault_beta' }) })
    const pathId = vaultRecordForPath('/vault/beta').id
    expect(ctx.setVaultId).toHaveBeenCalledWith('vault_beta')
    expect(ctx.setVaultId).not.toHaveBeenCalledWith(pathId)
    expect(registry.state.current[pathId]).toBeUndefined()
    expect(registry.state.current.vault_beta).toMatchObject({ id: 'vault_beta', name: 'Beta', path: '/vault/beta' })

    // The window renders Beta as its primary: its boot finds the id it already reads under.
    rerender({ vaultId: 'vault_beta', path: '/vault/beta' })
    for (let turn = 0; turn < 6; turn += 1) await act(async () => { await flushAsyncWork() })
    expect(ctx.setVaultId).not.toHaveBeenCalledWith(pathId)
    expect(deviceIndex.indexServiceIndexed).not.toHaveBeenCalled()
    void deviceIndexTransport()!.execute({ op: 'persistedObjectIds', args: {}, scope: 'vault_beta' }).catch(() => undefined)
    await act(async () => { await flushAsyncWork() })
    expect(sent.filter((message) => message.type === 'read' && message.scope === 'vault_beta').length).toBeGreaterThan(0)
    expect(sent.some((message) => message.type === 'read' && message.scope === pathId)).toBe(false)
  })

  it('does not let a confirmed local write preserve persisted ids missing from the read model', async () => {
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    const savedTask = taskObject({
      id: 'task_saved',
      name: 'Saved task',
    })
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', savedTask, Date.now())
    markLocalObjectWriteConfirmed(localObjectMergeHintsRef.current, savedTask.id, Date.now())
    const persistedObjectIds = mutableState(new Set<string>([savedTask.id]))
    const ctx = defaultContext({ localObjectMergeHintsRef, setPersistedObjectIds: persistedObjectIds.set })

    const { result } = renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    applyLoadedVaultPreservingObjects(result)

    expect(persistedObjectIds.state.current.has(savedTask.id)).toBe(false)
  })

  it('temporarily preserves persisted ids for unconfirmed writes to existing objects', async () => {
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    const savingTask = taskObject({
      id: 'task_saving',
      name: 'Saving task',
    })
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', savingTask, Date.now())
    const persistedObjectIds = mutableState(new Set<string>([savingTask.id]))
    const ctx = defaultContext({ localObjectMergeHintsRef, setPersistedObjectIds: persistedObjectIds.set })

    const { result } = renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    applyLoadedVaultPreservingObjects(result)

    expect(persistedObjectIds.state.current.has(savingTask.id)).toBe(true)
  })

  it('opening another vault hands it to its own boot: no vault scan and no index work in the window', async () => {
    mocks.getDeviceClass.mockReturnValue('iphone')
    mocks.platformApi.mockReturnValue({
      chooseVault: vi.fn(async () => '/mobile-vault'),
      writeAppSettings: vi.fn(async () => undefined),
      ...deviceIndexApi(),
    })
    const setWorkspaceObjects = vi.fn()
    const ctx = defaultContext({ setWorkspaceObjects })

    const { result } = renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => {
      await result.current.chooseVault()
      await flushAsyncWork()
    })

    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(setWorkspaceObjects).toHaveBeenCalledExactlyOnceWith([])
    expect(deviceIndex.rebuildVaultInIndexService).not.toHaveBeenCalled()
  })

  // Wave 7 (iPhone): an index that could not be read looked EMPTY, so every restored record
  // was "new". A device index that cannot list the vault's objects is reported, never a scan.
  it('reports a device index that cannot list the vault\'s objects instead of scanning the vault', async () => {
    mocks.getDeviceClass.mockReturnValue('iphone')
    installNoopVaultApi()
    const ctx = defaultContext({ readModel: fakeReadModelReader({}) })

    await bootVault(ctx)

    expect(mocks.loadVault).not.toHaveBeenCalled()
    const errors = vi.mocked(ctx.showAppError).mock.calls.map(([entry]) => entry)
    expect(errors).toContainEqual(shownAppError({ path: '.poutine/device-index' }))
  })

  it('flushes unsaved data before a mobile refresh reads the changed files', async () => {
    let releaseFlush: (() => void) | undefined
    const { emitVaultChanged } = installVaultChangedApi()
    const flushUnsavedData = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseFlush = resolve
      })
    })
    const ctx = defaultContext({ flushUnsavedData })

    await bootVault(ctx)

    emitVaultChanged('/vault', { root: '/vault', relativePath: 'task/task_x.toml', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()

    expect(flushUnsavedData).toHaveBeenCalledWith('vault-refresh')
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    releaseFlush?.()
    await act(async () => { await flushAsyncWork() })

    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledTimes(1)
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('preserves the current session when applyLoadedVault requests it', () => {
    const setSession = vi.fn()
    const ctx = defaultContext({ setSession })
    const { result } = renderHook(() => useMountedVaultBoot(testVaultRef, ctx))

    act(() => {
      result.current.applyLoadedVault(
        vaultLoadResult('loaded'),
        { systemPrompt: '', currentUserId: '' },
        extractorConfig(),
        { preserveCurrentSession: true },
      )
    })

    expect(setSession).not.toHaveBeenCalled()
  })

  it('flushes dirty drafts before the manual reindex asks the device index to rebuild', async () => {
    installNoopVaultApi()
    const calls: string[] = []
    const flushUnsavedData = vi.fn(async () => {
      calls.push('flush')
    })
    deviceIndex.rebuildVaultInIndexService.mockImplementation(async () => {
      calls.push('rebuild')
      return { vaultId: 'vault_1', indexVersion: 1, changed: 0 }
    })
    const ctx = defaultContext({ flushUnsavedData })
    const { result } = await bootVault(ctx)
    calls.length = 0

    await act(async () => {
      await result.current.runManualReindex()
    })

    expect(flushUnsavedData).toHaveBeenCalledWith('manual-reindex')
    expect(calls).toEqual(['flush', 'rebuild'])
    expect(deviceIndex.rebuildVaultInIndexService).toHaveBeenCalledWith('/vault')
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('puts a failed manual reindex error on the reindex status instead of leaving it idle', async () => {
    installNoopVaultApi()
    deviceIndex.rebuildVaultInIndexService.mockRejectedValue(new Error('the disk is full'))
    const setReindexStatus = vi.fn()
    const { result } = await bootVault(defaultContext({ setReindexStatus }))
    setReindexStatus.mockClear()

    await act(async () => {
      await result.current.runManualReindex()
    })

    expect(setReindexStatus).toHaveBeenLastCalledWith({ phase: 'error', label: 'the disk is full' })
  })

  it('records how many changes the manual reindex indexed', async () => {
    installNoopVaultApi()
    deviceIndex.rebuildVaultInIndexService.mockResolvedValue({ vaultId: 'vault_1', indexVersion: 2, changed: 7 })
    const setReindexStatus = vi.fn()
    const ctx = defaultContext({ setReindexStatus })
    const { result } = await bootVault(ctx)
    setReindexStatus.mockClear()

    await act(async () => {
      await result.current.runManualReindex()
    })

    expect(setReindexStatus).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle', deltaCount: 7 }))
  })

  it('records the changes the index run behind the opened vault indexed', async () => {
    installNoopVaultApi()
    deviceIndex.indexServiceIndexed.mockResolvedValue({ vaultId: 'vault_test', indexVersion: 2, changed: 5 })
    const setReindexStatus = vi.fn()
    await bootVault(defaultContext({ setReindexStatus }))

    expect(setReindexStatus).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle', deltaCount: 5 }))
  })

  it('scopes the reindex to changedPaths on mobile sync (no full vault rescan)', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    mocks.loadVault.mockResolvedValue(vaultLoadResult('initial'))
    mocks.isWorkspaceObjectContentPath.mockReturnValue(true)
    // Index-first boot (both platforms): an existing index means NO full vault read.
    const ctx = defaultContext({
      resetListPanelState: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    expect(mocks.loadVault).not.toHaveBeenCalled()

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', changedPaths: [{ path: 'task/task_x.toml', status: 'M' }] } as never)
    await advanceVaultRefreshDebounce()

    // Scoped: the per-path helper ran; never a full vault rescan.
    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(
      expect.objectContaining({ root: '/vault' }),
      [{ path: 'task/task_x.toml', status: 'M' }],
    )
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('boots again from the owner when a sync could not say what it changed (never "nothing changed")', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    mocks.loadVault.mockResolvedValue(vaultLoadResult('initial'))
    const showAppError = vi.fn()
    const ctx = defaultContext({
      showAppError,
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    deviceIndex.indexServiceIndexed.mockClear()
    deviceIndex.indexServiceVaultReady.mockClear()
    showAppError.mockClear()

    emitSyncEvent({ kind: 'sync_complete', status: 'complete' } as never)
    for (let turn = 0; turn < 6; turn += 1) await act(async () => { await flushAsyncWork() })

    // The owner reindexes the whole vault (main / the iOS owner); the window waits for it,
    // then reads its records through it again: no per-path guess, no full vault read here.
    expect(deviceIndex.indexServiceIndexed).toHaveBeenCalledWith('/vault')
    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledWith('/vault')
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('does not treat a generic root vault change as a restore invalidation', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', taskObject({
      id: 'task_stale',
      name: 'stale local write',
    }), Date.now())
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'task:task_stale', vaultId: 'vault_test', type: 'task', taskId: 'task_stale' },
    ])
    const ctx = defaultContext({
      localObjectMergeHintsRef,
      setWorkspacePanels: panels.set,
      clearWorkspacePanelAutosaveTimers: vi.fn(),
      resetListPanelState: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitVaultChanged('/vault', { root: '/vault', relativePath: '', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()

    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(panels.state.current).toContainEqual({ id: 'task:task_stale', vaultId: 'vault_test', type: 'task', taskId: 'task_stale' })
    expect(ctx.clearWorkspacePanelAutosaveTimers).not.toHaveBeenCalled()
    expect(ctx.resetListPanelState).not.toHaveBeenCalled()
    expect(localObjectMergeHintsRef.current.writes.size).toBe(1)
  })

  it('treats a vault replacement from restore as a hard object invalidation', async () => {
    const { emitVaultReplaced } = installVaultReplacedApi()
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', taskObject({
      id: 'task_stale',
      name: 'stale local write',
    }), Date.now())
    markObjectDeletedHere(localObjectMergeHintsRef.current, 'task_stale', 'vault_test')
    markObjectDeletedHere(localObjectMergeHintsRef.current, 'task_other', 'vault_other')
    const workspaceObjects = mutableState<WorkspaceObject[]>([taskObject({
      id: 'task_stale',
      name: 'stale object',
    })])
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'task:task_stale', vaultId: 'vault_test', type: 'task', taskId: 'task_stale' },
      { id: 'raw:task_stale', vaultId: 'vault_test', type: 'raw', title: 'Raw Task', text: '', sourceId: 'task_stale' },
      { id: 'raw:paper_stale', vaultId: 'vault_test', type: 'raw', title: 'Raw Page', text: '', sourceId: 'paper_stale' },
      { id: 'raw:file:/vault/notes.txt', vaultId: 'vault_test', type: 'raw', title: 'Raw file', text: '', sourceId: 'file:/vault/notes.txt' },
      { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' },
    ])
    let rightGroups = [['task:task_stale', 'utility:settings']]
    let activeRightIds = ['task:task_stale']
    let activeLeftId = 'task:task_stale'
    const objectFieldDraftsRef = { current: { task_stale: { name: 'draft' } } }
    const ctx = defaultContext({
      localObjectMergeHintsRef,
      setWorkspaceObjects: workspaceObjects.set,
      setWorkspacePanels: panels.set,
      setRightWorkspaceTabGroups: vi.fn((action) => { rightGroups = typeof action === 'function' ? action(rightGroups) : action }),
      setActiveRightWorkspaceTabIds: vi.fn((action) => { activeRightIds = typeof action === 'function' ? action(activeRightIds) : action }),
      setActiveWorkspaceTabId: vi.fn((action) => { activeLeftId = typeof action === 'function' ? action(activeLeftId) : action }),
      ...panelDiscardSetters(objectFieldDraftsRef),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    expect(mocks.loadVault).not.toHaveBeenCalled()

    emitVaultReplaced({ root: '/vault', reason: 'backup-restore', backupPath: '/vault-parent/safety.tgz' })
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    // The owner catches the restored vault up; the window boots from it again (no scan).
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(workspaceObjects.state.current).toEqual([])
    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledTimes(2)
    expect(panels.state.current).toEqual([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'raw:file:/vault/notes.txt', vaultId: 'vault_test', type: 'raw', title: 'Raw file', text: '', sourceId: 'file:/vault/notes.txt' },
      { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' },
    ])
    expect(rightGroups).toEqual([['utility:settings']])
    expect(activeRightIds).toEqual(['utility:settings'])
    expect(activeLeftId).toBe('list:tasks')
    expect(ctx.clearWorkspacePanelAutosaveTimers).toHaveBeenCalledWith(new Set(['task:task_stale', 'raw:task_stale', 'raw:paper_stale']))
    expect(ctx.setSelectedObjectIds).toHaveBeenCalledWith({})
    expect(ctx.setObjectFieldDrafts).toHaveBeenCalledWith({})
    expect(ctx.resetListPanelState).toHaveBeenCalled()
    expect(ctx.flushUnsavedData).toHaveBeenCalledWith('vault-replacement')
    expect(objectFieldDraftsRef.current).toEqual({})
    expect(localObjectMergeHintsRef.current.writes.size).toBe(0)
    expect(objectDeletedLocally(localObjectMergeHintsRef.current, 'task_stale', 'vault_test')).toBe(true)
    expect(objectDeletedLocally(localObjectMergeHintsRef.current, 'task_other', 'vault_other')).toBe(true)
  })

  it('does not boot a restored vault when saving before the restore fails', async () => {
    const { emitVaultReplaced } = installVaultReplacedApi()
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    markObjectDeletedHere(localObjectMergeHintsRef.current, 'task_stale', 'vault_test')
    const stale = taskObject({ id: 'task_stale', name: 'stale object' })
    const workspaceObjects = mutableState<WorkspaceObject[]>([stale])
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'task:task_stale', vaultId: 'vault_test', type: 'task', taskId: 'task_stale' },
    ])
    const ctx = defaultContext({
      localObjectMergeHintsRef,
      setWorkspaceObjects: workspaceObjects.set,
      setWorkspacePanels: panels.set,
      flushUnsavedData: vi.fn(async () => { throw new Error('flush failed') }),
      clearWorkspacePanelAutosaveTimers: vi.fn(),
      resetListPanelState: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    const readyCalls = deviceIndex.indexServiceVaultReady.mock.calls.length

    emitVaultReplaced({ root: '/vault', reason: 'backup-restore' })
    await advanceVaultRefreshDebounce()

    expect(ctx.flushUnsavedData).toHaveBeenCalledWith('vault-replacement')
    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledTimes(readyCalls)
    expect(workspaceObjects.state.current).toEqual([stale])
    expect(panels.state.current).toContainEqual({ id: 'task:task_stale', vaultId: 'vault_test', type: 'task', taskId: 'task_stale' })
    expect(ctx.resetListPanelState).not.toHaveBeenCalled()
    expect(objectDeletedLocally(localObjectMergeHintsRef.current, 'task_stale', 'vault_test')).toBe(true)
  })

  it('processes vault replacement after Mac file changes', async () => {
    mocks.getDeviceClass.mockReturnValue('mac')
    const { emitVaultChanged, emitVaultReplaced } = installVaultChangedAndReplacedApi()
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'task:task_dirty', vaultId: 'vault_test', type: 'task', taskId: 'task_dirty' },
    ])
    const ctx = defaultContext({
      setWorkspacePanels: panels.set,
      clearWorkspacePanelAutosaveTimers: vi.fn(),
      resetListPanelState: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitVaultChanged('/vault', { root: '/vault', relativePath: 'task/task_dirty.toml', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()
    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(panels.state.current).toContainEqual({ id: 'task:task_dirty', vaultId: 'vault_test', type: 'task', taskId: 'task_dirty' })

    emitVaultReplaced({ root: '/vault', reason: 'backup-restore' })
    await advanceVaultRefreshDebounce()

    expect(deviceIndex.indexServiceVaultReady).toHaveBeenCalledTimes(2)
    expect(panels.state.current).toEqual([{ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }])
    expect(ctx.clearWorkspacePanelAutosaveTimers).toHaveBeenCalledWith(new Set(['task:task_dirty']))
    expect(ctx.resetListPanelState).toHaveBeenCalled()
  })

  it('ignores vault replacement events for another root', async () => {
    const { emitVaultReplaced } = installVaultReplacedApi()
    const ctx = defaultContext({
      resetListPanelState: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitVaultReplaced({ root: '/other-vault', reason: 'backup-restore' })
    await advanceVaultRefreshDebounce()

    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(ctx.resetListPanelState).not.toHaveBeenCalled()
  })

  it('keeps object panels open when a root vault change follows a confirmed local save', async () => {
    const { emitVaultChanged } = installVaultChangedApi()
    mocks.loadVault.mockResolvedValueOnce(vaultLoadResult('saved'))
    const savedTask = taskObject({
      id: 'task_saved',
      name: 'Saved task',
    })
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', savedTask, Date.now())
    markLocalObjectWriteConfirmed(localObjectMergeHintsRef.current, 'task_saved', Date.now())
    let panels: WorkspacePanel[] = [
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' },
    ]
    const ctx = defaultContext({
      localObjectMergeHintsRef,
      setWorkspacePanels: vi.fn((action) => { panels = typeof action === 'function' ? action(panels) : action }),
      clearWorkspacePanelAutosaveTimers: vi.fn(),
    })

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitVaultChanged('/vault', { root: '/vault', relativePath: '', event: 'change', source: 'external' })
    await advanceVaultRefreshDebounce()

    expect(mocks.loadVault).not.toHaveBeenCalled()
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(panels).toContainEqual({ id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' })
    expect(ctx.clearWorkspacePanelAutosaveTimers).not.toHaveBeenCalled()
    expect(localObjectMergeHintsRef.current.writes.size).toBe(1)
  })

  it('skips reindex entirely for a no-op mobile sync (empty changedPaths)', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    mocks.loadVault.mockResolvedValue(vaultLoadResult('initial'))
    // Index-first boot (both platforms): an existing index means NO full vault read.
    const ctx = defaultContext()

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })
    expect(mocks.loadVault).not.toHaveBeenCalled()

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', changedPaths: [] } as never)
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('a settings change triggers NO index op and NO full vault read', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    mocks.loadVault.mockResolvedValue(vaultLoadResult('initial'))
    const ctx = defaultContext()

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', changedPaths: [{ path: 'settings/settings.yaml', status: 'M' }] } as never)
    await advanceVaultRefreshDebounce()

    // Settings aren't in the index: no scoped reindex, no full vault read.
    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('a mixed object+settings sync reindexes ONLY the object (delta), never a full read', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    mocks.loadVault.mockResolvedValue(vaultLoadResult('initial'))
    // Only the task path is a workspace object; settings is not.
    mocks.isWorkspaceObjectContentPath.mockImplementation((_root: string, path: string) => path.startsWith('task/'))
    const ctx = defaultContext()

    renderHook(() => useMountedVaultBoot(testVaultRef, ctx))
    await act(async () => { await flushAsyncWork() })

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', changedPaths: [
      { path: 'task/task_x.toml', status: 'M' },
      { path: 'settings/settings.yaml', status: 'M' },
    ] } as never)
    await advanceVaultRefreshDebounce()

    // Scoped to the object only; settings ignored by the index; no full vault read.
    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledWith(
      expect.objectContaining({ root: '/vault' }),
      [{ path: 'task/task_x.toml', status: 'M' }],
    )
    expect(mocks.loadVault).not.toHaveBeenCalled()
  })

  it('a superseded vault switch does not apply its late results over the newer vault', async () => {
    installNoopVaultApi()
    const ctx = defaultContext()
    const { result } = await bootVault(ctx)
    let releaseB: ((value: { systemPrompt: string; currentUserId: string; vaultId: string }) => void) | undefined
    mocks.loadVaultSettings.mockImplementation((root: string) => root === '/vault/B'
      ? new Promise((resolve) => { releaseB = resolve })
      : Promise.resolve({ systemPrompt: '', currentUserId: '', vaultId: root === '/vault/C' ? 'vault_c_stamped' : '' }))
    vi.mocked(ctx.setVaultId).mockClear()

    let switchToB!: Promise<void>
    act(() => { switchToB = result.current.openVaultPath('/vault/B') })
    await act(async () => { await flushAsyncWork() })
    await act(async () => { await result.current.openVaultPath('/vault/C') })
    await act(async () => {
      releaseB?.({ systemPrompt: '', currentUserId: '', vaultId: 'vault_b_stamped' })
      await switchToB
    })

    // A switch to another vault hands its identity to that vault's own boot: the window ends on
    // the newest switch's vault, and the superseded one's late identity is never adopted.
    expect(vi.mocked(ctx.setVaultId).mock.calls.at(-1)?.[0]).toBe(vaultRecordForPath('/vault/C').id)
    expect(ctx.setVaultId).not.toHaveBeenCalledWith('vault_b_stamped')
  })

  it('switching vaults discards the previous vault\'s object/chat tabs, drafts, selection and merge hints', async () => {
    installNoopVaultApi()
    const localObjectMergeHintsRef = { current: createLocalObjectMergeHints() }
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_a', type: 'list', section: 'tasks' },
      { id: 'task:task_in_a', vaultId: 'vault_a', type: 'task', taskId: 'task_in_a' },
      { id: 'chat:chat_in_a', vaultId: 'vault_a', type: 'chat', chatId: 'chat_in_a' },
      { id: 'utility:settings', vaultId: 'vault_a', type: 'utility', utility: 'settings' },
    ])
    let rightGroups = [['task:task_in_a', 'utility:settings']]
    let activeLeftId = 'task:task_in_a'
    const objectFieldDraftsRef = { current: { task_in_a: { name: 'draft' } } }
    const ctx = defaultContext({
      localObjectMergeHintsRef,
      setWorkspacePanels: panels.set,
      setRightWorkspaceTabGroups: vi.fn((action) => { rightGroups = typeof action === 'function' ? action(rightGroups) : action }),
      setActiveRightWorkspaceTabIds: vi.fn(),
      setActiveWorkspaceTabId: vi.fn((action) => { activeLeftId = typeof action === 'function' ? action(activeLeftId) : action }),
      ...panelDiscardSetters(objectFieldDraftsRef),
    })
    const { result } = await bootVault(ctx)
    markLocalObjectWriteStarted(localObjectMergeHintsRef.current, 'task', taskObject({ id: 'task_in_a', name: 'pending in A' }), Date.now())
    markObjectDeletedHere(localObjectMergeHintsRef.current, 'task_in_a', 'vault_test')
    markObjectDeletedHere(localObjectMergeHintsRef.current, 'task_other', 'vault_other')

    await act(async () => { await result.current.openVaultPath('/vault/B') })

    expect(ctx.flushUnsavedData).toHaveBeenCalledWith('vault-switch', { refuseUnsavable: true })
    expect(panels.state.current.map((panel) => panel.id)).toEqual(['list:tasks', 'utility:settings'])
    expect(rightGroups).toEqual([['utility:settings']])
    expect(activeLeftId).toBe('list:tasks')
    expect(ctx.clearWorkspacePanelAutosaveTimers).toHaveBeenCalledWith(new Set(['task:task_in_a', 'chat:chat_in_a']))
    expect(ctx.setSelectedObjectIds).toHaveBeenCalledWith({})
    expect(ctx.setObjectFieldDrafts).toHaveBeenCalledWith({})
    expect(objectFieldDraftsRef.current).toEqual({})
    expect(localObjectMergeHintsRef.current.writes.size).toBe(0)
    expect(objectDeletedLocally(localObjectMergeHintsRef.current, 'task_in_a', 'vault_test')).toBe(false)
    expect(objectDeletedLocally(localObjectMergeHintsRef.current, 'task_other', 'vault_other')).toBe(true)
  })

  it.each([
    ['a draft that cannot be saved', { unsavablePanelIds: ['task:task_in_a'], failedWrites: 0 }],
    ['a save whose write failed', { unsavablePanelIds: [], failedWrites: 1 }],
  ])('refuses a switch that would discard %s: nothing is closed or discarded (STORE-4)', async (_label, report) => {
    installNoopVaultApi()
    const panels = mutablePanels([
      { id: 'list:tasks', vaultId: 'vault_a', type: 'list', section: 'tasks' },
      { id: 'task:task_in_a', vaultId: 'vault_a', type: 'task', taskId: 'task_in_a' },
    ])
    const objectFieldDraftsRef = { current: { task_in_a: { parentTaskId: 'typed, never picked' } } }
    const ctx = defaultContext({
      setWorkspacePanels: panels.set,
      ...panelDiscardSetters(objectFieldDraftsRef),
    })
    const { result } = await bootVault(ctx)
    vi.mocked(ctx.setVaultId).mockClear()
    vi.mocked(ctx.flushUnsavedData).mockResolvedValue(report)

    let refused: unknown
    await act(async () => { await result.current.openVaultPath('/vault/B').catch((error: unknown) => { refused = error }) })

    expect(refused).toBeInstanceOf(VaultSwitchRefusedError)
    expect(panels.state.current.map((panel) => panel.id)).toEqual(['list:tasks', 'task:task_in_a'])
    expect(objectFieldDraftsRef.current).toEqual({ task_in_a: { parentTaskId: 'typed, never picked' } })
    expect(ctx.setObjectFieldDrafts).not.toHaveBeenCalled()
    expect(ctx.setVaultId).not.toHaveBeenCalled()
  })

  it('ignores a LAN sync_complete tagged for another vault root (no cross-vault reindex or error)', async () => {
    const { emitSyncEvent } = installLanSyncApi()
    const ctx = defaultContext()
    await bootVault(ctx)
    mocks.applyScopedVaultReindex.mockClear()
    vi.mocked(ctx.showAppError).mockClear()

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', repoPath: '/other-vault', changedPaths: [{ path: 'task/task_other.toml', status: 'D' }] } as never)
    emitSyncEvent({ kind: 'sync_complete', status: 'complete', repoPath: '/other-vault' } as never)
    await advanceVaultRefreshDebounce()

    expect(mocks.applyScopedVaultReindex).not.toHaveBeenCalled()
    expect(ctx.showAppError).not.toHaveBeenCalled()

    emitSyncEvent({ kind: 'sync_complete', status: 'complete', repoPath: '/vault', changedPaths: [{ path: 'task/task_mine.toml', status: 'M' }] } as never)
    await advanceVaultRefreshDebounce()
    expect(mocks.applyScopedVaultReindex).toHaveBeenCalledTimes(1)
  })
})
