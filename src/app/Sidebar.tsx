import { isEnterKey } from './keyboardMatch'
import type { ActionRegistry } from './actions/actionRegistry'
import { reindexVaultAction } from './actions/vaultActions'
import { VaultSwitcher } from '../components/VaultSwitcher'
import { MountedVaultsNotice } from '../components/MountedVaultsSection'
import { useOptionalMountedVaults } from './contexts/MountedVaultsContext'
import { SyncStatusIndicator } from '../components/SyncStatusIndicator'
import { OfflineIndicator } from '../components/OfflineIndicator'
import { Fragment, useCallback, useEffect, useRef, type MouseEvent } from 'react'
import { Command, Compass, Globe2, LoaderCircle, MoonStar, Pin, RotateCcw, Wrench, X } from 'lucide-react'
import { RefreshActionIcon, ShareActionIcon } from '../components/ActionIcons'
import { ListCreateButton } from '../components/ListCreateButton'
import { SourceFileDrop } from '../components/SourceFileDrop'
import { CameraSourceHost } from '../components/CameraSourceHost'
import { useRovingGroup } from '../components/rovingFocus'
import { utilityPanelIcon } from '../domain/workspacePanelChrome'
import { cx, reindexButtonTooltip } from './uiText'
import { isTaskEvalNavTab, syncConflictBadgeAccessibleText, syncConflictBadgeCount } from './navRowModel'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { formatSidebarClock } from '../domain/dateDisplay'
import { browserExtensionMeta, sidebarFooterMeta } from './panelMeta'
import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import { buildInfo, buildInfoLabel, buildInfoTooltip } from './buildInfo'
import { platformRuntimePolicy, usePlatformUiPolicy } from './platformPolicy'
import { useSyncConflictCount } from './syncConflictCount'
import { useSyncConflictVaults } from './syncConflictVaults'
import { minSidebarWidth } from './appState'
import { useSession } from './contexts/SessionContextHooks'
import { useVaultSettings } from './contexts/VaultSettingsContextHooks'
import { useWorkspace } from './contexts/WorkspaceContextHooks'
import { usePowerDimControl } from './usePowerDim'
import { measureSidebarPriorityWidth } from './sidebarMeasurement'
import type {
  TaskEvalViewerTab,
  UtilityNavItem,
  UtilityPanelType,
  WorkspaceSection,
  WorkspaceOpenMode,
} from './types'
import { utilityRowsForMode, type SidebarNewActionId } from './sidebarRegistry'
import { SoundToggleButton } from '../learn/feedback/SoundToggleButton'
import { TextButton } from '../components/TextButton'

type SidebarNavItem = {
  section: WorkspaceSection
  newActionId?: string
}

type SidebarItemMeta = { icon: React.ReactNode; label: string }

type WorkspaceSectionMetaEntry = { icon: React.ReactNode; title: string }

type BrowserExtensionAction = {
  browser: keyof typeof browserExtensionMeta
  installed: boolean
  needsUpdate?: boolean
}

function powerDimUnavailableLabel(reason: string | undefined) {
  switch (reason) {
    case 'external-display': return 'Power Dim is disabled while an external display is connected.'
    case 'multi-scene': return 'Power Dim is disabled while multiple iPad windows are active.'
    case 'stage-manager': return 'Power Dim is disabled in this iPad window mode.'
    case 'mac-shell': return 'Power Dim is only available on iPad.'
    case 'not-ipad': return 'Power Dim is only available on iPad.'
    default: return 'Power Dim is unavailable in this iPad context.'
  }
}

function SidebarLeadingIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="sidebar-leading-icon"
      data-icon-name="sidebar.leading"
      fill="none"
      height={size}
      viewBox="0 0 24 24"
      width={size}
    >
      <rect x="4" y="5" width="16" height="14" rx="3" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 5v14" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      <path d="M7 9h.01M7 12h.01M7 15h.01" stroke="currentColor" strokeLinecap="round" strokeWidth="2.4" />
    </svg>
  )
}

/**
 * Props that Sidebar still needs from AppShell. Values available from the
 * domain contexts (device class, vault path/id/registry, workspace-ready,
 * reindex status) are read in-body via context hooks and not duplicated here.
 */
export interface SidebarProps {
  // chrome (App-local)
  windowFullScreen: boolean
  sidebarClockNow: number | Date
  gitBranch: string | null | undefined
  poutineIconSrc: string

