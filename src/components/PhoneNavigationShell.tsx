import { SyncStatusIndicator } from './SyncStatusIndicator'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { reindexVaultAction } from '../app/actions/vaultActions'
import { OfflineIndicator } from './OfflineIndicator'
import {
  ListTodo,
  LoaderCircle,
  Plus,
  Wrench,
  X,
} from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { useEffect, useRef, type CSSProperties, type MouseEvent } from 'react'
import { buildInfo, buildInfoLabel, buildInfoTooltip } from '../app/buildInfo'
import { cx } from '../app/uiText'
import { useSyncConflictCount } from '../app/syncConflictCount'
import { useSyncConflictVaults } from '../app/syncConflictVaults'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import type { MobileNavigationItem } from '../app/mobileNavigationRegistry'
import { isTaskEvalNavTab, syncConflictBadgeAccessibleText, syncConflictBadgeCount } from '../app/navRowModel'
import type { UtilityNavItem } from '../app/types'
import { iconForSidebarName, utilityRowsForMode, type SidebarIconName } from '../app/sidebarRegistry'
import { utilityPanelIcon } from '../domain/workspacePanelChrome'
import { dismissGestureSettleMs, useDismissGesture } from './useDismissGesture'
import { SoundToggleButton } from '../learn/feedback/SoundToggleButton'
import { TextButton } from './TextButton'
import type { TaskEvalViewerTab, UtilityPanelType } from '../app/types'

type SidebarItemMeta = { icon: React.ReactNode; label: string }

type Props = {
  items: MobileNavigationItem[]
  activeSection: string | undefined
  onSelectItem: (item: MobileNavigationItem) => void
  onRunAction: (action: MobileNavigationItem['action']) => void
  isOpen: boolean
  onClose: () => void
  currentVaultName: string
  gitBranch?: string | null
  activeModelUsageLabel: string
  advancedMode: boolean
  visibleUtilityNavRows: UtilityNavItem[][]
  settingsSidebarItem: SidebarItemMeta
  toggleAppMode: () => void
  navActions: ActionRegistry
  openUtilityPanel: (view: UtilityPanelType) => void
  openEvalPanel: (view: TaskEvalViewerTab) => void
  openCloseTabsMenu: (event: MouseEvent<HTMLElement>) => void
  openTabOverview: () => void
  tabOverviewDisabled: boolean
}

const phoneMenuIconProps = { size: 20, strokeWidth: 1.5 }

const phoneDrawerDismissThreshold = 72
const phoneDrawerDismissIntentThreshold = 10

