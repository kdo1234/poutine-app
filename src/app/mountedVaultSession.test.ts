import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { vaultPathForObject } from '../domain/objectSchemas'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import { createTestVault, seededTask, type TestVault } from '../test/testVaultFactory'
import { installMultiVaultApi } from '../test/multiVaultTestApi'
import { CopiedVaultError, slashPath } from '../domain/vaultPathIdentity'
import { canonicalVaultRoot, sameVaultRoot } from '../domain/vaultEventRouting'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { VaultUnavailableError } from '../domain/vaultWatch'
import { readModelSourcesFor, type MountedVaultRuntimesApi } from './mountedVaultRuntime'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import type { ReadModelGlobalSearchRow } from '../services/readModel'
import { at } from '../test/at';

function settingsYaml(vaultId: string, name: string) {
  return `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: ${name}\nsystemPrompt: ""\n`
}

async function seededVault(vaultId: string, name: string, tasks: Array<{ id: string; name: string }>) {
  const vault = createTestVault({
    objects: tasks.map((task) => ({ kind: 'task' as const, object: seededTask({ id: task.id, name: task.name, projectId: undefined }) })),
  })
  vault.writeSettings('settings.yaml', settingsYaml(vaultId, name))
  await vault.rebuildIndex()
  return vault
}

/** One vault's global search through the device index, as a window's read-model client asks it. */
async function searchIds(vaultId: string, query: string) {
  const rows = await testDeviceIndex().read('globalSearchRows', { query }, vaultId) as ReadModelGlobalSearchRow[]
  return rows.map((row) => row.id)
}

/** A session-scoped global search over every mounted vault (rows tagged with their vault). */
async function searchMountedVaults(api: MountedVaultRuntimesApi, query: string) {
  const sources = readModelSourcesFor(api)
  return await testDeviceIndex().read('globalSearchRows', { query }, sources.map((source) => source.vaultId)) as Array<ReadModelGlobalSearchRow & { vaultId: string }>
}

function taskPath(id: string) {
  return vaultPathForObject('task', id)
}

function onlyTouched(log: Array<{ path: string }>, vault: TestVault) {
  const root = canonicalVaultRoot(vault.root)
  return log.every((entry) => {
    const path = canonicalVaultRoot(entry.path)
    return path === root || path.startsWith(`${root}/`)
  })
}

let session: MountedVaultSession | null = null

afterEach(async () => {
  await session?.dispose()
  session = null
})

