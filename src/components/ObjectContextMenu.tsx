import type { MouseEventHandler, ReactNode } from 'react'
import { Archive, ArchiveRestore, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CalendarClock, CheckCircle2, ExternalLink, Flag, GitMerge, Link2, MessageSquare, Pin, PinOff, Trash2 } from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import type { DockListItemKind, DockRowMove, DockRowMoves, RowPillAction, WorkspaceOpenMode } from '../app/types'
import { MenuItem } from './FormAtoms'
import { anchoredPointRect } from './anchoredPopoverPosition'
import type { MotionPresenceState } from './motionHooks'
import { objectContextMenuItems, type ObjectContextMenuItem } from './objectContextMenuModel'
import { ActionMenu } from './ActionMenu'
import { openActionModes } from '../app/openModeForClick'
import { usePlatformUiPolicy } from '../app/platformPolicy'

export type ObjectContextMenuProps = {
  x: number
  y: number
  kind?: DockListItemKind
  kinds?: readonly DockListItemKind[]
  source?: 'chat-linked-object'
  isBulk?: boolean
  workspaceReady: boolean
  objectSaved?: boolean
  pinSaved: boolean
  allPinned: boolean
  archiveSaved?: boolean
  allArchived?: boolean
  archiveDisabled?: boolean
  archiveTooltip?: string
  chatLock?: { count: number; deviceName: string } | null
  deleteDisabled: boolean
  deleteTooltip?: string
  snoozeDisabled?: boolean
  snoozeTooltip?: string
  snoozeHidden?: boolean
  taskDone?: boolean
  taskUrgent?: boolean
  canEditInline?: boolean
  mergeEnabled?: boolean
  inSeries?: boolean
  onEditInline?: () => void
  onOpen: () => void
  onCopyLink?: () => void
  onOpenWithMode?: (mode: WorkspaceOpenMode) => void
  /** People pills of the row: one "Open <name>" entry each (a pill is not keyboard-reachable). */
  people?: { personId: string; label: string }[]
  onOpenPerson?: (personId: string) => void
  /** The row's moves (X8): Move up / Move down / Make subtask / Move out, the menu path for users without Option-arrows. */
  moves?: DockRowMoves
  /** The row's acting pills (a tag filter, Pick project): one entry each, their keyboard path. */
  pillActions?: readonly RowPillAction[]
  /** Closes the menu after a move entry ran. */
  onMoved?: () => void
  onMarkDone?: () => void
  onMarkUrgent?: () => void
  onTogglePinned: () => void
  onToggleArchived?: () => void
  onSnoozeTomorrow?: () => void
  onChat: () => void
  onMerge?: () => void
  onDelete: () => void
  onDeleteSeries?: () => void
  onMouseDown?: MouseEventHandler<HTMLDivElement>
  onClick?: MouseEventHandler<HTMLDivElement>
  motionState?: MotionPresenceState
}

function iconForObjectContextMenuItem(item: ObjectContextMenuItem) {
  switch (item.id) {
    case 'open':
    case 'open.newGroup':
    case 'open.sameGroup':
    case 'open.replace':
      return <ExternalLink size={14} />
    case 'copyLink':
      return <Link2 size={14} />
    case 'editInline':
      return <EditActionIcon size={14} />
    case 'done':
      return <CheckCircle2 size={14} />
    case 'urgent':
      return <Flag size={14} />
    case 'pin':
      return /^unpin/i.test(item.label) ? <PinOff size={14} /> : <Pin size={14} />
    case 'archive':
      return /^unarchive/i.test(item.label) ? <ArchiveRestore size={14} /> : <Archive size={14} />
    case 'snoozeTomorrow':
      return <CalendarClock size={14} />
    case 'chat':
      return <MessageSquare size={14} />
    case 'merge':
      return <GitMerge size={14} />
    case 'delete':
    case 'deleteSeries':
      return <Trash2 size={14} />
    default:
      return null
  }
}

/** The row's context-menu entry for each move (X8); Option-arrows do the same on the row. */
const rowMoveMenuLabels: Record<DockRowMove, string> = { up: 'Move up', down: 'Move down', indent: 'Make subtask', outdent: 'Move out' }
const rowMoveIcons: Record<DockRowMove, ReactNode> = {
  up: <ArrowUp size={14} />,
  down: <ArrowDown size={14} />,
  indent: <ArrowRight data-directional size={14} />,
  outdent: <ArrowLeft data-directional size={14} />,
}