  // sidebar collapse
  sidebarCollapsed: boolean
  setSidebarCollapsed: (updater: (current: boolean) => boolean) => void
  onAutoSidebarWidthChange?: (width: number) => void

  // phone menu
  phoneMenuOpen: boolean
  setPhoneMenuOpen: (open: boolean) => void

  // nav model
  activeWorkspaceSection: WorkspaceSection
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  primaryNavItems: SidebarNavItem[]
  visibleUtilityNavRows: UtilityNavItem[][]
  workspaceSectionMeta: Record<WorkspaceSection, WorkspaceSectionMetaEntry>
  settingsSidebarItem: SidebarItemMeta

  // nav handlers
  openWorkspaceSection: (section: WorkspaceSection, mode?: WorkspaceOpenMode) => void
  openUtilityPanel: (utility: UtilityPanelType, mode?: WorkspaceOpenMode) => void
  openEvalPanel: (evalTab: TaskEvalViewerTab, filePath?: string, mode?: WorkspaceOpenMode) => void
  openSidebarListTabMenu: (event: MouseEvent<HTMLElement>, section: WorkspaceSection) => void
  openSidebarTabMenu: (event: MouseEvent<HTMLElement>, label: string, onOpen: (mode: WorkspaceOpenMode) => void) => void
  openCloseTabsMenu: (event: MouseEvent<HTMLElement>) => void
  openTabOverview: () => void
  tabOverviewDisabled: boolean
  runSidebarNewAction: (actionId: SidebarNewActionId, mode?: WorkspaceOpenMode) => void
  sidebarCreateLabel: (section: WorkspaceSection) => string

  // notifications + footer toggles
  windowPinned: boolean
  toggleWindowPinned: () => Promise<void> | void
  advancedMode: boolean
  toggleAppMode: () => Promise<void> | void
  restartApp: () => Promise<void> | void

  // reindex / vault display name (derived in AppShell from registry+id)
  navActions: ActionRegistry
  currentVaultName: string
  /** App command runner — the vault switcher opens vaults through file.openVaultPath / file.chooseVault. */
  runAppCommand?: (command: PoutineAppCommandId | PoutineAppCommand) => unknown

  // browser extensions
  browserExtensionActions: BrowserExtensionAction[]
  browserExtensionStatus: { latestVersion?: string } | null | undefined
  openBrowserExtensionInstaller: (browser: BrowserExtensionAction['browser']) => Promise<void> | void
  macShareExtensionAction: MacShareExtensionStatus | null
  openMacShareExtensionInstaller: () => Promise<void> | void

  activeModelUsageLabel: string
  openCommandPalette: () => void
}

