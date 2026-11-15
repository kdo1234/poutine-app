import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { isDesktopDeviceClass, isIPadDeviceClass, isPhoneDeviceClass, type DeviceClass } from './deviceClass'

/**
 * How many side-by-side workspace columns (tab groups) fit the workspace.
 *
 * Every sidebar destination opens in a new group. On the Mac the window is resized by the
 * user, so columns only keep `macMinWorkspaceColumnWidth`. On an iPad the screen is fixed (or a Split View / Stage Manager window), so each new
 * group squeezed every column: four sidebar taps gave four 190–250 pt columns in portrait, with
 * titles broken letter by letter and fields cut off. An iPad keeps each column at least
 * `ipadMinWorkspaceColumnWidth` wide: two columns in portrait, three in landscape, one in a
 * narrow window. The iPhone shows one panel at a time.
 */
const ipadMinWorkspaceColumnWidth = 360

/**
 * The Mac window is resizable, but without a floor five or six groups in a 1024 px window
 * left ~110–150 px per panel: list toolbars lost their More actions button, and composers,
 * calendars and tab strips broke (random UI walk, desktop seed 2). A new group opens only
 * while each column keeps this width; past it, the tab opens in the group it came from, with a notice.
 */
const macMinWorkspaceColumnWidth = 240

export function workspaceGroupCapacity(deviceClass: DeviceClass, workspaceWidth: number): number {
  if (isDesktopDeviceClass(deviceClass)) {
    if (!Number.isFinite(workspaceWidth) || workspaceWidth <= 0) return Number.POSITIVE_INFINITY
    return Math.max(1, Math.floor(workspaceWidth / macMinWorkspaceColumnWidth))
  }
  if (isPhoneDeviceClass(deviceClass)) return 1
  if (!Number.isFinite(workspaceWidth) || workspaceWidth <= 0) return 1
  return Math.max(1, Math.floor(workspaceWidth / ipadMinWorkspaceColumnWidth))
}

export type WorkspaceGroupLayout = {
  /** Whether the left (primary) group has tabs: panels not in any right group. */
  hasLeftGroup: boolean
  rightGroups: string[][]
  activeRightIds: string[]
}

/** Whether opening one more group keeps the layout within `capacity` columns. */
export function canOpenAnotherWorkspaceGroup(layout: Pick<WorkspaceGroupLayout, 'hasLeftGroup' | 'rightGroups'>, capacity: number) {
  return (layout.hasLeftGroup ? 1 : 0) + layout.rightGroups.length + 1 <= capacity
}

/**
 * Folds the columns past `capacity` into the last column that stays (the rightmost one, which
 * keeps its active tab and takes the folded tabs after its own), or into the left group when
 * only one column fits. Returns null when the layout already fits.
 */
export function foldWorkspaceGroupsToCapacity(layout: WorkspaceGroupLayout, capacity: number):
  | { rightGroups: string[][]; activeRightIds: string[]; activeLeftId?: string }
  | null {
  const leftColumns = layout.hasLeftGroup ? 1 : 0
  if (leftColumns + layout.rightGroups.length <= capacity) return null
  const keptRight = Math.max(0, capacity - leftColumns)
  // The most recently focused tab in the folded columns stays visible.
  const foldedActive = layout.activeRightIds.slice(Math.max(0, keptRight - 1)).filter(Boolean).at(-1)
  if (keptRight === 0) {
    return { rightGroups: [], activeRightIds: [], activeLeftId: foldedActive }
  }
  const head = layout.rightGroups.slice(0, keptRight - 1)
  const folded = [...new Set(layout.rightGroups.slice(keptRight - 1).flat())]
  const rightGroups = [...head, folded]
  const activeRightIds = [...layout.activeRightIds.slice(0, keptRight - 1), foldedActive ?? folded[0] ?? '']
  return { rightGroups, activeRightIds }
}

/** The workspace columns' current width (the `.workspace-tabs` element, else the window). */
export function measuredWorkspaceWidth(element: HTMLElement | null | undefined) {
  if (element && element.clientWidth > 0) return element.clientWidth
  return typeof window === 'undefined' ? 0 : window.innerWidth
}

type FoldContext = {
  deviceClass: DeviceClass
  workspaceTabsRef: MutableRefObject<HTMLElement | null>
  workspacePanelIds: string[]
  rightWorkspaceTabGroupsRef: MutableRefObject<string[][]>
  activeRightWorkspaceTabIdsRef: MutableRefObject<string[]>
  activeWorkspaceTabIdRef: MutableRefObject<string>
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
}

/** One fold pass: reads and writes the live layout through the context's refs and setters. */
function foldGroupsToCapacity(context: FoldContext) {
  const { deviceClass, workspaceTabsRef, workspacePanelIds } = context
  const rightGroups = context.rightWorkspaceTabGroupsRef.current
  const rightIds = new Set(rightGroups.flat())
  const layout = {
    hasLeftGroup: workspacePanelIds.some((id) => !rightIds.has(id)),
    rightGroups: rightGroups.filter((group) => group.some((id) => workspacePanelIds.includes(id))),
    activeRightIds: context.activeRightWorkspaceTabIdsRef.current,
  }
  const capacity = workspaceGroupCapacity(deviceClass, measuredWorkspaceWidth(workspaceTabsRef.current))
  const next = foldWorkspaceGroupsToCapacity(layout, capacity)
  if (!next) return
  context.rightWorkspaceTabGroupsRef.current = next.rightGroups
  context.activeRightWorkspaceTabIdsRef.current = next.activeRightIds
  context.setRightWorkspaceTabGroups(next.rightGroups)
  context.setActiveRightWorkspaceTabIds(next.activeRightIds)
  if (next.activeLeftId) {
    context.activeWorkspaceTabIdRef.current = next.activeLeftId
    context.setActiveWorkspaceTabId(next.activeLeftId)
  }
}

/**
 * iPad: when the workspace narrows (rotation to portrait, a Split View window, the sidebar
 * shown again) or a restored layout has more columns than fit, fold the extra columns into
 * the rightmost one. No-op on the Mac and the iPhone.
 */
export function useWorkspaceGroupCapacityFold(context: FoldContext) {
  const { deviceClass, workspaceTabsRef, workspacePanelIds } = context
  const panelKey = workspacePanelIds.join('\n')
  useEffect(() => {
    if (!isIPadDeviceClass(deviceClass)) return undefined
    const fold = () => foldGroupsToCapacity(context)
    fold()
    const element = workspaceTabsRef.current
    const observer = typeof ResizeObserver === 'function' && element ? new ResizeObserver(fold) : null
    if (observer && element) observer.observe(element)
    window.addEventListener('resize', fold)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', fold)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceClass, panelKey])
}
