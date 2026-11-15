/**
 * Phase 8 guardrails (docs/multi-vault-session-design.md, Test Strategy).
 *
 * Steps 1-5 of the multi-vault landing order must keep single-vault behavior
 * byte-identical: persisted tab layouts, saved window sessions, and panel
 * identity for a one-vault session may not change shape until the step 6
 * flip. These tests pin the exact serialized forms; if a landing step changes
 * any of them, single-vault users would see a behavior or migration change.
 *
 * Allowed deltas so far:
 * - Step 2 (D2): SavedTab/WorkspacePanel carry an additive `vaultId`; legacy
 *   tabs hydrate with the window's primary vault.
 * - Step 3 (MountedVaultRuntime): records/index/write-coordinator are keyed
 *   by vaultId in the mounted-vault session (the one owner of the map, M1);
 *   instance identity and all persisted shapes are unchanged (the step-3 suite
 *   below proves the re-keying is pure).
 */
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  normalizeAppSettingsWithVaultIdentity,
  savedGroupsFromTabLayout,
  tabLayoutFromSavedGroups,
  vaultIdForPath,
} from '../platform/vaultIdentity'
import type { PersistedTabLayout } from './types'
import { objectPanelIdKey, objectPanelObjectId } from '../platform/objectPanelIdentity'
import { objectKinds } from '../domain/objectKindConfig'
import { primaryVaultRuntime, singleVaultRuntimesValue, type MountedVaultRecords, type MountedVaultRuntime } from './mountedVaultRuntime'
import { useMountedVaultRuntimesStore } from './useMountedVaultRuntimesStore'
import type { VaultWriteCoordinator } from '../services/vaultWriteCoordinator'

