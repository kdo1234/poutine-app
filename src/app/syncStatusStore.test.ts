import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { vaultIdForPath } from '../domain/vaultPathIdentity'
import { applySyncStatusEvent, resetSyncStatusStoreForTests, syncStatusSummary, useMountedVaultSyncStatus, useVaultSyncStatus } from './syncStatusStore'
import { clearVaultWatchReady, markVaultWatchReady } from './vaultWatchReady'

// The vault key each folder's settings.yaml stamps (a folder not listed is unstamped: its path-derived key).
const vaultKeys = vi.hoisted(() => ({ byRoot: {} as Record<string, string> }))
vi.mock('../services/vaultSettings', async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal()
  return { ...actual, loadVaultSettings: vi.fn(async (root: string) => (vaultKeys.byRoot[root] ? { vaultId: vaultKeys.byRoot[root] } : {})) }
})

const t0 = '2026-09-26T10:00:00.000Z'
const t1 = '2026-09-26T10:05:00.000Z'
const now = Date.parse('2026-09-26T10:10:00.000Z')

describe('applySyncStatusEvent', () => {
  it('records a LAN success with the peer and a later LAN failure', () => {
    const ok = applySyncStatusEvent({}, { kind: 'sync_complete', status: 'complete', device: { id: 'd1', name: 'iPad' } }, t0)
    expect(ok.lan).toEqual({ lastSuccessAt: t0, peer: 'iPad' })
    const failed = applySyncStatusEvent(ok, { kind: 'sync_complete', status: 'error', message: 'Refused a change to settings/members.yaml.' }, t1)
    expect(failed.lan).toEqual({ lastSuccessAt: t0, peer: 'iPad', lastError: 'Refused a change to settings/members.yaml.', lastErrorAt: t1 })
  })

  it('does not record transient connectivity failures as errors', () => {
    const status = applySyncStatusEvent({}, { kind: 'sync_complete', status: 'error', message: 'Connection refused', errorClass: 'transient' }, t0)
    expect(status).toEqual({})
    const refused = applySyncStatusEvent({}, { kind: 'sync_complete', status: 'error', message: 'Connection refused', errorClass: 'security' }, t0)
    expect(refused.lan?.lastError).toBe('Connection refused')
  })

  it('keeps Remote Sync results on the remote path, never the LAN one', () => {
    const status = applySyncStatusEvent({}, { kind: 'remote_sync_status', status: 'error', message: 'Authentication failed.' }, t0)
    expect(status).toEqual({ remote: { lastError: 'Authentication failed.', lastErrorAt: t0 } })
    const merged = applySyncStatusEvent(status, { kind: 'sync_complete', status: 'complete', direction: 'remote', device: { id: 'p', name: 'p' } }, t1)
    expect(merged.remote?.lastSuccessAt).toBe(t1)
    expect(merged.lan).toBeUndefined()
  })

  it('shows the cleared-pairings notice on the LAN line until a sync succeeds, and no other security warning', () => {
    const message = "This Mac's LAN pairings could not be read and were cleared. Pair your devices again."
    const stale = { lan: { lastError: 'corrupted', lastErrorAt: t0 } }
    const cleared = applySyncStatusEvent(stale, { kind: 'security_warning', errorCode: 'trust_store_cleared', message }, t1)
    expect(cleared.lan).toEqual({ lastError: message, lastErrorAt: t1 })
    expect(syncStatusSummary(cleared, now).lines).toEqual([`LAN: never synced; failed 5 minutes ago: ${message}`])
    expect(applySyncStatusEvent({}, { kind: 'security_warning', message: 'Key changed.' }, t1)).toEqual({})
  })
})

