import { fireEvent, render, screen, within } from '@testing-library/react'
import { vaultActionSpies } from '../test/vaultActions.testkit'
import { describe, expect, it, vi } from 'vitest'
import { Sidebar, type SidebarProps } from './Sidebar'

vi.mock('./platformPolicy', () => ({
  usePlatformUiPolicy: () => ({
    isIPad: false,
    isPhone: false,
    sidebar: {
      showPhoneMenuTrigger: false,
      showIPadPowerDimToggle: false,
      showIpadCommandPaletteButton: true,
      showBrowserExtensionActions: false,
      showMacWindowControls: false,
      makeVaultRowNavigable: false,
    },
  }),
  platformRuntimePolicy: () => ({
    hostWindowControls: { canSetAlwaysOnTop: false, canReopenApp: false },
    vaultPicker: false,
  }),
}))

vi.mock('./usePowerDim', () => ({
  usePowerDimControl: () => ({ settings: { enabled: false } }),
}))

vi.mock('./contexts/SessionContextHooks', () => ({
  useSession: () => ({ vaultId: null, vaultRegistry: {} }),
}))

vi.mock('./contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({ vaultPath: '', workspaceReady: false }),
}))

vi.mock('./contexts/WorkspaceContextHooks', () => ({
  useWorkspace: () => ({ reindexStatus: { phase: 'idle', deltaCount: 0, label: 'Reindex' } }),
}))

vi.mock('./contexts/MountedVaultsContext', () => ({
  useOptionalMountedVaults: () => null,
}))

vi.mock('./syncConflictCount', () => ({ useSyncConflictCount: () => 0 }))
vi.mock('./syncConflictVaults', () => ({ useSyncConflictVaults: () => [] }))
vi.mock('../components/VaultSwitcher', () => ({ VaultSwitcher: () => null }))
vi.mock('../components/VaultAccessBadge', () => ({ VaultAccessBadge: () => null }))
vi.mock('../components/SyncStatusIndicator', () => ({ SyncStatusIndicator: () => null }))
vi.mock('../components/MountedVaultsSection', () => ({ MountedVaultsNotice: () => null }))
vi.mock('../learn/feedback/SoundToggleButton', () => ({ SoundToggleButton: () => null }))

function sidebarProps(): SidebarProps {
  return {
    windowFullScreen: false,
    sidebarClockNow: 0,
    gitBranch: 'main',
    poutineIconSrc: 'icon.png',
    sidebarCollapsed: false,
    setSidebarCollapsed: vi.fn(),
    phoneMenuOpen: false,
    setPhoneMenuOpen: vi.fn(),
    activeWorkspaceSection: 'tasks',
    activeWorkspaceTabId: '',
    activeRightWorkspaceTabIds: [],
    primaryNavItems: [],
    visibleUtilityNavRows: [],
    workspaceSectionMeta: {} as SidebarProps['workspaceSectionMeta'],
    settingsSidebarItem: { icon: null, label: 'Settings' },
    openWorkspaceSection: vi.fn(),
    openUtilityPanel: vi.fn(),
    openEvalPanel: vi.fn(),
    openSidebarListTabMenu: vi.fn(),
    openSidebarTabMenu: vi.fn(),
    openCloseTabsMenu: vi.fn(),
    openTabOverview: vi.fn(),
    tabOverviewDisabled: true,
    runSidebarNewAction: vi.fn(),
    sidebarCreateLabel: () => 'New',
    windowPinned: false,
    toggleWindowPinned: vi.fn(),
    advancedMode: false,
    toggleAppMode: vi.fn(),
    restartApp: vi.fn(),
    navActions: vaultActionSpies().navActions,
    currentVaultName: '',
    browserExtensionActions: [],
    browserExtensionStatus: null,
    openBrowserExtensionInstaller: vi.fn(),
    macShareExtensionAction: null,
    openMacShareExtensionInstaller: vi.fn(),
    activeModelUsageLabel: '',
    openCommandPalette: vi.fn(),
  }
}

describe('Sidebar banner', () => {
  it('names the sidebar header as the banner, outside main and aside', () => {
    render(<Sidebar {...sidebarProps()} />)
    const banner = screen.getByRole('banner')
    expect(banner).toHaveTextContent('Poutine')
    expect(banner).toHaveClass('brand')
    expect(banner.closest('aside, [role="complementary"], main, [role="main"]')).toBeNull()
    expect(screen.getAllByRole('banner')).toHaveLength(1)
  })

  it('is one Tab stop and the arrows rove its rows (KF11, R7c)', () => {
    render(<Sidebar {...sidebarProps()} />)
    const nav = screen.getByRole('navigation', { name: 'Sidebar' })
    const controls = within(nav).getAllByRole('button').filter((button) => !button.hasAttribute('disabled'))
    expect(controls.length).toBeGreaterThan(1)
    expect(controls.filter((button) => button.tabIndex === 0)).toHaveLength(1)
    const commands = within(nav).getByRole('button', { name: 'Open command palette' })
    expect(commands.tabIndex).toBe(0)
    commands.focus()
    fireEvent.keyDown(commands, { key: 'ArrowDown' })
    const settings = within(nav).getByRole('button', { name: 'Settings' })
    expect(settings).toHaveFocus()
    expect([commands.tabIndex, settings.tabIndex]).toEqual([-1, 0])
    fireEvent.keyDown(settings, { key: 'Home' })
    expect(commands).toHaveFocus()
  })
})
