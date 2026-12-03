import { act, renderHook, waitFor } from '@testing-library/react'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestVault, seededTask, type TestVault } from '../test/testVaultFactory'
import { installMultiVaultApi } from '../test/multiVaultTestApi'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { useMountedVaultsController } from './useMountedVaultsController'
import type { VaultRecord } from '../platform/vaultIdentity'
import { AppAction } from './appActions'
import { vaultActionSpies } from '../test/vaultActions.testkit'
import { objectActionSpies } from '../test/objectActions.testkit'
import { canonicalVaultRoot } from '../domain/vaultEventRouting'

async function seededVault(vaultId: string, name: string) {
  const vault = createTestVault({ objects: [{ kind: 'task' as const, object: seededTask({ id: `task_${name.toLowerCase()}01`, name: `${name} plan`, projectId: undefined }) }] })
  vault.writeSettings('settings.yaml', `format: poutine.settings.v1\nvaultId: ${vaultId}\nname: ${name}\nsystemPrompt: ""\n`)
  await vault.rebuildIndex()
  return vault
}

let session: MountedVaultSession | null = null
afterEach(async () => {
  await session?.dispose()
  session = null
})

function setup(a: TestVault, b: TestVault, windowVaultIds: string[]) {
  installMultiVaultApi([a, b])
  const registry: Record<string, VaultRecord> = {
    vault_alpha: { id: 'vault_alpha', name: 'Alpha', path: a.root },
    vault_beta: { id: 'vault_beta', name: 'Beta', path: b.root },
  }
  const saveWindowMountedVaults = vi.fn(async (_request: { sessionId: string; vaultIds: string[]; vaults?: unknown[] }) => ({ ok: true as const }))
  const trustKnownVault = vi.fn(async (root: string) => ({ ok: true as const, root, vaultId: root === a.root ? 'vault_alpha' : 'vault_beta' }))
  Object.assign(window.poutine as object, {
    readAppSettings: vi.fn(async () => ({
      vaults: registry,
      lastActiveVaultId: 'vault_alpha',
      windows: { window_1: { id: 'window_1', vaultId: 'vault_alpha', vaultIds: windowVaultIds, groups: [] } },
    })),
    saveWindowMountedVaults,
    trustKnownVault,
    pickVaultFolder: vi.fn(async () => b.root),
  })
  session = createMountedVaultSession()
  const { navActions, open: openObject } = objectActionSpies()
  const { openPath: openVaultPath } = vaultActionSpies(navActions)
  const current = session
  // The shell's app-action runner of each render (a new one per render, with that render's deps).
  const initialRunAppAction = vi.fn()
  const hook = renderHook(({ runAppAction }: { runAppAction: (action: AppAction) => unknown }) => {
    const snapshot = useSyncExternalStore(current.subscribe, current.getSnapshot)
    const runtimes = useMemo(() => ({ ...snapshot, session: current }), [snapshot])
    const [vaultRegistry, setVaultRegistry] = useState(registry)
    return useMountedVaultsController({
      runtimes, windowId: 'window_1', vaultRegistry, setVaultRegistry, primaryReady: true, navActions, runAppAction,
    })
  }, { initialProps: { runAppAction: initialRunAppAction as (action: AppAction) => unknown } })
  return { hook, saveWindowMountedVaults, trustKnownVault, openVaultPath, openObject, initialRunAppAction }
}

