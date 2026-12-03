// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  mergeSavedWindowSessions,
  newWindowVaultId,
  normalizeAppSettingsWithVaultIdentity,
  savedGroupsFromTabLayout,
  savedWindowSessionFromTabLayout,
  registryWithVaultRecord,
  tabLayoutFromSavedGroups,
  vaultActivationPatch,
  vaultForgetPatch,
  vaultIdForPath,
  vaultNameFromPath,
  vaultPathForWindowSession,
  vaultRecordForPath,
  windowMountedVaultIds,
  windowSessionFromSettings,
} from './vaultIdentity'
import type { SavedWindowSession } from './vaultIdentity'
import type { PersistedTabLayout } from './workspacePanel'
import { objectKinds } from '../domain/objectKindConfig'
import { objectPanelIdKey } from './objectPanelIdentity'
import { at, present } from '../test/at';

const tasksListGroups = () => savedGroupsFromTabLayout({
  activeWorkspaceTabId: 'tasks_list',
  activeRightWorkspaceTabIds: [],
  rightWorkspaceTabGroups: [],
  workspaceGroupShares: [100],
  workspacePanels: [{ id: 'tasks_list', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
})

const windowSession = (options: {
  groups?: ReturnType<typeof savedGroupsFromTabLayout>
  bounds?: SavedWindowSession['bounds']
}): SavedWindowSession => ({
  id: 'window_1',
  vaultId: 'vault_1',
  groups: [],
  ...options,
})

const windowSessionPatch = (options: Partial<SavedWindowSession>): Partial<SavedWindowSession> => ({
  id: 'window_1',
  vaultId: 'vault_1',
  ...options,
})

describe('vault identity and window session persistence', () => {
  it.each([
    ['fixtures/PoutineVaults/VaultAlpha/', 'VaultAlpha'],
    ['  /tmp/work vault  ', 'work vault'],
    ['', 'Vault'],
    ['////', 'Vault'],
  ])('derives stable display names from vault paths', (path, expected) => {
    expect(vaultNameFromPath(path)).toBe(expected)
  })

  it('creates an active window for the registered active vault', () => {
    const vault = vaultRecordForPath('/vaults/Main Vault', '2026-05-25T10:00:00.000Z')
    const normalized = normalizeAppSettingsWithVaultIdentity(
      { vaults: { [vault.id]: vault }, lastActiveVaultId: vault.id },
      { windowId: 'window_1', now: '2026-05-25T10:00:00.000Z' },
    )

    expect(normalized.lastActiveVaultId).toBe(vault.id)
    expect(normalized.vaults[vault.id]).toEqual(vault)
    expect(normalized.windows.window_1).toMatchObject({
      id: 'window_1',
      vaultId: vault.id,
      groups: [],
    })
    expect(normalized.windows.window_1).not.toHaveProperty('sidebarWidth')
  })

  it('keeps valid registered vaults and drops malformed vault/window records', () => {
    const normalized = normalizeAppSettingsWithVaultIdentity({
      vaults: {
        vault_good: { path: '/vaults/Good', name: 'Good Vault', lastOpenedAt: '2026-05-01T00:00:00.000Z' },
        vault_bad: { name: 'Missing path' },
      },
      windows: {
        window_good: { vaultId: 'vault_good', sidebarWidth: 310, groups: [], bounds: { x: 1, y: 2, width: 900, height: 700 } },
        window_bad: 'not a record',
      },
      lastActiveVaultId: 'vault_missing',
    }, { windowId: 'window_current' })

    expect(Object.keys(normalized.vaults)).toEqual(['vault_good'])
    expect(normalized.lastActiveVaultId).toBe('vault_good')
    expect(normalized.windows.window_good).toMatchObject({ vaultId: 'vault_good' })
    expect(normalized.windows.window_good).not.toHaveProperty('sidebarWidth')
    expect(normalized.windows.window_bad).toBeUndefined()
    expect(normalized.windows.window_current).toMatchObject({ vaultId: 'vault_good' })
  })

  it('round trips saved tab groups while dropping unsupported tab records', () => {
    const layout: PersistedTabLayout = {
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

    const groups = savedGroupsFromTabLayout(layout)
    at(groups, 0).tabs.push({ id: 'bad_tab', type: 'unsupported', objectId: 'x' })

    const restored = tabLayoutFromSavedGroups(groups)

    expect(restored?.workspacePanels).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tasks_list', type: 'list', section: 'tasks' }),
      expect.objectContaining({ id: 'task_panel', type: 'task', taskId: 'task_00000001' }),
      expect.objectContaining({ id: 'chat_panel', type: 'chat', chatId: 'chat_260509_120000_0a0a' }),
    ]))
    expect(restored?.workspacePanels.find((panel) => panel.id === 'bad_tab')).toBeUndefined()
    expect(restored?.workspaceGroupShares).toEqual([60, 40])
  })

  it('does not serialize welcome fallback tabs into saved sessions', () => {
    const groups = savedGroupsFromTabLayout({
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [{ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }],
    })

    expect(groups).toEqual([])
  })

  it('drops welcome fallback tabs without discarding restorable tabs', () => {
    const groups = savedGroupsFromTabLayout({
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: ['note:one'],
      rightWorkspaceTabGroups: [['note:one']],
      workspaceGroupShares: [45, 55],
      workspacePanels: [
        { id: 'welcome', vaultId: 'vault_test', type: 'welcome' },
        { id: 'note:one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' },
      ],
    })

    // No left group is left: the note's group is saved (and restored) as a right group.
    expect(groups).toEqual([{
      id: 'group_1',
      side: 'right',
      width: 55,
      activeTabId: 'note:one',
      tabs: [{ id: 'note:one', type: 'note', objectId: 'note_one', vaultId: 'vault_test', state: undefined }],
    }])
  })

  it('restores every object panel kind with the mechanical object id key', () => {
    const groups = [{
      id: 'group_1',
      side: 'left' as const,
      width: 100,
      tabs: objectKinds.map((kind) => ({
        id: `${kind}:one`,
        type: kind,
        objectId: `${kind}_one`,
      })),
    }]

    const restored = tabLayoutFromSavedGroups(groups)

    expect(restored?.workspacePanels).toHaveLength(objectKinds.length)
    for (const kind of objectKinds) {
      const panel = restored?.workspacePanels.find((item) => item.type === kind)
      expect(panel).toBeTruthy()
      expect((panel as unknown as Record<string, unknown>)[objectPanelIdKey(kind)]).toBe(`${kind}_one`)
    }
  })

  it('restores registered window sessions from settings', () => {
    const vault = vaultRecordForPath('/vaults/One', '2026-05-25T10:00:00.000Z')
    const groups = savedGroupsFromTabLayout({
      activeWorkspaceTabId: 'people_list',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspaceGroupShares: [100],
      workspacePanels: [{ id: 'people_list', vaultId: 'vault_test', type: 'list', section: 'people' }],
    })
    const settings = {
      vaults: { [vault.id]: vault },
      lastActiveVaultId: vault.id,
      windows: {
        window_current: {
          id: 'window_current',
          vaultId: vault.id,
          groups,
        },
      },
    }

    const session = present(windowSessionFromSettings(settings, 'window_current'))

    expect(session).toMatchObject({ id: 'window_current', vaultId: vault.id })
    expect(session).not.toHaveProperty('sidebarWidth')
    expect(tabLayoutFromSavedGroups(session.groups)).toMatchObject({ activeWorkspaceTabId: 'people_list' })
  })

  it('merges tab session patches without dropping saved window bounds', () => {
    const current = {
      window_1: windowSession({
        bounds: { x: 10, y: 20, width: 900, height: 700, isMaximized: false },
        groups: [],
      }),
    }
    const groups = tasksListGroups()

    const merged = mergeSavedWindowSessions(current, {
      window_1: windowSessionPatch({
        groups,
      }),
    })

    expect(at(merged, 'window_1').bounds).toEqual(current.window_1.bounds)
    expect(at(merged, 'window_1').groups).toEqual(groups)
  })

  it('merges geometry-only patches without erasing existing saved tab groups', () => {
    const groups = tasksListGroups()
    const current = {
      window_1: windowSession({
        bounds: { x: 10, y: 20, width: 900, height: 700 },
        groups,
      }),
    }

    const merged = mergeSavedWindowSessions(current, {
      window_1: windowSessionPatch({
        bounds: { x: 30, y: 40, width: 1100, height: 800 },
      }),
    })

    expect(at(merged, 'window_1').bounds).toEqual({ x: 30, y: 40, width: 1100, height: 800 })
    expect(at(merged, 'window_1').groups).toEqual(groups)
  })

  it('clears saved tab groups when a session patch explicitly contains no groups', () => {
    const groups = tasksListGroups()
    const current = {
      window_1: windowSession({
        bounds: { x: 10, y: 20, width: 900, height: 700 },
        groups,
      }),
    }

    const merged = mergeSavedWindowSessions(current, {
      window_1: windowSessionPatch({
        groups: [],
      }),
    })

    expect(at(merged, 'window_1').bounds).toEqual(current.window_1.bounds)
    expect(at(merged, 'window_1').groups).toEqual([])
  })
})

