import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type DragEvent, type KeyboardEvent, type MouseEvent, type MutableRefObject, type PointerEvent, type ReactNode, type SetStateAction, type TouchEvent } from 'react'
import { panelScrollMemoryRef } from '../app/panelScrollMemory'
import { flushSync } from 'react-dom'
import { X } from 'lucide-react'
import { cx } from '../app/uiText'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { uniqueInOrder } from '../domain/references'
import { minWorkspaceGroupShare, normalizeWorkspaceGroupShares } from '../app/appState'
import { isTextEntryActivationTarget } from '../app/panelFocusEvents'
import { AssistantChatTabTitle, PhoneChatNavTitle } from './lazyChatChrome'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { flipActiveClassName, useFlipLayout, useMotionPresenceValue } from './motionHooks'
import { PanelTabTrigger } from './PanelTabs'
import { WorkspacePanelOutlet, type WorkspacePanelOutletDeps } from './WorkspacePanelOutlet'
import { PhoneActionBar } from './ObjectDetailPanel'
import { SharedPanelHeader } from './SharedPanelHeader'
import type { WorkspacePanel, WorkspaceSection, WorkspaceTabContextMenu, WorkspaceTabDropMode, WorkspaceTabDropTarget, WorkspaceTabGroup } from '../app/types'
import { panelOwnsPhoneActionBar } from '../app/workspacePanelFilters'
import type { PanelSwipePreview } from '../app/panelSwipePreview'
import { debugPhoneSwipe } from '../app/phoneSwipeDiagnostics'
import { swipeTargetInGroup } from '../app/workspaceTabGroups'
import { ActionMenu } from './ActionMenu'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { closePanelsAction } from '../app/panelLifecycle'
import { menuActionEntries, useMenuActionRegistry } from '../menu/menuActionRegistryModel'
import { tabMenuActions } from '../menu/tab.gen'

const IPAD_EXPANDED_PANEL_SWIPE_TOP_ZONE_PX = 96
const IPAD_EXPANDED_PANEL_SWIPE_MIN_DELTA_Y = 72
const IPAD_EXPANDED_PANEL_SWIPE_MAX_DELTA_X = 96
const IPAD_TAB_TOUCH_DRAG_ARM_MS = 180
const IPAD_TAB_CONTEXT_MENU_MS = 650
const IPAD_TAB_PANEL_SWIPE_MIN_DELTA_X = 72
const IPAD_TAB_PANEL_SWIPE_MAX_DELTA_Y = 56

/** One h1 per visible tabpanel (split view is two). The tab already shows the title, so this heading is for the headings rotor, not a second title row (A11-9). */
function WorkspacePanelHeading({
  panel,
  titleFor,
}: {
  panel: WorkspacePanel
  titleFor: (panel: WorkspacePanel) => string | undefined
}) {
  const title = panel.type === 'chat' ? <AssistantChatTabTitle chatId={panel.chatId} /> : titleFor(panel)
  if (title == null || title === '') return null
  // Focusable by script only: Esc in the panel's editor lands here (KF17), and Tab goes on into the panel header.
  return <h1 className="sr-only workspace-panel-heading" tabIndex={-1}>{title}</h1>
}
const PANEL_SWIPE_PREVIEW_MAX_OFFSET_PX = 96

type WorkspaceTabInsertionPreview = { group: WorkspaceTabGroup; tabId: string; mode: 'before' | 'after' }
type WorkspaceTabEdgeInsertionPreview = { group: WorkspaceTabGroup; groupIndex: number; edge: 'left' | 'right' }
type PanelMotionDirection = 'forward' | 'back' | 'replace'
type PanelTabSwipeGesture = {
  touchIdentifier: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  activeTab: string
  group: WorkspaceTabGroup
  groupIndex: number
  tabIds: string[]
  handled: boolean
}
type PanelSwipeTouchList = TouchList | TouchEvent<HTMLElement>['touches']

/** A tab's close button, drawn in the layer over the strip (outside `role="tablist"`, A11-1). */
type WorkspaceTabCloseButton = { tabId: string; label?: string; onClose: () => void }

type TabEdge = { right: number; top: number; height: number }

/** The widest close button (the iPad's 44 pt target); a tab whose end is nearer the strip's start is scrolled out. */
const tabCloseMaxSize = 44

/** Each tab's trailing edge inside the list's visible box, for the close layer over it. */
function tabEdges(list: HTMLElement): Record<string, TabEdge> {
  const box = list.getBoundingClientRect()
  const edges: Record<string, TabEdge> = {}
  for (const tab of list.querySelectorAll<HTMLElement>('[data-tab-id]')) {
    const rect = tab.getBoundingClientRect()
    edges[tab.dataset.tabId ?? ''] = { right: rect.right - box.left, top: rect.top - box.top, height: rect.height }
  }
  return edges
}

type ScrollerMetrics = {
  clientWidth: number
  offsetLeft: number
  offsetTop: number
  scrollLeft: number
  scrollWidth: number
  trackWidth: number
  edges: Record<string, TabEdge>
}

function sameScrollerMetrics(left: ScrollerMetrics, right: ScrollerMetrics) {
  const leftKeys = Object.keys(left.edges)
  if (leftKeys.length !== Object.keys(right.edges).length) return false
  const sameEdges = leftKeys.every((id) => {
    const a = left.edges[id]
    const b = right.edges[id]
    return a !== undefined && b !== undefined && a.right === b.right && a.top === b.top && a.height === b.height
  })
  return sameEdges && left.clientWidth === right.clientWidth && left.offsetLeft === right.offsetLeft && left.offsetTop === right.offsetTop
    && left.scrollLeft === right.scrollLeft && left.scrollWidth === right.scrollWidth && left.trackWidth === right.trackWidth
}

/** Tab and panel ids come from the tab id and the group, never an index into the strip (D1). */
function workspaceTabElementId(tabId: string) {
  return `workspace-tab-${tabId}`
}

function workspaceTabPanelElementId(group: WorkspaceTabGroup, groupIndex: number) {
  return `workspace-tabpanel-${group}-${group === 'right' ? groupIndex : 0}`
}

