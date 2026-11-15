import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { defaultLayoutDensityForDeviceClass, defaultWorkspaceSplitPercent } from './appState'
import type { WorkspacePanel } from './types'
import { useResetViewState, type ResetViewStateDeps } from './useResetViewState'
import { at } from '../test/at';

const settingsTab: WorkspacePanel = { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' }
const flushed = { unsavablePanelIds: [], failedWrites: 0 }
const confirmDestructive = vi.fn(async () => ({ confirmed: true }))

function deps(overrides: Partial<ResetViewStateDeps> = {}): ResetViewStateDeps {
  const panels: WorkspacePanel[] = [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' }, settingsTab]
  return {
    deviceClass: 'iphone', windowId: 'window_one', vaultId: 'vault_test', workspacePanelsRef: { current: panels },
    flushUnsavedData: vi.fn(async () => flushed), clearWorkspacePanelAutosaveTimers: vi.fn(), setRestoredChatPanelIds: vi.fn(), setWorkspacePanels: vi.fn(), setActiveWorkspaceTabId: vi.fn(),
    setRightWorkspaceTabGroups: vi.fn(), setActiveRightWorkspaceTabIds: vi.fn(), setWorkspaceGroupShares: vi.fn(),
    setWorkspaceSplitPercent: vi.fn(), setFocusedWorkspacePanelId: vi.fn(), setExpandedWorkspacePanelId: vi.fn(),
    setOpenPanelMenu: vi.fn(), setPanelFindState: vi.fn(), setChatMessageScrollTargets: vi.fn(), setSidebarCollapsed: vi.fn(),
    setPhoneMenuOpen: vi.fn(), setLayoutDensity: vi.fn(), setFontScalePercent: vi.fn(), setSettingsSavedMessage: vi.fn(),
    discardWorkspacePanelDrafts: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  initPlatformApi(undefined as never)
})

// The reset layout both platforms save: only the kept Settings tab, so it is restored on the next launch.
const resetLayout = { activeWorkspaceTabId: 'utility:settings', activeRightWorkspaceTabIds: [], rightWorkspaceTabGroups: [], workspacePanels: [settingsTab], workspaceGroupShares: [] }

describe('useResetViewState', () => {
  it('flushes edits, closes every tab, restores device defaults and lets main persist them', async () => {
    const resetViewState = vi.fn(async () => undefined)
    initPlatformApi({ resetViewState, confirmDestructive } as never)
    const d = deps()
    const { result } = renderHook(() => useResetViewState(d))

    await result.current()

    const density = defaultLayoutDensityForDeviceClass('iphone')
    expect(confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('This closes 1 open tab (Settings stays open)') }))
    expect(d.flushUnsavedData).toHaveBeenCalledWith('reset-view-state', { refuseUnsavable: true })
    expect(d.clearWorkspacePanelAutosaveTimers).toHaveBeenCalledWith(['task:one'])
    expect(d.discardWorkspacePanelDrafts).toHaveBeenCalledWith([d.workspacePanelsRef.current[0]])
    expect(vi.mocked(d.discardWorkspacePanelDrafts).mock.invocationCallOrder[0]).toBeLessThan(at(vi.mocked(d.setWorkspacePanels).mock.invocationCallOrder, 0))
    expect(d.setWorkspacePanels).toHaveBeenCalledWith([settingsTab])
    expect(d.setActiveWorkspaceTabId).toHaveBeenCalledWith('utility:settings')
    expect(d.setWorkspaceSplitPercent).toHaveBeenCalledWith(defaultWorkspaceSplitPercent)
    expect(d.setLayoutDensity).toHaveBeenCalledWith(density)
    expect(d.setSidebarCollapsed).toHaveBeenCalledWith(false)
    expect(resetViewState).toHaveBeenCalledWith({ layoutDensity: density, fontScalePercent: 0, workspaceSplitPercent: defaultWorkspaceSplitPercent, layout: resetLayout })
    expect(d.setSettingsSavedMessage).toHaveBeenCalledWith('View reset.')
  })

  // R14: main's save used to answer { ok: false, error } and the hook still said "View reset.".
  it('says the reset view was not saved when main rejects the save', async () => {
    const resetViewState = vi.fn(async () => { throw new Error('Invalid reset view request.') })
    initPlatformApi({ resetViewState, confirmDestructive } as never)
    const d = deps()
    const { result } = renderHook(() => useResetViewState(d))

    await result.current()

    expect(d.setWorkspacePanels).toHaveBeenCalledWith([settingsTab])
    expect(d.setSettingsSavedMessage).toHaveBeenCalledWith("The view was reset, but it couldn't be saved for the next launch. Invalid reset view request.")
    expect(d.setSettingsSavedMessage).not.toHaveBeenCalledWith('View reset.')
  })

  it('writes the app settings and the Settings-only window tab layout when main has no resetViewState', async () => {
    const writeAppSettings = vi.fn(async () => undefined)
    const saveWindowTabLayout = vi.fn(async () => undefined)
    initPlatformApi({ writeAppSettings, saveWindowTabLayout, confirmDestructive } as never)
    const { result } = renderHook(() => useResetViewState(deps({ deviceClass: 'mac' })))

    await result.current()

    expect(writeAppSettings).toHaveBeenCalledWith({ layoutDensity: defaultLayoutDensityForDeviceClass('mac'), fontScalePercent: 0 })
    expect(saveWindowTabLayout).toHaveBeenCalledWith({ sessionId: 'window_one', vaultId: 'vault_test', layout: resetLayout })
  })

  // CW2: a flush that did not write every edit keeps every tab and draft and says why; FR62: a cancelled confirm does nothing.
  it.each([
    ['an unsavable draft', async () => ({ unsavablePanelIds: ['task:one'], failedWrites: 0 }), "Couldn't save your unsaved changes, so the view wasn't reset. An open panel has changes that can't be saved yet."],
    ['a failed write', async () => ({ unsavablePanelIds: [], failedWrites: 1 }), "Couldn't save your unsaved changes, so the view wasn't reset. A save failed."],
    ['a thrown flush', async () => { throw new Error('Disk full.') }, "Couldn't save your unsaved changes, so the view wasn't reset. Disk full."],
    ['a cancelled confirm', null, undefined],
  ])('changes nothing after %s', async (_label, flush, message) => {
    const resetViewState = vi.fn(async () => undefined)
    initPlatformApi({ resetViewState, confirmDestructive: vi.fn(async () => ({ confirmed: flush !== null })) } as never)
    const d = deps(flush ? { flushUnsavedData: vi.fn(flush) } : {})
    const { result } = renderHook(() => useResetViewState(d))

    await result.current()

    expect(d.discardWorkspacePanelDrafts).not.toHaveBeenCalled()
    expect(d.setWorkspacePanels).not.toHaveBeenCalled()
    expect(resetViewState).not.toHaveBeenCalled()
    if (message) expect(d.setSettingsSavedMessage).toHaveBeenCalledWith(message)
    else expect(d.flushUnsavedData).not.toHaveBeenCalled()
  })
})