const singleVaultLayout: PersistedTabLayout = {
  activeWorkspaceTabId: 'task_panel',
  activeRightWorkspaceTabIds: ['chat_panel'],
  rightWorkspaceTabGroups: [['chat_panel']],
  workspaceGroupShares: [60, 40],
  workspacePanels: [
    { id: 'tasks_list', vaultId: 'vault_test', type: 'list', section: 'tasks' },
    { id: 'task_panel', vaultId: 'vault_test', type: 'task', taskId: 'task_00000001' },
    { id: 'chat_panel', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260509_120000_0a0a' },
  ],
}

describe('multi-vault guardrails: single-vault snapshots stay byte-identical', () => {
  // Step 2 delta (D2): SavedTab and WorkspacePanel carry the owning vaultId. Each saved
  // group names its side, so a session whose left tabs were all dropped restores its
  // right groups on the right.
  // The field is additive — old builds ignore it, and tabs saved without it
  // hydrate with the window's primary vault (legacy test below).
  it('persists a single-vault tab layout in the exact post-step-2 shape', () => {
    expect(JSON.parse(JSON.stringify(savedGroupsFromTabLayout(singleVaultLayout)))).toEqual([
      {
        id: 'group_1',
        side: 'left',
        width: 60,
        activeTabId: 'task_panel',
        tabs: [
          { id: 'tasks_list', type: 'tasks-list', objectId: 'tasks', vaultId: 'vault_test' },
          { id: 'task_panel', type: 'task', objectId: 'task_00000001', vaultId: 'vault_test' },
        ],
      },
      {
        id: 'group_2',
        side: 'right',
        width: 40,
        activeTabId: 'chat_panel',
        tabs: [{ id: 'chat_panel', type: 'chat', objectId: 'chat_260509_120000_0a0a', vaultId: 'vault_test' }],
      },
    ])
  })

  it('restores a single-vault saved session to the exact post-step-2 panel shapes', () => {
    const restored = tabLayoutFromSavedGroups(savedGroupsFromTabLayout(singleVaultLayout))

    // The exact layout it was saved from (the literal above pins the shape).
    expect(JSON.parse(JSON.stringify(restored))).toStrictEqual(JSON.parse(JSON.stringify(singleVaultLayout)))
  })

  it('hydrates saved tabs with no vaultId (a single-vault panel) with the window primary vault', () => {
    const legacyGroups = [{
      id: 'group_1',
      side: 'left' as const,
      width: 100,
      activeTabId: 'task_panel',
      tabs: [
        { id: 'tasks_list', type: 'tasks-list', objectId: 'tasks' },
        { id: 'task_panel', type: 'task', objectId: 'task_00000001' },
      ],
    }]

    const restored = tabLayoutFromSavedGroups(legacyGroups, 'vault_primary')

    expect(restored?.workspacePanels).toEqual([
      { id: 'tasks_list', vaultId: 'vault_primary', type: 'list', section: 'tasks' },
      { id: 'task_panel', vaultId: 'vault_primary', type: 'task', taskId: 'task_00000001' },
    ])
  })

  it('keeps a saved tab own vaultId over the hydration fallback', () => {
    const groups = [{
      id: 'group_1',
      side: 'left' as const,
      width: 100,
      tabs: [{ id: 'task_panel', type: 'task', objectId: 'task_00000001', vaultId: 'vault_other' }],
    }]

    const restored = tabLayoutFromSavedGroups(groups, 'vault_primary')

    expect(restored?.workspacePanels).toEqual([
      { id: 'task_panel', vaultId: 'vault_other', type: 'task', taskId: 'task_00000001' },
    ])
  })

  it('keeps object panel identity keyed by the mechanical <kind>Id field', () => {
    for (const kind of objectKinds) {
      expect(objectPanelIdKey(kind)).toBe(`${kind}Id`)
    }
    expect(objectPanelObjectId({ id: 'task_panel', vaultId: 'vault_test', type: 'task', taskId: 'task_00000001' })).toBe('task_00000001')
    expect(objectPanelObjectId({ id: 'tasks_list', vaultId: 'vault_test', type: 'list', section: 'tasks' })).toBeNull()
  })

  it('normalizes single-vault app settings without adding, dropping, or re-keying anything', () => {
    const vaultId = vaultIdForPath('/vaults/Solo')
    const settings = {
      lastFocusedWindowId: 'window_1',
      lastActiveVaultId: vaultId,
      vaults: { [vaultId]: { id: vaultId, name: 'Solo', path: '/vaults/Solo' } },
      windows: {
        window_1: {
          id: 'window_1',
          vaultId,
          groups: savedGroupsFromTabLayout(singleVaultLayout),
        },
      },
      currentUserByVault: { [vaultId]: 'person_solo' },
      remoteSyncByVault: { [vaultId]: { remoteUrl: 'https://git.example/solo.git' } },
      theme: 'dark',
    }

    const normalized = normalizeAppSettingsWithVaultIdentity(settings, { windowId: 'window_1' })

    expect(JSON.stringify(normalized)).toBe(JSON.stringify(settings))
  })
})

// Step 3 delta (MountedVaultRuntime): the vault singleton pieces are keyed by
// vaultId in maps that hold exactly one entry pre-flip. These tests pin that
// the single-vault instances keep their identity — same records object, same
// write coordinator — so the refactor cannot change what a
// one-vault session reads or writes.
describe('multi-vault guardrails: step-3 runtime map is a pure re-keying', () => {
  const runtimeFixture = (): MountedVaultRuntime => ({
    vaultId: 'vault_test',
    path: '/vaults/Solo',
    records: { workspaceObjects: [] } as unknown as MountedVaultRecords,
    writeCoordinator: { enqueue: () => undefined } as unknown as VaultWriteCoordinator,
  })

  it('keys the single runtime by its vaultId and marks it primary, preserving instance identity', () => {
    const runtime = runtimeFixture()
    const api = singleVaultRuntimesValue(runtime)

    expect([...api.runtimes.keys()]).toEqual(['vault_test'])
    expect(api.primaryVaultId).toBe('vault_test')
    expect(api.runtimes.get('vault_test')).toBe(runtime)
    expect(primaryVaultRuntime(api)).toBe(runtime)
    expect(primaryVaultRuntime(api)?.records).toBe(runtime.records)
    expect(primaryVaultRuntime(api)?.writeCoordinator).toBe(runtime.writeCoordinator)
  })

  it('publishes the primary runtime into the session store by identity (the one vaultId-keyed owner)', () => {
    const runtime = runtimeFixture()
    const { result, rerender } = renderHook(({ primary }) => useMountedVaultRuntimesStore(primary), { initialProps: { primary: runtime } })

    expect([...result.current.runtimes.keys()]).toEqual(['vault_test'])
    expect(result.current.primaryVaultId).toBe('vault_test')
    expect(primaryVaultRuntime(result.current)).toBe(runtime)
    expect(result.current.session?.getSnapshot().runtimes.get('vault_test')).toBe(runtime)

    // Re-keying by the resolved durable id swaps the entry, never the instances inside it.
    const stamped = { ...runtime, vaultId: 'vault_stamped' }
    rerender({ primary: stamped })
    expect([...result.current.runtimes.keys()]).toEqual(['vault_stamped'])
    expect(primaryVaultRuntime(result.current)?.records).toBe(runtime.records)
    expect(primaryVaultRuntime(result.current)?.writeCoordinator).toBe(runtime.writeCoordinator)
  })
})