describe('useMountedVaultsController (M2)', () => {
  it('restores the window’s mounted set, then unmounts and mounts with the set persisted', async () => {
    const a = await seededVault('vault_alpha', 'Alpha')
    const b = await seededVault('vault_beta', 'Beta')
    const { hook, saveWindowMountedVaults, trustKnownVault } = setup(a, b, ['vault_alpha', 'vault_beta'])
    await act(async () => { await session?.mount(a.root) })

    await waitFor(() => expect(hook.result.current.mounted.map((vault) => [vault.vaultId, vault.primary])).toEqual([['vault_alpha', true], ['vault_beta', false]]))
    expect(trustKnownVault).toHaveBeenCalledWith(b.root)
    expect(hook.result.current.known).toEqual([])
    await waitFor(() => expect(hook.result.current.rowScope.multi).toBe(true))

    await act(async () => { await hook.result.current.unmount('vault_beta') })
    expect(session?.runtime('vault_beta')).toBeNull()
    await waitFor(() => expect(saveWindowMountedVaults).toHaveBeenLastCalledWith({ sessionId: 'window_1', vaultIds: ['vault_alpha'] }))
    expect(hook.result.current.known.map((vault) => vault.vaultId)).toEqual(['vault_beta'])

    await act(async () => { await hook.result.current.chooseAndMount() })
    await waitFor(() => expect(saveWindowMountedVaults).toHaveBeenLastCalledWith({
      sessionId: 'window_1',
      vaultIds: ['vault_alpha', 'vault_beta'],
      vaults: [{ id: 'vault_beta', name: 'Beta', path: canonicalVaultRoot(b.root) }],
    }))
  })

  it('writes a newer mounted set after an older save, so the older set is not last', async () => {
    const a = await seededVault('vault_alpha', 'Alpha')
    const b = await seededVault('vault_beta', 'Beta')
    const { hook, saveWindowMountedVaults } = setup(a, b, ['vault_alpha', 'vault_beta'])
    await act(async () => { await session?.mount(a.root) })
    await waitFor(() => expect(hook.result.current.mounted).toHaveLength(2))
    let releaseFirst: (() => void) | undefined
    saveWindowMountedVaults.mockClear()
    saveWindowMountedVaults.mockImplementation((request: { vaultIds: string[] }) => {
      if (request.vaultIds.length === 1) {
        return new Promise((resolve) => { releaseFirst = () => resolve({ ok: true }) })
      }
      return Promise.resolve({ ok: true })
    })
    await act(async () => { await hook.result.current.unmount('vault_beta') })
    await waitFor(() => expect(saveWindowMountedVaults).toHaveBeenCalledTimes(1))
    const choosing = hook.result.current.chooseAndMount()
    await act(async () => { await choosing })
    expect(saveWindowMountedVaults).toHaveBeenCalledTimes(1)
    expect(releaseFirst).toBeTypeOf('function')
    await act(async () => { releaseFirst?.() })
    await waitFor(() => expect(saveWindowMountedVaults.mock.calls.at(-1)?.[0].vaultIds).toEqual(['vault_alpha', 'vault_beta']))
  })

  it('opens a row of another mounted vault by bringing that vault forward, keeping the primary mounted', async () => {
    const a = await seededVault('vault_alpha', 'Alpha')
    const b = await seededVault('vault_beta', 'Beta')
    const { hook, openVaultPath, openObject, saveWindowMountedVaults } = setup(a, b, ['vault_alpha', 'vault_beta'])
    await act(async () => { await session?.mount(a.root) })
    await waitFor(() => expect(hook.result.current.mounted).toHaveLength(2))

    act(() => { hook.result.current.openInVault('vault_alpha', { kind: 'task', id: 'task_alpha01' }) })
    expect(openObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_alpha01', vaultId: 'vault_alpha' })
    expect(openVaultPath).not.toHaveBeenCalled()

    await act(async () => { hook.result.current.openInVault('vault_beta', { kind: 'task', id: 'task_beta01', mode: 'new-group' }) })
    // Straight to the durable id Beta is mounted under, never through its folder's path id.
    expect(openVaultPath).toHaveBeenCalledWith(canonicalVaultRoot(b.root), { knownVaultId: 'vault_beta' })
    // Mid-switch the target stays mounted and the set still names both vaults (nothing to persist).
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(session?.runtime('vault_beta')).not.toBeNull()
    expect(saveWindowMountedVaults.mock.calls.map(([request]) => request.vaultIds)).not.toContainEqual(['vault_alpha'])

    // The window's primary pipeline boots Beta: the old primary stays mounted beside it,
    // and the pending row opens in Beta.
    const beta = session?.runtime('vault_beta')
    await act(async () => { if (beta) session?.publishPrimary({ ...beta }) })
    await waitFor(() => expect(saveWindowMountedVaults.mock.calls.at(-1)?.[0].vaultIds).toEqual(['vault_beta', 'vault_alpha']))
    expect(hook.result.current.mounted.map((vault) => [vault.vaultId, vault.primary])).toEqual([['vault_beta', true], ['vault_alpha', false]])
    expect(openObject).toHaveBeenLastCalledWith({ kind: 'task', id: 'task_beta01', mode: 'new-group', vaultId: 'vault_beta' })
  })

  it('keeps a vault filter per list and creates in the chosen vault — bringing it forward first when it is not the primary (M2 step 7)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha')
    const b = await seededVault('vault_beta', 'Beta')
    const { hook, openVaultPath, initialRunAppAction } = setup(a, b, ['vault_alpha', 'vault_beta'])
    await act(async () => { await session?.mount(a.root) })
    await waitFor(() => expect(hook.result.current.mounted).toHaveLength(2))

    expect(hook.result.current.vaultFilterFor('list:tasks')).toBe('')
    act(() => { hook.result.current.setVaultFilter('list:tasks', 'vault_beta') })
    expect(hook.result.current.vaultFilterFor('list:tasks')).toBe('vault_beta')
    expect(hook.result.current.vaultFilterFor('list:notes')).toBe('')

    const newTask = AppAction.newObject('task')
    act(() => { hook.result.current.createInVault('vault_alpha', newTask) })
    expect(initialRunAppAction).toHaveBeenCalledWith(newTask)
    expect(openVaultPath).not.toHaveBeenCalled()
    initialRunAppAction.mockClear()

    await act(async () => { hook.result.current.createInVault('vault_beta', newTask) })
    expect(openVaultPath).toHaveBeenCalledWith(canonicalVaultRoot(b.root), { knownVaultId: 'vault_beta' })
    expect(initialRunAppAction).not.toHaveBeenCalled()
    // The shell renders with Beta's deps once Beta is the primary: the pending create runs
    // through that render's runner, never the one from before the switch (Alpha's ids,
    // read model and vault id).
    const runInBeta = vi.fn()
    hook.rerender({ runAppAction: runInBeta })
    const beta = session?.runtime('vault_beta')
    await act(async () => { if (beta) session?.publishPrimary({ ...beta }) })
    await waitFor(() => expect(runInBeta).toHaveBeenCalledWith(newTask))
    expect(initialRunAppAction).not.toHaveBeenCalled()
  })

  it('asks to pick a folder again when its remembered access went stale (iOS bookmarks, M2 step 7)', async () => {
    const a = await seededVault('vault_alpha', 'Alpha')
    const b = await seededVault('vault_beta', 'Beta')
    const { hook, trustKnownVault } = setup(a, b, ['vault_alpha', 'vault_beta'])
    const listMountedFolderGrants = vi.fn(async () => ({ grants: [{ path: `${b.root}/`, state: 'stale' as const }] }))
    const forgetMountedFolderGrant = vi.fn(async () => ({ ok: true as const }))
    Object.assign(window.poutine as object, { listMountedFolderGrants, forgetMountedFolderGrant, trustKnownVault: undefined })
    void trustKnownVault
    await act(async () => { await session?.mount(a.root) })

    await waitFor(() => expect(hook.result.current.known).toEqual([{ vaultId: 'vault_beta', name: 'Beta', path: b.root, needsRepick: true }]))
    expect(session?.runtime('vault_beta')).toBeNull()
    expect(hook.result.current.notice).toContain('Choose the folder again')
    // A dismissal hides the notice, and it stays hidden while it says the same thing.
    act(() => { hook.result.current.dismissNotice() })
    expect(hook.result.current.notice).toBe('')

    // Picking it again mounts it and drops the stale grant.
    await act(async () => { await hook.result.current.chooseAndMount() })
    await waitFor(() => expect(session?.runtime('vault_beta')).not.toBeNull())
    expect(forgetMountedFolderGrant).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('')
  })
})

