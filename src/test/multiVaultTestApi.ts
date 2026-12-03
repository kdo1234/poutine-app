import { vi } from 'vitest'
import type { SyncEvent } from '../app/syncBridge'
import type { VaultChangeEvent } from '../domain/types'
import type { TestVault } from './testVaultFactory'
import { testDeviceIndex } from './deviceIndexTestService'
import { canonicalVaultRoot } from '../domain/vaultEventRouting'
import { at } from './at';

type ApiRecord = Record<string, unknown>
type VaultChangedListener = (root: string, change?: VaultChangeEvent | VaultChangeEvent[]) => void
type LanSyncListener = (event: SyncEvent) => void

// Methods whose first argument is a vault file path or root: routed to the vault
// that contains it, and recorded in the access log.
const pathRoutedMethods = [
  'listFiles', 'listMarkdown', 'listChatFiles', 'listEvalFiles',
  'readFile', 'readBinaryFile', 'fileExists', 'writeFile', 'writeFileIfUnchanged', 'appendFile', 'writeBinaryFile', 'deleteFile',
  'appendVaultLog', 'logVaultUsage',
] as const

export type MultiVaultTestApi = {
  /** Every routed call as `{ method, path }`, in call order. */
  accessLog: Array<{ method: string; path: string }>
  watchCalls: string[]
  unwatchCalls: string[]
  vaultChangedListenerCount: () => number
  lanSyncListenerCount: () => number
  emitVaultChanged: (root: string, changes: VaultChangeEvent[]) => void
  emitLanSyncEvent: (event: SyncEvent) => void
  /** Clears every mock's recorded calls (long property runs install one API per case). */
  release: () => void
}

/**
 * One `window.poutine` serving several test vaults at once (a multi-vault
 * session): file/index calls are routed to the vault that contains their path,
 * watcher and sync subscriptions are shared, and every routed call is logged so
 * tests can prove a vault's runtime never reads or writes another vault.
 */
export function installMultiVaultApi(vaults: readonly TestVault[]): MultiVaultTestApi {
  const perVault = vaults.map((vault) => ({ vault, api: vault.installElectronApi() as unknown as ApiRecord }))
  const accessLog: MultiVaultTestApi['accessLog'] = []
  const watchCalls: string[] = []
  const unwatchCalls: string[] = []
  const vaultChangedListeners = new Set<VaultChangedListener>()
  const lanSyncListeners = new Set<LanSyncListener>()

  function entryFor(path: string) {
    const needle = canonicalVaultRoot(path)
    const matches = perVault.filter(({ vault }) => {
      const root = canonicalVaultRoot(vault.root)
      return needle === root || needle.startsWith(`${root}/`)
    })
    const entry = matches.sort((left, right) => right.vault.root.length - left.vault.root.length)[0]
    if (!entry) throw new Error(`Path is outside every mounted test vault: ${path}`)
    return entry
  }

  const composite: ApiRecord = { ...at(perVault, 0).api }
  for (const method of pathRoutedMethods) {
    if (typeof at(perVault, 0).api[method] !== 'function') continue
    composite[method] = vi.fn(async (path: string, ...rest: unknown[]) => {
      accessLog.push({ method, path })
      const target = entryFor(path).api[method] as (...args: unknown[]) => unknown
      return target(path, ...rest)
    })
  }
  Object.assign(composite, {
    readAppSettings: vi.fn(async () => ({})),
    writeAppSettings: vi.fn(async () => ({ ok: true as const })),
    writeAppSettingsEntries: vi.fn(async () => ({ ok: true as const })),
    onAppSettingsChanged: vi.fn(() => () => undefined),
    watchVault: vi.fn(async (root: string) => { watchCalls.push(root); return { ok: true as const } }),
    unwatchVault: vi.fn(async (root: string) => { unwatchCalls.push(root); return { ok: true as const } }),
    onVaultChanged: vi.fn((callback: VaultChangedListener) => {
      vaultChangedListeners.add(callback)
      // The per-vault shims report this renderer's own writes (source local-ui).
      const offs = perVault.map(({ api }) => (api.onVaultChanged as (cb: VaultChangedListener) => () => void)(callback))
      return () => {
        vaultChangedListeners.delete(callback)
        for (const off of offs) off()
      }
    }),
    onLanSyncEvent: vi.fn((callback: LanSyncListener) => {
      lanSyncListeners.add(callback)
      return () => { lanSyncListeners.delete(callback) }
    }),
  })
  Object.defineProperty(window, 'poutine', { configurable: true, value: composite })

  return {
    accessLog,
    watchCalls,
    unwatchCalls,
    vaultChangedListenerCount: () => vaultChangedListeners.size,
    lanSyncListenerCount: () => lanSyncListeners.size,
    emitVaultChanged: (root, changes) => {
      // The vault's writer reports the change to the device index too (the queue does for its writes).
      for (const change of changes) {
        if (change.source !== 'local-ui' && change.relativePath) testDeviceIndex().queueChanged(root, change.relativePath, change.event === 'unlink' ? 'unlink' : 'change')
      }
      for (const listener of [...vaultChangedListeners]) listener(root, changes)
    },
    emitLanSyncEvent: (event) => {
      // Main hands a sync's report to the device index, as it does the window.
      const report = event as { repoPath?: string; changedPaths?: Array<{ path: string; status: string }> }
      if (report.repoPath && report.changedPaths?.length) void testDeviceIndex().syncChanged(report.repoPath, report.changedPaths.map((change) => ({ path: change.path.replace(/^\/+/u, ''), status: change.status === 'D' ? 'D' : 'M' })))
      for (const listener of [...lanSyncListeners]) listener(event)
    },
    release: () => {
      for (const record of [composite, ...perVault.map(({ api }) => api)]) {
        for (const value of Object.values(record)) if (vi.isMockFunction(value)) value.mockReset()
      }
      accessLog.length = 0
    },
  }
}