describe('syncStatusSummary', () => {
  it('summarises the latest success across paths, with per-path lines', () => {
    const summary = syncStatusSummary({ lan: { lastSuccessAt: t0, peer: 'iPad' }, remote: { lastSuccessAt: t1 } }, now)
    expect(summary).toEqual({
      tone: 'ok',
      label: 'Synced 5 minutes ago',
      lines: ['LAN: last synced 10 minutes ago with iPad', 'Remote: last synced 5 minutes ago'],
    })
  })

  it('shows an error while a path failed after its last success', () => {
    const summary = syncStatusSummary({ lan: { lastSuccessAt: t0 }, remote: { lastSuccessAt: t0, lastError: 'Authentication failed.', lastErrorAt: t1 } }, now)
    expect(summary.tone).toBe('error')
    expect(summary.label).toBe('Sync error')
    expect(summary.lines[1]).toBe('Remote: last synced 10 minutes ago; failed 5 minutes ago: Authentication failed.')
  })

  it('is empty for a vault that never synced', () => {
    expect(syncStatusSummary({}, now)).toEqual({ tone: 'none', label: '', lines: [] })
  })
})

describe('useVaultSyncStatus (persisted per vault)', () => {
  afterEach(() => {
    resetSyncStatusStoreForTests()
    for (const path of ['/vault', '/containers/NEW/Documents/PoutineVault', '/containers/A/Documents/PoutineVault', '/vaults/personal', '/vaults/work']) clearVaultWatchReady(path)
    Reflect.deleteProperty(window, 'poutine')
    vaultKeys.byRoot = {}
  })

  it('restores the persisted status on launch and persists new events', async () => {
    vaultKeys.byRoot = { '/vault': 'vault_one' }
    let emit: ((event: Record<string, unknown>) => void) | null = null
    const writeAppSettingsEntries = vi.fn(async () => ({ ok: true as const }))
    Object.assign(window, {
      poutine: {
        readAppSettings: vi.fn(async () => ({ syncStatusByVault: { vault_one: { remote: { lastSuccessAt: t0 } } } })),
        writeAppSettingsEntries,
        onLanSyncEvent: vi.fn((callback: (event: Record<string, unknown>) => void) => { emit = callback; return () => undefined }),
      },
    })
    markVaultWatchReady('/vault')
    const { result } = renderHook(() => useVaultSyncStatus('/vault'))
    await waitFor(() => expect(result.current.remote?.lastSuccessAt).toBe(t0))
    await act(async () => { emit?.({ kind: 'remote_sync_status', status: 'error', message: 'Authentication failed.' }) })
    expect(result.current.remote?.lastError).toBe('Authentication failed.')
    // Only the vault this window changed is written, on the current map (ST1).
    await waitFor(() => expect(writeAppSettingsEntries).toHaveBeenCalledWith('syncStatusByVault', { set: { vault_one: result.current } }))
  })

  /** A window whose app settings hold `stored`; `emit` sends a sync event, `writes` are the store's settings writes. */
  function windowWithStoredStatus(stored: Record<string, unknown>) {
    const native: { emit?: (event: Record<string, unknown>) => void } = {}
    const writeAppSettingsEntries = vi.fn(async (_key: string, _change: unknown) => ({ ok: true as const }))
    Object.assign(window, {
      poutine: {
        readAppSettings: vi.fn(async () => ({ syncStatusByVault: stored })),
        writeAppSettingsEntries,
        onLanSyncEvent: vi.fn((callback: (event: Record<string, unknown>) => void) => { native.emit = callback; return () => undefined }),
      },
    })
    return { emit: (event: Record<string, unknown>) => native.emit?.(event), writes: () => writeAppSettingsEntries.mock.calls.map(([, change]) => change) }
  }

  // An iOS app update moves the app's data container, so the vault's folder path changes; a
  // desktop vault folder can be moved or renamed. The status was keyed by that path: it was
  // lost after the move and the old path's entry stayed behind.
  it('keeps the status of a moved vault folder under the vault key and stores nothing under a path', async () => {
    vaultKeys.byRoot = { '/containers/NEW/Documents/PoutineVault': 'vault_one' }
    const app = windowWithStoredStatus({ vault_one: { remote: { lastSuccessAt: t0 } } })
    markVaultWatchReady('/containers/NEW/Documents/PoutineVault')
    const { result } = renderHook(() => useVaultSyncStatus('/containers/NEW/Documents/PoutineVault'))
    await waitFor(() => expect(result.current.remote?.lastSuccessAt).toBe(t0))
    await act(async () => { app.emit({ kind: 'sync_complete', status: 'complete', device: { id: 'd1', name: 'iPad' } }) })
    expect(result.current.lan?.peer).toBe('iPad')
    await waitFor(() => expect(app.writes()).toEqual([{ set: { vault_one: { remote: { lastSuccessAt: t0 }, lan: result.current.lan } } }]))
  })

  // Found on the iPhone simulator: the first launch's sync ran before the vault was stamped, so its
  // status went under the folder's path-derived key and stayed there.
  it('moves the status to the key the folder carries at the next event (a first-open stamp), leaving none under the old key', async () => {
    const root = '/containers/A/Documents/PoutineVault'
    const app = windowWithStoredStatus({})
    markVaultWatchReady(root)
    renderHook(() => useVaultSyncStatus(root))
    await act(async () => { app.emit({ kind: 'remote_sync_status', status: 'complete' }) })
    await waitFor(() => expect(app.writes()).toHaveLength(1))
    vaultKeys.byRoot = { [root]: 'vault_stamped' }
    await act(async () => { app.emit({ kind: 'sync_complete', status: 'complete', device: { id: 'd1', name: 'iPad' } }) })
    await waitFor(() => expect(app.writes().at(-1)).toMatchObject({ set: { vault_stamped: { lan: { peer: 'iPad' } } }, remove: [vaultIdForPath(root)] }))
  })

  it('moves the status to the key the vault adopted through LAN sync, leaving none under the old key', async () => {
    vaultKeys.byRoot = { '/vault': 'vault_mine' }
    const app = windowWithStoredStatus({ vault_mine: { lan: { lastSuccessAt: t0, peer: 'iPad' } } })
    markVaultWatchReady('/vault')
    const first = renderHook(() => useVaultSyncStatus('/vault'))
    await waitFor(() => expect(first.result.current.lan?.peer).toBe('iPad'))
    first.unmount()
    vaultKeys.byRoot = { '/vault': 'vault_peer' }
    const second = renderHook(() => useVaultSyncStatus('/vault'))
    await waitFor(() => expect(app.writes()).toContainEqual({ set: { vault_peer: { lan: { lastSuccessAt: t0, peer: 'iPad' } } }, remove: ['vault_mine'] }))
    expect(second.result.current.lan?.peer).toBe('iPad')
  })

  it('records a repo-scoped event against the mounted vault it names, not the open one (M2)', async () => {
    let emit: ((event: Record<string, unknown>) => void) | null = null
    Object.assign(window, {
      poutine: {
        readAppSettings: vi.fn(async () => ({})),
        writeAppSettingsEntries: vi.fn(async () => ({ ok: true as const })),
        onLanSyncEvent: vi.fn((callback: (event: Record<string, unknown>) => void) => { emit = callback; return () => undefined }),
      },
    })
    markVaultWatchReady('/vaults/personal')
    markVaultWatchReady('/vaults/work')
    const open = renderHook(() => useVaultSyncStatus('/vaults/personal'))
    const mounted = renderHook(() => useMountedVaultSyncStatus('/vaults/work'))
    await act(async () => { emit?.({ kind: 'sync_complete', status: 'complete', repoPath: '/vaults/work/', device: { id: 'd1', name: 'iPad' } }) })
    expect(mounted.result.current.lan?.peer).toBe('iPad')
    expect(open.result.current.lan).toBeUndefined()
    // Untagged (device-level / single-vault) events still belong to the open vault.
    await act(async () => { emit?.({ kind: 'sync_complete', status: 'complete', device: { id: 'd2', name: 'Mac' } }) })
    expect(open.result.current.lan?.peer).toBe('Mac')
    expect(mounted.result.current.lan?.peer).toBe('iPad')
    // A repo this window does not show (another window's vault) is not attributed here.
    await act(async () => { emit?.({ kind: 'sync_complete', status: 'error', message: 'Refused a change.', repoPath: '/vaults/other' }) })
    expect(open.result.current.lan?.lastError).toBeUndefined()
    expect(mounted.result.current.lan?.lastError).toBeUndefined()
  })
})