describe('useMountedVaultsController: a primary vault that is a copy', () => {
  it('offers the boot’s primary copy in the same confirmation, gives it its own identity, and a dismissal hides it', async () => {
    const { navActions, givePrimaryOwnIdentity } = vaultActionSpies(objectActionSpies().navActions)
    const copy = { path: '/copies/Work', originalPath: '/v/Work', name: 'Work', primary: true }
    const runtimes = { runtimes: new Map(), primaryVaultId: '' }
    const hook = renderHook(() => useMountedVaultsController({
      runtimes, windowId: '', vaultRegistry: {}, setVaultRegistry: vi.fn(), primaryReady: true,
      navActions, runAppAction: vi.fn(), api: () => null,
    }))

    expect(hook.result.current.pendingCopy).toBeNull()
    act(() => { hook.result.current.notePrimaryCopy(copy) })
    expect(hook.result.current.pendingCopy).toEqual(copy)
    await act(async () => { await hook.result.current.confirmCopy() })
    expect(givePrimaryOwnIdentity).toHaveBeenCalledTimes(1)

    act(() => { hook.result.current.dismissCopy() })
    expect(hook.result.current.pendingCopy).toBeNull()
    // Another boot that finds it again offers it again; one that finds it is no longer a copy ends it.
    act(() => { hook.result.current.notePrimaryCopy({ ...copy }) })
    expect(hook.result.current.pendingCopy).toEqual(copy)
    act(() => { hook.result.current.notePrimaryCopy(null) })
    expect(hook.result.current.pendingCopy).toBeNull()
  })
})

describe('useMountedVaultsController: the primary vault before its open finished', () => {
  it('lists the primary as booting until the boot has opened the folder, so no vault IPC (conflict inbox) asks main before it mounted the vault', () => {
    const runtimes = { runtimes: new Map([['vault_a', { vaultId: 'vault_a', path: '/v/A' }]]), primaryVaultId: 'vault_a' }
    const deps = (primaryReady: boolean) => ({
      runtimes, windowId: '', vaultRegistry: {}, setVaultRegistry: vi.fn(), primaryReady,
      navActions: vaultActionSpies(objectActionSpies().navActions).navActions, runAppAction: vi.fn(), api: () => null,
    }) as unknown as Parameters<typeof useMountedVaultsController>[0]
    const hook = renderHook((props: { ready: boolean }) => useMountedVaultsController(deps(props.ready)), { initialProps: { ready: false } })
    expect(hook.result.current.mounted.map((vault) => vault.status)).toEqual(['booting'])
    hook.rerender({ ready: true })
    expect(hook.result.current.mounted.map((vault) => vault.status)).toEqual(['ready'])
  })
})
