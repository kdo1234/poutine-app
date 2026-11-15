import type { DragEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Archive, ArchiveRestore, CalendarClock, Copy, GitCompare, Hash, Link2, MessageSquare, MoreHorizontal, Pin, PinOff, RotateCcw, Save, Text, Trash2, Undo2 } from 'lucide-react'
import { copyObjectLink } from '../app/appShellMiscHelpers'
import { cx } from '../app/uiText'
import { useReadModel } from '../app/readModel/useReadModel'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { SharedPanelHeader } from './SharedPanelHeader'
import { sharedPanelHeaderOccupiesRow } from './sharedPanelHeaderLayout'
import { getGeneratedObjectActions } from '../domain/ruleAdapters'
import type { ObjectEditorState } from '../app/types'
import { formatLocalDate } from '../domain/dateDisplay'
import { boundedCache } from '../domain/boundedCache'
import type { ObjectKind } from '../domain/types'
import { MenuItem } from './FormAtoms'
import { closePanelActionOverflows, closePanelActionOverflowsEvent } from '../app/panelActionOverflowEvents'
import { ActionMenuSheet } from './ActionMenu'
import { useMotionPresence } from './motionHooks'
import {
  clearNativeActionButtons,
  clearNativeEllipsisButton,
  isNativeIPhone,
  onNativeActionButtonTap,
  onNativeEllipsisTap,
  setNativeActionButtons,
  setNativeEllipsisButton,
  type NativeNavBarAction,
} from '../platform/iosNativeChrome'
import { nativeNavBarSplit, objectActionIcon, objectHeaderCommandCapabilities, phoneCloseActionItem, phoneObjectMetadata, type ObjectHeaderCommands, type ObjectHeaderExtraAction, type PhoneActionBarItem, type PhoneOverflowMetadata } from './phoneActionBarModel'
import { EditActionIcon } from './ActionIcons'
import { objectOverflowMenuActions } from '../menu/objectOverflow.gen'
import { menuActionLabel, useCurrentPanelId, useCurrentPanelVaultId, useMenuActionRegistry } from '../menu/menuActionRegistryModel'

const overflowLabel = (id: (typeof objectOverflowMenuActions)[number]['id']) => menuActionLabel(objectOverflowMenuActions, id)

export type ObjectPanelTimestampRecord = {
  id?: string
  createdAt?: string
  updatedAt?: string
}

type ObjectActionBarHistory = {
  id: string
  title: string
  filePath: string
}

type ObjectActionBarIdInfo = {
  label: string
  value: string
  title: string
}

export type ObjectActionBarProps = {
  kind: ObjectKind
  workspaceReady: boolean
  saved: boolean
  record?: ObjectPanelTimestampRecord
  state?: ObjectEditorState
  onDelete?: () => void
  onClone?: () => void
  onClose?: () => void
  onSnoozeTomorrow?: () => void
  showSnooze?: boolean
  pinned?: boolean
  onTogglePinned?: () => void
  archived?: boolean
  onToggleArchived?: () => void
  objectId?: ObjectActionBarIdInfo
  history?: ObjectActionBarHistory
  raw?: { onClick: () => void }
  editHistory?: {
    canUndoField: boolean
    onUndoField?: () => void
  }
  onDiscardDraftAndReloadSavedObject?: () => void
  onSaveDraftOverLatestBase?: () => void
  onObjectIdClick?: (event: MouseEvent<HTMLButtonElement>, objectId: ObjectActionBarIdInfo) => void
  onObjectIdDragStart?: (event: DragEvent<HTMLButtonElement>, objectId: ObjectActionBarIdInfo) => void
  onHistory?: (history: ObjectActionBarHistory) => void
  onChat?: (event: MouseEvent<HTMLButtonElement>, history: ObjectActionBarHistory | undefined) => void
  /** Panel-specific actions shown first (N1). */
  extraActions?: readonly ObjectHeaderExtraAction[]
  /** Handlers for the kind commands in the kind's object-actions.yaml `actionBar` (UI-3). */
  commands?: ObjectHeaderCommands
}

type ObjectHeaderRowProps = {
  kindLabel?: ReactNode
  objectTitle?: string
  findBar?: ReactNode
  metadata?: ReactNode
  actions?: ReactNode
  rawAction?: ReactNode
  expandAction?: ReactNode
}

export type PanelBodyRole = 'scroll' | 'form' | 'list' | 'tool' | 'chat'

