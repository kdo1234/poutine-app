import type { DockListItemKind } from '../app/types'
import { chatContextMenuActions } from '../domain/kindData'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectActionDefinition } from '../domain/objectPanelDefinitions'
import { menuRowShortcut } from '../app/keyboardMatch'
import type { OpenActionId } from '../app/openModeForClick'
import { objectOpenMenuActions } from '../menu/objectOpen.gen'
import type { MenuPlatform } from '../menu/menuActionRegistryModel'
import { getGeneratedContextMenuActions, objectContextMenuActionIds, objectKindHasContextAction } from '../domain/ruleAdapters'

/** The context-menu action ids one dock kind offers. Chats are not an object kind. */
function contextMenuActionIdsForKind(kind: DockListItemKind): readonly string[] {
  if (kind === 'chat') return chatContextMenuActions()
  if (!isObjectKind(kind)) return ['open']
  return objectContextMenuActionIds(kind)
}

/** Ids every list contains, in the first list's order. */
export function intersectMenuActionIds(lists: readonly (readonly string[])[]): string[] {
  if (lists.length === 0) return []
  const sets = lists.map((ids) => new Set(ids))
  return (lists[0] ?? []).filter((id) => sets.every((set) => set.has(id)))
}

/**
 * Bulk menu actions are the intersection of the selected kinds (Y10). Urgent is
 * added beside Snooze when every selected kind offers it.
 */
export function bulkContextMenuActionIds(kinds: readonly DockListItemKind[]): string[] {
  const ids = intersectMenuActionIds(kinds.map((kind) => contextMenuActionIdsForKind(kind)))
  const urgent = kinds.length > 0 && kinds.every((kind) => isObjectKind(kind) && objectKindHasContextAction(kind, 'urgent'))
  if (!urgent || ids.includes('urgent')) return ids.filter((id) => id !== 'copyLink' && id !== 'deleteSeries')
  const snoozeAt = ids.indexOf('snoozeTomorrow')
  if (snoozeAt >= 0) ids.splice(snoozeAt, 0, 'urgent')
  else ids.push('urgent')
  return ids.filter((id) => id !== 'copyLink' && id !== 'deleteSeries')
}

export type ObjectContextMenuItem = {
  id:
    | 'editInline'
    | 'open'
    | 'copyLink'
    | OpenActionId
    | 'done'
    | 'urgent'
    | 'pin'
    | 'archive'
    | 'snoozeTomorrow'
    | 'chat'
    | 'merge'
    | 'delete'
    | 'deleteSeries'
  label: string
  disabled: boolean
  tooltip?: string
  /** A modifier-click hint (an open placement's pointer row in the shortcuts registry); never an aria-keyshortcuts. */
  hint?: string
}

export type ObjectContextMenuItemOptions = {
  kind?: DockListItemKind
  /** Every selected kind. A bulk menu offers only the actions they share (Y10). */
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
  /** Chats in the selection started on another device: Pin and Archive are off. `deviceName` names the one device when a single chat is selected. */
  chatLock?: { count: number; deviceName: string } | null
  deleteDisabled: boolean
  deleteTooltip?: string
  snoozeDisabled?: boolean
  snoozeTooltip?: string
  snoozeHidden?: boolean
  taskDone?: boolean
  taskUrgent?: boolean
  canEditInline?: boolean
  canOpenWithMode?: boolean
  /** The iPhone (phone) leaves out the desktop-only open placements. */
  platform?: MenuPlatform
  mergeEnabled?: boolean
  inSeries?: boolean
}

function menuItem(
  id: ObjectContextMenuItem['id'],
  label: string,
  disabled: boolean,
  tooltip?: string,
): ObjectContextMenuItem {
  return arguments.length >= 4 ? { id, label, disabled, tooltip } : { id, label, disabled }
}

function bulkMenuItem(
  id: ObjectContextMenuItem['id'],
  label: string,
  disabled: boolean,
  tooltip?: string,
): ObjectContextMenuItem[] {
  return [tooltip === undefined ? menuItem(id, label, disabled) : menuItem(id, label, disabled, tooltip)]
}