export function ObjectContextMenu({
  x,
  y,
  kind = 'task',
  kinds,
  source,
  isBulk = false,
  workspaceReady,
  objectSaved,
  pinSaved,
  allPinned,
  archiveSaved,
  allArchived,
  archiveDisabled,
  archiveTooltip,
  chatLock,
  deleteDisabled,
  deleteTooltip,
  snoozeDisabled,
  snoozeTooltip,
  snoozeHidden,
  taskDone,
  taskUrgent,
  canEditInline,
  mergeEnabled,
  inSeries,
  onEditInline,
  onOpen,
  onCopyLink,
  onOpenWithMode,
  people,
  pillActions,
  onOpenPerson,
  moves,
  onMoved,
  onMarkDone,
  onMarkUrgent,
  onTogglePinned,
  onToggleArchived,
  onSnoozeTomorrow,
  onChat,
  onMerge,
  onDelete,
  onDeleteSeries,
  onMouseDown,
  onClick,
  motionState,
}: ObjectContextMenuProps) {
  const items = objectContextMenuItems({ source, isBulk, kind, kinds, workspaceReady, objectSaved, pinSaved, allPinned, archiveSaved, allArchived, archiveDisabled, archiveTooltip, chatLock, deleteDisabled, deleteTooltip, snoozeDisabled, snoozeTooltip, snoozeHidden, taskDone, taskUrgent, canEditInline, canOpenWithMode: Boolean(onOpenWithMode), mergeEnabled, inSeries, platform: usePlatformUiPolicy().isPhone ? 'phone' : 'desktop' })
  const actions: Record<ObjectContextMenuItem['id'], () => void> = {
    editInline: () => onEditInline?.(),
    open: onOpen,
    copyLink: () => onCopyLink?.(),
    'open.newGroup': () => onOpenWithMode?.(openActionModes['open.newGroup']),
    'open.sameGroup': () => onOpenWithMode?.(openActionModes['open.sameGroup']),
    'open.replace': () => onOpenWithMode?.(openActionModes['open.replace']),
    done: () => onMarkDone?.(),
    urgent: () => onMarkUrgent?.(),
    pin: onTogglePinned,
    archive: () => onToggleArchived?.(),
    snoozeTomorrow: () => onSnoozeTomorrow?.(),
    chat: onChat,
    merge: () => onMerge?.(),
    delete: onDelete,
    deleteSeries: () => onDeleteSeries?.(),
  }
  return (
    <ActionMenu
      className="chat-context-menu"
      anchorRect={anchoredPointRect(x, y)}
      placement="bottom-start"
      offset={0}
      motionState={motionState}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      {items.map((item) => (
        <MenuItem
          key={item.id}
          className={item.id === 'delete' ? 'menu-item-danger' : undefined}
          disabled={item.disabled}
          tooltip={item.tooltip}
          hint={item.hint}
          icon={iconForObjectContextMenuItem(item)}
          onClick={actions[item.id]}
        >
          {item.label}
        </MenuItem>
      ))}
      {!isBulk ? moves?.moves.map((move) => (
        <MenuItem key={`move:${move}`} disabled={!workspaceReady} icon={rowMoveIcons[move]} onClick={() => { moves.onMove(move); onMoved?.() }}>
          {rowMoveMenuLabels[move]}
        </MenuItem>
      )) : null}
      {!isBulk ? pillActions?.map((action) => (
        <MenuItem key={`pill:${action.key}`} disabled={!workspaceReady} onClick={() => { onMoved?.(); action.run() }}>
          {action.label}
        </MenuItem>
      )) : null}
      {!isBulk && onOpenPerson ? people?.map((person) => (
        <MenuItem key={`person:${person.personId}`} disabled={!workspaceReady} icon={<ExternalLink size={14} />} onClick={() => onOpenPerson(person.personId)}>
          {`Open ${person.label}`}
        </MenuItem>
      )) : null}
    </ActionMenu>
  )
}

export function SelectionContextMenu(props: ObjectContextMenuProps) {
  return <ObjectContextMenu {...props} isBulk />
}
