import type { Dispatch, SetStateAction } from 'react'
import type { DockListItem, ObjectContextMenuOpenOptions, ObjectMenuOpenEvent, ObjectContextMenuState, ObjectContextMenuTarget, OpenPanelMenuState } from './types'
import { ownerPanelIdFromEventTarget } from './panelOwnership'

export interface OpenObjectContextMenuDeps {
  clearOpenPanelMenuTimer: () => void
  setOpenPanelMenu: Dispatch<SetStateAction<OpenPanelMenuState>>
  setWorkspaceTabContextMenu: (value: null) => void
  setObjectContextMenu: Dispatch<SetStateAction<ObjectContextMenuState>>
}

export function makeOpenObjectContextMenu(deps: OpenObjectContextMenuDeps) {
  return function openObjectContextMenu(event: ObjectMenuOpenEvent, item: DockListItem, options: ObjectContextMenuOpenOptions = {}) {
    if (!item.kind) return
    prepareObjectContextMenuOpen(deps, event)
    deps.setObjectContextMenu({
      ...objectContextMenuStateForItem(event, item),
      ownerPanelId: ownerPanelIdFromEventTarget(event.currentTarget) ?? item.id,
      ...(options.moves?.moves.length ? { moves: options.moves } : {}),
      ...(options.pillActions?.length ? { pillActions: options.pillActions } : {}),
    })
  }
}

function makeOpenObjectContextMenuForTargets(deps: OpenObjectContextMenuDeps) {
  return function openObjectContextMenuForTargets(
    event: ObjectMenuOpenEvent,
    item: DockListItem,
    targets: ObjectContextMenuTarget[],
    options: ObjectContextMenuOpenOptions = {},
  ) {
    if (!item.kind) return
    prepareObjectContextMenuOpen(deps, event)
    deps.setObjectContextMenu({
      ...objectContextMenuStateForItem(event, item),
      ownerPanelId: ownerPanelIdFromEventTarget(event.currentTarget) ?? item.id,
      targets,
      source: options.source,
    })
  }
}

function prepareObjectContextMenuOpen(deps: OpenObjectContextMenuDeps, event: ObjectMenuOpenEvent) {
  event.preventDefault()
  event.stopPropagation()
  deps.clearOpenPanelMenuTimer()
  deps.setOpenPanelMenu(null)
  deps.setWorkspaceTabContextMenu(null)
}

function rowPeople(item: DockListItem) {
  const people = (item.metaItems ?? []).flatMap((meta) => (meta.personId ? [{ personId: meta.personId, label: meta.label }] : []))
  return people.length > 0 ? people : undefined
}

function objectContextMenuStateForItem(event: ObjectMenuOpenEvent, item: DockListItem) {
  return {
    kind: item.kind!,
    vaultId: item.vaultId,
    id: item.id,
    title: item.title,
    saved: item.contextMenuState?.saved,
    pinned: item.contextMenuState?.pinned,
    archived: item.contextMenuState?.archived,
    startedOnDeviceId: item.contextMenuState?.startedOnDeviceId,
    startedOnDeviceName: item.contextMenuState?.startedOnDeviceName,
    x: event.clientX,
    y: event.clientY,
    onGo: item.onClick,
    people: rowPeople(item),
    onOpenWithMode: item.onOpenWithMode,
  }
}

/**
 * Convenience aggregate: builds both object context-menu openers in one call so
 * AppShell can bind its menu refs via a single statement. Text selections get the
 * native menu from main (electron/contextMenu.ts, SM1).
 */
export function makeMenuActions(deps: OpenObjectContextMenuDeps) {
  return {
    openObjectContextMenu: makeOpenObjectContextMenu(deps),
    openObjectContextMenuForTargets: makeOpenObjectContextMenuForTargets(deps),
  }
}
