import { describe, expect, it, vi } from 'vitest'
import { boundedWindowSessions, createWindowSessionStore, maxSavedWindowSessions } from './windowSessionStore'
import type { PersistedTabLayout } from '../src/app/types'
import { savedWindowBoundsFromValue } from '../src/platform/vaultIdentity'
import { at } from '../src/test/at';

function tasksLayout(): PersistedTabLayout {
  return {
    activeWorkspaceTabId: 'tasks_list',
    activeRightWorkspaceTabIds: [],
    rightWorkspaceTabGroups: [],
    workspaceGroupShares: [100],
    workspacePanels: [{ id: 'tasks_list', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
  }
}

function welcomeLayout(): PersistedTabLayout {
  return {
    activeWorkspaceTabId: 'welcome',
    activeRightWorkspaceTabIds: [],
    rightWorkspaceTabGroups: [],
    workspacePanels: [{ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }],
  }
}

function emptyLayout(): PersistedTabLayout {
  return {
    activeWorkspaceTabId: '',
    activeRightWorkspaceTabIds: [],
    rightWorkspaceTabGroups: [],
    workspacePanels: [],
  }
}

function makeStore(initial: Record<string, unknown>) {
  let settings = initial
  const writes: Record<string, unknown>[] = []
  const store = createWindowSessionStore({
    readSettings: vi.fn(async () => settings),
    updateSettings: vi.fn(async (updater) => {
      const patch = updater(settings)
      writes.push(patch)
      settings = { ...settings, ...patch }
      return { ok: true as const }
    }),
    readSettingsSync: vi.fn(() => settings),
    writeSettingsSync: vi.fn((patch) => {
      writes.push(patch)
      settings = { ...settings, ...patch }
    }),
  })
  return {
    store,
    writes,
    get settings() { return settings },
  }
}

describe('windowSessionStore', () => {
  it('tab layout update preserves existing bounds', async () => {
    const state = makeStore({
      lastActiveVaultId: 'vault_1',
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: 'vault_1',
          bounds: { x: 10, y: 20, width: 900, height: 700 },
          groups: [],
        },
      },
    })

    await expect(state.store.replaceWindowTabLayout({
      sessionId: 'window_1',
      vaultId: 'vault_1',
      layout: tasksLayout(),
    })).resolves.toEqual({ ok: true })

    expect((state.settings.windows as any).window_1.bounds).toEqual({ x: 10, y: 20, width: 900, height: 700 })
    expect((state.settings.windows as any).window_1.groups).toHaveLength(1)
  })

  it('saves the mounted vault set and keeps it across tab layout saves (M2)', async () => {
    const state = makeStore({
      lastActiveVaultId: 'vault_1',
      vaults: {
        vault_1: { id: 'vault_1', name: 'One', path: '/vaults/one' },
        vault_2: { id: 'vault_2', name: 'Two', path: '/vaults/two' },
      },
      windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [] } },
    })

    await expect(state.store.replaceWindowMountedVaults({ sessionId: 'window_1', vaultIds: ['vault_1', 'vault_2'] })).resolves.toEqual({ ok: true })
    expect((state.settings.windows as any).window_1.vaultIds).toEqual(['vault_1', 'vault_2'])

    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_1', layout: tasksLayout() })
    expect((state.settings.windows as any).window_1.vaultIds).toEqual(['vault_1', 'vault_2'])

    // A vault mounted from the chooser is registered in the same write, so the set survives normalization.
    await state.store.replaceWindowMountedVaults({ sessionId: 'window_1', vaultIds: ['vault_1', 'vault_3'], vaults: [{ id: 'vault_3', name: 'Three', path: '/vaults/three' }] })
    expect((state.settings.windows as any).window_1.vaultIds).toEqual(['vault_1', 'vault_3'])
    expect((state.settings.vaults as any).vault_3).toEqual({ id: 'vault_3', name: 'Three', path: '/vaults/three' })

    await state.store.replaceWindowMountedVaults({ sessionId: 'window_1', vaultIds: ['vault_1'] })
    expect((state.settings.windows as any).window_1.vaultIds).toBeUndefined()
    await expect(state.store.replaceWindowMountedVaults({ sessionId: '', vaultIds: [] })).rejects.toThrow('Missing window session id.')
  })

  it('a vault stamped after the first run is registered under its stamped id as the window activates it (J1-1)', async () => {
    const path = '/profile/Documents/Poutine'
    const state = makeStore({
      lastActiveVaultId: 'vault_path',
      vaults: { vault_path: { id: 'vault_path', name: 'Poutine', path } },
      // window_2 opened from window_1 (app:newWindow) before window_1 saved under the stamp.
      windows: {
        window_1: { id: 'window_1', vaultId: 'vault_path', groups: [] },
        window_2: { id: 'window_2', vaultId: 'vault_path', groups: [] },
      },
    })

    await state.store.replaceWindowTabLayout({
      sessionId: 'window_1',
      vaultId: 'vault_stamped',
      layout: tasksLayout(),
      vault: { id: 'vault_stamped', name: 'Poutine', path },
    })

    const vaults = state.settings.vaults as Record<string, { path: string }>
    expect(Object.keys(vaults)).toEqual(['vault_stamped'])
    expect(vaults[state.settings.lastActiveVaultId as string]?.path).toBe(path)
    expect((state.settings.windows as any).window_1.vaultId).toBe('vault_stamped')
    // No session keeps the id whose record went: the other window still finds its folder.
    expect((state.settings.windows as any).window_2.vaultId).toBe('vault_stamped')
  })

  it('a tab layout save never points lastActiveVaultId at an id without a record', async () => {
    const state = makeStore({
      lastActiveVaultId: 'vault_1',
      vaults: { vault_1: { id: 'vault_1', name: 'One', path: '/vaults/one' } },
    })

    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_unknown', layout: tasksLayout() })

    expect(state.settings.lastActiveVaultId).toBe('vault_1')
    expect(state.writes.at(-1)).not.toHaveProperty('lastActiveVaultId')
  })

  it('bounds update preserves existing groups', async () => {
    const state = makeStore({
      lastActiveVaultId: 'vault_1',
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: 'vault_1',
          groups: [{ id: 'group_1', width: 100, activeTabId: 'tasks_list', tabs: [{ id: 'tasks_list', type: 'tasks-list', objectId: 'tasks' }] }],
        },
      },
    })

    await state.store.patchWindowBounds('window_1', { x: 30, y: 40, width: 1000, height: 800 })

    expect((state.settings.windows as any).window_1.bounds).toEqual({ x: 30, y: 40, width: 1000, height: 800 })
    expect((state.settings.windows as any).window_1.groups).toEqual([{ id: 'group_1', width: 100, activeTabId: 'tasks_list', tabs: [{ id: 'tasks_list', type: 'tasks-list', objectId: 'tasks' }] }])
  })

  it('round-trips the sidebar and a full-screen frame through the window session (Y7, SM11)', async () => {
    const state = makeStore({ lastActiveVaultId: 'vault_1', vaults: { vault_1: { id: 'vault_1', path: '/vault' } } })
    const sidebar = { width: 264, collapsed: true }

    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_1', layout: tasksLayout(), sidebar })
    await state.store.patchWindowBounds('window_1', { x: 30, y: 40, width: 1000, height: 800, isMaximized: false, isFullScreen: true })
    // A save that leaves the sidebar out (an iPad compact window) keeps the saved one.
    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_1', layout: tasksLayout() })

    const restored = at((await state.store.readStartupWindowSessions()), 'window_1')
    expect(restored.sidebar).toEqual(sidebar)
    expect(restored.bounds).toEqual({ x: 30, y: 40, width: 1000, height: 800, isFullScreen: true })
    expect(savedWindowBoundsFromValue(restored.bounds)).toEqual(restored.bounds)
  })

  it.each([
    ['a sidebar without a number width', { sidebar: { width: 'wide', collapsed: true } }, 'sidebar'],
    ['a sidebar without a yes-or-no collapse', { sidebar: { width: 240, collapsed: 'yes' } }, 'sidebar'],
    ['a frame without a height', { bounds: { x: 0, y: 0, width: 10 } }, 'bounds'],
  ] as const)('drops %s when the session is read back', async (_label, saved, field) => {
    const state = makeStore({ lastActiveVaultId: 'vault_1', windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [], ...saved } } })

    expect((await state.store.readStartupWindowSessions()).window_1).not.toHaveProperty(field)
  })

  it('saves an empty layout as an intentional empty session', async () => {
    const state = makeStore({
      lastActiveVaultId: 'vault_1',
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: 'vault_1',
          bounds: { x: 10, y: 20, width: 900, height: 700 },
          groups: [{ id: 'group_1', width: 100, activeTabId: 'tasks_list', tabs: [{ id: 'tasks_list', type: 'tasks-list', objectId: 'tasks' }] }],
        },
      },
    })

    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_1', layout: emptyLayout() })

    expect((state.settings.windows as any).window_1.groups).toEqual([])
    expect((state.settings.windows as any).window_1.bounds).toEqual({ x: 10, y: 20, width: 900, height: 700 })
  })

  it('filters display-only welcome fallback tabs before saving', async () => {
    const state = makeStore({ lastActiveVaultId: 'vault_1', windows: {} })

    await state.store.replaceWindowTabLayout({ sessionId: 'window_1', vaultId: 'vault_1', layout: welcomeLayout() })

    expect((state.settings.windows as any).window_1.groups).toEqual([])
  })

  it('keeps the saved window sessions bounded, never dropping an open, the last focused or the written one (SEC-1)', async () => {
    const windows = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`window_${index}`, { id: `window_${index}`, vaultId: 'vault_1', groups: [] }]))
    const state = makeStore({ lastActiveVaultId: 'vault_1', vaults: { vault_1: { id: 'vault_1', name: 'One', path: '/vaults/one' } }, windows, openWindowSessionIds: ['window_0', 'window_1'], lastFocusedWindowId: 'window_2' })
    await state.store.replaceWindowTabLayout({ sessionId: 'window_new', vaultId: 'vault_1', layout: tasksLayout() })
    const ids = Object.keys(state.settings.windows as Record<string, unknown>)
    expect(ids).toHaveLength(maxSavedWindowSessions)
    expect(ids).toEqual(expect.arrayContaining(['window_0', 'window_1', 'window_new']))
    // The oldest closed sessions went first; the newest write is last.
    expect(ids.at(-1)).toBe('window_new')
    expect(ids).not.toContain('window_3')
    expect(ids).toContain('window_39')
    // Every writer keeps the bound: bounds and focus too.
    await state.store.patchWindowBounds('window_other', { x: 0, y: 0, width: 10, height: 10 })
    expect(Object.keys(state.settings.windows as Record<string, unknown>)).toHaveLength(maxSavedWindowSessions)
    expect(boundedWindowSessions({ a: { id: 'a', vaultId: '', groups: [] } }, {}, 'a')).toEqual({ a: { id: 'a', vaultId: '', groups: [] } })
  })

  it('rejects malformed save requests', async () => {
    const state = makeStore({ windows: {} })

    await expect(state.store.replaceWindowTabLayout({
      sessionId: '',
      vaultId: 'vault_1',
      layout: tasksLayout(),
    })).rejects.toThrow('Missing window session id.')
    await expect(state.store.replaceWindowTabLayout({
      sessionId: 'window_1',
      vaultId: 'vault_1',
      layout: { workspacePanels: [] } as unknown as PersistedTabLayout,
    })).rejects.toThrow('Invalid tab layout.')
  })
})