export type ObjectDetailPanelProps = ObjectHeaderRowProps & {
  title: string
  children: ReactNode
  /** Project location line, the first body row. Only this panel renders it. */
  location?: ReactNode
  className?: string
  bodyRole?: PanelBodyRole
  bodyClassName?: string
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void
  onFocusCapture?: () => void
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
}

export function ObjectMetadataLine({ record }: { record?: ObjectPanelTimestampRecord }) {
  if (!record?.createdAt && !record?.updatedAt) return null
  const createdLabel = formatLocalDate(record.createdAt, 'dateTime')
  const updatedLabel = formatLocalDate(record.updatedAt, 'dateTime')
  if (!createdLabel && !updatedLabel) return null
  const ariaLabel = [
    createdLabel ? `Created ${createdLabel}` : '',
    updatedLabel ? `Updated ${updatedLabel}` : '',
  ].filter(Boolean).join(', ')
  return (
    <div className="object-time-meta" aria-label={ariaLabel}>
      {createdLabel ? <time dateTime={record.createdAt} data-tooltip={`Created ${createdLabel}`}>{createdLabel}</time> : null}
      {createdLabel && updatedLabel ? <span className="object-meta-dot" aria-hidden="true">·</span> : null}
      {updatedLabel ? <time dateTime={record.updatedAt} data-tooltip={`Updated ${updatedLabel}`}>{updatedLabel}</time> : null}
    </div>
  )
}

export function AutosaveStatus({ state, saved }: { state?: ObjectEditorState; saved?: boolean }) {
  if (!state) return null
  const label = !state.valid
    ? 'Validation errors'
    : state.dirtyDraftBaseChanged
      ? 'Saved object changed'
      : state.dirty
        ? 'Unsaved changes'
        : saved === false ? 'Not saved' : 'Saved'
  return <span className={cx('autosave-status', !state.valid && 'autosave-status-error', (state.dirty || state.dirtyDraftBaseChanged) && 'autosave-status-dirty')} aria-live="polite">{label}</span>
}

/**
 * One descriptor per rendered action-bar button. Built in the canonical order
 * defined by the shared object-actions rules so object-specific actions stay
 * ordered by the same generated model, regardless of disabled state.
 */
type ActionBarButtonDescriptor = {
  id: string
  icon: (size: number) => ReactNode
  systemImage: string
  label: string
  tooltip: string
  disabled: boolean
  className?: string
  danger?: boolean
  draggable?: boolean
  srValue?: string
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
}

type ActionBarButtonOptions = Partial<Omit<ActionBarButtonDescriptor, 'id' | 'icon' | 'systemImage' | 'label'>>

function actionBarButtonDescriptor(
  id: string,
  icon: ActionBarButtonDescriptor['icon'],
  systemImage: string,
  label: string,
  options: ActionBarButtonOptions = {},
): ActionBarButtonDescriptor {
  const { tooltip = label, disabled = false, ...rest } = options
  return {
    id,
    icon,
    systemImage,
    label,
    tooltip,
    disabled,
    ...rest,
  }
}