function WorkspaceTabScroller({
  ariaLabel,
  children,
  closeButtons,
  tabCount,
}: {
  ariaLabel: string
  children: ReactNode
  closeButtons: readonly WorkspaceTabCloseButton[]
  tabCount: number
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const measureFrameRef = useRef<number | null>(null)
  const [metrics, setMetrics] = useState<ScrollerMetrics>({
    clientWidth: 0,
    offsetLeft: 0,
    offsetTop: 0,
    scrollLeft: 0,
    scrollWidth: 0,
    trackWidth: 0,
    edges: {},
  })

  const updateMetrics = useCallback(() => {
    const list = listRef.current
    const track = trackRef.current
    if (!list) return
    const next = {
      clientWidth: list.clientWidth,
      offsetLeft: list.offsetLeft,
      offsetTop: list.offsetTop,
      scrollLeft: list.scrollLeft,
      scrollWidth: list.scrollWidth,
      trackWidth: track?.clientWidth ?? list.clientWidth,
      edges: tabEdges(list),
    }
    setMetrics((previous) => sameScrollerMetrics(previous, next) ? previous : next)
  }, [])

  // Scroll, resize and a tab's own motion arrive outside React's events; committing them at once
  // keeps the close layer on the tabs in the frame they move, not one frame behind.
  const updateMetricsNow = useCallback(() => flushSync(updateMetrics), [updateMetrics])

  // A tab that slides or resizes (the FLIP of useFlipLayout when the active tab or the order
  // changes) is followed while its transition runs: measured as the FLIP class lands (a mutation
  // record, before the next paint) and then every frame until no tab carries it. At rest nothing
  // is measured.
  const followFrameRef = useRef<number | null>(null)
  const followTabMotion = useCallback(() => {
    const sliding = () => Boolean(listRef.current?.querySelector(`.${flipActiveClassName}`))
    if (followFrameRef.current !== null || !sliding()) return
    updateMetricsNow()
    const step = () => {
      followFrameRef.current = null
      updateMetricsNow()
      if (sliding()) followFrameRef.current = window.requestAnimationFrame(step)
    }
    followFrameRef.current = window.requestAnimationFrame(step)
  }, [updateMetricsNow])

  const scheduleMetricsUpdate = useCallback(() => {
    if (measureFrameRef.current !== null) window.cancelAnimationFrame(measureFrameRef.current)
    measureFrameRef.current = window.requestAnimationFrame(() => {
      measureFrameRef.current = window.requestAnimationFrame(() => {
        measureFrameRef.current = null
        updateMetrics()
      })
    })
  }, [updateMetrics])

  useEffect(() => {
    updateMetrics()
    const list = listRef.current
    const track = trackRef.current
    if (!list) return
    list.addEventListener('scroll', updateMetricsNow, { passive: true })
    const flipWatcher = typeof MutationObserver === 'function' ? new MutationObserver(followTabMotion) : null
    flipWatcher?.observe(list, { subtree: true, attributes: true, attributeFilter: ['class'] })
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(updateMetricsNow) : null
    resizeObserver?.observe(list)
    if (track) resizeObserver?.observe(track)
    window.addEventListener('resize', updateMetricsNow)
    return () => {
      for (const frame of [measureFrameRef, followFrameRef]) {
        if (frame.current !== null) window.cancelAnimationFrame(frame.current)
        frame.current = null
      }
      list.removeEventListener('scroll', updateMetricsNow)
      flipWatcher?.disconnect()
      resizeObserver?.disconnect()
      window.removeEventListener('resize', updateMetricsNow)
    }
  }, [followTabMotion, updateMetrics, updateMetricsNow])

  useEffect(() => {
    scheduleMetricsUpdate()
  }, [children, scheduleMetricsUpdate])

  // A tab sizes to its title, so its edge moves when its title, the font or a sibling changes, none of
  // which resizes the strip itself. Each tab is observed, so its close button follows in that frame.
  const tabIds = closeButtons.map((button) => button.tabId).join('\n')
  useEffect(() => {
    const list = listRef.current
    if (!list || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(updateMetricsNow)
    for (const tab of list.querySelectorAll('[data-tab-id]')) observer.observe(tab)
    return () => observer.disconnect()
  }, [tabIds, updateMetricsNow])

  // A tab that opens or closes gets its close button placed before paint.
  const closeTabIds = closeButtons.map((button) => button.tabId).join('\n')
  useLayoutEffect(() => {
    updateMetrics()
  }, [closeTabIds, updateMetrics])

  const maxScroll = Math.max(0, metrics.scrollWidth - metrics.clientWidth)
  const isOverflowing = maxScroll > 1
  const trackWidth = Math.max(1, metrics.trackWidth)
  const thumbWidth = isOverflowing
    ? Math.max(32, Math.min(trackWidth, (metrics.clientWidth / Math.max(metrics.scrollWidth, 1)) * trackWidth))
    : trackWidth
  const maxThumbTravel = Math.max(1, trackWidth - thumbWidth)
  const thumbLeft = maxScroll > 0 ? (metrics.scrollLeft / maxScroll) * maxThumbTravel : 0

  const scrollToTrackPosition = (clientX: number) => {
    const list = listRef.current
    const track = trackRef.current
    if (!list || !track || maxScroll <= 0) return
    const rect = track.getBoundingClientRect()
    const localX = Math.max(0, Math.min(clientX - rect.left - thumbWidth / 2, maxThumbTravel))
    list.scrollLeft = (localX / maxThumbTravel) * maxScroll
    updateMetrics()
  }

  const beginThumbDrag = (event: PointerEvent<HTMLDivElement>) => {
    const list = listRef.current
    if (!list || maxScroll <= 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const startX = event.clientX
    const startScrollLeft = list.scrollLeft

    const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
      moveEvent.preventDefault()
      const deltaX = moveEvent.clientX - startX
      list.scrollLeft = startScrollLeft + (deltaX / maxThumbTravel) * maxScroll
      updateMetrics()
    }
    const finishPointerDrag = () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finishPointerDrag)
      window.removeEventListener('pointercancel', finishPointerDrag)
    }
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finishPointerDrag)
    window.addEventListener('pointercancel', finishPointerDrag)
  }

  const onTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.workspace-tab-scrollbar-thumb')) return
    event.preventDefault()
    event.stopPropagation()
    scrollToTrackPosition(event.clientX)
  }

  const onTrackKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = listRef.current
    if (!list || maxScroll <= 0) return
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      list.scrollLeft = Math.max(0, list.scrollLeft - 48)
      updateMetrics()
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      list.scrollLeft = Math.min(maxScroll, list.scrollLeft + 48)
      updateMetrics()
    } else if (event.key === 'Home') {
      event.preventDefault()
      list.scrollLeft = 0
      updateMetrics()
    } else if (event.key === 'End') {
      event.preventDefault()
      list.scrollLeft = maxScroll
      updateMetrics()
    }
  }

  return (
    <div
      className="workspace-tab-scroll-host"
      data-fit-tabs={tabCount <= 3 ? 'true' : undefined}
      onPointerEnter={scheduleMetricsUpdate}
      onMouseEnter={scheduleMetricsUpdate}
      onFocusCapture={scheduleMetricsUpdate}
    >
      <div ref={listRef} className="workspace-tab-list" role="tablist" aria-label={ariaLabel} onPointerEnter={scheduleMetricsUpdate} onMouseEnter={scheduleMetricsUpdate}>
        {children}
      </div>
      {/* APG tabs with close buttons: the close buttons sit in a layer over the strip, out of
          the tablist and out of the Tab order; Delete/Backspace, ⌘W and the menu close by keyboard. */}
      <div
        className="workspace-tab-close-layer"
        style={{ left: metrics.offsetLeft, top: metrics.offsetTop }}
      >
        {closeButtons.map((button) => {
          const edge = metrics.edges[button.tabId]
          // A tab scrolled past either end of the strip hides its close button with it.
          const shown = edge && (metrics.clientWidth === 0 || (edge.right <= metrics.clientWidth + 0.5 && edge.right >= tabCloseMaxSize))
          return (
            <button
              key={button.tabId}
              type="button"
              tabIndex={-1}
              className="button-base button-icon-inline button-subtle button-x workspace-tab-close"
              data-close-tab-id={button.tabId}
              aria-label={button.label ? `Close tab ${button.label}` : 'Close Tab'}
              draggable={false}
              style={shown ? { left: `calc(${edge.right}px - var(--workspace-tab-close-size))`, top: edge.top, height: edge.height } : { visibility: 'hidden' }}
              onTouchEnd={(event) => {
                event.preventDefault()
                event.stopPropagation()
                button.onClose()
              }}
              onClick={(event) => {
                event.stopPropagation()
                button.onClose()
              }}
            >
              <X />
            </button>
          )
        })}
      </div>
      {isOverflowing ? (
        <div className="workspace-tab-scrollbar">
          <div
            ref={trackRef}
            className="workspace-tab-scrollbar-track"
            role="scrollbar"
            aria-label={`${ariaLabel} scroll`}
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={Math.round(maxScroll)}
            aria-valuenow={Math.round(metrics.scrollLeft)}
            tabIndex={0}
            onKeyDown={onTrackKeyDown}
            onPointerDown={onTrackPointerDown}
          >
            <div
              className="workspace-tab-scrollbar-thumb"
              style={{
                width: `${thumbWidth}px`,
                transform: `translateX(${thumbLeft}px)`,
              }}
              onPointerDown={beginThumbDrag}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}

export interface WorkspaceTabsDeps {
  focusedWorkspacePanelId: string
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  activePhonePanelId?: string
  workspacePanels: WorkspacePanel[]
  rightWorkspaceTabGroups: string[][]
  workspaceGroupShares: number[]
  workspaceSplitPercent: number
  draggedWorkspaceTabId: string
  tabDropPreviewGroup: WorkspaceTabGroup | ''
  expandedWorkspacePanelId: string
  workspaceTabContextMenu: WorkspaceTabContextMenu
  phoneSwipePreview?: PanelSwipePreview | null
  suppressPhonePanelMotionForId?: string
  setRightWorkspaceTabGroups: Dispatch<SetStateAction<string[][]>>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
  setActiveRightWorkspaceTabIds: Dispatch<SetStateAction<string[]>>
  setWorkspaceTabContextMenu: Dispatch<SetStateAction<WorkspaceTabContextMenu>>
  setDraggedWorkspaceTabId: Dispatch<SetStateAction<string>>
  setTabDropPreviewGroup: Dispatch<SetStateAction<WorkspaceTabGroup | ''>>
  setExpandedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setFocusedWorkspacePanelId: (id: string) => void
  setActiveWorkspaceSection: (section: WorkspaceSection) => void
  setObjectContextMenu: (value: null) => void
  workspaceTabsRef: MutableRefObject<HTMLElement | null>
  workspaceTabGroupsRef: MutableRefObject<HTMLDivElement | null>
  workspaceTabPointerDragRef: MutableRefObject<{ tabId: string; startX: number; startY: number; dragging: boolean } | null>
  suppressNextTabClickRef: MutableRefObject<string>
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  workspacePanelTooltip: (panel: WorkspacePanel) => string | undefined
  workspacePanelIcon: (panel: WorkspacePanel) => ReactNode
  /** The registry the workspace's one tab-closing owner registered `panel.close-many` on (`makeCloseWorkspacePanels`, UI-2): saves, discards and lays out. */
  panelActions: ActionRegistry
  workspacePanelOutletDeps: WorkspacePanelOutletDeps
  beginWorkspaceSplitResize: (event: PointerEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) => void
  beginWorkspaceSplitMouseResize: (event: MouseEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) => void
  beginWorkspaceSplitTouchResize: (event: TouchEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) => void
  hydrateTaskEvalPanel: (panel: WorkspacePanel | undefined) => void | Promise<void>
}

/** `emptyState` renders in the main pane when no tabs are open (e.g. the no-vault first-run CTA). */
export function WorkspaceTabs({ deps, emptyState }: { deps: WorkspaceTabsDeps; emptyState?: ReactNode }): ReactNode {
  const platform = usePlatformUiPolicy()
  const menuActionRegistry = useMenuActionRegistry()
  const tabLongPressTimerRef = useRef<number | null>(null)
  const tabLongPressGestureRef = useRef<{ tabId: string; group: WorkspaceTabGroup; identifier: number; x: number; y: number } | null>(null)
  const tabLongPressOpenedTouchRef = useRef<number | null>(null)
  const tabTouchDragArmTimerRef = useRef<number | null>(null)
  const suppressNextWorkspaceTabsClickRef = useRef(false)
  const expandedPanelSwipeGestureRef = useRef<{ startX: number; startY: number } | null>(null)
  const panelTabSwipeGestureRef = useRef<PanelTabSwipeGesture | null>(null)
  const panelTabSwipeWindowCleanupRef = useRef<(() => void) | null>(null)
  const previousPhoneActivePanelIdRef = useRef('')
  const [tabDropInsertionPreview, setTabDropInsertionPreview] = useState<WorkspaceTabInsertionPreview | null>(null)
  const [tabDropEdgeInsertionPreview, setTabDropEdgeInsertionPreview] = useState<WorkspaceTabEdgeInsertionPreview | null>(null)
  const [touchDragArmedTabId, setTouchDragArmedTabId] = useState('')
  const [phonePanelMotionDirection, setPhonePanelMotionDirection] = useState<PanelMotionDirection>('replace')
  const [tabletPanelMotionDirection, setTabletPanelMotionDirection] = useState<PanelMotionDirection>('replace')
  const [tabletSwipePreview, setTabletSwipePreview] = useState<PanelSwipePreview | null>(null)
  const {
    focusedWorkspacePanelId, activeRightWorkspaceTabIds, activeWorkspaceTabId, activePhonePanelId, workspacePanels,
    rightWorkspaceTabGroups, workspaceGroupShares, workspaceSplitPercent, draggedWorkspaceTabId,
    tabDropPreviewGroup, expandedWorkspacePanelId, workspaceTabContextMenu,
    phoneSwipePreview, suppressPhonePanelMotionForId,
    setRightWorkspaceTabGroups, setWorkspacePanels, setActiveWorkspaceTabId, setActiveRightWorkspaceTabIds,
    setWorkspaceTabContextMenu, setDraggedWorkspaceTabId, setTabDropPreviewGroup, setFocusedWorkspacePanelId,
    setExpandedWorkspacePanelId, setActiveWorkspaceSection, setObjectContextMenu,
    workspaceTabsRef, workspaceTabGroupsRef, workspaceTabPointerDragRef, suppressNextTabClickRef,
    workspacePanelTitle, workspacePanelTooltip, workspacePanelIcon, panelActions,
    workspacePanelOutletDeps,
    beginWorkspaceSplitResize, beginWorkspaceSplitMouseResize, beginWorkspaceSplitTouchResize,
    hydrateTaskEvalPanel,
  } = deps
  const tabContextMenuPresence = useMotionPresenceValue(workspaceTabContextMenu)
  const phoneActiveId = activePhonePanelId || focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
  const workspaceMotionSignature = [
    workspacePanels.map((panel) => panel.id).join('|'),
    rightWorkspaceTabGroups.map((group) => group.join(',')).join('|'),
    activeWorkspaceTabId,
    activeRightWorkspaceTabIds.join('|'),
    expandedWorkspacePanelId,
    workspaceGroupShares.join('|'),
    workspaceSplitPercent,
    phoneActiveId,
  ]
  useFlipLayout(workspaceTabsRef, workspaceMotionSignature, {
    selector: '[data-motion-key]',
    disabled: Boolean(draggedWorkspaceTabId),
  })
  useEffect(() => {
    if (platform.workspaceTabsMode !== 'phone-single-panel') return
    const previous = previousPhoneActivePanelIdRef.current
    if (!phoneActiveId || previous === phoneActiveId) {
      previousPhoneActivePanelIdRef.current = phoneActiveId
      return
    }
    let disposed = false
    if (suppressPhonePanelMotionForId === phoneActiveId) {
      previousPhoneActivePanelIdRef.current = phoneActiveId
      queueMicrotask(() => {
        if (!disposed) setPhonePanelMotionDirection('replace')
      })
      return () => { disposed = true }
    }
    const previousIndex = workspacePanels.findIndex((panel) => panel.id === previous)
    const nextIndex = workspacePanels.findIndex((panel) => panel.id === phoneActiveId)
    const nextDirection: PanelMotionDirection = previousIndex >= 0 && nextIndex >= 0
      ? nextIndex > previousIndex ? 'forward' : 'back'
      : 'replace'
    previousPhoneActivePanelIdRef.current = phoneActiveId
    queueMicrotask(() => {
      if (!disposed) setPhonePanelMotionDirection(nextDirection)
    })
    return () => { disposed = true }
  }, [phoneActiveId, platform.workspaceTabsMode, suppressPhonePanelMotionForId, workspacePanels])
  useEffect(() => {
    if (platform.workspaceTabsMode !== 'phone-single-panel') return
    const renderedPanel = workspacePanels.find((panel) => panel.id === phoneActiveId) ?? workspacePanels[0]
    debugPhoneSwipe('workspace_tabs_phone_render', {
      phoneActiveId,
      activePhonePanelId,
      focusedWorkspacePanelId,
      activeRightWorkspaceTabIds,
      activeWorkspaceTabId,
      renderedPanelId: renderedPanel?.id ?? '',
      renderedPanelType: renderedPanel?.type ?? '',
      phoneSwipePreview,
      workspacePanelIds: workspacePanels.map((panel) => panel.id),
    })
  }, [activePhonePanelId, activeRightWorkspaceTabIds, activeWorkspaceTabId, focusedWorkspacePanelId, phoneActiveId, phoneSwipePreview, platform.workspaceTabsMode, workspacePanels])
  useEffect(() => () => {
    panelTabSwipeWindowCleanupRef.current?.()
  }, [])
    // iPhone: single full-screen panel, no tab strips, groups, or multi-column layout.
    // The active panel fills the entire workspace area; navigation is via the slide-out menu.
    if (platform.workspaceTabsMode === 'phone-single-panel') {
      // On iPhone we show only one panel at a time. Resolve the active panel using
      // the same priority chain as the rest of the code: focused > right-group active > left active.
      // This correctly handles any navigation mode (same-group or new-group) without breaking.
      const activePanel = workspacePanels.find((p) => p.id === phoneActiveId) ?? workspacePanels[0]
      const panelToRender = activePanel
      const previewPanel = phoneSwipePreview?.targetPanelId
        ? workspacePanels.find((panel) => panel.id === phoneSwipePreview.targetPanelId)
        : undefined
      const activePanelOwnsPhoneActions = panelToRender ? panelOwnsPhoneActionBar(panelToRender) : false
      return (
        <section className="workspace-tabs workspace-tabs-phone" aria-label="Workspace panel" ref={workspaceTabsRef} data-phone-panel-motion={suppressPhonePanelMotionForId === phoneActiveId ? 'none' : phonePanelMotionDirection}>
          {panelToRender?.type === 'chat' ? <PhoneChatNavTitle chatId={panelToRender.chatId} /> : null}
          {panelToRender ? (
            <div
              className="workspace-tab-panel motion-phone-panel"
              data-panel-id={panelToRender.id}
              tabIndex={-1}
              ref={panelScrollMemoryRef(panelToRender.id)}
              data-motion-key={`phone-panel:${panelToRender.id}`}
              data-panel-swipe-active={phoneSwipePreview ? 'true' : undefined}
              data-panel-swipe-direction={phoneSwipePreview?.direction}
              key={panelToRender.id}
              style={phoneSwipePreview ? { '--panel-swipe-offset': `${phoneSwipePreview.offset}px` } as CSSProperties : undefined}
            >
              {previewPanel ? (
                <div className="panel-swipe-preview" aria-hidden="true">
                  <WorkspacePanelOutlet panel={previewPanel} deps={workspacePanelOutletDeps} />
                </div>
              ) : null}
              <div className="panel-swipe-current">
                {panelToRender ? <WorkspacePanelHeading panel={panelToRender} titleFor={workspacePanelTitle} /> : null}
                {activePanel && platform.isNativePhoneChrome && !activePanelOwnsPhoneActions ? (
                  <SharedPanelHeader actions={<PhoneActionBar actions={[{
                    id: 'close',
                    icon: <X />,
                    systemImage: 'xmark',
                    label: 'Close Tab',
                    onClick: () => closePanelsAction(panelActions, [activePanel.id]),
                  }]} />} />
                ) : null}
                <WorkspacePanelOutlet panel={panelToRender} deps={workspacePanelOutletDeps} />
              </div>
            </div>
          ) : (
            <section className={cx('workspace-home-panel', !emptyState && 'workspace-home-chat')} aria-label="Workspace empty">
              {emptyState}
            </section>
          )}
        </section>
      )
    }

    const tabs = workspacePanels.map((panel) => ({
        id: panel.id,
        title: panel.type === 'chat' ? <AssistantChatTabTitle chatId={panel.chatId} /> : workspacePanelTitle(panel),
        tooltip: workspacePanelTooltip(panel),
        closeLabel: workspacePanelTitle(panel),
        icon: workspacePanelIcon(panel),
        close: () => closePanelsAction(panelActions, [panel.id]),
      }))
    const tabIds = new Set(tabs.map((tab) => tab.id))
    const rightGroups = rightWorkspaceTabGroups
      .map((group) => uniqueInOrder(group).filter((id) => tabIds.has(id)))
      .filter((group) => group.length > 0)
    const rightIds = rightGroups.flat()
    const rightIdSet = new Set(rightIds)
    const leftTabs = tabs.filter((tab) => !rightIdSet.has(tab.id))
    const rightTabGroups = rightGroups.map((group) => group
      .map((id) => tabs.find((tab) => tab.id === id))
      .filter((tab): tab is typeof tabs[number] => Boolean(tab)))
    const leftActiveTab = leftTabs.some((tab) => tab.id === activeWorkspaceTabId) ? activeWorkspaceTabId : leftTabs[0]?.id ?? ''
    const tabGroups = [
      ...(leftTabs.length > 0 ? [{ tabs: leftTabs, activeTab: leftActiveTab, group: 'left' as const, label: 'Left workspace tab group' }] : []),
      ...rightTabGroups.map((groupTabs, index) => ({
        tabs: groupTabs,
        activeTab: groupTabs.some((tab) => tab.id === activeRightWorkspaceTabIds[index]) ? activeRightWorkspaceTabIds[index] ?? '' : groupTabs[0]?.id ?? '',
        group: 'right' as const,
        label: index === rightTabGroups.length - 1 ? 'Right workspace tab group' : `Workspace tab group ${index + (leftTabs.length > 0 ? 2 : 1)}`,
        targetIndex: index,
      })),
    ]
    const activeGroupShares = normalizeWorkspaceGroupShares(workspaceGroupShares, tabGroups.length, workspaceSplitPercent)
    const groupColumns = tabGroups.length > 1
      ? activeGroupShares.map((share) => `minmax(0, ${share}fr)`).join(' ')
      : 'minmax(0, 1fr)'

    const closeTabIds = (ids: string[]) => {
      if (ids.length === 0) return
      closePanelsAction(panelActions, ids)
      setDraggedWorkspaceTabId('')
      setTabDropPreviewGroup('')
      setTabDropInsertionPreview(null)
      setTabDropEdgeInsertionPreview(null)
    }

    const closeTabsToSide = (tabId: string, side: 'left' | 'right', groupTabs: typeof tabs) => {
      const tabIndex = groupTabs.findIndex((tab) => tab.id === tabId)
      if (tabIndex < 0) return
      const closingTabs = side === 'left' ? groupTabs.slice(0, tabIndex) : groupTabs.slice(tabIndex + 1)
      closeTabIds(closingTabs.map((tab) => tab.id))
    }

    const closeOtherTabsInGroup = (tabId: string, groupTabs: typeof tabs) => {
      closeTabIds(groupTabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id))
    }

    const closeAllTabsInGroup = (groupTabs: typeof tabs) => {
      closeTabIds(groupTabs.map((tab) => tab.id))
    }

    const closeAllTabs = () => {
      closeTabIds(tabs.map((tab) => tab.id))
    }

    const removeTabFromRightGroups = (tabIdToRemove: string) => rightGroups
      .map((ids) => ids.filter((id) => id !== tabIdToRemove))
      .filter((ids) => ids.length > 0)

    const rightGroupsAfterMovingToGroup = (tabIdToMove: string, targetIndex?: number, mode: WorkspaceTabDropMode = 'merge') => {
      const sourceGroupIndex = rightGroups.findIndex((ids) => ids.includes(tabIdToMove))
      const sourceGroupWillBeRemoved = sourceGroupIndex >= 0 && (rightGroups[sourceGroupIndex]?.length ?? 0) <= 1
      const withoutTab = removeTabFromRightGroups(tabIdToMove)
      const rawTargetIndex = typeof targetIndex === 'number'
        ? mode === 'after' ? targetIndex + 1 : targetIndex
        : undefined
      const adjustedTargetIndex = typeof rawTargetIndex === 'number' && sourceGroupWillBeRemoved && sourceGroupIndex < rawTargetIndex
        ? rawTargetIndex - 1
        : rawTargetIndex
      const insertAt = typeof adjustedTargetIndex === 'number'
        ? Math.max(0, Math.min(adjustedTargetIndex, withoutTab.length))
        : withoutTab.length
      const next = withoutTab.map((ids) => [...ids])
      if (mode === 'merge' && typeof adjustedTargetIndex === 'number' && next[insertAt]) next[insertAt] = uniqueInOrder([...next[insertAt], tabIdToMove])
      else next.splice(insertAt, 0, [tabIdToMove])
      return next
    }

    const rightGroupsAfterMovingNextToTab = (tabIdToMove: string, targetTabId: string, position: 'before' | 'after') => {
      const withoutTab = removeTabFromRightGroups(tabIdToMove)
      return withoutTab.map((ids) => {
        const targetIndex = ids.indexOf(targetTabId)
        if (targetIndex < 0) return [...ids]
        const next = [...ids]
        next.splice(position === 'after' ? targetIndex + 1 : targetIndex, 0, tabIdToMove)
        return uniqueInOrder(next)
      })
    }

    const activeRightIdsForGroups = (groups: string[][], current: string[], movedTabId: string) => groups.map((ids, index) => ids.includes(movedTabId) ? movedTabId : ids.includes(current[index] ?? '') ? current[index] ?? '' : ids[0] ?? '')

    const moveTabToGroup = (tabId: string, group: WorkspaceTabGroup, targetIndex?: number, mode: WorkspaceTabDropMode = 'merge') => {
      if (!tabIds.has(tabId)) return
      if (group === 'right') {
        const nextGroups = rightGroupsAfterMovingToGroup(tabId, targetIndex, mode)
        setRightWorkspaceTabGroups(nextGroups)
        setActiveRightWorkspaceTabIds(activeRightIdsForGroups(nextGroups, activeRightWorkspaceTabIds, tabId))
        if (activeWorkspaceTabId === tabId) setActiveWorkspaceTabId(leftTabs.find((tab) => tab.id !== tabId)?.id ?? '')
        return
      }
      const nextGroups = removeTabFromRightGroups(tabId)
      setRightWorkspaceTabGroups(nextGroups)
      setActiveRightWorkspaceTabIds(activeRightIdsForGroups(nextGroups, activeRightWorkspaceTabIds, tabId))
      setActiveWorkspaceTabId(tabId)
    }

    const moveTabNextToTab = (tabId: string, targetTabId: string, group: WorkspaceTabGroup, position: 'before' | 'after') => {
      if (!tabIds.has(tabId) || !tabIds.has(targetTabId) || tabId === targetTabId) return
      if (group === 'right') {
        const nextGroups = rightGroupsAfterMovingNextToTab(tabId, targetTabId, position)
        setRightWorkspaceTabGroups(nextGroups)
        setActiveRightWorkspaceTabIds(activeRightIdsForGroups(nextGroups, activeRightWorkspaceTabIds, tabId))
        if (activeWorkspaceTabId === tabId) setActiveWorkspaceTabId(leftTabs.find((tab) => tab.id !== tabId)?.id ?? '')
        return
      }

      const nextGroups = removeTabFromRightGroups(tabId)
      setRightWorkspaceTabGroups(nextGroups)
      setActiveRightWorkspaceTabIds(activeRightIdsForGroups(nextGroups, activeRightWorkspaceTabIds, tabId))
      setWorkspacePanels((current) => {
        const movingPanel = current.find((panel) => panel.id === tabId)
        if (!movingPanel) return current
        const withoutTab = current.filter((panel) => panel.id !== tabId)
        const targetIndex = withoutTab.findIndex((panel) => panel.id === targetTabId)
        if (targetIndex < 0) return current
        const next = [...withoutTab]
        next.splice(position === 'after' ? targetIndex + 1 : targetIndex, 0, movingPanel)
        return next
      })
      setActiveWorkspaceTabId(tabId)
    }

    const moveTabToTarget = (tabId: string, target: WorkspaceTabDropTarget) => {
      if (target.tabId && target.mode && target.mode !== 'merge') {
        moveTabNextToTab(tabId, target.tabId, target.group, target.mode)
        return
      }
      moveTabToGroup(tabId, target.group, target.index, target.mode)
    }

    const targetGroupIndex = (target: WorkspaceTabDropTarget) => target.group === 'right' ? target.index ?? 0 : 0

    const groupElementForTarget = (target: WorkspaceTabDropTarget) => {
      const groupIndex = targetGroupIndex(target)
      return workspaceTabGroupsRef.current?.querySelector<HTMLElement>(`.workspace-tab-group[data-workspace-group="${target.group}"][data-workspace-group-index="${groupIndex}"]`) ?? null
    }

    const insertionPreviewForTarget = (target: WorkspaceTabDropTarget, draggingTabId?: string): { tab: WorkspaceTabInsertionPreview | null; edge: WorkspaceTabEdgeInsertionPreview | null } | null => {
      if (!target.tabId || target.tabId === draggingTabId || target.mode !== 'before' && target.mode !== 'after') return null
      const groupElement = groupElementForTarget(target)
      const tabElement = Array.from(groupElement?.querySelectorAll<HTMLElement>('.workspace-tab') ?? [])
        .find((element) => element.dataset.tabId === target.tabId)
      const tabList = groupElement?.querySelector<HTMLElement>('.workspace-tab-list')
      if (!tabElement || !tabList) return { tab: { group: target.group, tabId: target.tabId, mode: target.mode }, edge: null }
      const tabRect = tabElement.getBoundingClientRect()
      const listRect = tabList.getBoundingClientRect()
      if (listRect.width <= 0) return { tab: { group: target.group, tabId: target.tabId, mode: target.mode }, edge: null }
      const insertionX = target.mode === 'before' ? tabRect.left : tabRect.right
      if (insertionX < listRect.left) return { tab: null, edge: { group: target.group, groupIndex: targetGroupIndex(target), edge: 'left' } }
      if (insertionX > listRect.right) return { tab: null, edge: { group: target.group, groupIndex: targetGroupIndex(target), edge: 'right' } }
      return { tab: { group: target.group, tabId: target.tabId, mode: target.mode }, edge: null }
    }

    const previewTabDropTarget = (target: WorkspaceTabDropTarget, draggingTabId?: string) => {
      const preview = insertionPreviewForTarget(target, draggingTabId)
      setTabDropPreviewGroup(target.group)
      setTabDropInsertionPreview(preview?.tab ?? null)
      setTabDropEdgeInsertionPreview(preview?.edge ?? null)
    }

    const clearTabDropPreview = () => {
      clearTabTouchDragArm()
      setDraggedWorkspaceTabId('')
      setTabDropPreviewGroup('')
      setTabDropInsertionPreview(null)
      setTabDropEdgeInsertionPreview(null)
    }

    const moveTabToOwnGroup = (tabId: string, group: WorkspaceTabGroup, groupTabs: typeof tabs, groupIndex: number) => {
      if (groupTabs.length <= 1) return
      if (group === 'right') moveTabToGroup(tabId, 'right', groupIndex, 'after')
      else moveTabToGroup(tabId, 'right', rightGroups.length > 0 ? 0 : undefined, rightGroups.length > 0 ? 'before' : 'merge')
      setWorkspaceTabContextMenu(null)
    }

    const dropTab = (event: DragEvent<HTMLElement>, target?: WorkspaceTabDropTarget) => {
      event.preventDefault()
      const tabId = event.dataTransfer.getData('application/x-poutine-tab') || draggedWorkspaceTabId
      if (!tabId) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const fallbackGroup = event.clientX > bounds.left + bounds.width / 2 ? 'right' : 'left'
      moveTabToTarget(tabId, target ?? { group: fallbackGroup })
      clearTabDropPreview()
    }

    const previewDropTarget = (event: DragEvent<HTMLElement>, group?: WorkspaceTabGroup) => {
      if (!draggedWorkspaceTabId) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const targetGroup = group ?? (event.clientX > bounds.left + bounds.width / 2 ? 'right' : 'left')
      setTabDropPreviewGroup(targetGroup)
      setTabDropInsertionPreview(null)
      setTabDropEdgeInsertionPreview(null)
    }

    const rightGroupDropMode = (rect: DOMRect, x: number, groupIndex: number): WorkspaceTabDropMode => {
      if (rect.width <= 0) return 'merge'
      const localX = x - rect.left
      if (groupIndex <= 0 && localX < rect.width * 0.25) return 'merge'
      if (localX < rect.width * 0.25) return 'before'
      if (localX > rect.width * 0.75) return 'after'
      return 'merge'
    }

    const dropTargetForElement = (element: HTMLElement | null | undefined, x: number): WorkspaceTabDropTarget | null => {
      const tab = element?.closest<HTMLElement>('.workspace-tab')
      const tabId = tab?.dataset.tabId
      const tabGroup = tab?.dataset.tabGroup
      if (tab && tabId && (tabGroup === 'left' || tabGroup === 'right')) {
        const groupElement = tab.closest<HTMLElement>('.workspace-tab-group')
        const index = Number(groupElement?.dataset.workspaceGroupIndex)
        const rect = tab.getBoundingClientRect()
        const mode: WorkspaceTabDropMode = x > rect.left + rect.width / 2 ? 'after' : 'before'
        return { group: tabGroup, tabId, mode, ...(Number.isFinite(index) ? { index } : {}) }
      }
      const group = element?.dataset.workspaceGroup
      if (rightGroups.length > 0 && (group === 'left' || group === 'right')) {
        const index = Number(element?.dataset.workspaceGroupIndex)
        const rect = element?.getBoundingClientRect()
        let mode: WorkspaceTabDropMode = 'merge'
        if (group === 'right' && rect && rect.width > 0) {
          mode = rightGroupDropMode(rect, x, Number.isFinite(index) ? index : 0)
        }
        return { group, ...(Number.isFinite(index) ? { index } : {}), mode }
      }
      return null
    }

    const dropTargetFromGroupRects = (x: number): WorkspaceTabDropTarget | null => {
      const groups = Array.from(workspaceTabGroupsRef.current?.querySelectorAll<HTMLElement>('.workspace-tab-group') ?? [])
      if (groups.length === 0) return null
      const rankedGroups = groups
        .map((element) => {
          const rect = element.getBoundingClientRect()
          const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
          return { element, rect, distance }
        })
        .sort((left, right) => left.distance - right.distance)
      const target = rankedGroups[0]
      if (!target) return null
      const fallback = dropTargetForElement(target.element, x)
      if (!fallback) return null
      if (fallback.group !== 'right' || target.rect.width <= 0) return fallback
      const mode = rightGroupDropMode(target.rect, x, fallback.index ?? 0)
      return { ...fallback, mode }
    }

    const dropTargetFromTabRects = (x: number, y: number, draggingTabId?: string): WorkspaceTabDropTarget | null => {
      const groups = Array.from(workspaceTabGroupsRef.current?.querySelectorAll<HTMLElement>('.workspace-tab-group') ?? [])
      for (const groupElement of groups) {
        const group = groupElement.dataset.workspaceGroup
        if (group !== 'left' && group !== 'right') continue
        const groupIndex = Number(groupElement.dataset.workspaceGroupIndex)
        const groupRect = groupElement.getBoundingClientRect()
        if (y < groupRect.top || y > groupRect.bottom || x < groupRect.left || x > groupRect.right) continue
        const tabElements = Array.from(groupElement.querySelectorAll<HTMLElement>('.workspace-tab'))
          .filter((tab) => tab.dataset.tabId && tab.dataset.tabId !== draggingTabId)
          .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left)
        if (tabElements.length === 0) {
          return { group, ...(Number.isFinite(groupIndex) ? { index: groupIndex } : {}), mode: 'merge' }
        }
        const tabRects = tabElements.map((tab) => ({ tab, rect: tab.getBoundingClientRect() }))
        const verticallyAlignedTabs = tabRects.filter(({ rect }) => y >= rect.top - 16 && y <= rect.bottom + 16)
        const candidates = verticallyAlignedTabs.length > 0 ? verticallyAlignedTabs : tabRects
        const first = candidates[0]
        const last = candidates.at(-1)
        if (first && x < first.rect.left) {
          return { group, tabId: first.tab.dataset.tabId, mode: 'before', ...(Number.isFinite(groupIndex) ? { index: groupIndex } : {}) }
        }
        for (const { tab, rect } of candidates) {
          if (x < rect.left + rect.width / 2) {
            return { group, tabId: tab.dataset.tabId, mode: 'before', ...(Number.isFinite(groupIndex) ? { index: groupIndex } : {}) }
          }
        }
        if (last) {
          return { group, tabId: last.tab.dataset.tabId, mode: 'after', ...(Number.isFinite(groupIndex) ? { index: groupIndex } : {}) }
        }
        return { group, ...(Number.isFinite(groupIndex) ? { index: groupIndex } : {}), mode: 'merge' }
      }
      return null
    }

    const dropTargetFromPoint = (x: number, y: number, draggingTabId?: string): WorkspaceTabDropTarget => {
      const rectTabTarget = dropTargetFromTabRects(x, y, draggingTabId)
      if (rectTabTarget) return rectTabTarget
      const element = typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(x, y)?.closest<HTMLElement>('.workspace-tab, .workspace-tab-group')
        : null
      const elementTarget = dropTargetForElement(element, x)
      if (elementTarget) return elementTarget
      const rectTarget = dropTargetFromGroupRects(x)
      if (rectTarget) return rectTarget
      const bounds = workspaceTabsRef.current?.getBoundingClientRect()
      if (!bounds) return { group: 'left' }
      return { group: x > bounds.left + bounds.width / 2 ? 'right' : 'left' }
    }

    const explicitDropTargetForGroup = (event: DragEvent<HTMLElement>, group: WorkspaceTabGroup, groupIndex: number): WorkspaceTabDropTarget => {
      if (rightGroups.length === 0 && group === 'left') {
        const bounds = workspaceTabsRef.current?.getBoundingClientRect()
        if (bounds && event.clientX > bounds.left + bounds.width / 2) return { group: 'right', mode: 'after' }
      }
      const bounds = event.currentTarget.getBoundingClientRect()
      const mode: WorkspaceTabDropMode = group === 'right' && bounds.width > 0
        ? rightGroupDropMode(bounds, event.clientX, groupIndex)
        : 'merge'
      return { group, index: groupIndex, mode }
    }

    const clearTabLongPress = () => {
      if (tabLongPressTimerRef.current !== null) {
        window.clearTimeout(tabLongPressTimerRef.current)
        tabLongPressTimerRef.current = null
      }
      tabLongPressGestureRef.current = null
    }

    const clearTabTouchDragArm = () => {
      if (tabTouchDragArmTimerRef.current !== null) {
        window.clearTimeout(tabTouchDragArmTimerRef.current)
        tabTouchDragArmTimerRef.current = null
      }
      setTouchDragArmedTabId('')
    }

    const openWorkspaceTabContextMenu = (tabId: string, group: WorkspaceTabGroup, x: number, y: number) => {
      clearTabTouchDragArm()
      setDraggedWorkspaceTabId('')
      setTabDropPreviewGroup('')
      setTabDropInsertionPreview(null)
      setTabDropEdgeInsertionPreview(null)
      setObjectContextMenu(null)
      setWorkspaceTabContextMenu({ tabId, group, x, y })
    }

    const beginTabLongPress = (event: TouchEvent<HTMLElement>, tabId: string, group: WorkspaceTabGroup) => {
      if (!platform.supportsWorkspaceTabLongPressMenu || event.touches.length !== 1 || workspaceTabPointerDragRef.current) return
      const touch = event.touches[0]
      if (!touch) return
      clearTabLongPress()
      tabLongPressGestureRef.current = {
        tabId,
        group,
        identifier: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
      }
      tabLongPressTimerRef.current = window.setTimeout(() => {
        const gesture = tabLongPressGestureRef.current
        if (!gesture) return
        tabLongPressTimerRef.current = null
        tabLongPressGestureRef.current = null
        workspaceTabPointerDragRef.current = null
        suppressNextTabClickRef.current = tabId
        suppressNextWorkspaceTabsClickRef.current = true
        tabLongPressOpenedTouchRef.current = gesture.identifier
        openWorkspaceTabContextMenu(gesture.tabId, gesture.group, gesture.x, gesture.y)
      }, IPAD_TAB_CONTEXT_MENU_MS)
    }

    const cancelTabLongPressIfMoved = (identifier: number, x: number, y: number) => {
      const gesture = tabLongPressGestureRef.current
      if (!gesture || gesture.identifier !== identifier) return
      if (Math.hypot(x - gesture.x, y - gesture.y) > 8) clearTabLongPress()
    }

    const updateWorkspaceTabDrag = (
      tabId: string,
      clientX: number,
      clientY: number,
      preventDefault: () => void,
      onStartDragging?: () => void,
    ) => {
      const drag = workspaceTabPointerDragRef.current
      if (!drag) return false
      const distance = Math.hypot(clientX - drag.startX, clientY - drag.startY)
      if (!drag.dragging && distance < 6) return false
      preventDefault()
      if (!drag.dragging) {
        workspaceTabPointerDragRef.current = { ...drag, dragging: true }
        onStartDragging?.()
        setDraggedWorkspaceTabId(tabId)
      }
      previewTabDropTarget(dropTargetFromPoint(clientX, clientY, tabId), tabId)
      return true
    }

    const finishWorkspaceTabDrag = (tabId: string, clientX: number, clientY: number) => {
      const drag = workspaceTabPointerDragRef.current
      workspaceTabPointerDragRef.current = null
      if (!drag?.dragging) return false
      suppressNextTabClickRef.current = tabId
      const target = dropTargetFromPoint(clientX, clientY, tabId)
      moveTabToTarget(tabId, target)
      clearTabDropPreview()
      return true
    }

    const beginPointerTabDrag = (event: PointerEvent<HTMLElement>, tabId: string) => {
      if (event.button !== 0 || !event.isPrimary) return
      if (event.pointerType === 'mouse' || event.pointerType === 'touch') return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      setWorkspaceTabContextMenu(null)
      workspaceTabPointerDragRef.current = { tabId, startX: event.clientX, startY: event.clientY, dragging: false }
      const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
        updateWorkspaceTabDrag(tabId, moveEvent.clientX, moveEvent.clientY, () => moveEvent.preventDefault())
      }
      const finishPointerDrag = (upEvent: globalThis.PointerEvent) => {
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', finishPointerDrag)
        window.removeEventListener('pointercancel', cancelPointerDrag)
        finishWorkspaceTabDrag(tabId, upEvent.clientX, upEvent.clientY)
      }
      const cancelPointerDrag = () => {
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', finishPointerDrag)
        window.removeEventListener('pointercancel', cancelPointerDrag)
        workspaceTabPointerDragRef.current = null
        clearTabDropPreview()
      }
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', finishPointerDrag)
      window.addEventListener('pointercancel', cancelPointerDrag)
    }

    const beginTouchTabDrag = (event: TouchEvent<HTMLElement>, tabId: string) => {
      if (event.touches.length !== 1 || workspaceTabPointerDragRef.current) return
      const touch = event.touches[0]
      if (!touch) return
      const identifier = touch.identifier
      const startedAt = event.timeStamp
      setWorkspaceTabContextMenu(null)
      clearTabTouchDragArm()
      tabTouchDragArmTimerRef.current = window.setTimeout(() => {
        const drag = workspaceTabPointerDragRef.current
        if (drag?.tabId === tabId && !drag.dragging) setTouchDragArmedTabId(tabId)
        tabTouchDragArmTimerRef.current = null
      }, IPAD_TAB_TOUCH_DRAG_ARM_MS)
      workspaceTabPointerDragRef.current = { tabId, startX: touch.clientX, startY: touch.clientY, dragging: false }

      const touchForEvent = (touches: TouchList) => Array.from(touches).find((item) => item.identifier === identifier)
      const removeTouchListeners = () => {
        window.removeEventListener('touchmove', handleTouchMove)
        window.removeEventListener('touchend', finishTouchDrag)
        window.removeEventListener('touchcancel', cancelTouchDrag)
      }

      const handleTouchMove = (moveEvent: globalThis.TouchEvent) => {
        const activeTouch = touchForEvent(moveEvent.touches)
        if (!activeTouch) return
        if (tabLongPressOpenedTouchRef.current === identifier) {
          moveEvent.preventDefault()
          return
        }
        cancelTabLongPressIfMoved(identifier, activeTouch.clientX, activeTouch.clientY)
        const drag = workspaceTabPointerDragRef.current
        if (!drag) return
        const distance = Math.hypot(activeTouch.clientX - drag.startX, activeTouch.clientY - drag.startY)
        if (!drag.dragging && distance < 6) return
        if (!drag.dragging && moveEvent.timeStamp - startedAt < IPAD_TAB_TOUCH_DRAG_ARM_MS) {
          workspaceTabPointerDragRef.current = null
          clearTabLongPress()
          clearTabTouchDragArm()
          removeTouchListeners()
          return
        }
        updateWorkspaceTabDrag(tabId, activeTouch.clientX, activeTouch.clientY, () => moveEvent.preventDefault(), () => setTouchDragArmedTabId(tabId))
      }

      const finishTouchDrag = (endEvent: globalThis.TouchEvent) => {
        const endingTouch = touchForEvent(endEvent.changedTouches)
        if (!endingTouch) return
        if (tabLongPressOpenedTouchRef.current === identifier) {
          tabLongPressOpenedTouchRef.current = null
          endEvent.preventDefault()
          endEvent.stopPropagation()
        }
        clearTabLongPress()
        clearTabTouchDragArm()
        removeTouchListeners()
        if (!finishWorkspaceTabDrag(tabId, endingTouch.clientX, endingTouch.clientY)) return
        endEvent.preventDefault()
      }

      const cancelTouchDrag = () => {
        if (tabLongPressOpenedTouchRef.current === identifier) tabLongPressOpenedTouchRef.current = null
        clearTabLongPress()
        clearTabTouchDragArm()
        removeTouchListeners()
        workspaceTabPointerDragRef.current = null
        clearTabDropPreview()
      }

      window.addEventListener('touchmove', handleTouchMove, { passive: false })
      window.addEventListener('touchend', finishTouchDrag, { passive: false })
      window.addEventListener('touchcancel', cancelTouchDrag)
    }

    const beginMouseTabDrag = (event: MouseEvent<HTMLElement>, tabId: string) => {
      if (event.button !== 0 || workspaceTabPointerDragRef.current) return
      event.preventDefault()
      setWorkspaceTabContextMenu(null)
      workspaceTabPointerDragRef.current = { tabId, startX: event.clientX, startY: event.clientY, dragging: false }
      const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
        updateWorkspaceTabDrag(tabId, moveEvent.clientX, moveEvent.clientY, () => moveEvent.preventDefault())
      }
      const finishMouseDrag = (upEvent: globalThis.MouseEvent) => {
        window.removeEventListener('mousemove', handleMouseMove)
        window.removeEventListener('mouseup', finishMouseDrag)
        finishWorkspaceTabDrag(tabId, upEvent.clientX, upEvent.clientY)
      }
      window.addEventListener('mousemove', handleMouseMove)
      window.addEventListener('mouseup', finishMouseDrag)
    }

    const touchPoints = (touches: TouchEvent<HTMLElement>['touches']) => {
      const points = []
      for (let index = 0; index < touches.length; index += 1) {
        const touch = touches[index]
        if (touch) points.push(touch)
      }
      return points
    }

    const touchCenter = (touches: TouchEvent<HTMLElement>['touches']) => {
      const points = touchPoints(touches)
      if (points.length === 0) return null
      return {
        x: points.reduce((total, touch) => total + touch.clientX, 0) / points.length,
        y: points.reduce((total, touch) => total + touch.clientY, 0) / points.length,
      }
    }

    const beginExpandedPanelSwipe = (event: TouchEvent<HTMLElement>) => {
      expandedPanelSwipeGestureRef.current = null
      if (!platform.supportsExpandedPanelSwipe || !expandedWorkspacePanelId || event.touches.length !== 2) return
      const touches = touchPoints(event.touches)
      if (touches.some((touch) => touch.clientY > IPAD_EXPANDED_PANEL_SWIPE_TOP_ZONE_PX)) return
      const center = touchCenter(event.touches)
      if (!center) return
      expandedPanelSwipeGestureRef.current = { startX: center.x, startY: center.y }
    }

    const updateExpandedPanelSwipe = (event: TouchEvent<HTMLElement>) => {
      const gesture = expandedPanelSwipeGestureRef.current
      if (!gesture || event.touches.length !== 2) return
      const center = touchCenter(event.touches)
      if (!center) return
      const deltaY = center.y - gesture.startY
      const deltaX = Math.abs(center.x - gesture.startX)
      if (deltaY < IPAD_EXPANDED_PANEL_SWIPE_MIN_DELTA_Y || deltaX > IPAD_EXPANDED_PANEL_SWIPE_MAX_DELTA_X) return
      event.preventDefault()
      event.stopPropagation()
      expandedPanelSwipeGestureRef.current = null
      setWorkspaceTabContextMenu(null)
      setExpandedWorkspacePanelId('')
    }

    const finishExpandedPanelSwipe = () => {
      expandedPanelSwipeGestureRef.current = null
    }

    const selectTab = (tabId: string, group: WorkspaceTabGroup, groupIndex: number, tabIds: readonly string[] = []) => {
      const currentActiveTab = group === 'right' ? activeRightWorkspaceTabIds[groupIndex] : activeWorkspaceTabId
      if (platform.isIPad && tabIds.length > 0 && currentActiveTab !== tabId) {
        const previousIndex = tabIds.indexOf(currentActiveTab ?? '')
        const nextIndex = tabIds.indexOf(tabId)
        setTabletPanelMotionDirection(previousIndex >= 0 && nextIndex >= 0
          ? nextIndex > previousIndex ? 'forward' : 'back'
          : 'replace')
      }
      setFocusedWorkspacePanelId(tabId)
      if (group === 'right') {
        setActiveRightWorkspaceTabIds((current) => {
          const next = [...current]
          next[groupIndex] = tabId
          return next
        })
      }
      else setActiveWorkspaceTabId(tabId)
      const panel = workspacePanels.find((item) => item.id === tabId)
      if (panel?.type === 'list') setActiveWorkspaceSection(panel.section)
      void hydrateTaskEvalPanel(panel)
    }

    const beginPanelTabSwipe = (event: TouchEvent<HTMLElement>, groupTabs: typeof tabs, activeTab: string, group: WorkspaceTabGroup, groupIndex: number) => {
      panelTabSwipeGestureRef.current = null
      setTabletSwipePreview(null)
      panelTabSwipeWindowCleanupRef.current?.()
      panelTabSwipeWindowCleanupRef.current = null
      if (!platform.isIPad || expandedWorkspacePanelId || groupTabs.length <= 1 || event.touches.length !== 1) return
      const target = event.target instanceof Element ? event.target : null
      if (isTextEntryActivationTarget(target) || target?.closest('.workspace-tab-scroll-host, .workspace-tab-context-menu, .panel-overflow-anchor, .native-panel-overflow-anchor, .shared-panel-header, .phone-title-row')) return
      const touch = event.touches[0]
      if (!touch) return
      panelTabSwipeGestureRef.current = {
        touchIdentifier: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        activeTab,
        group,
        groupIndex,
        tabIds: groupTabs.map((tab) => tab.id),
        handled: false,
      }

      const handleWindowTouchMove = (moveEvent: globalThis.TouchEvent) => {
        if (updatePanelTabSwipeFromTouches(moveEvent.touches)) moveEvent.preventDefault()
      }
      const finishWindowTouch = (endEvent: globalThis.TouchEvent) => {
        if (finishPanelTabSwipeFromTouches(endEvent.changedTouches)) {
          endEvent.preventDefault()
          endEvent.stopPropagation()
        }
      }
      const cancelWindowTouch = () => {
        clearPanelTabSwipe()
      }
      window.addEventListener('touchmove', handleWindowTouchMove, { passive: false })
      window.addEventListener('touchend', finishWindowTouch, { passive: false })
      window.addEventListener('touchcancel', cancelWindowTouch)
      panelTabSwipeWindowCleanupRef.current = () => {
        window.removeEventListener('touchmove', handleWindowTouchMove)
        window.removeEventListener('touchend', finishWindowTouch)
        window.removeEventListener('touchcancel', cancelWindowTouch)
        panelTabSwipeWindowCleanupRef.current = null
      }
    }

    const clearPanelTabSwipe = () => {
      panelTabSwipeWindowCleanupRef.current?.()
      panelTabSwipeGestureRef.current = null
      setTabletSwipePreview(null)
    }

    const touchForPanelTabSwipe = (touches: PanelSwipeTouchList) => {
      const gesture = panelTabSwipeGestureRef.current
      if (!gesture) return undefined
      for (let index = 0; index < touches.length; index += 1) {
        const touch = touches[index]
        if (touch?.identifier === gesture.touchIdentifier) return touch
      }
      return undefined
    }

    const updatePanelTabSwipeFromTouches = (touches: PanelSwipeTouchList) => {
      const gesture = panelTabSwipeGestureRef.current
      const touch = gesture ? touchForPanelTabSwipe(touches) : undefined
      if (!gesture || !touch || gesture.handled || touches.length !== 1) return false
      const deltaX = touch.clientX - gesture.startX
      const deltaY = touch.clientY - gesture.startY
      gesture.lastX = touch.clientX
      gesture.lastY = touch.clientY
      if (Math.abs(deltaY) > IPAD_TAB_PANEL_SWIPE_MAX_DELTA_Y) {
        setTabletSwipePreview(null)
        return false
      }
      const direction = deltaX < 0 ? 'forward' : 'back'
      const nextTabId = swipeTargetInGroup({ tabIds: gesture.tabIds, activeTabId: gesture.activeTab }, direction)
      if (!nextTabId || nextTabId === gesture.activeTab) return false
      const offset = Math.max(-PANEL_SWIPE_PREVIEW_MAX_OFFSET_PX, Math.min(PANEL_SWIPE_PREVIEW_MAX_OFFSET_PX, deltaX))
      if (Math.abs(offset) > 2) {
        setTabletSwipePreview({
          direction,
          offset,
          targetPanelId: nextTabId,
        })
      }
      return true
    }

    const updatePanelTabSwipe = (event: TouchEvent<HTMLElement>) => {
      if (updatePanelTabSwipeFromTouches(event.touches)) event.preventDefault()
    }

    const finishPanelTabSwipeFromTouches = (changedTouches?: PanelSwipeTouchList) => {
      const gesture = panelTabSwipeGestureRef.current
      let didSelect = false
      if (gesture && !gesture.handled) {
        const touch = changedTouches ? touchForPanelTabSwipe(changedTouches) : undefined
        if (touch) {
          gesture.lastX = touch.clientX
          gesture.lastY = touch.clientY
        }
        const deltaX = gesture.lastX - gesture.startX
        const deltaY = gesture.lastY - gesture.startY
        const direction = deltaX < 0 ? 'forward' : 'back'
        const nextTabId = swipeTargetInGroup({ tabIds: gesture.tabIds, activeTabId: gesture.activeTab }, direction)
        if (nextTabId && nextTabId !== gesture.activeTab && Math.abs(deltaX) >= IPAD_TAB_PANEL_SWIPE_MIN_DELTA_X && Math.abs(deltaY) <= IPAD_TAB_PANEL_SWIPE_MAX_DELTA_Y) {
          gesture.handled = true
          selectTab(nextTabId, gesture.group, gesture.groupIndex, gesture.tabIds)
          didSelect = true
        }
      }
      clearPanelTabSwipe()
      return didSelect
    }

    const finishPanelTabSwipe = (event?: TouchEvent<HTMLElement>) => {
      if (finishPanelTabSwipeFromTouches(event?.changedTouches)) event?.stopPropagation()
    }

    const selectTabOnPointerDown = (event: PointerEvent<HTMLElement>, tabId: string, group: WorkspaceTabGroup, groupIndex: number, tabIds: readonly string[]) => {
      if (event.button !== 0 || event.isPrimary === false) return
      selectTab(tabId, group, groupIndex, tabIds)
      beginPointerTabDrag(event, tabId)
    }

    const renderTabGroup = (groupTabs: typeof tabs, activeTab: string, group: WorkspaceTabGroup, label: string, groupIndex: number, primaryGroup = false) => {
      const activePanel = workspacePanels.find((panel) => panel.id === activeTab)
      const swipePreviewPanel = tabletSwipePreview?.targetPanelId
        ? workspacePanels.find((panel) => panel.id === tabletSwipePreview.targetPanelId)
        : undefined
      const isExpandedGroup = Boolean(expandedWorkspacePanelId && groupTabs.some((tab) => tab.id === expandedWorkspacePanelId))
      const contextMenu = tabContextMenuPresence.present
      const contextTabIndex = contextMenu?.group === group && groupTabs.some((tab) => tab.id === contextMenu.tabId)
        ? groupTabs.findIndex((tab) => tab.id === contextMenu.tabId)
        : -1
      return (
        <section
          className={cx(
            'workspace-tab-group',
            isExpandedGroup && 'is-expanded-group',
            tabDropEdgeInsertionPreview?.group === group && tabDropEdgeInsertionPreview.groupIndex === groupIndex && `drop-insert-edge-${tabDropEdgeInsertionPreview.edge}`,
          )}
          data-workspace-group={group}
          data-workspace-group-index={group === 'right' ? groupIndex : 0}
          data-primary-workspace-group={primaryGroup ? 'true' : undefined}
          aria-label={label}
          onPointerDownCapture={(event) => {
            const target = event.target instanceof Element ? event.target : null
            if (target?.closest('.workspace-tab-list')) return
            if (isTextEntryActivationTarget(target)) return
            if (activeTab) setFocusedWorkspacePanelId(activeTab)
          }}
          onDragOver={(event) => {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            const target = explicitDropTargetForGroup(event, group, groupIndex)
            previewDropTarget(event, target.group)
          }}
          onDrop={(event) => dropTab(event, explicitDropTargetForGroup(event, group, groupIndex))}
        >
          <WorkspaceTabScroller
            ariaLabel={group === 'right' ? 'Right workspace tabs' : 'Left workspace tabs'}
            tabCount={groupTabs.length}
            closeButtons={groupTabs.map((tab) => ({
              tabId: tab.id,
              label: tab.closeLabel,
              onClose: () => {
                clearTabDropPreview()
                tab.close()
              },
            }))}
          >
            {groupTabs.map((tab) => (
              <div
                role="presentation"
                className={cx(
                  'workspace-tab',
                  tab.id === activeTab && 'active',
                  tab.id === touchDragArmedTabId && 'touch-drag-armed',
                  tab.id === draggedWorkspaceTabId && 'dragging',
                  tabDropInsertionPreview?.group === group && tabDropInsertionPreview.tabId === tab.id && `drop-insert-${tabDropInsertionPreview.mode}`,
                )}
                data-active={tab.id === activeTab ? 'true' : undefined}
                data-single-tab={groupTabs.length === 1 ? 'true' : undefined}
                data-tab-id={tab.id}
                data-tab-group={group}
                data-motion-key={`tab:${tab.id}`}
                key={tab.id}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  openWorkspaceTabContextMenu(tab.id, group, event.clientX, event.clientY)
                }}
                onPointerDown={(event) => selectTabOnPointerDown(event, tab.id, group, groupIndex, groupTabs.map((item) => item.id))}
                onMouseDown={(event) => beginMouseTabDrag(event, tab.id)}
                onTouchStart={(event) => {
                  beginTabLongPress(event, tab.id, group)
                  beginTouchTabDrag(event, tab.id)
                }}
              >
                <PanelTabTrigger
                  id={workspaceTabElementId(tab.id)}
                  controls={workspaceTabPanelElementId(group, groupIndex)}
                  active={tab.id === activeTab}
                  icon={tab.icon}
                  title={tab.title}
                  tooltip={tab.tooltip}
                  onKeyDown={(event) => {
                    if ((event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
                      event.preventDefault()
                      tab.close()
                      return
                    }
                    if (!event.altKey) return
                    if (event.key === 'ArrowRight') moveTabToGroup(tab.id, 'right')
                    if (event.key === 'ArrowLeft') moveTabToGroup(tab.id, 'left')
                  }}
                  onClick={() => {
                    if (suppressNextTabClickRef.current === tab.id) {
                      suppressNextTabClickRef.current = ''
                      return
                    }
                    selectTab(tab.id, group, groupIndex, groupTabs.map((item) => item.id))
                  }}
                />
              </div>
            ))}
          </WorkspaceTabScroller>
          {tabContextMenuPresence.present?.group === group && contextTabIndex >= 0 ? (
            (() => {
              const contextMenu = tabContextMenuPresence.present
              const contextTabId = contextMenu.tabId
              const runContextMenuAction = (action: () => void) => () => {
                flushSync(() => setWorkspaceTabContextMenu(null))
                action()
              }
              const disabledUnless = (enabled: boolean, reason: string) => (enabled ? undefined : reason)
              // M1: the registry's tab surface (src/menu/tab.gen.ts). The tab group's own actions are
              // bound here; expand, rename, Done, raw and close come from the features that registered them.
              const local = {
                moveToNewGroup: { disabledReason: disabledUnless(groupTabs.length > 1, 'The tab is alone in its group.'), run: () => moveTabToOwnGroup(contextTabId, group, groupTabs, groupIndex) },
                closeRight: { disabledReason: disabledUnless(contextTabIndex < groupTabs.length - 1, 'No tabs to the right.'), run: () => closeTabsToSide(contextTabId, 'right', groupTabs) },
                closeLeft: { disabledReason: disabledUnless(contextTabIndex > 0, 'No tabs to the left.'), run: () => closeTabsToSide(contextTabId, 'left', groupTabs) },
                closeOthers: { disabledReason: disabledUnless(groupTabs.length > 1, 'No other tabs in this group.'), run: () => closeOtherTabsInGroup(contextTabId, groupTabs) },
                closeGroup: { run: () => closeAllTabsInGroup(groupTabs) },
                closeAll: { run: closeAllTabs },
              }
              const entries = menuActionEntries(tabMenuActions, { id: contextTabId }, { registry: menuActionRegistry, platform: platform.isPhone ? 'phone' : 'desktop', local })
                .map((entry) => ({ ...entry, onSelect: runContextMenuAction(entry.onSelect) }))
              return (
            <ActionMenu
              className="workspace-tab-context-menu"
              anchorRect={anchoredPointRect(contextMenu.x, contextMenu.y)}
              placement="bottom-start"
              offset={0}
              motionState={tabContextMenuPresence.state}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              entries={entries}
            >
            </ActionMenu>
              )
            })()
          ) : null}
          <div
            key={platform.isIPad ? activeTab : `${group}:${groupIndex}:panel`}
            className={cx('workspace-tab-panel', platform.isIPad && 'motion-tablet-panel')}
            id={workspaceTabPanelElementId(group, groupIndex)}
            role="tabpanel"
            aria-labelledby={activeTab ? workspaceTabElementId(activeTab) : undefined}
            tabIndex={-1}
            data-panel-id={activeTab}
            ref={panelScrollMemoryRef(activeTab)}
            data-tablet-panel-motion={platform.isIPad ? tabletPanelMotionDirection : undefined}
            data-panel-swipe-active={platform.isIPad && tabletSwipePreview ? 'true' : undefined}
            data-panel-swipe-direction={platform.isIPad ? tabletSwipePreview?.direction : undefined}
            data-motion-key={`panel:${activeTab}`}
            style={platform.isIPad && tabletSwipePreview ? { '--panel-swipe-offset': `${tabletSwipePreview.offset}px` } as CSSProperties : undefined}
            onTouchStart={event => beginPanelTabSwipe(event, groupTabs, activeTab, group, groupIndex)}
            onTouchMove={updatePanelTabSwipe}
            onTouchEnd={finishPanelTabSwipe}
            onTouchCancel={() => finishPanelTabSwipe()}
          >
            {platform.isIPad && swipePreviewPanel ? (
              <div className="panel-swipe-preview" aria-hidden="true">
                <WorkspacePanelOutlet panel={swipePreviewPanel} deps={workspacePanelOutletDeps} />
              </div>
            ) : null}
            <div className="panel-swipe-current">
              {activePanel ? <WorkspacePanelHeading panel={activePanel} titleFor={workspacePanelTitle} /> : null}
              {activePanel ? <WorkspacePanelOutlet panel={activePanel} deps={workspacePanelOutletDeps} /> : null}
            </div>
          </div>
        </section>
      )
    }

    return (
      <section
        className={cx(
          'workspace-tabs',
          rightTabGroups.length > 0 && 'has-right-group',
          expandedWorkspacePanelId && 'is-panel-expanded',
          draggedWorkspaceTabId && 'is-dragging-tabs',
          tabDropPreviewGroup && `drop-preview-${tabDropPreviewGroup}`,
        )}
        aria-label="Workspace tabs"
        ref={workspaceTabsRef}
        data-drop-preview={tabDropPreviewGroup || undefined}
        onTouchStartCapture={beginExpandedPanelSwipe}
        onTouchMoveCapture={updateExpandedPanelSwipe}
        onTouchEndCapture={finishExpandedPanelSwipe}
        onTouchCancelCapture={finishExpandedPanelSwipe}
        onDragOver={(event) => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          previewDropTarget(event)
        }}
        onDrop={dropTab}
        onClick={() => {
          if (suppressNextWorkspaceTabsClickRef.current) {
            suppressNextWorkspaceTabsClickRef.current = false
            return
          }
          setWorkspaceTabContextMenu(null)
        }}
      >
        {tabs.length > 0 ? (
          <div
            className="workspace-tab-groups"
            ref={workspaceTabGroupsRef}
            data-motion-key="workspace-tab-groups"
            style={{
              '--workspace-group-columns': groupColumns,
            } as CSSProperties}
          >
            {tabGroups.map((tabGroup, index) => (
              // Key by the stable group identity (side + group index), NOT the
              // concatenated tab ids. Embedding tab ids meant any tab id change
              // remounted the whole group — e.g. the first save of a new
              // person/project, whose panel id swaps from a provisional id to
              // the real object ID, remounted the panel and dropped input
              // focus. (Later saves reuse the same id, so no remount — which is
              // why only the first save lost focus.)
              <Fragment key={`${tabGroup.group}:${'targetIndex' in tabGroup ? tabGroup.targetIndex : 0}`}>
                {index > 0 ? (
                  <div
                    className="workspace-group-resizer"
                    style={{
                      '--workspace-group-resizer-position': `${activeGroupShares.slice(0, index).reduce((sum, share) => sum + share, 0)}%`,
                    } as CSSProperties}
                    role="separator"
                    aria-label={`Resize workspace groups ${index} and ${index + 1}`}
                    aria-orientation="vertical"
                    aria-valuemin={minWorkspaceGroupShare}
                    aria-valuemax={100 - minWorkspaceGroupShare}
                    aria-valuenow={Math.round(activeGroupShares[index - 1] ?? 0)}
                    onPointerDown={(event) => beginWorkspaceSplitResize(event, index - 1, activeGroupShares)}
                    onMouseDown={(event) => beginWorkspaceSplitMouseResize(event, index - 1, activeGroupShares)}
                    onTouchStart={(event) => beginWorkspaceSplitTouchResize(event, index - 1, activeGroupShares)}
                    onMouseMove={(event) => event.stopPropagation()}
                    onMouseUp={(event) => event.stopPropagation()}
                  />
                ) : null}
                {renderTabGroup(tabGroup.tabs, tabGroup.activeTab, tabGroup.group, tabGroup.label, 'targetIndex' in tabGroup ? tabGroup.targetIndex : 0, index === 0)}
              </Fragment>
            ))}
          </div>
        ) : (
          <section className={cx('workspace-home-panel', !emptyState && 'workspace-home-chat')} aria-label="Workspace empty">
            {emptyState}
          </section>
        )}
      </section>
    )
}
