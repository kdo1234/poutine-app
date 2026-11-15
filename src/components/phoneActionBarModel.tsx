import type { MouseEvent, ReactNode } from 'react'
import { CalendarClock, CircleDot, FilePlus2, GitCompare, X } from 'lucide-react'
import type { ObjectKind } from '../domain/types'
import { formatLocalDate } from '../domain/dateDisplay'
import { objectKindUiLabel } from '../domain/objectKindConfig'
import { EditActionIcon, RefreshActionIcon, ShareActionIcon } from './ActionIcons'

export type PhoneOverflowMetadataItem = {
  label: string
  value: string
}

export type PhoneOverflowMetadata = {
  title: string
  items: PhoneOverflowMetadataItem[]
}

export type PhoneActionBarItem = {
  id: string
  icon: ReactNode
  systemImage: string
  label: string
  disabled?: boolean
  className?: string
  tooltip?: string
  /** `'bar'`: its own button on the (native) iPhone nav bar instead of an overflow row. */
  placement?: 'menu' | 'bar'
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
}

/**
 * Panel-specific header action (N1: the note editor's Details, view modes,
 * Extract flashcards, Share…). Rendered by `ObjectActionBar` ahead of the
 * generated object actions, in the same overflow menu.
 */
export type ObjectHeaderExtraAction = {
  id: string
  label: string
  icon: ReactNode
  /** SF Symbol for the native iPhone nav bar (used with `placement: 'bar'`). */
  systemImage: string
  disabled?: boolean
  placement?: 'menu' | 'bar'
  onClick: () => void
}

/**
 * A kind command: an action declared in `shared/poutine-rules/rules/object-actions.yaml`
 * (`actions.<id>`) and listed in a kind descriptor's `[actions] actionBar` (UI-3, KIND-2).
 * Its label, icon, order and enablement come from the rules; the panel supplies only the
 * handler and whether the command is available now, which the rules read as
 * `capabilities.<id>`.
 */
type ObjectHeaderCommand = {
  /** False when the panel can't run it now (e.g. an empty report body); default true. */
  available?: boolean
  onClick: () => void
}

/** Kind commands keyed by their object-actions.yaml action id. */
export type ObjectHeaderCommands = Readonly<Partial<Record<string, ObjectHeaderCommand>>>

/** The `capabilities.<id>` flags the rules' `enableWhen` reads for a panel's kind commands. */
export function objectHeaderCommandCapabilities(commands: ObjectHeaderCommands | undefined): Record<string, boolean> {
  return Object.fromEntries(Object.entries(commands ?? {}).map(([id, command]) => [id, command?.available !== false]))
}

/**
 * The rendered icon and native SF Symbol for an object-actions.yaml `icon` name of a kind
 * command. Add a row when a new kind command uses a new icon name.
 */
const objectActionIcons: Record<string, { render: (size: number) => ReactNode; systemImage: string }> = {
  'file-plus': { render: (size) => <FilePlus2 size={size} />, systemImage: 'doc.badge.plus' },
  'calendar-clock': { render: (size) => <CalendarClock size={size} />, systemImage: 'calendar.badge.clock' },
  'git-compare': { render: (size) => <GitCompare size={size} />, systemImage: 'square.split.2x1' },
  pencil: { render: (size) => <EditActionIcon size={size} />, systemImage: 'pencil' },
  share: { render: (size) => <ShareActionIcon size={size} />, systemImage: 'square.and.arrow.up' },
  refresh: { render: (size) => <RefreshActionIcon size={size} />, systemImage: 'arrow.clockwise' },
}

export function objectActionIcon(name: string): { render: (size: number) => ReactNode; systemImage: string } {
  return objectActionIcons[name] ?? { render: (size) => <CircleDot size={size} />, systemImage: 'circle.dotted' }
}

type PhoneActionBarItemOptions = Partial<Omit<PhoneActionBarItem, 'id' | 'icon' | 'systemImage' | 'label'>>

export function phoneActionBarItem(
  id: string,
  icon: ReactNode,
  systemImage: string,
  label: string,
  options: PhoneActionBarItemOptions = {},
): PhoneActionBarItem {
  return {
    id,
    icon,
    systemImage,
    label,
    ...options,
  }
}

export function phoneCloseActionItem(onClick: () => void, options: { iconSize?: number } = {}): PhoneActionBarItem {
  return phoneActionBarItem('close', <X size={options.iconSize ?? 18} />, 'xmark', 'Close Tab', {
    disabled: false,
    onClick,
  })
}

export function phoneObjectMetadata(kind: ObjectKind, record?: { createdAt?: string; updatedAt?: string }): PhoneOverflowMetadata {
  const items = [
    formattedMetadataDate('Updated', record?.updatedAt),
    formattedMetadataDate('Created', record?.createdAt),
  ].filter((item): item is PhoneOverflowMetadataItem => Boolean(item))
  return { title: objectKindUiLabel(kind), items }
}

export function formattedMetadataDate(label: string, value?: string): PhoneOverflowMetadataItem | null {
  const formatted = formatLocalDate(value, 'dateTime')
  return formatted ? { label, value: formatted } : null
}

/**
 * Right-side buttons the native iPhone navigation bar shows at most
 * (`PoutineRootNavigationController.poutineSetActionButtons` keeps this many).
 */
const nativeNavBarActionLimit = 3

export type NativeNavBarSplit = {
  /** Native nav-bar buttons, in order: bar actions, then More actions (`__overflow`), then Close. */
  bar: Array<{ id: string; label: string; systemImage: string; disabled?: boolean }>
  /** Rows of the ••• menu: menu actions plus any bar action that did not fit. */
  menu: PhoneActionBarItem[]
}

/**
 * Splits panel actions between the native nav bar and the ••• menu so the bar never has
 * more buttons than it shows. Close always keeps its place (the only way back from a panel),
 * then More actions if the menu has rows; bar actions take the slots that are left and the
 * rest move into the menu.
 */
export function nativeNavBarSplit(actions: PhoneActionBarItem[], limit = nativeNavBarActionLimit): NativeNavBarSplit {
  const close = actions.find((action) => action.id === 'close')
  const barActions = actions.filter((action) => action.id !== 'close' && action.placement === 'bar')
  const menuActions = actions.filter((action) => action.id !== 'close' && action.placement !== 'bar')
  const slots = Math.max(0, limit - (close ? 1 : 0))
  const fitsWithoutMenu = menuActions.length === 0 && barActions.length <= slots
  const shownBar = fitsWithoutMenu ? barActions : barActions.slice(0, Math.max(0, slots - 1))
  const movedToMenu = barActions.slice(shownBar.length)
  const menu = [...movedToMenu, ...menuActions]
  const toNative = (action: PhoneActionBarItem) => ({ id: action.id, label: action.label, systemImage: action.systemImage, ...(action.disabled ? { disabled: true } : {}) })
  return {
    bar: [
      ...shownBar.map(toNative),
      ...(menu.length > 0 ? [{ id: '__overflow', label: 'More actions', systemImage: 'ellipsis' }] : []),
      ...(close ? [{ id: close.id, label: close.label || 'Close Tab', systemImage: close.systemImage, disabled: close.disabled }] : []),
    ],
    menu,
  }
}