export function PhoneNavigationShell({
  items, onSelectItem, onRunAction,
  isOpen, onClose,
  currentVaultName, gitBranch, activeModelUsageLabel, advancedMode,
  visibleUtilityNavRows, settingsSidebarItem,
  toggleAppMode, navActions,
  openUtilityPanel, openEvalPanel, openCloseTabsMenu, openTabOverview, tabOverviewDisabled,
}: Props) {
  const { vaultPath, workspaceReady } = useVaultSettings()
  const { reindexStatus } = useWorkspace()
  const reindexDisabled = vaultPath === noVaultSelectedLabel || reindexStatus.phase === 'indexing'
  const primaryItems = items.filter((item) => item.kind === 'objectList' && !item.advancedOnly)
  const visibleItemKeys = new Set(primaryItems.map((item) => item.activeKey))
  const dedupedUtilityNavRows = visibleUtilityNavRows
    .map((row) => row.filter((item) => !visibleItemKeys.has(item.view)))
    .filter((row) => row.length > 0)
  const basicUtilityNavRows = utilityRowsForMode(dedupedUtilityNavRows, false)
  const advancedUtilityNavRows = utilityRowsForMode(dedupedUtilityNavRows, true)
  const syncConflictCount = useSyncConflictCount(useSyncConflictVaults(vaultPath).map((vault) => vault.path))
  const navRef = useRef<HTMLElement | null>(null)
  const clearOffsetTimerRef = useRef<number | null>(null)
  const wasOpenRef = useRef(isOpen)
  const drawerDismiss = useDismissGesture<HTMLElement>({
    axis: 'x',
    direction: 'negative',
    enabled: isOpen,
    threshold: phoneDrawerDismissThreshold,
    intentThreshold: phoneDrawerDismissIntentThreshold,
    dismissFocusableRootRef: navRef,
    onDismiss: onClose,
  })
  const dragOffset = drawerDismiss.offset

  useEffect(() => {
    if (clearOffsetTimerRef.current !== null) {
      window.clearTimeout(clearOffsetTimerRef.current)
      clearOffsetTimerRef.current = null
    }
    if (isOpen) {
      if (!wasOpenRef.current) {
        drawerDismiss.resetCommittedOffset()
      }
      wasOpenRef.current = true
      return
    }
    wasOpenRef.current = false
    if (dragOffset === 0) {
      return
    }
    clearOffsetTimerRef.current = window.setTimeout(() => {
      drawerDismiss.resetCommittedOffset()
      clearOffsetTimerRef.current = null
    }, dismissGestureSettleMs)
    return () => {
      if (clearOffsetTimerRef.current !== null) {
        window.clearTimeout(clearOffsetTimerRef.current)
        clearOffsetTimerRef.current = null
      }
    }
  }, [drawerDismiss, dragOffset, isOpen])
  const navStyle = dragOffset !== 0
    ? { '--phone-menu-dismiss-offset': `${dragOffset}px` } as CSSProperties
    : undefined

  return (
    <>
      <div
        className={cx('phone-menu-backdrop', isOpen && 'phone-menu-backdrop-open')}
        aria-hidden="true"
        onClick={onClose}
      />
      <nav
        ref={navRef}
        className={cx('phone-slide-menu', isOpen && 'phone-slide-menu-open')}
        data-dragging={dragOffset !== 0 ? 'true' : undefined}
        style={navStyle}
        aria-label="Main navigation"
        aria-hidden={!isOpen}
        // Closed, the drawer is parked off screen: inert keeps its buttons out of focus
        // and VoiceOver (aria-hidden alone leaves them focusable).
        inert={!isOpen}
        {...drawerDismiss.bind}
      >
        <div className="phone-slide-menu-items">
          <div className="phone-slide-menu-utility-row">
            <TextButton
              className="phone-slide-menu-item phone-slide-menu-item-utility phone-slide-menu-item-full"
              labelClassName="phone-slide-menu-item-label"
              icon={utilityPanelIcon('tabs', 20)}
              aria-label="Show tabs"
              disabled={tabOverviewDisabled}
              onClick={() => { openTabOverview(); onClose() }}
            >
              Tabs
            </TextButton>
          </div>
          {primaryItems.map((item) => (
            <div key={item.id} className="phone-slide-menu-item-row">
              <TextButton
                className="phone-slide-menu-item phone-slide-menu-item-main"
                labelClassName="phone-slide-menu-item-label"
                icon={iconForSidebarName(item.iconName as SidebarIconName, phoneMenuIconProps) ?? <ListTodo {...phoneMenuIconProps} />}
                aria-label={item.label}
                onClick={() => { onSelectItem(item); onClose() }}
              >
                {item.label}
              </TextButton>
              {item.newAction ? (
                <button
                  type="button"
                  className="button-base button-icon-action phone-slide-menu-item-new"
                  aria-label={item.newLabel ?? `New ${item.label.replace(/s$/, '').toLowerCase()}`}
                  // A create before the vault is ready would do nothing (as the iPad sidebar's New buttons).
                  disabled={!workspaceReady}
                  onClick={() => { if (item.newAction) onRunAction(item.newAction); onClose() }}
                >
                  <Plus size={20} strokeWidth={1.5} />
                </button>
              ) : null}
            </div>
          ))}

          <div className="phone-slide-menu-utility-row">
            <TextButton
              className="phone-slide-menu-item phone-slide-menu-item-utility phone-slide-menu-item-full"
              labelClassName="phone-slide-menu-item-label"
              icon={<X strokeWidth={1.5} />}
              aria-label="Close tabs"
              onClick={(event) => { openCloseTabsMenu(event); onClose() }}
            >
              Close Tabs
            </TextButton>
          </div>

          <div className="phone-slide-menu-divider" role="separator" />
          <div className="phone-slide-menu-utility-row">
            <TextButton
              className="phone-slide-menu-item phone-slide-menu-item-utility phone-slide-menu-item-full"
              labelClassName="phone-slide-menu-item-label"
              icon={settingsSidebarItem.icon}
              aria-label={settingsSidebarItem.label}
              onClick={() => { openUtilityPanel('settings'); onClose() }}
            >
              {settingsSidebarItem.label}
            </TextButton>
          </div>
          {renderPhoneUtilityRows(basicUtilityNavRows, { openUtilityPanel, openEvalPanel, onClose, syncConflictCount })}

          <div className="phone-slide-menu-mode-row">
            <SoundToggleButton variant="phone" />
            <button
              type="button"
              className={cx('button-base button-icon-action phone-slide-menu-icon-button', advancedMode && 'phone-slide-menu-item-active button-selected')}
              aria-label={advancedMode ? 'Switch to basic mode' : 'Switch to advanced mode'}
              aria-pressed={advancedMode}
              onClick={() => toggleAppMode()}
            >
              <span className="phone-slide-menu-item-icon phone-slide-menu-mode-icon" aria-hidden="true">
                <span className="app-mode-icon"><Wrench size={20} strokeWidth={1.5} /></span>
              </span>
            </button>
          </div>
          {advancedMode ? (
            <div className="phone-slide-menu-utility-row">
              <TextButton
                className={cx('phone-slide-menu-item phone-slide-menu-item-utility phone-slide-menu-item-full', reindexStatus.phase === 'indexing' && 'is-indexing')}
                labelClassName="phone-slide-menu-item-label"
                icon={reindexStatus.phase === 'indexing' ? <LoaderCircle strokeWidth={1.5} /> : <RefreshActionIcon strokeWidth={1.5} />}
                aria-label="Rebuild Index"
                disabled={reindexDisabled}
                onClick={() => void reindexVaultAction(navActions)}
              >
                {reindexStatus.label}
              </TextButton>
            </div>
          ) : null}
          {renderPhoneUtilityRows(advancedUtilityNavRows, { openUtilityPanel, openEvalPanel, onClose, syncConflictCount })}
        </div>

        <div className="phone-slide-menu-footer phone-slide-menu-footer-info">
          <div
            className="window-branch-badge sidebar-branch-badge phone-slide-menu-footer-pill"
            data-tooltip={buildInfoTooltip(buildInfo)}
          >
            {buildInfoLabel(buildInfo)}
          </div>
          {gitBranch ? (
            <div className="window-branch-badge sidebar-branch-badge phone-slide-menu-footer-pill phone-slide-menu-footer-branch" data-tooltip={`Git branch: ${gitBranch}`}>
              Branch · {gitBranch}
            </div>
          ) : null}
          <span className="phone-slide-menu-footer-line">Vault · {currentVaultName || (vaultPath === noVaultSelectedLabel ? 'No vault' : vaultPath.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Vault')}</span>
          <SyncStatusIndicator vaultPath={vaultPath} onOpen={() => { openUtilityPanel('lan-sync'); onClose() }} />
          <OfflineIndicator />
          <span className="phone-slide-menu-footer-line phone-slide-menu-footer-model">{activeModelUsageLabel}</span>
        </div>
      </nav>
    </>
  )
}

function renderPhoneUtilityRows(
  rows: UtilityNavItem[][],
  deps: {
    openUtilityPanel: (view: UtilityPanelType) => void
    openEvalPanel: (view: TaskEvalViewerTab) => void
    onClose: () => void
    syncConflictCount?: number
  },
) {
  return rows.map((row) => (
    <div key={row.map((r) => r.view).join(':')} className="phone-slide-menu-utility-row">
      {row.map((item) => {
        const conflictBadge = syncConflictBadgeCount(item.view, deps.syncConflictCount)
        return (
          <TextButton
            key={item.view}
            className={cx('phone-slide-menu-item phone-slide-menu-item-utility', conflictBadge != null && 'has-conflict-badge')}
            icon={item.icon}
            unwrappedChildren
            onClick={() => {
              if (isTaskEvalNavTab(item.view)) deps.openEvalPanel(item.view)
              else deps.openUtilityPanel(item.view)
              deps.onClose()
            }}
          >
            <span className="phone-slide-menu-item-label">{item.label}</span>
            {conflictBadge != null ? (
              <span className="nav-conflict-badge" aria-label={syncConflictBadgeAccessibleText(conflictBadge)}>{conflictBadge}</span>
            ) : null}
          </TextButton>
        )
      })}
    </div>
  ))
}