export function ObjectActionBar({
  kind,
  workspaceReady,
  saved,
  record,
  state,
  onDelete,
  onClone,
  onClose: _onClose,
  onSnoozeTomorrow,
  showSnooze = true,
  pinned = false,
  onTogglePinned,
  archived = false,
  onToggleArchived,
  objectId,
  history,
  raw,
  editHistory,
  onDiscardDraftAndReloadSavedObject,
  onSaveDraftOverLatestBase,
  onObjectIdClick,
  onObjectIdDragStart,
  onHistory,
  onChat,
  extraActions: panelExtraActions = [],
  commands,
}: ObjectActionBarProps) {
  const platform = usePlatformUiPolicy()
  const primaryVaultId = useReadModel().primaryScope
  const vaultId = useCurrentPanelVaultId() ?? primaryVaultId
  const registry = useMenuActionRegistry()
  const panelId = useCurrentPanelId()
  // Rename is the panel's own command (registry id `rename`), shown when the panel's feature registered it.
  const renameBinding = panelId ? registry.lookup('rename', { id: panelId }) : null
  const extraActions: readonly ObjectHeaderExtraAction[] = renameBinding
    ? [{ id: 'rename', label: overflowLabel('rename'), icon: <EditActionIcon size={16} />, systemImage: 'pencil', onClick: renameBinding.run }, ...panelExtraActions]
    : panelExtraActions
  const phoneMetadata = phoneObjectMetadata(kind, record)
  const generatedActions = getGeneratedObjectActions(kind, {
    record: { id: objectId?.value ?? '', filePath: history?.filePath ?? '' },
    canDelete: workspaceReady && saved,
    capabilities: {
      undoField: editHistory?.canUndoField === true,
      ...objectHeaderCommandCapabilities(commands),
    },
    disabledReason: !saved ? 'Save before deleting.' : '',
  })
  const actionMeta = (id: string) => generatedActions.find((item) => item.id === id)
  const actionState = (id: string) => {
    const action = generatedActions.find((item) => item.id === id)
    return {
      show: action?.show ?? true,
      enabled: action?.enabled ?? true,
      disabledReason: action?.disabledReason ?? '',
    }
  }
  const idAction = actionState('id')
  const historyAction = actionState('history')
  const rawAction = actionState('raw')
  const chatAction = actionState('chat')
  const cloneAction = actionState('clone')
  const snoozeAction = actionState('snoozeTomorrow')
  const archiveAction = actionState('archive')
  const deleteAction = actionState('delete')
  const stableObjectId = objectId?.value || history?.id || record?.id
  const overflowPersistKey = stableObjectId ? `${kind}:${stableObjectId}` : undefined

  // Build one descriptor per action id this bar renders. `open` is owned by
  // the context menu, so it is skipped here even though it appears in the
  // canonical action list.
  const descriptorFor = (id: string): ActionBarButtonDescriptor | null => {
    switch (id) {
      case 'pin':
        return actionBarButtonDescriptor(
          id,
          (size) => (pinned ? <Pin size={size} /> : <PinOff size={size} />),
          pinned ? 'pin.slash' : 'pin',
          pinned ? 'Unpin' : 'Pin',
          {
            tooltip: 'Pin',
            // Pin is never disabled — pinning an unsaved object is a safe no-op.
            disabled: false,
            onClick: () => onTogglePinned?.(),
          },
        )
      case 'archive':
        return actionBarButtonDescriptor(
          id,
          (size) => (archived ? <ArchiveRestore size={size} /> : <Archive size={size} />),
          archived ? 'archivebox.fill' : 'archivebox',
          archived ? 'Unarchive' : 'Archive',
          {
            tooltip: saved ? (archived ? 'Unarchive' : 'Archive') : 'Save before archiving.',
            disabled: !workspaceReady || !saved || !onToggleArchived || !archiveAction.enabled,
            onClick: () => onToggleArchived?.(),
          },
        )
      case 'id':
        return actionBarButtonDescriptor(
          id,
          (size) => <Hash size={size} />,
          'number',
          actionMeta(id)?.label ?? 'Copy ID',
          {
            tooltip: actionMeta(id)?.label ?? 'Copy ID',
            disabled: !workspaceReady || !objectId?.value || !idAction.enabled,
            className: cx('object-id-meta', `${kind}-id-meta`),
            draggable: true,
            srValue: objectId?.value,
            onDragStart: (event) => { if (objectId) onObjectIdDragStart?.(event, objectId) },
            onClick: (event) => { if (objectId) onObjectIdClick?.(event, objectId) },
          },
        )
      case 'copyLink':
        return actionBarButtonDescriptor(
          id,
          (size) => <Link2 size={size} />,
          'link',
          actionMeta(id)?.label ?? 'Copy link to object',
          {
            tooltip: stableObjectId ? actionMeta(id)?.label ?? 'Copy link to object' : 'Save before copying a link.',
            disabled: !workspaceReady || !stableObjectId || !actionState(id).enabled,
            onClick: () => { if (stableObjectId) void copyObjectLink(stableObjectId, vaultId) },
          },
        )
      case 'history':
        return actionBarButtonDescriptor(
          id,
          (size) => <GitCompare size={size} />,
          'arrow.trianglehead.branch',
          actionMeta(id)?.label ?? 'History',
          {
            tooltip: actionMeta(id)?.label ?? 'History',
            disabled: !workspaceReady || !saved || !history?.filePath || !historyAction.enabled,
            onClick: () => { if (history) onHistory?.(history) },
          },
        )
      case 'chat':
        return actionBarButtonDescriptor(
          id,
          (size) => <MessageSquare size={size} />,
          'message',
          actionMeta(id)?.label ?? 'Chat',
          {
            tooltip: saved ? actionMeta(id)?.label ?? 'Chat' : 'Save before chatting.',
            disabled: !workspaceReady || !saved || !chatAction.enabled,
            onClick: (event) => onChat?.(event, history),
          },
        )
      case 'clone':
        return actionBarButtonDescriptor(
          id,
          (size) => <Copy size={size} />,
          'doc.on.doc',
          actionMeta(id)?.label ?? 'Clone',
          {
            tooltip: actionMeta(id)?.label ?? 'Clone',
            disabled: !workspaceReady || !onClone || !cloneAction.enabled,
            onClick: () => onClone?.(),
          },
        )
      case 'raw':
        return actionBarButtonDescriptor(
          id,
          (size) => <Text size={size} />,
          'text.alignleft',
          actionMeta(id)?.label ?? 'Raw file',
          {
            tooltip: actionMeta(id)?.label ?? 'Raw file',
            disabled: !workspaceReady || !raw || !rawAction.enabled,
            onClick: () => raw?.onClick(),
          },
        )
      case 'undoField':
        return actionBarButtonDescriptor(
          id,
          (size) => <Undo2 data-directional size={size} />,
          'arrow.uturn.backward',
          actionMeta(id)?.label ?? 'Undo field change',
          {
            tooltip: actionMeta(id)?.label ?? 'Undo field change',
            disabled: !editHistory?.canUndoField,
            onClick: () => editHistory?.onUndoField?.(),
          },
        )
      case 'discardDraftAndReload':
        if (!state?.dirtyDraftBaseChanged) return null
        return actionBarButtonDescriptor(
          id,
          (size) => <RotateCcw size={size} />,
          'arrow.counterclockwise',
          overflowLabel('discardDraftAndReload'),
          {
            tooltip: overflowLabel('discardDraftAndReload'),
            disabled: !workspaceReady || !onDiscardDraftAndReloadSavedObject,
            onClick: () => onDiscardDraftAndReloadSavedObject?.(),
          },
        )
      case 'saveDraftOverLatestBase':
        if (!state?.dirtyDraftBaseChanged) return null
        return actionBarButtonDescriptor(
          id,
          (size) => <Save size={size} />,
          'square.and.arrow.down',
          overflowLabel('saveDraftOverLatestBase'),
          {
            tooltip: overflowLabel('saveDraftOverLatestBase'),
            disabled: !workspaceReady || !state.valid || !onSaveDraftOverLatestBase,
            onClick: () => onSaveDraftOverLatestBase?.(),
          },
        )
      case 'snoozeTomorrow':
        if (!showSnooze) return null
        return actionBarButtonDescriptor(
          id,
          (size) => <CalendarClock size={size} />,
          'calendar.badge.clock',
          actionMeta(id)?.label ?? 'Snooze',
          {
            tooltip: saved ? actionMeta(id)?.label ?? 'Snooze' : 'Save before snoozing.',
            disabled: !workspaceReady || !saved || !onSnoozeTomorrow || !snoozeAction.enabled,
            onClick: () => onSnoozeTomorrow?.(),
          },
        )
      case 'delete':
        return actionBarButtonDescriptor(
          id,
          (size) => <Trash2 size={size} />,
          'trash',
          actionMeta(id)?.label ?? 'Delete',
          {
            tooltip: !saved ? 'Save before deleting.' : actionMeta(id)?.label ?? 'Delete',
            disabled: !workspaceReady || !onDelete || !saved || !deleteAction.enabled,
            className: 'panel-delete-button',
            danger: true,
            onClick: () => onDelete?.(),
          },
        )
      default: {
        // A kind command (object-actions.yaml `actions.<id>` in this kind's actionBar):
        // label, icon and enablement from the rules, handler from the panel.
        const command = commands?.[id]
        const meta = actionMeta(id)
        if (!command || !meta) return null
        const icon = objectActionIcon(meta.icon)
        return actionBarButtonDescriptor(id, icon.render, icon.systemImage, meta.label, {
          disabled: !workspaceReady || !actionState(id).enabled,
          onClick: () => command.onClick(),
        })
      }
    }
  }

  const buttons = generatedActions
    .map((action) => descriptorFor(action.id))
    .filter((descriptor): descriptor is ActionBarButtonDescriptor => descriptor !== null)
  const dirtyBaseButtons = state?.dirtyDraftBaseChanged
    ? ['discardDraftAndReload', 'saveDraftOverLatestBase']
      .map((id) => descriptorFor(id))
      .filter((descriptor): descriptor is ActionBarButtonDescriptor => descriptor !== null)
    : []

  const extraButtons: ActionBarButtonDescriptor[] = extraActions.map((action) => actionBarButtonDescriptor(
    action.id,
    () => action.icon,
    action.systemImage,
    action.label,
    { disabled: Boolean(action.disabled), onClick: () => action.onClick() },
  ))

  if (platform.objectActionsUsePhoneOverflow) {
    const phoneActions: PhoneActionBarItem[] = [
      ...extraActions.map((action) => ({
        id: action.id,
        icon: action.icon,
        systemImage: action.systemImage,
        label: action.label,
        disabled: action.disabled,
        placement: action.placement,
        onClick: () => action.onClick(),
      })),
      ...dirtyBaseButtons.map((button) => ({
        id: button.id,
        icon: button.icon(16),
        systemImage: button.systemImage,
        label: button.label,
        disabled: button.disabled,
        tooltip: button.tooltip,
        onClick: button.onClick,
      })),
      ...buttons.map((button) => ({
        id: button.id,
        icon: button.icon(16),
        systemImage: button.systemImage,
        label: button.label,
        disabled: button.disabled,
        className: button.danger ? 'phone-overflow-item-danger' : undefined,
        tooltip: button.tooltip,
        onClick: button.onClick,
      })),
      ...(_onClose ? [phoneCloseActionItem(() => _onClose())] : []),
    ]
    return <PhoneActionBar actions={phoneActions} metadata={phoneMetadata} persistKey={overflowPersistKey} />
  }

  const overflowButtons: ActionBarButtonDescriptor[] = [
    ...extraButtons,
    ...dirtyBaseButtons,
    ...buttons,
  ]

  return (
    <PhoneActionOverflow metadata={phoneMetadata} menuClassName="panel-action-overflow-menu" persistKey={overflowPersistKey}>
      {overflowButtons.map((button) => (
        <PhoneOverflowItem
          key={button.id}
          icon={button.icon(16)}
          label={button.label}
          disabled={button.disabled}
          className={button.danger ? 'phone-overflow-item-danger' : undefined}
          tooltip={button.tooltip}
          draggable={button.draggable}
          srValue={button.srValue}
          onDragStart={button.onDragStart}
          onClick={button.onClick}
          actionId={button.id}
        />
      ))}
    </PhoneActionOverflow>
  )
}

