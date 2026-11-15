import type { PoutineAppCommandId } from '../platform/appCommandTypes'

/**
 * The right tab groups and their current tabs with `id` moved into a group of its own: right after
 * the group holding `sourceId` (the left group's, so first, when no right group holds it), or last
 * with no source panel (null: an open from the sidebar) or when `besideSource` is off. Each group
 * keeps its current tab; a group left empty goes.
 */
export function withFreshTabGroup(
  groups: readonly (readonly string[])[],
  activeIds: readonly string[],
  id: string,
  sourceId: string | null,
  besideSource: boolean,
): { groups: string[][]; activeIds: string[] } {
  const remaining = groups.map((group) => group.filter((tabId) => tabId !== id))
  const kept = remaining.filter((group) => group.length > 0)
  const sourceIndex = sourceId === null ? -1 : groups.findIndex((group) => group.includes(sourceId))
  const at = besideSource && sourceId !== null ? remaining.slice(0, sourceIndex + 1).filter((group) => group.length > 0).length : kept.length
  const current = new Set(activeIds)
  const keptActive = kept.map((group) => group.find((tabId) => current.has(tabId)) ?? group[0] ?? '')
  return {
    groups: [...kept.slice(0, at), [id], ...kept.slice(at)],
    activeIds: [...keptActive.slice(0, at), id, ...keptActive.slice(at)],
  }
}

export type WorkspaceTabGroupState = {
  tabIds: string[]
  activeTabId: string
}

function isSwipeableWorkspaceTabId(tabId: string) {
  return tabId !== 'utility:tabs'
}

export function swipeTargetInGroup(
  group: WorkspaceTabGroupState,
  direction: 'back' | 'forward',
  isSwipeableTab: (tabId: string) => boolean = isSwipeableWorkspaceTabId,
) {
  const tabIds = group.tabIds.filter(isSwipeableTab)
  const activeIndex = tabIds.indexOf(group.activeTabId)
  if (activeIndex < 0) return null
  const nextIndex = activeIndex + (direction === 'back' ? -1 : 1)
  return nextIndex >= 0 && nextIndex < tabIds.length ? tabIds[nextIndex] : null
}

export type WorkspaceTabCycleLayout = {
  /** Every open panel id, in open order (the left group is those in no right group). */
  panelIds: readonly string[]
  rightGroups: readonly (readonly string[])[]
  activeLeftId: string
  activeRightIds: readonly string[]
  focusedId: string
}

/** The focused tab group (with no focus, the first group) and its current tab; null with no tabs. */
function focusedTabGroup(layout: WorkspaceTabCycleLayout): { tabIds: string[]; current: string } | null {
  const open = new Set(layout.panelIds)
  const rightGroups = layout.rightGroups.map((group) => group.filter((id) => open.has(id)))
  const rightIds = new Set(rightGroups.flat())
  const groups = [
    { tabIds: layout.panelIds.filter((id) => !rightIds.has(id)), activeTabId: layout.activeLeftId },
    ...rightGroups.map((tabIds, index) => ({ tabIds, activeTabId: layout.activeRightIds[index] ?? '' })),
  ].filter((group) => group.tabIds.length > 0)
  const group = groups.find((candidate) => candidate.tabIds.includes(layout.focusedId)) ?? groups[0]
  if (!group) return null
  const current = group.tabIds.includes(layout.focusedId) ? layout.focusedId : group.activeTabId
  return { tabIds: group.tabIds, current }
}

/**
 * Control-Tab / Control-Shift-Tab: the next or previous tab of the focused tab group,
 * wrapping at its ends (an empty group is skipped; with no focus, the first group's
 * active tab is the start). Null when the group has no other tab.
 */
export function adjacentTabInFocusedGroup(layout: WorkspaceTabCycleLayout, direction: 'next' | 'previous'): string | null {
  const group = focusedTabGroup(layout)
  if (!group || group.tabIds.length < 2) return null
  const index = Math.max(0, group.tabIds.indexOf(group.current))
  const offset = direction === 'next' ? 1 : -1
  return group.tabIds[(index + offset + group.tabIds.length) % group.tabIds.length] ?? null
}

export type WorkspaceTabGroupMove = { tabId: string; rightGroups: string[][]; activeLeftId: string; activeRightIds: string[] }

/**
 * Move Tab to Next / Previous Group: the focused tab joins the group beside its own (the left group, when it has
 * tabs, comes first, then the right groups in order) and is that group's current tab. A group it empties goes; at
 * the first or last group it does nothing (null: no wrap, no new group).
 */
export function moveFocusedTabToAdjacentGroup(layout: WorkspaceTabCycleLayout, direction: 'next' | 'previous'): WorkspaceTabGroupMove | null {
  const tabId = focusedTabGroup(layout)?.current
  if (!tabId) return null
  const open = new Set(layout.panelIds)
  const rightGroups = layout.rightGroups.map((group) => group.filter((id) => open.has(id)))
  const rightIds = new Set(rightGroups.flat())
  const left = layout.panelIds.filter((id) => !rightIds.has(id))
  const hasLeft = left.length > 0
  const groups = hasLeft ? [left, ...rightGroups] : [...rightGroups]
  const from = groups.findIndex((group) => group.includes(tabId))
  const to = from + (direction === 'next' ? 1 : -1)
  if (from < 0 || to < 0 || to >= groups.length) return null
  const moved = groups.map((group, index) => index === to ? [...group, tabId] : group.filter((id) => id !== tabId))
  const leftAfter = hasLeft ? moved[0] ?? [] : []
  const nextRight = (hasLeft ? moved.slice(1) : moved).filter((group) => group.length > 0)
  const activeBefore = (group: readonly string[], previous: string) => group.includes(previous) ? previous : group[0] ?? ''
  const activeRightIds = nextRight.map((group) => {
    if (group.includes(tabId)) return tabId
    const previousIndex = rightGroups.findIndex((candidate) => candidate.some((id) => group.includes(id)))
    return activeBefore(group, layout.activeRightIds[previousIndex] ?? '')
  })
  const activeLeftId = leftAfter.includes(tabId) ? tabId : activeBefore(leftAfter, layout.activeLeftId)
  return { tabId, rightGroups: nextRight, activeLeftId, activeRightIds }
}

/** ⌘1–⌘8 go to that tab of the focused group and ⌘9 to its last (KF13). */
export const tabNumberCommandIds = ['navigate.tab1', 'navigate.tab2', 'navigate.tab3', 'navigate.tab4', 'navigate.tab5', 'navigate.tab6', 'navigate.tab7', 'navigate.tab8', 'navigate.lastTab'] as const satisfies readonly PoutineAppCommandId[]

/** ⌘1–⌘8: the focused group's tab at that position; ⌘9 (`'last'`): its last tab. Null past the end. */
export function numberedTabInFocusedGroup(layout: WorkspaceTabCycleLayout, position: number | 'last'): string | null {
  const group = focusedTabGroup(layout)
  if (!group) return null
  return (position === 'last' ? group.tabIds.at(-1) : group.tabIds[position - 1]) ?? null
}

/** ⌥⌘W: every tab of the focused group but its current one. */
export function otherTabsInFocusedGroup(layout: WorkspaceTabCycleLayout): string[] {
  const group = focusedTabGroup(layout)
  return group ? group.tabIds.filter((id) => id !== group.current) : []
}