describe('mounted vault session: two mounted vaults', () => {
  it('keeps edits, sync and search per vault with no cross-vault reads or writes', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha launch plan' }])
    const b = await seededVault('vault_beta', 'Beta', [{ id: 'task_beta0001', name: 'Beta launch plan' }])
    const api = installMultiVaultApi([a, b])
    session = createMountedVaultSession()

    await session.mount(a.root)
    const beta = await session.mount(b.root)
    expect([...session.getSnapshot().runtimes.keys()]).toEqual(['vault_alpha', 'vault_beta'])
    expect(session.getSnapshot().primaryVaultId).toBe('vault_alpha')
    expect(api.watchCalls).toEqual([canonicalVaultRoot(a.root), canonicalVaultRoot(b.root)])

    // A session search is one query over both vaults in the device index, each row tagged with its vault.
    expect((await searchMountedVaults(session.getSnapshot(), 'launch')).map((row) => [row.vaultId, row.id]).sort()).toEqual([
      ['vault_alpha', 'task_alpha001'],
      ['vault_beta', 'task_beta0001'],
    ])

    // An edit through B's runtime touches only B's files and B's read model.
    api.accessLog.length = 0
    await beta.writeCoordinator.saveObject(b.root, 'task', seededTask({ id: 'task_beta0001', name: 'Beta launch checklist', projectId: undefined }))
    expect(onlyTouched(api.accessLog, b)).toBe(true)
    expect(b.readObjectFile('task', 'task_beta0001')).toContain('Beta launch checklist')
    expect(await searchIds('vault_beta', 'checklist')).toEqual(['task_beta0001'])
    expect(await searchIds('vault_alpha', 'checklist')).toEqual([])
    // A runtime's write coordinator refuses another vault's root outright.
    await expect(beta.writeCoordinator.saveObject(a.root, 'task', seededTask({ id: 'task_alpha001', name: 'Cross-vault write' })))
      .rejects.toThrow(/another vault/u)
    expect(a.readObjectFile('task', 'task_alpha001')).not.toContain('Cross-vault write')

    // An external edit in A, tagged with A's vault id, reaches only A's runtime.
    a.writeObject('task', seededTask({ id: 'task_alpha002', name: 'Alpha external edit', projectId: undefined }))
    api.accessLog.length = 0
    api.emitVaultChanged(a.root, [vaultChangeEvent(a.root, taskPath('task_alpha002'), 'add', 'external', { vaultId: 'vault_alpha' })])
    await waitFor(() => expect(session?.runtime('vault_alpha')?.records.persistedObjectIds.has('task_alpha002')).toBe(true))
    expect(await searchIds('vault_alpha', 'external')).toEqual(['task_alpha002'])
    expect(session.runtime('vault_beta')?.records.persistedObjectIds.has('task_alpha002')).toBe(false)
    expect(onlyTouched(api.accessLog, a)).toBe(true)

    // A LAN sync that lands peer commits in B reindexes only B's changed paths.
    b.writeObject('task', seededTask({ id: 'task_beta0002', name: 'Beta synced from the iPad', projectId: undefined }))
    api.accessLog.length = 0
    api.emitLanSyncEvent({ kind: 'sync_complete', status: 'complete', vaultId: 'vault_beta', repoPath: b.root, changedPaths: [{ path: taskPath('task_beta0002'), status: 'A' }] })
    await waitFor(async () => expect(await searchIds('vault_beta', 'ipad')).toEqual(['task_beta0002']))
    expect(await searchIds('vault_alpha', 'ipad')).toEqual([])
    expect(onlyTouched(api.accessLog, b)).toBe(true)

    // Unmounting B leaves A mounted and intact.
    await session.unmount('vault_beta')
    expect([...session.getSnapshot().runtimes.keys()]).toEqual(['vault_alpha'])
    expect(api.unwatchCalls).toEqual([canonicalVaultRoot(b.root)])
    expect(await searchIds('vault_alpha', 'alpha')).toContain('task_alpha001')
  })

  // Property-test regression (mountedVaultSession.prop.test.ts, minimized): a mounted
  // runtime reloaded objects the watcher/sync changed but never moved their save base,
  // so the next write of a changed field through its coordinator was refused as a
  // conflict with the version it had just loaded.
  it('saves an edit made after an external change the runtime already reloaded', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const api = installMultiVaultApi([a])
    session = createMountedVaultSession()
    await session.mount(a.root)

    a.writeObject('task', seededTask({ id: 'task_alpha001', name: 'Alpha plan (synced)', projectId: undefined }))
    api.emitVaultChanged(a.root, [vaultChangeEvent(a.root, taskPath('task_alpha001'), 'change', 'external', { vaultId: 'vault_alpha' })])
    await waitFor(async () => expect(await searchIds('vault_alpha', 'synced')).toEqual(['task_alpha001']))

    const reloaded = session.runtime('vault_alpha')!.records.workspaceObjects.find((object) => object.id === 'task_alpha001')!
    await session.runtime('vault_alpha')!.writeCoordinator.saveObject(a.root, 'task', { ...reloaded, name: 'Alpha plan (renamed)' } as typeof reloaded)
    expect(a.readObjectFile('task', 'task_alpha001')).toContain('name = "Alpha plan (renamed)"')
  })

  it('returns the mounted runtime for the same vault and refuses a copied vault that reuses its id', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const copy = await seededVault('vault_alpha', 'Alpha copy', [{ id: 'task_copy0001', name: 'Copy plan' }])
    installMultiVaultApi([a, copy])
    session = createMountedVaultSession()

    const first = await session.mount(a.root)
    expect(await session.mount(`${a.root}/`)).toBe(first)
    await expect(session.mount(copy.root)).rejects.toThrow(/already mounted from another folder/u)
    await expect(session.mount(copy.root)).rejects.toBeInstanceOf(CopiedVaultError)
    await session.mount(copy.root).catch((error: unknown) => {
      expect(error).toMatchObject({ path: canonicalVaultRoot(copy.root), originalPath: canonicalVaultRoot(a.root), vaultId: 'vault_alpha' })
    })
    expect([...session.getSnapshot().runtimes.keys()]).toEqual(['vault_alpha'])
  })

  it('detects a copy of a known vault that is not mounted, and mounts it under a new identity on request (M2)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const copy = await seededVault('vault_alpha', 'Alpha copy', [{ id: 'task_copy0001', name: 'Copy plan' }])
    installMultiVaultApi([a, copy])
    const originalFolderFor = vi.fn(async (vaultId: string, path: string) => (vaultId === 'vault_alpha' && !sameVaultRoot(path, a.root) ? a.root : null))
    session = createMountedVaultSession({ originalFolderFor })

    await expect(session.mount(copy.root)).rejects.toMatchObject({ name: 'CopiedVaultError', originalPath: a.root })
    expect(session.getSnapshot().runtimes.size).toBe(0)

    const mounted = await session.mount(copy.root, { newIdentityForCopy: true })
    expect(mounted.vaultId).toMatch(/^vault_[a-z0-9]{12}$/u)
    expect(mounted.vaultId).not.toBe('vault_alpha')
    expect(copy.readFile('settings/settings.yaml')).toContain(`vaultId: ${mounted.vaultId}`)
    expect(a.readFile('settings/settings.yaml')).toContain('vaultId: vault_alpha')
    // The original can still be mounted beside its former copy.
    expect((await session.mount(a.root)).vaultId).toBe('vault_alpha')
    expect([...session.getSnapshot().runtimes.keys()].sort()).toEqual([mounted.vaultId, 'vault_alpha'].sort())
  })

  it('hands a mounted vault over to the primary pipeline without dropping its watcher or sync context (M2 bring-forward)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const b = await seededVault('vault_beta', 'Beta', [{ id: 'task_beta0001', name: 'Beta plan' }])
    const api = installMultiVaultApi([a, b])
    const syncRegistry = { register: vi.fn(), unregister: vi.fn() }
    session = createMountedVaultSession({ syncRegistry })
    const owned = await session.mount(b.root)

    // The window's primary pipeline now boots B (the vault was brought forward).
    const primary = { ...owned, records: { ...owned.records } }
    session.publishPrimary(primary)
    await waitFor(() => expect(session?.runtime('vault_beta')).toBe(primary))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(session.getSnapshot().primaryVaultId).toBe('vault_beta')
    expect(api.unwatchCalls.some((call) => sameVaultRoot(call, b.root))).toBe(false)
    expect(syncRegistry.unregister).not.toHaveBeenCalled()
  })

  it('opens the folder with the platform before reading its identity (iOS refuses files of an unmounted root)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const b = await seededVault('vault_beta', 'Beta', [{ id: 'task_beta0001', name: 'Beta plan' }])
    const api = installMultiVaultApi([a, b])
    const poutine = window.poutine as unknown as Record<string, (...args: unknown[]) => unknown>
    const readFile = at(poutine, 'readFile')
    // Like CapacitorPlatformApi: a path under a root that is neither primary nor mounted is refused.
    poutine.readFile = vi.fn(async (path: unknown) => {
      const text = slashPath(String(path))
      if (text.startsWith(`${canonicalVaultRoot(b.root)}/`) && !api.watchCalls.some((call) => sameVaultRoot(call, b.root))) throw new Error(`Path "${String(path)}" is outside vault root`)
      return readFile(path)
    })
    session = createMountedVaultSession()

    const beta = await session.mount(b.root)
    expect(beta.vaultId).toBe('vault_beta')
    expect(api.watchCalls.filter((root) => sameVaultRoot(root, b.root))).toHaveLength(1)
    expect(b.readFile('settings/settings.yaml')).toContain('vaultId: vault_beta')

    // A refused copy gives the folder back.
    const copy = await seededVault('vault_beta', 'Beta copy', [])
    const copyApi = installMultiVaultApi([a, b, copy])
    session = createMountedVaultSession({ originalFolderFor: async () => b.root })
    await expect(session.mount(copy.root)).rejects.toBeInstanceOf(CopiedVaultError)
    expect(copyApi.watchCalls).toEqual([canonicalVaultRoot(copy.root)])
    expect(copyApi.unwatchCalls).toEqual([canonicalVaultRoot(copy.root)])

    // A folder that is gone is refused before anything reads it, and is not re-created (SE2).
    installMultiVaultApi([a, b])
    const goneReads = vi.fn()
    Object.assign(window.poutine as object, { watchVault: vi.fn(async () => ({ ok: false, reason: 'missing' })), readFile: goneReads })
    session = createMountedVaultSession()
    await expect(session.mount(b.root)).rejects.toBeInstanceOf(VaultUnavailableError)
    expect(goneReads).not.toHaveBeenCalled()
    // An expired grant is its own typed reason, never "open in another instance" (SE3).
    Object.assign(window.poutine as object, { watchVault: vi.fn(async () => ({ ok: false, reason: 'bookmark-stale' })) })
    session = createMountedVaultSession()
    await expect(session.mount(b.root)).rejects.toMatchObject({ reason: 'bookmark-stale', message: 'Access to this vault folder has expired.' })
  })

  it('shows the read-only banner for a vault saved by another Poutine version, and refuses an older one (IN10)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    installMultiVaultApi([a])
    const banner = 'Saved by a different Poutine version (format poutine.future.v9). Update Poutine.'
    Object.assign(window.poutine as object, { watchVault: vi.fn(async () => ({ ok: true, readOnly: banner })) })
    session = createMountedVaultSession()
    const mounted = await session.mount(a.root)
    expect(mounted.errors).toEqual([{ source: 'vault-format', path: 'settings/vault-format.json', message: banner }])

    await session.dispose()
    Object.assign(window.poutine as object, { watchVault: vi.fn(async () => ({ ok: false, reason: 'older-format' })) })
    session = createMountedVaultSession()
    await expect(session.mount(a.root)).rejects.toMatchObject({ name: 'VaultUnavailableError', reason: 'older-format' })
  })

  it('holds memory flat across 10 mount/unmount cycles', async () => {
    const a = await seededVault('vault_alpha', 'Alpha', [{ id: 'task_alpha001', name: 'Alpha plan' }])
    const b = await seededVault('vault_beta', 'Beta', [{ id: 'task_beta0001', name: 'Beta plan' }])
    const api = installMultiVaultApi([a, b])
    const syncRegistry = { register: vi.fn(), unregister: vi.fn() }
    session = createMountedVaultSession({ syncRegistry })
    await session.mount(a.root)
    const baselineWatchers = api.vaultChangedListenerCount()
    const baselineSyncListeners = api.lanSyncListenerCount()

    for (let cycle = 0; cycle < 10; cycle += 1) {
      const beta = await session.mount(b.root)
      expect(beta.vaultId).toBe('vault_beta')
      expect(session.getSnapshot().runtimes.size).toBe(2)
      await session.unmount('vault_beta')
      expect(session.getSnapshot().runtimes.size).toBe(1)
      expect(api.vaultChangedListenerCount()).toBe(baselineWatchers)
      expect(api.lanSyncListenerCount()).toBe(baselineSyncListeners)
    }

    expect(api.watchCalls.filter((root) => sameVaultRoot(root, b.root))).toHaveLength(10)
    expect(api.unwatchCalls.filter((root) => sameVaultRoot(root, b.root))).toHaveLength(10)
    // Each mount gets its own sync context and gives it back on unmount.
    expect(syncRegistry.register.mock.calls.filter(([vault]) => sameVaultRoot(vault.path, b.root))).toHaveLength(10)
    expect(syncRegistry.unregister.mock.calls.filter(([vault]) => sameVaultRoot(vault.path, b.root))).toHaveLength(10)
    expect(await searchIds('vault_alpha', 'alpha')).toEqual(['task_alpha001'])
  })
})