export function PhoneActionBar({ actions, metadata, persistKey }: { actions: PhoneActionBarItem[]; metadata?: PhoneOverflowMetadata; persistKey?: string }) {
  const native = isNativeIPhone()
  const [nativeMenuOpen, setNativeMenuOpen] = useState(() => phoneActionOverflowInitialState(persistKey))
  const actionsRef = useRef(actions)
  useEffect(() => {
    actionsRef.current = actions
  }, [actions])
  const barActions = actions.filter((action) => action.id !== 'close' && action.placement === 'bar')
  // The native nav bar has room for a few buttons; Close always keeps its place and
  // surplus bar actions move into the ••• menu (nativeNavBarSplit).
  const nativeSplit = nativeNavBarSplit(actions)
  const secondaryActions = native ? nativeSplit.menu : actions.filter((action) => action.id !== 'close' && action.placement !== 'bar')
  const nativeActions: NativeNavBarAction[] = nativeSplit.bar
  const actionSignature = JSON.stringify(nativeActions)
  const setNativeOpen = (next: boolean | ((current: boolean) => boolean)) => {
    setNativeMenuOpen((current) => {
      const value = typeof next === 'function' ? next(current) : next
      if (persistKey) phoneActionOverflowOpenState.set(persistKey, value)
      return value
    })
  }
  const closeNativeOpenNow = () => {
    flushSync(() => setNativeOpen(false))
  }

  useEffect(() => {
    function handleClose() {
      closeNativeOpenNow()
    }
    window.addEventListener(closePanelActionOverflowsEvent, handleClose)
    return () => window.removeEventListener(closePanelActionOverflowsEvent, handleClose)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!native || nativeActions.length === 0) return
    setNativeActionButtons(nativeActions)
    const unsubscribe = onNativeActionButtonTap((id) => {
      if (id === '__overflow') {
        // Like UIKit menus: opening the ••• menu closes the keyboard, which would otherwise
        // hide the menu's lower rows (and keep the note's formatting pill over them).
        const active = document.activeElement
        if (active instanceof HTMLElement && active !== document.body) active.blur()
        setNativeOpen((current) => !current)
        return
      }
      const action = actionsRef.current.find((item) => item.id === id)
      if (!action || action.disabled) return
      closeNativeOpenNow()
      action.onClick?.(undefined as unknown as MouseEvent<HTMLButtonElement>)
    })
    return () => {
      unsubscribe()
      clearNativeActionButtons()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, actionSignature])

  useEffect(() => {
    if (!nativeMenuOpen) return
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null
      if (target instanceof Element && target.closest('.phone-action-overflow-menu')) return
      setNativeOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeMenuOpen])

  const nativeMenuPresence = useMotionPresence(nativeMenuOpen && secondaryActions.length > 0)
  if (actions.length === 0) return null

  if (native) {
    return (
      <div className="phone-action-overflow" aria-hidden={!nativeMenuOpen}>
        {nativeMenuPresence.render ? (
          <ActionMenuSheet active={nativeMenuOpen} onEscape={() => setNativeOpen(false)} className="phone-action-overflow-menu motion-sheet" data-motion-state={nativeMenuPresence.state} aria-hidden={nativeMenuPresence.state === 'exiting'}>
            {secondaryActions.map((action) => (
              <PhoneOverflowItem
                key={action.id}
                icon={action.icon}
                label={action.label}
                disabled={action.disabled}
                className={action.className}
                tooltip={action.tooltip}
                onClick={(event) => {
                  action.onClick?.(event)
                }}
              />
            ))}
            {metadata ? <PhoneOverflowMetadataBlock metadata={metadata} /> : null}
          </ActionMenuSheet>
        ) : null}
      </div>
    )
  }

  return (
    <div className="phone-action-bar" role="group" aria-label="Panel actions">
      {barActions.map((action) => (
        <button
          key={action.id}
          type="button"
          className="button-base button-icon-action phone-action-bar-button"
          aria-label={action.label}
          disabled={action.disabled}
          onClick={action.onClick}
        >
          {action.icon}
        </button>
      ))}
      {secondaryActions.length > 0 ? (
        <PhoneActionOverflow metadata={metadata} persistKey={persistKey}>
          {secondaryActions.map((action) => (
            <PhoneOverflowItem
              key={action.id}
              icon={action.icon}
              label={action.label}
              disabled={action.disabled}
              className={action.className}
              tooltip={action.tooltip}
              onClick={action.onClick}
            />
          ))}
        </PhoneActionOverflow>
      ) : null}
    </div>
  )
}