describe('raw tabs in saved window sessions', () => {
  it('restores an object raw tab by its object id and an editable raw file tab still editable', () => {
    const layout: PersistedTabLayout = {
      activeWorkspaceTabId: 'raw:task_abc',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'raw:task_abc', vaultId: 'vault_a', type: 'raw', title: 'Raw Task', text: 'name = "A"', sourceId: 'task_abc', filePath: '/vault/task/task_abc.toml' },
        { id: 'raw:file:/vault/settings/x.toml', vaultId: 'vault_a', type: 'raw', title: 'x.toml', text: 'a = 1', sourceId: 'file:/vault/settings/x.toml', filePath: '/vault/settings/x.toml', editable: true },
      ],
    }

    const restored = tabLayoutFromSavedGroups(savedGroupsFromTabLayout(layout), 'vault_a')

    expect(restored?.workspacePanels).toEqual(layout.workspacePanels)
  })
})

describe('vault ids are not rewritten', () => {
  const path = '/vaults/Alpha'
  const aliasId = vaultIdForPath(path)
  const canonicalId = 'vault_canonical000'
  const aliasedSettings = {
    lastActiveVaultId: aliasId,
    vaults: {
      [aliasId]: { id: aliasId, name: 'Alpha', path },
      [canonicalId]: { id: canonicalId, name: 'Alpha', path },
      vault_other: { id: 'vault_other', name: 'Beta', path: '/vaults/Beta' },
    },
    windows: {
      window_1: { id: 'window_1', vaultId: aliasId, groups: [] },
      window_2: { id: 'window_2', vaultId: 'vault_other', groups: [] },
    },
    currentUserByVault: { [aliasId]: 'person_alpha', vault_other: 'person_beta' },
    remoteSyncByVault: { [aliasId]: { remoteUrl: 'https://git.example/alpha.git' } },
  }

  it('leaves a path-derived record beside a stamped record for the same path', () => {
    const normalized = normalizeAppSettingsWithVaultIdentity(aliasedSettings)

    expect(Object.keys(normalized.vaults).sort()).toEqual([aliasId, canonicalId, 'vault_other'].sort())
    expect(normalized.lastActiveVaultId).toBe(aliasId)
    expect(at(normalized.windows, 'window_1').vaultId).toBe(aliasId)
    expect(at(normalized.windows, 'window_2').vaultId).toBe('vault_other')
    expect(normalized.currentUserByVault).toBe(aliasedSettings.currentUserByVault)
    expect(normalized.remoteSyncByVault).toBe(aliasedSettings.remoteSyncByVault)
  })

  it('leaves a saved tab vaultId as stored', () => {
    const normalized = normalizeAppSettingsWithVaultIdentity({
      ...aliasedSettings,
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: aliasId,
          groups: [{
            id: 'group_1',
            side: 'left' as const,
            width: 100,
            tabs: [
              { id: 'task:task_a', type: 'task', objectId: 'task_a', vaultId: aliasId },
              { id: 'note:note_b', type: 'note', objectId: 'note_b', vaultId: 'vault_other' },
              { id: 'note:note_c', type: 'note', objectId: 'note_c' },
            ],
          }],
        },
      },
    })

    const tabs = at(at(normalized.windows, 'window_1').groups, 0).tabs
    expect(tabs.map((tab) => tab.vaultId)).toEqual([aliasId, 'vault_other', undefined])
    expect(tabLayoutFromSavedGroups(at(normalized.windows, 'window_1').groups, at(normalized.windows, 'window_1').vaultId)?.workspacePanels.map((panel) => panel.vaultId))
      .toEqual([aliasId, 'vault_other', aliasId])
  })

  it('leaves two stamped records for one path as two records', () => {
    const normalized = normalizeAppSettingsWithVaultIdentity({
      lastActiveVaultId: 'vault_stale0000000',
      vaults: {
        vault_stale0000000: { id: 'vault_stale0000000', name: 'Alpha', path, lastOpenedAt: '2026-01-01T00:00:00.000Z' },
        vault_fresh0000000: { id: 'vault_fresh0000000', name: 'Alpha', path, lastOpenedAt: '2026-06-01T00:00:00.000Z' },
      },
    })

    expect(Object.keys(normalized.vaults).sort()).toEqual(['vault_fresh0000000', 'vault_stale0000000'])
    expect(normalized.lastActiveVaultId).toBe('vault_stale0000000')
  })

  it('is idempotent', () => {
    const once = normalizeAppSettingsWithVaultIdentity(aliasedSettings)
    const twice = normalizeAppSettingsWithVaultIdentity(once)

    expect(twice).toEqual(once)
  })

  it('keeps an unstamped single-vault registry byte-identical', () => {
    const settings = {
      lastActiveVaultId: aliasId,
      vaults: { [aliasId]: { id: aliasId, name: 'Alpha', path } },
      windows: { window_1: { id: 'window_1', vaultId: aliasId, groups: [] } },
      currentUserByVault: { [aliasId]: 'person_alpha' },
      remoteSyncByVault: { [aliasId]: { remoteUrl: 'https://git.example/alpha.git' } },
    }

    const normalized = normalizeAppSettingsWithVaultIdentity(settings)

    expect(JSON.stringify(normalized.vaults)).toBe(JSON.stringify(settings.vaults))
    expect(normalized.lastActiveVaultId).toBe(aliasId)
    expect(normalized.currentUserByVault).toBe(settings.currentUserByVault)
    expect(normalized.remoteSyncByVault).toBe(settings.remoteSyncByVault)
  })
})