export function objectContextMenuItems({
  source,
  isBulk = false,
  kind = 'task',
  kinds,
  workspaceReady,
  objectSaved,
  pinSaved,
  allPinned,
  archiveSaved = true,
  allArchived = false,
  archiveDisabled = false,
  archiveTooltip,
  chatLock = null,
  deleteDisabled,
  deleteTooltip,
  snoozeDisabled = false,
  snoozeTooltip,
  snoozeHidden = false,
  taskDone = false,
  taskUrgent = false,
  canEditInline = false,
  canOpenWithMode = false,
  mergeEnabled = false,
  inSeries = false,
  platform = 'desktop',
}: ObjectContextMenuItemOptions): ObjectContextMenuItem[] {
  const pinLabel = allPinned ? 'Unpin' : 'Pin'
  const archiveLabel = allArchived ? 'Unarchive' : 'Archive'
  const lockTooltip = chatLock ? (isBulk ? `${chatLock.count} of these chats were started on another device.` : `Started on ${chatLock.deviceName}.`) : undefined
  if (isBulk) {
    const selected = kinds && kinds.length > 0 ? kinds : [kind]
    return bulkContextMenuActionIds(selected).flatMap((id): ObjectContextMenuItem[] => {
      if (id === 'open') return bulkMenuItem('open', 'Open', !workspaceReady)
      if (id === 'done') return taskDone ? [] : bulkMenuItem('done', 'Done', !workspaceReady)
      if (id === 'urgent') return bulkMenuItem('urgent', 'Urgent', !workspaceReady || taskUrgent)
      if (id === 'pin') {
        // Objects: pinning an unsaved row is a no-op, so Pin stays enabled. Chats have no file until saved.
        if (!selected.every((item) => item === 'chat')) return bulkMenuItem('pin', pinLabel, false)
        const pinNeedsSave = !pinSaved
        return bulkMenuItem('pin', pinLabel, !workspaceReady || pinNeedsSave || Boolean(chatLock), pinNeedsSave ? 'Save before pinning.' : lockTooltip)
      }
      if (id === 'archive') return [menuItem('archive', archiveLabel, !workspaceReady || archiveDisabled || !archiveSaved || Boolean(chatLock), archiveTooltip ?? lockTooltip)]
      if (id === 'snoozeTomorrow') return snoozeHidden ? [] : [menuItem('snoozeTomorrow', 'Snooze', !workspaceReady || snoozeDisabled, snoozeTooltip)]
      if (id === 'chat') return [menuItem('chat', 'Chat', true, 'Chat about one item at a time.')]
      if (id === 'merge') return mergeEnabled ? bulkMenuItem('merge', 'Merge', !workspaceReady) : []
      if (id === 'delete') return [menuItem('delete', 'Delete', deleteDisabled, deleteTooltip)]
      return []
    })
  }
  // An object that opens with a placement shows the registry's open rows (objectOpen surface): Open
  // is a new group, so no separate Open; the iPhone shows Open and Replace only.
  const openItems = (disabled: boolean, label = 'Open'): ObjectContextMenuItem[] => canOpenWithMode && !isBulk
    ? objectOpenMenuActions
      .filter((action) => action.platform === 'all' || action.platform === platform)
      .map((action) => ({ ...menuItem(action.id, action.label, disabled), ...menuRowShortcut('shortcut' in action ? action.shortcut : undefined) }))
    : [menuItem('open', label, disabled)]
  // KIND-2: the kind's menu items come from object-actions.yaml (`contextMenu`, or `linkedMenu`
  // for an object linked from a chat); this model renders each id's label and state.
  if (source === 'chat-linked-object') {
    if (!isObjectKind(kind)) return openItems(!workspaceReady)
    return objectContextMenuActionIds(kind, 'linkedMenu').flatMap((id): ObjectContextMenuItem[] => {
      if (id === 'editInline') return canEditInline ? [menuItem('editInline', 'Edit inline', !workspaceReady)] : []
      if (id === 'open') return openItems(!workspaceReady)
      if (id === 'copyLink') return [menuItem('copyLink', objectActionDefinition('copyLink').label, !workspaceReady)]
      if (id === 'done') return !isBulk && !taskDone ? [menuItem('done', 'Done', !workspaceReady)] : []
      if (id === 'urgent') return [menuItem('urgent', 'Urgent', !workspaceReady || taskUrgent)]
      if (id === 'delete') return [menuItem('delete', 'Delete', deleteDisabled, deleteTooltip)]
      return []
    })
  }
  if (kind === 'chat') {
    return [
      ...openItems(!workspaceReady),
      menuItem('copyLink', objectActionDefinition('copyLink').label, !workspaceReady || !pinSaved),
      menuItem('pin', pinLabel, !workspaceReady || !pinSaved || Boolean(chatLock), !pinSaved ? 'Save before pinning.' : lockTooltip),
      menuItem('archive', archiveLabel, !workspaceReady || archiveDisabled || !archiveSaved || Boolean(chatLock), archiveTooltip ?? lockTooltip),
      menuItem('chat', 'Chat', !workspaceReady || isBulk, isBulk ? 'Chat about one item at a time.' : undefined),
      menuItem('delete', 'Delete', deleteDisabled, deleteTooltip),
    ]
  }
  if (!isObjectKind(kind)) return openItems(!workspaceReady)
  const generatedActions = getGeneratedContextMenuActions(kind, {
    record: { id: (objectSaved ?? (pinSaved && archiveSaved)) ? 'saved' : '' },
    canDelete: workspaceReady && !deleteDisabled,
    capabilities: {},
    disabledReason: deleteTooltip,
  })
  const actionMeta = (id: ObjectContextMenuItem['id']) => generatedActions.find((item) => item.id === id)
  const actionState = (id: ObjectContextMenuItem['id']) => {
    const action = generatedActions.find((item) => item.id === id)
    return {
      show: action?.show ?? false,
      enabled: action?.enabled ?? false,
      disabledReason: action?.disabledReason ?? '',
    }
  }
  return generatedActions.flatMap((action): ObjectContextMenuItem[] => {
    const id = action.id as ObjectContextMenuItem['id']
    const state = actionState(id)
    if (id === 'open') return openItems(!workspaceReady || !state.enabled, actionMeta('open')?.label ?? 'Open')
    if (id === 'copyLink') return [menuItem('copyLink', actionMeta('copyLink')?.label ?? objectActionDefinition('copyLink').label, !workspaceReady || !state.enabled)]
    if (id === 'done') return !isBulk && !taskDone ? [menuItem('done', 'Done', !workspaceReady)] : []
    if (id === 'urgent') return [menuItem('urgent', 'Urgent', !workspaceReady || taskUrgent)]
    // Pin is never disabled — pinning an unsaved object is a safe no-op.
    if (id === 'pin') return [menuItem('pin', pinLabel, false)]
    if (id === 'archive') return state.show ? [menuItem('archive', archiveLabel, !workspaceReady || archiveDisabled || !state.enabled, archiveTooltip)] : []
    if (id === 'snoozeTomorrow') return state.show && !snoozeHidden ? [menuItem('snoozeTomorrow', actionMeta('snoozeTomorrow')?.label ?? 'Snooze', !workspaceReady || snoozeDisabled || !state.enabled, snoozeTooltip)] : []
    if (id === 'chat') return [menuItem('chat', actionMeta('chat')?.label ?? 'Chat', !workspaceReady || isBulk || !state.enabled, isBulk ? 'Chat about one item at a time.' : undefined)]
    if (id === 'merge') return mergeEnabled ? [menuItem('merge', 'Merge', !workspaceReady)] : []
    if (id === 'delete') return [menuItem('delete', actionMeta('delete')?.label ?? 'Delete', deleteDisabled || !state.enabled, deleteTooltip)]
    // Only a task in a series (the caller knows it from the row): one delete operation over the chain.
    if (id === 'deleteSeries') return inSeries && state.show ? [menuItem('deleteSeries', actionMeta('deleteSeries')?.label ?? 'Delete whole series', deleteDisabled || !state.enabled, deleteTooltip)] : []
    return []
  })
}
