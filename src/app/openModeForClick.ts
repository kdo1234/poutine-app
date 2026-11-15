import type { OpenFocusOptions, WorkspaceOpenMode } from './types'

/** A click or Enter as the open mapping reads it (a mouse event, a key event, or none). */
export type OpenClickEvent = {
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  button?: number
}

/** Where a plain click (or Enter) opens: a new group (a standing rule). */
export const plainClickOpenMode: WorkspaceOpenMode = 'new-group'

/**
 * The menu-actions registry ids of the three placements (menu-actions.yaml, surface objectOpen)
 * and the open mode each runs. Their modifier-click hints are the ids' pointer rows in the
 * shortcuts registry, which openModeForClick.test.ts holds to this mapping.
 */
export const openActionModes = {
  'open.newGroup': plainClickOpenMode,
  'open.sameGroup': 'same-group',
  'open.replace': 'replace-current',
} as const satisfies Record<string, WorkspaceOpenMode>

export type OpenActionId = keyof typeof openActionModes

/**
 * The palette's run mode for a key or click (L2130): the click mapping with no second table. The
 * palette closes on a run, so a background open (Cmd) is brought forward as the same group.
 */
export function paletteRunMode(event: OpenClickEvent): Extract<WorkspaceOpenMode, 'same-group' | 'new-group' | 'replace-current'> {
  const mode = openModeForClick(event)
  if (mode === 'replace-current') return mode
  return mode === 'new-group' ? mode : 'same-group'
}

/** The open options of an open nobody asked for by input (agent action, sync arrival, restore, background capture): keyboard focus stays where it is. */
export const programmaticOpen: OpenFocusOptions = { moveFocus: false }

/** Cmd-click and middle-click: the same group, behind the current tab (plan addendum 4, default 4). */
export const backgroundOpenMode: WorkspaceOpenMode = 'same-group-background'

/**
 * Plan addendum 4, default 1: opening something already open in a new group focuses its tab where it
 * is. A same-group, background or replace open (a modifier or a menu row) still moves it.
 */
export const focusOpenTabInPlace = true

/** Default 2: a new group goes right after the group it was opened from (false: at the far right). */
export const newGroupBesideSource = true

/**
 * The one click mapping (plan addendum 4, default 4): plain click = new group; Cmd-click (Ctrl off
 * the Mac) or middle-click = same group in the background; Cmd+Shift-click = same group, brought
 * forward; Opt-click = replace the current tab. Rows, breadcrumbs, the palette and cards all read it.
 */
export function openModeForClick(event: OpenClickEvent): WorkspaceOpenMode {
  const command = event.metaKey || event.ctrlKey
  if (command && event.shiftKey) return openActionModes['open.sameGroup']
  if (command || event.button === 1) return backgroundOpenMode
  if (event.altKey) return openActionModes['open.replace']
  return plainClickOpenMode
}