describe('mounted vault set on window sessions (M2)', () => {
  const vaults = {
    vault_a: { id: 'vault_a', name: 'A', path: '/vaults/A' },
    vault_b: { id: 'vault_b', name: 'B', path: '/vaults/B' },
    [vaultIdForPath('/vaults/B')]: { id: vaultIdForPath('/vaults/B'), name: 'B', path: '/vaults/B' },
  }

  it('normalizes vaultIds: primary first, duplicates and unknown vaults dropped, stored ids kept', () => {
    const pathDerivedB = vaultIdForPath('/vaults/B')
    const normalized = normalizeAppSettingsWithVaultIdentity({
      vaults,
      lastActiveVaultId: 'vault_a',
      windows: { window_1: { id: 'window_1', vaultId: 'vault_a', vaultIds: [pathDerivedB, 'vault_gone', 'vault_b', 'vault_a'], groups: [] } },
    })

    expect(at(normalized.windows, 'window_1').vaultIds).toEqual(['vault_a', pathDerivedB, 'vault_b'])
    expect(windowMountedVaultIds(normalized.windows.window_1)).toEqual(['vault_a', pathDerivedB, 'vault_b'])
  })

  it('keeps a one-vault session byte-identical (no vaultIds field)', () => {
    const normalized = normalizeAppSettingsWithVaultIdentity({
      vaults,
      windows: { window_1: { id: 'window_1', vaultId: 'vault_a', vaultIds: ['vault_a'], groups: [] } },
    })

    expect(normalized.windows.window_1).not.toHaveProperty('vaultIds')
    expect(windowMountedVaultIds(normalized.windows.window_1)).toEqual(['vault_a'])
  })

  it('layout saves keep the mounted set; an explicit patch replaces it', () => {
    const existing: SavedWindowSession = { id: 'window_1', vaultId: 'vault_a', vaultIds: ['vault_a', 'vault_b'], groups: [] }
    const fromLayout = savedWindowSessionFromTabLayout({ id: 'window_1', vaultId: 'vault_a', tabLayout: null, existing })
    expect(fromLayout.vaultIds).toEqual(['vault_a', 'vault_b'])

    const merged = mergeSavedWindowSessions({ window_1: existing }, { window_1: { id: 'window_1', groups: [] } })
    expect(at(merged, 'window_1').vaultIds).toEqual(['vault_a', 'vault_b'])
    const replaced = mergeSavedWindowSessions({ window_1: existing }, { window_1: { id: 'window_1', vaultIds: ['vault_a'] } })
    expect(replaced.window_1).not.toHaveProperty('vaultIds')
  })
})

