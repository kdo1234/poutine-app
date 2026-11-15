import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { WorkspacePanel } from '../app/types'
import { isTabsOverviewPanel } from '../app/workspacePanelFilters'
import { isObjectKind, objectKindUiLabel } from '../domain/objectKindConfig'
import { orderedOverviewPanels, overviewOrderPanelIds, scrollTabOverviewToBottom } from './phoneTabOverviewModel'
import { TextButton } from './TextButton'

const CARD_CLOSE_SWIPE_MIN_DELTA_PX = 58
const CARD_CLOSE_SWIPE_MAX_CROSS_AXIS_PX = 72

type CardSwipeState = {
  startX: number
  startY: number
  pointerId: number
}

export type TabOverviewGridProps = {
  panels: WorkspacePanel[]
  activePanelId: string
  orderPanelIds: string[]
  panelTitle: (panel: WorkspacePanel) => string | undefined
  panelTitleContent?: (panel: WorkspacePanel, fallbackTitle: string) => ReactNode
  panelIcon: (panel: WorkspacePanel) => ReactNode
  onSelectPanel: (panelId: string) => void
  onClosePanel: (panelId: string) => void
  autoScrollToBottom?: boolean
}

export function TabOverviewGrid({
  panels,
  activePanelId,
  orderPanelIds,
  panelTitle,
  panelTitleContent,
  panelIcon,
  onSelectPanel,
  onClosePanel,
  autoScrollToBottom = false,
}: TabOverviewGridProps) {
  const gridRef = useRef<HTMLDivElement | null>(null)
  const overviewPanels = panels.filter((panel) => !isTabsOverviewPanel(panel))
  const overviewOrderIds = overviewOrderPanelIds(overviewPanels, orderPanelIds, activePanelId)
  const orderedPanels = orderedOverviewPanels(overviewPanels, overviewOrderIds)
  const orderedPanelIds = orderedPanels.map((panel) => panel.id).join('\u0000')
  useLayoutEffect(() => {
    if (!autoScrollToBottom || !gridRef.current) return
    const grid = gridRef.current
    scrollTabOverviewToBottom(grid)
    const frame = window.requestAnimationFrame(() => scrollTabOverviewToBottom(grid))
    return () => window.cancelAnimationFrame(frame)
  }, [autoScrollToBottom, orderedPanelIds])
  return (
    <div className="phone-tab-overview-grid" role="list" ref={gridRef}>
      {orderedPanels.map((panel) => {
        const title = panelTitle(panel) ?? panel.id
        const titleNode = panelTitleContent?.(panel, title) ?? title
        const typeLabel = tabOverviewObjectTypeLabel(panel)
        return (
          <PhoneTabOverviewCard
            key={panel.id}
            panel={panel}
            title={title}
            titleNode={titleNode}
            typeLabel={typeLabel}
            active={panel.id === activePanelId}
            icon={panelIcon(panel)}
            onSelectPanel={onSelectPanel}
            onClosePanel={onClosePanel}
          />
        )
      })}
    </div>
  )
}

function PhoneTabOverviewCard({
  panel,
  title,
  titleNode,
  typeLabel,
  active,
  icon,
  onSelectPanel,
  onClosePanel,
}: {
  panel: WorkspacePanel
  title: string
  titleNode: ReactNode
  typeLabel: string | null
  active: boolean
  icon: ReactNode
  onSelectPanel: (panelId: string) => void
  onClosePanel: (panelId: string) => void
}) {
  const swipeRef = useRef<CardSwipeState | null>(null)
  const [swipeOffset, setSwipeOffset] = useState(0)
  const [swiping, setSwiping] = useState(false)

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    swipeRef.current = { startX: event.clientX, startY: event.clientY, pointerId: event.pointerId }
    setSwiping(true)
  }
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current
    if (!swipe || swipe.pointerId !== event.pointerId) return
    const dx = event.clientX - swipe.startX
    const dy = event.clientY - swipe.startY
    if (Math.abs(dy) > CARD_CLOSE_SWIPE_MAX_CROSS_AXIS_PX && Math.abs(dy) > Math.abs(dx)) {
      clearSwipe()
      return
    }
    if (dx >= 0) return
    event.preventDefault()
    setSwipeOffset(Math.max(-140, dx))
  }
  const clearSwipe = (event?: PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current
    if (event && swipe && swipe.pointerId !== event.pointerId) return
    const shouldClose = swipeOffset <= -CARD_CLOSE_SWIPE_MIN_DELTA_PX
    swipeRef.current = null
    setSwiping(false)
    if (shouldClose) {
      setSwipeOffset(-180)
      window.setTimeout(() => onClosePanel(panel.id), 120)
    } else {
      setSwipeOffset(0)
    }
  }

  return (
    <div
      role="listitem"
      className="phone-tab-overview-card"
      data-swipe-active={swiping || undefined}
      style={{ '--phone-tab-card-swipe-offset': `${swipeOffset}px` } as CSSProperties}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearSwipe}
      onPointerCancel={clearSwipe}
    >
      <TextButton
        className="phone-tab-overview-card-main"
        unwrappedChildren
        aria-label={title}
        aria-current={active ? 'page' : undefined}
        onClick={() => onSelectPanel(panel.id)}
      >
        <span className="phone-tab-overview-card-icon" aria-hidden="true">{icon}</span>
        {typeLabel ? <span className="phone-tab-overview-card-type">{typeLabel}</span> : null}
        <span className="phone-tab-overview-card-title">{titleNode}</span>
      </TextButton>
      <button
        type="button"
        className="button-base button-icon-inline button-x phone-tab-overview-card-close"
        aria-label={`Close ${title}`}
        onClick={(event) => {
          event.stopPropagation()
          onClosePanel(panel.id)
        }}
      >
        <X />
      </button>
    </div>
  )
}

function tabOverviewObjectTypeLabel(panel: WorkspacePanel): string | null {
  return isObjectKind(panel.type) ? objectKindUiLabel(panel.type) : null
}