// Y13: keyed by object, so only the 200 most recent panels keep their open state.
const phoneActionOverflowOpenState = boundedCache<string, boolean>(200)

function phoneActionOverflowInitialState(persistKey: string | undefined) {
  return persistKey ? phoneActionOverflowOpenState.get(persistKey) === true : false
}

/** "..." overflow menu button + dropdown for iPhone action bar items. */
export function PhoneActionOverflow({ children, metadata, menuClassName, persistKey }: { children: ReactNode; metadata?: PhoneOverflowMetadata; menuClassName?: string; persistKey?: string }) {
  const [open, setOpenState] = useState(() => phoneActionOverflowInitialState(persistKey))
  const ref = useRef<HTMLDivElement>(null)
  const native = isNativeIPhone()
  const setOpen = useCallback((next: boolean | ((current: boolean) => boolean)) => {
    setOpenState((current) => {
      const value = typeof next === 'function' ? next(current) : next
      if (persistKey) phoneActionOverflowOpenState.set(persistKey, value)
      return value
    })
  }, [persistKey])

  useEffect(() => {
    function handleClose() {
      flushSync(() => setOpen(false))
    }
    window.addEventListener(closePanelActionOverflowsEvent, handleClose)
    return () => window.removeEventListener(closePanelActionOverflowsEvent, handleClose)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // On native iPhone: register the right bar button and route taps to open/close the dropdown.
  useEffect(() => {
    if (!native) return
    setNativeEllipsisButton()
    const unsub = onNativeEllipsisTap(() => setOpen((v) => !v))
    return () => {
      clearNativeEllipsisButton()
      unsub()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!open) return
    function handlePointerDown(event: PointerEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [open, setOpen])
  const menuPresence = useMotionPresence(open)

  return (
    <div ref={ref} className="phone-action-overflow">
      {!native ? (
        <button
          type="button"
          className="button-base button-icon-action panel-raw-button phone-action-overflow-trigger"
          aria-label="More actions"
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpen((v) => !v)}
        >
          <MoreHorizontal size={16} />
        </button>
      ) : null}
      {menuPresence.render ? (
        // The menu owner's sheet: the menu layer puts focus on the first item, moves it with the
        // arrow keys, closes on Escape and gives focus back to the button (KF9, Z3).
        <ActionMenuSheet
          active={open}
          onEscape={() => setOpen(false)}
          className={cx('phone-action-overflow-menu motion-popover', menuClassName)}
          data-motion-state={menuPresence.state}
          aria-hidden={menuPresence.state === 'exiting'}
          onClickCapture={() => flushSync(() => setOpen(false))}
        >
          {children}
          {metadata ? <PhoneOverflowMetadataBlock metadata={metadata} /> : null}
        </ActionMenuSheet>
      ) : null}
    </div>
  )
}

function PhoneOverflowMetadataBlock({ metadata }: { metadata: PhoneOverflowMetadata }) {
  return (
    <div className="phone-overflow-metadata" role="presentation">
      <div className="phone-overflow-metadata-title">{metadata.title}</div>
      {metadata.items.map((item) => (
        <div className="phone-overflow-metadata-row" key={`${item.label}:${item.value}`}>
          <span className="phone-overflow-metadata-label">{item.label}</span>
          <span className="phone-overflow-metadata-value">{item.value}</span>
        </div>
      ))}
    </div>
  )
}

export type PhoneOverflowItemProps = {
  icon: ReactNode
  label: string
  disabled?: boolean
  className?: string
  tooltip?: string
  draggable?: boolean
  srValue?: string
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  /** The row's registry action id (M1), on the row as `data-action-id`. */
  actionId?: string
}

export function PhoneOverflowItem({ icon, label, disabled, className, tooltip, draggable, srValue, onDragStart, onClick, actionId }: PhoneOverflowItemProps) {
  return (
    <MenuItem
      bare
      className={cx('phone-overflow-item', className)}
      disabled={disabled}
      // FR79: a disabled row says why (e.g. a person tasks still refer to); an enabled row's tooltip is only its label.
      tooltip={disabled ? tooltip : undefined}
      aria-label={label}
      data-action-id={actionId}
      draggable={draggable}
      onDragStart={onDragStart}
      onClick={(event) => {
        closePanelActionOverflows()
        onClick?.(event)
      }}
    >
      <span className="phone-overflow-item-icon" aria-hidden="true">{icon}</span>
      <span className="phone-overflow-item-label">{label}</span>
      {srValue ? <span className="sr-only">{srValue}</span> : null}
    </MenuItem>
  )
}

function objectPanelPhoneTitle(kindLabel: ReactNode | undefined, objectTitle: string): string {
  const kindStr = typeof kindLabel === 'string' ? kindLabel : undefined
  return [kindStr, objectTitle].filter(Boolean).join(' · ')
}

export function ObjectDetailPanel({
  title,
  children,
  location,
  className,
  bodyRole = 'scroll',
  bodyClassName,
  kindLabel,
  findBar,
  metadata,
  actions,
  rawAction,
  expandAction,
  onContextMenu,
  onFocusCapture,
  onPointerDown,
}: ObjectDetailPanelProps) {
  const platform = usePlatformUiPolicy()
  const panelActions = actions ?? expandAction
  const headerSlots = { title: objectPanelPhoneTitle(kindLabel, title), findBar, actions: panelActions }
  const hasHeader = sharedPanelHeaderOccupiesRow(platform.objectHeaderMode, headerSlots)
  void metadata
  void rawAction
  return (
    <section className={cx('workspace-panel-card', !hasHeader && 'workspace-panel-card-no-header', className)} aria-label={title} onContextMenu={onContextMenu} onFocusCapture={onFocusCapture} onPointerDown={onPointerDown}>
      <SharedPanelHeader {...headerSlots} />
      <div className={cx('panel-body', 'screen-scroll', `screen-scroll-${bodyRole}`, `panel-body-${bodyRole}`, bodyClassName)}>{location}{children}</div>
    </section>
  )
}