export function Sidebar({
  windowFullScreen, sidebarClockNow, gitBranch, poutineIconSrc,
  sidebarCollapsed, setSidebarCollapsed, onAutoSidebarWidthChange,
  phoneMenuOpen, setPhoneMenuOpen,
  activeWorkspaceTabId, activeRightWorkspaceTabIds,
  primaryNavItems, visibleUtilityNavRows, workspaceSectionMeta, settingsSidebarItem,
  openWorkspaceSection, openUtilityPanel, openEvalPanel, openSidebarListTabMenu, openSidebarTabMenu, openCloseTabsMenu, openTabOverview, tabOverviewDisabled, runSidebarNewAction, sidebarCreateLabel,
  windowPinned, toggleWindowPinned, advancedMode, toggleAppMode, restartApp,
  navActions, currentVaultName, runAppCommand,
  browserExtensionActions, browserExtensionStatus, openBrowserExtensionInstaller,
  macShareExtensionAction, openMacShareExtensionInstaller,
  activeModelUsageLabel,
  openCommandPalette,
}: SidebarProps) {
  const platform = usePlatformUiPolicy()
  const runtime = platformRuntimePolicy()
  const showPowerDimToggle = platform.sidebar.showIPadPowerDimToggle
  const powerDim = usePowerDimControl(showPowerDimToggle)
  const { vaultId, vaultRegistry } = useSession()
  const { vaultPath, workspaceReady } = useVaultSettings()
  const { reindexStatus } = useWorkspace()
  const currentVaultRecord = vaultId ? vaultRegistry[vaultId] : undefined
  const mountedVaults = useOptionalMountedVaults()
  const syncConflictCount = useSyncConflictCount(useSyncConflictVaults(vaultPath).map((vault) => vault.path))
  const sidebarRef = useRef<HTMLDivElement | null>(null)
  const navRef = useRef<HTMLElement | null>(null)
  useRovingGroup(navRef, { orientation: 'vertical', typeAhead: true })
  const basicUtilityNavRows = utilityRowsForMode(visibleUtilityNavRows, false)
  const advancedUtilityNavRows = utilityRowsForMode(visibleUtilityNavRows, true)
  const showBranchBadge = Boolean(gitBranch && gitBranch !== 'main')
  const measureAutoSidebarWidth = useCallback(() => {
    const sidebar = sidebarRef.current
    if (!sidebar || !onAutoSidebarWidthChange || sidebarCollapsed) return
    const measuredWidth = measureSidebarPriorityWidth(sidebar)
    if (measuredWidth <= minSidebarWidth) return
    onAutoSidebarWidthChange(measuredWidth)
  }, [onAutoSidebarWidthChange, sidebarCollapsed])

  useEffect(() => {
    measureAutoSidebarWidth()
  }, [measureAutoSidebarWidth, advancedMode, activeModelUsageLabel, basicUtilityNavRows.length, browserExtensionActions.length, currentVaultName, gitBranch, macShareExtensionAction, powerDim.settings.enabled, primaryNavItems.length, showBranchBadge, visibleUtilityNavRows.length, workspaceReady])

  useEffect(() => {
    const sidebar = sidebarRef.current
    if (!sidebar || !onAutoSidebarWidthChange) return undefined
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => measureAutoSidebarWidth())
    for (const element of sidebar.querySelectorAll<HTMLElement>('[data-sidebar-auto-width-item]')) observer.observe(element)
    return () => observer.disconnect()
  }, [measureAutoSidebarWidth, onAutoSidebarWidthChange])

  return (
    <>
      <button
        type="button"
        className="button-base button-icon-action sidebar-collapse-button"
        aria-label={sidebarCollapsed ? 'Show left sidebar' : 'Hide left sidebar'}
        aria-expanded={!sidebarCollapsed}
        onClick={() => setSidebarCollapsed((current) => !current)}
      >
        <SidebarLeadingIcon size={18} />
      </button>
      {platform.sidebar.showPhoneMenuTrigger ? (
        <button
          type="button"
          className="button-base button-icon-action phone-menu-trigger"
          aria-label={phoneMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={phoneMenuOpen}
          onClick={() => setPhoneMenuOpen(!phoneMenuOpen)}
        >
          <SidebarLeadingIcon size={22} />
        </button>
      ) : null}
      <div className="sidebar" hidden={sidebarCollapsed} ref={sidebarRef}>
        <header className="brand" role="banner">
          <img className="brand-mark" src={poutineIconSrc} alt="" draggable={false} />
          <div className="brand-copy">
            <strong>Poutine</strong>
            {windowFullScreen ? <span className="sidebar-clock">{formatSidebarClock(sidebarClockNow as Date)}</span> : null}
          </div>
        </header>
        {/* One Tab stop: the arrow keys rove the rows, Left/Right a row's controls (KF11, R7c). */}
        <nav ref={navRef} aria-label="Sidebar">
          <div className="nav-primary" data-sidebar-auto-width-item="group">
            {platform.isIPad ? (
              <TextButton
                className="sidebar-tabs-overview-button"
                icon={utilityPanelIcon('tabs', 16)}
                disabled={tabOverviewDisabled}
                data-tooltip="Tabs"
                onClick={openTabOverview}
              >
                Tabs
              </TextButton>
            ) : null}
            {primaryNavItems.map((item) => {
              const section = item.section
              const meta = workspaceSectionMeta[section]
              const hasNewAction = Boolean(item.newActionId)
              const row = (
                <>
                  <TextButton
                    icon={meta.icon}
                    disabled={!workspaceReady}
                    data-tooltip={meta.title}
                    onClick={() => openWorkspaceSection(section)}
                    onContextMenu={(event) => openSidebarListTabMenu(event, section)}
                  >
                    {meta.title}
                  </TextButton>
                  {hasNewAction ? (
                    <ListCreateButton
                      className="nav-new-button"
                      disabled={!workspaceReady}
                      label={sidebarCreateLabel(section)}
                      onContextMenu={(event) => openSidebarTabMenu(event, sidebarCreateLabel(section), (mode) => {
                        if (item.newActionId) runSidebarNewAction(item.newActionId as SidebarNewActionId, mode)
                      })}
                      onClick={(event) => {
                        event.stopPropagation()
                        if (item.newActionId) runSidebarNewAction(item.newActionId as SidebarNewActionId)
                      }}
                    />
                  ) : null}
                </>
              )
              return section === 'sources'
                ? <Fragment key={section}><SourceFileDrop data-roving-row>{row}</SourceFileDrop><CameraSourceHost /></Fragment>
                : <div className="nav-item" key={section} data-roving-row>{row}</div>
            })}
            <TextButton
              className="sidebar-close-tabs-button"
              icon={<X />}
              disabled={!workspaceReady}
              data-tooltip="Close Tabs"
              onClick={openCloseTabsMenu}
            >
              Close Tabs
            </TextButton>
            {platform.sidebar.showIpadCommandPaletteButton ? (
              <TextButton
                icon={<Command />}
                aria-label="Open command palette"
                data-tooltip="Commands"
                onClick={openCommandPalette}
              >
                Commands
              </TextButton>
            ) : null}
          </div>
          <div className="nav-secondary">
            <div data-sidebar-auto-width-item="group">
            {(() => {
              return (
                <TextButton
                  icon={settingsSidebarItem.icon}
                  data-tooltip={settingsSidebarItem.label}
                  onClick={() => openUtilityPanel('settings')}
                  onContextMenu={(event) => openSidebarTabMenu(event, 'Settings', (mode) => openUtilityPanel('settings', mode))}
                >
                  {settingsSidebarItem.label}
                </TextButton>
              )
            })()}
            </div>
            {renderSidebarUtilityRows(basicUtilityNavRows, {
              activeWorkspaceTabId,
              activeRightWorkspaceTabIds,
              openUtilityPanel,
              openEvalPanel,
              openSidebarTabMenu,
              syncConflictCount,
            })}
            <div className="sidebar-footer-controls">
              <div className="sidebar-app-mode-row" data-sidebar-auto-width-item="row" data-roving-row>
                <button
                  type="button"
                  className={cx('button-base button-icon-action app-mode-toggle-button', advancedMode && 'is-advanced button-selected')}
                  aria-label={advancedMode ? sidebarFooterMeta.appMode.advancedAriaLabel : sidebarFooterMeta.appMode.basicAriaLabel}
                  aria-pressed={advancedMode}
                  data-tooltip={advancedMode ? sidebarFooterMeta.appMode.advancedTooltip : sidebarFooterMeta.appMode.basicTooltip}
                  disabled={!workspaceReady}
                  onClick={() => void toggleAppMode()}
                >
                  <span className="app-mode-icon" aria-hidden="true"><Wrench size={16} /></span>
                  <span className="app-mode-label">{advancedMode ? sidebarFooterMeta.appMode.advancedLabel : sidebarFooterMeta.appMode.basicLabel}</span>
                </button>
                <SoundToggleButton variant="sidebar" />
                {showPowerDimToggle ? (
                  <button
                    type="button"
                    className={cx('button-base button-icon-action power-dim-toggle-button', powerDim.settings.enabled && 'button-selected')}
                    aria-pressed={powerDim.settings.enabled}
                    aria-label={powerDim.settings.enabled ? 'Disable Power Dim' : 'Enable Power Dim'}
                    data-tooltip={powerDim.event.availability.available
                      ? (powerDim.settings.enabled ? 'Disable iPad Power Dim' : 'Enable iPad Power Dim')
                      : powerDimUnavailableLabel(powerDim.event.availability.reason)}
                    disabled={!powerDim.event.availability.available}
                    onClick={() => void powerDim.setEnabled(!powerDim.settings.enabled)}
                  >
                    <MoonStar size={16} />
                    <span>Power Dim</span>
                  </button>
                ) : null}
              </div>
              {platform.sidebar.showBrowserExtensionActions && (browserExtensionActions.length > 0 || macShareExtensionAction) ? (
                <div className="sidebar-extension-actions" data-sidebar-auto-width-item="group">
                  {browserExtensionActions.map((item) => (
                    <TextButton
                      key={item.browser}
                      className="browser-extension-button"
                      icon={<BrowserExtensionLogo browser={item.browser} />}
                      onClick={() => void openBrowserExtensionInstaller(item.browser)}
                      data-tooltip={`${item.installed ? browserExtensionMeta[item.browser].updateTooltip : browserExtensionMeta[item.browser].installTooltip}. Latest version: ${browserExtensionStatus?.latestVersion ?? ''}`}
                    >
                      {item.installed ? browserExtensionMeta[item.browser].updateButtonLabel : browserExtensionMeta[item.browser].installButtonLabel}
                    </TextButton>
                  ))}
                  {macShareExtensionAction ? (
                    <TextButton
                      className="browser-extension-button"
                      icon={<ShareActionIcon className="browser-extension-logo" strokeWidth={1.7} />}
                      onClick={() => void openMacShareExtensionInstaller()}
                      data-tooltip={macShareExtensionAction.available
                        ? 'Enable the Poutine macOS Share extension in System Settings.'
                        : macShareExtensionAction.reason ?? 'Package and open Poutine to install the macOS Share extension.'}
                    >
                      {macShareExtensionAction.registered ? 'Enable Mac Share' : 'Set Up Mac Share'}
                    </TextButton>
                  ) : null}
                </div>
              ) : null}
              <div className="sidebar-footer-status-row">
                <div
                  className="window-branch-badge sidebar-branch-badge"
                  data-tooltip={buildInfoTooltip(buildInfo)}
                >
                  {buildInfoLabel(buildInfo)}
                </div>
              </div>
              {showBranchBadge ? (
                <div className="window-branch-badge sidebar-branch-badge" data-tooltip={`Git branch: ${gitBranch}`}>
                  Branch · {gitBranch}
                </div>
              ) : null}
              {platform.sidebar.showMacWindowControls && advancedMode ? (
                <div className="sidebar-footer-mode-row" data-sidebar-auto-width-item="row" data-roving-row>
                  <button
                    type="button"
                    className={cx('button-base button-icon-action pin-window-button', windowPinned && 'is-pinned button-selected')}
                    aria-label={windowPinned ? sidebarFooterMeta.windowPin.pinnedAriaLabel : sidebarFooterMeta.windowPin.unpinnedAriaLabel}
                    aria-pressed={windowPinned}
                    data-tooltip={windowPinned ? sidebarFooterMeta.windowPin.pinnedTooltip : sidebarFooterMeta.windowPin.unpinnedTooltip}
                    disabled={!runtime.hostWindowControls.canSetAlwaysOnTop}
                    onClick={() => void toggleWindowPinned()}
                  >
                    <Pin size={16} />
                    <span>{windowPinned ? sidebarFooterMeta.windowPin.pinnedLabel : sidebarFooterMeta.windowPin.unpinnedLabel}</span>
                  </button>
                  <button
                    type="button"
                    className="button-base button-icon-action restart-app-button"
                    aria-label="Restart app"
                    data-tooltip="Close and reopen Poutine"
                    disabled={!runtime.hostWindowControls.canReopenApp}
                    onClick={() => void restartApp()}
                  >
                    <RotateCcw size={16} />
                    <span>Restart</span>
                  </button>
                </div>
              ) : null}
              {advancedMode ? (
                <div className="sidebar-reindex-row" data-sidebar-auto-width-item="group">
                  <TextButton
                    className={cx('reindex-button', reindexStatus.phase === 'indexing' && 'is-indexing')}
                    icon={reindexStatus.phase === 'indexing' ? <LoaderCircle /> : <RefreshActionIcon />}
                    data-tooltip={reindexButtonTooltip(sidebarFooterMeta.reindex.tooltip, reindexStatus.deltaCount)}
                    disabled={vaultPath === noVaultSelectedLabel || reindexStatus.phase === 'indexing'}
                    onClick={() => void reindexVaultAction(navActions)}
                  >
                    {reindexStatus.label}
                  </TextButton>
                </div>
              ) : null}
              {renderSidebarUtilityRows(advancedUtilityNavRows, {
                activeWorkspaceTabId,
                activeRightWorkspaceTabIds,
                openUtilityPanel,
                openEvalPanel,
                openSidebarTabMenu,
                syncConflictCount,
              })}
              <div className="usage">
                <div
                  className={cx('sidebar-vault-row', platform.sidebar.makeVaultRowNavigable && 'sidebar-vault-row-mobile')}
                  role={platform.sidebar.makeVaultRowNavigable ? 'button' : undefined}
                  tabIndex={platform.sidebar.makeVaultRowNavigable ? 0 : undefined}
                  data-testid="sidebar-vault-row"
                  data-vault-id={vaultId || undefined}
                  data-vault-path={currentVaultRecord?.path ?? (vaultPath === noVaultSelectedLabel ? '' : vaultPath)}
                  data-tooltip={currentVaultRecord?.path ?? (vaultPath === noVaultSelectedLabel ? 'No vault selected' : vaultPath)}
                  data-tooltip-variant="path"
                  onClick={platform.sidebar.makeVaultRowNavigable ? () => openUtilityPanel('settings') : undefined}
                  onKeyDown={platform.sidebar.makeVaultRowNavigable ? (e) => { if (isEnterKey(e) || e.key === ' ') openUtilityPanel('settings') } : undefined}
                >
                  <span>Vault</span>
                  {runAppCommand && !platform.sidebar.makeVaultRowNavigable && platformRuntimePolicy().vaultPicker ? (
                    <VaultSwitcher
                      vaultRegistry={vaultRegistry}
                      currentVaultId={vaultId}
                      currentVaultName={currentVaultName || (vaultPath === noVaultSelectedLabel ? '' : vaultPath.split(/[\\/]/).filter(Boolean).at(-1) ?? '')}
                      onOpenVault={(path) => { void runAppCommand({ id: 'file.openVaultPath', path }) }}
                      onChooseVault={() => { void runAppCommand('file.chooseVault') }}
                      onRevealVault={platformRuntimePolicy().vaultRevealer ? () => { void runAppCommand('file.revealVault') } : undefined}
                      mounting={mountedVaults ? {
                        mountedIds: mountedVaults.mounted.filter((vault) => !vault.primary).map((vault) => vault.vaultId),
                        onMount: (path) => { void mountedVaults.mountPath(path) },
                        onUnmount: (id) => { void mountedVaults.unmount(id) },
                        onMakePrimary: (id) => { void mountedVaults.makePrimary(id) },
                        onChooseAndMount: mountedVaults.canChooseFolder ? () => { void mountedVaults.chooseAndMount() } : undefined,
                      } : undefined}
                    />
                  ) : (
                    <span>{currentVaultName || (vaultPath === noVaultSelectedLabel ? 'No vault' : vaultPath.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Vault')}</span>
                  )}
                </div>
                {mountedVaults && !platform.sidebar.makeVaultRowNavigable ? <MountedVaultsNotice controller={mountedVaults} /> : null}
                <SyncStatusIndicator vaultPath={vaultPath} onOpen={() => openUtilityPanel('lan-sync')} />
                <OfflineIndicator />
                <div className="usage-summary">
                  <span className="usage-model-name" title={activeModelUsageLabel}>{activeModelUsageLabel}</span>
                </div>
              </div>
            </div>
          </div>
        </nav>
      </div>
    </>
  )
}

function BrowserExtensionLogo({ browser }: { browser: keyof typeof browserExtensionMeta }) {
  const Icon = browser === 'safari' ? Compass : Globe2
  return <Icon className="browser-extension-logo" strokeWidth={1.7} />
}

function renderSidebarUtilityRows(
  rows: UtilityNavItem[][],
  deps: {
    activeWorkspaceTabId: string
    activeRightWorkspaceTabIds: string[]
    openUtilityPanel: (utility: UtilityPanelType, mode?: WorkspaceOpenMode) => void
    openEvalPanel: (evalTab: TaskEvalViewerTab, filePath?: string, mode?: WorkspaceOpenMode) => void
    openSidebarTabMenu: (event: MouseEvent<HTMLElement>, label: string, onOpen: (mode: WorkspaceOpenMode) => void) => void
    syncConflictCount?: number
  },
) {
  return rows.map((row) => (
    <div className="nav-utility-row" key={row.map((item) => item.view).join(':')} data-sidebar-auto-width-item="row" data-roving-row>
      {row.map((item) => {
        const isEval = isTaskEvalNavTab(item.view)
        const conflictBadge = syncConflictBadgeCount(item.view, deps.syncConflictCount)
        return (
          <TextButton
            key={item.view}
            className={cx(conflictBadge != null && 'has-conflict-badge')}
            icon={item.icon}
            unwrappedChildren
            data-tooltip={item.label}
            onClick={() => isEval ? deps.openEvalPanel(item.view as TaskEvalViewerTab) : deps.openUtilityPanel(item.view as UtilityPanelType)}
            onContextMenu={(event) => deps.openSidebarTabMenu(event, item.label, (mode) => (
              isEval
                ? deps.openEvalPanel(item.view as TaskEvalViewerTab, undefined, mode)
                : deps.openUtilityPanel(item.view as UtilityPanelType, mode)
            ))}
          >
            <span>{item.label}</span>
            {conflictBadge != null ? (
              <span className="nav-conflict-badge" aria-label={syncConflictBadgeAccessibleText(conflictBadge)}>{conflictBadge}</span>
            ) : null}
          </TextButton>
        )
      })}
    </div>
  ))
}