describe('vaultActivationPatch: the active vault id names a record (J1-1)', () => {
  const path = '/vaults/First'
  const pathId = vaultIdForPath(path)
  const stamped = { id: 'vault_stamped00000', name: 'First', path }
  const firstRun = { [pathId]: { id: pathId, name: 'First', path, lastOpenedAt: '2026-10-31T00:00:00.000Z' } }

  it('registers a vault stamped since it was registered as the one record of its folder, with lastActiveVaultId', () => {
    const patch = vaultActivationPatch({ vaults: firstRun, windows: {} }, stamped.id, stamped)

    expect(patch.lastActiveVaultId).toBe(stamped.id)
    expect(patch.vaults).toEqual({ [stamped.id]: { ...stamped, lastOpenedAt: '2026-10-31T00:00:00.000Z' } })
    const relaunch = normalizeAppSettingsWithVaultIdentity({ ...patch, windows: { window_1: { id: 'window_1', vaultId: stamped.id, groups: [] } } })
    expect(relaunch.vaults[relaunch.lastActiveVaultId ?? '']?.path).toBe(path)
    expect(vaultPathForWindowSession(relaunch, 'window_1')).toBe(path)
  })

  it('keeps a registered record as it is and only moves lastActiveVaultId', () => {
    expect(vaultActivationPatch({ vaults: firstRun, windows: {} }, pathId, vaultRecordForPath(path))).toEqual({ windows: {}, lastActiveVaultId: pathId })
  })

  it('never points lastActiveVaultId at an id without a record', () => {
    expect(vaultActivationPatch({ vaults: firstRun, windows: {} }, stamped.id)).toEqual({ windows: {} })
    expect(vaultActivationPatch({ vaults: firstRun, windows: {} }, stamped.id, { ...stamped, id: 'vault_otherid0000' })).toEqual({ windows: {} })
  })

  it('never lets a copy take over another folder\'s record under the same id', () => {
    const original = { [stamped.id]: stamped }
    const copy = { ...stamped, path: '/vaults/First copy' }
    expect(registryWithVaultRecord(original, copy)).toBe(original)
    expect(vaultActivationPatch({ vaults: original, windows: {} }, stamped.id, copy)).toEqual({ windows: {}, lastActiveVaultId: stamped.id })
  })

  it('moves every window session off the record it removes, to the id it registers', () => {
    const windows: Record<string, SavedWindowSession> = {
      window_1: { id: 'window_1', vaultId: pathId, groups: [] },
      // Opened from window_1 (app:newWindow) before window_1 saved under the stamp.
      window_2: { id: 'window_2', vaultId: pathId, groups: [] },
      window_3: { id: 'window_3', vaultId: 'vault_other', vaultIds: ['vault_other', pathId], groups: [] },
    }
    const other = { id: 'vault_other', name: 'Other', path: '/vaults/Other' }
    const patch = vaultActivationPatch({ vaults: { ...firstRun, vault_other: other }, windows }, stamped.id, stamped)

    expect(at(patch.windows, 'window_1').vaultId).toBe(stamped.id)
    expect(at(patch.windows, 'window_2').vaultId).toBe(stamped.id)
    expect(patch.windows.window_3).toEqual({ ...windows.window_3, vaultIds: ['vault_other', stamped.id] })
    for (const session of Object.values(patch.windows)) {
      for (const id of windowMountedVaultIds(session)) expect(patch.vaults?.[id]).toBeDefined()
    }
    expect(vaultPathForWindowSession({ ...patch, windows: patch.windows }, 'window_2')).toBe(path)
  })

  it('opens a new window under its source window\'s vault only while that id names a record', () => {
    const settings = {
      lastActiveVaultId: stamped.id,
      vaults: { [stamped.id]: stamped, vault_other: { id: 'vault_other', name: 'Other', path: '/vaults/Other' } },
      windows: {
        window_1: { id: 'window_1', vaultId: 'vault_other', groups: [] },
        window_2: { id: 'window_2', vaultId: pathId, groups: [] },
      },
    }
    expect(newWindowVaultId(settings, 'window_1')).toBe('vault_other')
    expect(newWindowVaultId(settings, 'window_2')).toBe(stamped.id)
    expect(newWindowVaultId(settings, '')).toBe(stamped.id)
    expect(newWindowVaultId({}, 'window_1')).toBe('')
  })

  it('collapses the two spellings of one Windows folder and keeps the record being registered', () => {
    const back = 'C:\\Users\\example\\Documents\\Poutine'
    const forward = 'C:/Users/example/Documents/Poutine'
    const pathId = vaultIdForPath(back)
    expect(vaultIdForPath(forward)).toBe(pathId)
    const stamped = { id: 'vault_fbus0wwufib6', name: 'Poutine', path: forward }
    const slashTwin = { id: 'vault_1n7m962', name: 'Poutine', path: back }
    expect(registryWithVaultRecord({ [pathId]: { id: pathId, name: 'Poutine', path: back, lastOpenedAt: '2026-10-31T00:00:00.000Z' }, vault_other: { id: 'vault_other', name: 'Other', path: 'D:\\elsewhere' } }, stamped)).toEqual({
      vault_other: { id: 'vault_other', name: 'Other', path: 'D:\\elsewhere' },
      [stamped.id]: { ...stamped, lastOpenedAt: '2026-10-31T00:00:00.000Z' },
    })
    const both = { [stamped.id]: stamped, [slashTwin.id]: slashTwin }
    expect(registryWithVaultRecord(both, stamped)).toEqual({ [stamped.id]: stamped })
    expect(registryWithVaultRecord({ [stamped.id]: { ...stamped, path: 'D:\\elsewhere' } }, { ...stamped, path: forward })).toEqual({ [stamped.id]: { ...stamped, path: 'D:\\elsewhere' } })
  })

  it('leaves the records of other folders', () => {
    const other = { id: 'vault_other', name: 'Other', path: '/vaults/Other' }
    expect(registryWithVaultRecord({ ...firstRun, vault_other: other }, stamped)).toEqual({
      vault_other: other,
      [stamped.id]: { ...stamped, lastOpenedAt: '2026-10-31T00:00:00.000Z' },
    })
  })
})

describe('vaultForgetPatch', () => {
  const settings = {
    lastActiveVaultId: 'vault_old',
    vaults: {
      vault_old: { id: 'vault_old', name: 'Alpha', path: '/vaults/Alpha' },
      vault_other: { id: 'vault_other', name: 'Beta', path: '/vaults/Beta' },
    },
    windows: {
      window_1: { id: 'window_1', vaultId: 'vault_old', groups: [] },
      window_2: { id: 'window_2', vaultId: 'vault_other', groups: [] },
    },
  }

  it('drops only the forgotten vault from the list and the recent folders (SE2 Remove from list)', () => {
    expect(vaultForgetPatch({ ...settings, recentVaults: ['/vaults/Alpha', '/vaults/Beta'] }, 'vault_old')).toEqual({
      vaults: { vault_other: { id: 'vault_other', name: 'Beta', path: '/vaults/Beta' } },
      lastActiveVaultId: '',
      recentVaults: ['/vaults/Beta'],
    })
    expect(vaultForgetPatch(settings, 'vault_other')).toEqual({ vaults: { vault_old: settings.vaults.vault_old } })
    expect(vaultForgetPatch(settings, 'vault_missing')).toBeNull()
  })
})

describe('vaultPathForWindowSession', () => {
  it("resolves the sending window's own vault, not lastActiveVaultId (B11)", () => {
    const vaultA = vaultRecordForPath('/vaults/A', '2026-05-25T10:00:00.000Z')
    const vaultB = vaultRecordForPath('/vaults/B', '2026-05-25T10:00:00.000Z')
    const settings = {
      vaults: { [vaultA.id]: vaultA, [vaultB.id]: vaultB },
      lastActiveVaultId: vaultB.id,
      windows: {
        window_a: { id: 'window_a', vaultId: vaultA.id, groups: [] },
      },
    }

    expect(vaultPathForWindowSession(settings, 'window_a')).toBe('/vaults/A')
  })

  it('falls back to lastActiveVaultId without a window id or a matching session', () => {
    const vault = vaultRecordForPath('/vaults/Only', '2026-05-25T10:00:00.000Z')
    const settings = { vaults: { [vault.id]: vault }, lastActiveVaultId: vault.id, windows: {} }

    expect(vaultPathForWindowSession(settings, '')).toBe('/vaults/Only')
    expect(vaultPathForWindowSession(settings, 'window_unknown')).toBe('/vaults/Only')
  })

  it('returns an empty string with no resolvable vault', () => {
    expect(vaultPathForWindowSession({}, 'window_a')).toBe('')
  })

  it('resolves a requested destination only among the vaults mounted in the sending window (M2)', () => {
    const vaultA = vaultRecordForPath('/vaults/A', '2026-05-25T10:00:00.000Z')
    const vaultB = vaultRecordForPath('/vaults/B', '2026-05-25T10:00:00.000Z')
    const vaultC = vaultRecordForPath('/vaults/C', '2026-05-25T10:00:00.000Z')
    const settings = {
      vaults: { [vaultA.id]: vaultA, [vaultB.id]: vaultB, [vaultC.id]: vaultC },
      lastActiveVaultId: vaultA.id,
      windows: { window_a: { id: 'window_a', vaultId: vaultA.id, vaultIds: [vaultA.id, vaultB.id], groups: [] } },
    }

    expect(vaultPathForWindowSession(settings, 'window_a', vaultB.id)).toBe('/vaults/B')
    expect(vaultPathForWindowSession(settings, 'window_a', vaultA.id)).toBe('/vaults/A')
    // A vault that is known but not mounted in this window is refused, never silently swapped.
    expect(vaultPathForWindowSession(settings, 'window_a', vaultC.id)).toBe('')
    expect(vaultPathForWindowSession(settings, '', vaultB.id)).toBe('')
  })
})

describe('saved sessions from before groups named their side', () => {
  it('are not restored (no compatibility path for session state)', () => {
    expect(tabLayoutFromSavedGroups([{ id: 'group_1', width: 100, tabs: [{ id: 'task:task_a', type: 'task', objectId: 'task_a' }] }] as never)).toBeNull()
  })
})
