import { useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEventHandler, type PointerEvent, type ReactNode } from 'react'
import { GripVertical, ListFilter } from 'lucide-react'
import { cx } from '../app/uiText'
import { isMobileDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import type { DockListItem, DockRowMove } from '../app/types'
import type { ObjectKind } from '../domain/types'
import { AnchoredPopover } from './AnchoredPopover'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { EmptyState, SelectionCheckbox } from './FormAtoms'
import { ReadModelFailedActions } from './ReadModelFailedActions'
import { isReadModelFailedCopy } from '../services/readModel/readFailures'
import type { MotionPresenceState } from './motionHooks'
import { PreviewMetaPills } from './PreviewMetaPills'
import { TextButton } from './TextButton'
import { objectListRowsMultiline } from '../domain/objectListConfig'
import { VirtualizedDockList, type VirtualizedDockRoving, type VirtualizedDockRow } from './VirtualizedDockList'
import { playHaptic } from '../platform/haptics'
import { useTouchContextMenu } from './useTouchContextMenu'
import { clamp } from '../domain/clamp'
import { type ObjectPreviewRowMove, runRowMove } from './objectListRowMove'

const rowMoveKeys: Record<string, DockRowMove> = { ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'indent', ArrowLeft: 'outdent' }

/** The row move a keydown asks for (Option plus an arrow), if the row offers it. */
function rowMoveForKey(event: KeyboardEvent, move: ObjectPreviewRowMove | undefined): DockRowMove | null {
  if (!move || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return null
  const wanted = rowMoveKeys[event.key]
  return wanted && move.moves.includes(wanted) ? wanted : null
}

export type ObjectPreviewRowProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  /** Keyboard moves for a reorderable row (it then shows a drag grip). */
  move?: ObjectPreviewRowMove
  /** Spoken after a keyboard move (the live announcer). */
  onMoveAnnounce?: (message: string) => void
  item: Pick<DockListItem, 'id' | 'title' | 'icon' | 'kind' | 'meta' | 'metaItems' | 'level' | 'className' | 'disabled' | 'swipeActions' | 'rowAction' | 'projectTree'>
  selected?: boolean
  selectionMode?: boolean
  contextHighlighted?: boolean
  children: ReactNode
  rowClassName?: string
  rowStyle?: CSSProperties
  selectionCheckbox?: ReactNode
}

export type ObjectListScrollerProps<T> = {
  className?: string
  items: T[]
  itemKey: (item: T, index: number) => string
  estimateRowHeight?: number
  emptyLabel?: string
  footer?: ReactNode
  /** The list's role and name (a project tree is `tree`). */
  role?: string
  ariaLabel?: string
  roving?: VirtualizedDockRoving<T>
  children: (item: T, index: number, row: VirtualizedDockRow) => ReactNode
}

export type ObjectFilterButtonProps = {
  label: string
  active?: boolean
  expanded?: boolean
  onClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick']
}

export type RelatedObjectListProps = {
  label: string
  heading: ReactNode
  children: ReactNode
  actions?: ReactNode
  compactHeader?: boolean
  className?: string
}

export { SelectionCheckbox }

export function ObjectPreviewContent({
  item,
  onOpenPerson,
  onSelectTag,
  onPickProject,
}: {
  item: Pick<DockListItem, 'title' | 'meta' | 'metaItems' | 'context' | 'excerpt' | 'contextMenuState'>
  onOpenPerson?: (personId: string) => void
  /** A list that filters by tag: its tag pills are buttons. */
  onSelectTag?: (tag: string) => void
  /** A row whose title holds a `^name`: its pill opens the project picker. */
  onPickProject?: (name: string, anchor: HTMLElement) => void
}) {
  const metaItems = item.contextMenuState?.archived
    ? [{ id: 'archived', label: 'Archived', tone: 'muted' as const }, ...(item.metaItems ?? [])]
    : item.metaItems
  return (
    <span className="dock-row-content">
      <span className="dock-row-main">
        <strong className="dock-row-title" dir="auto">{item.title}</strong>
      </span>
      {item.context ? <small className="dock-row-context" title={item.context}>{item.context}</small> : null}
      {item.excerpt ? <small className="dock-row-excerpt">{item.excerpt}</small> : null}
      {metaItems?.length ? <PreviewMetaPills items={metaItems} onOpenPerson={onOpenPerson} onSelectTag={onSelectTag} onPickProject={onPickProject} /> : item.meta ? <small>{item.meta}</small> : null}
    </span>
  )
}

export function ObjectPreviewRow({
  item,
  selected = false,
  selectionMode = false,
  contextHighlighted = false,
  children,
  rowClassName,
  rowStyle,
  selectionCheckbox,
  disabled: rowDisabled,
  move,
  onMoveAnnounce,
  ...buttonProps
}: ObjectPreviewRowProps) {
  const swipeStartRef = useRef<{ x: number; y: number; pointerId: number; active: boolean; moved: boolean; initialOffset: number } | null>(null)
  const suppressClickAfterSwipeRef = useRef(false)
  const deviceClass = useDeviceClass()
  const [swipeOffset, setSwipeOffset] = useState(0)
  const [swiping, setSwiping] = useState(false)
  const leftSwipeActions = item.swipeActions?.left?.filter((action) => !action.disabled) ?? []
  const rightSwipeActions = item.swipeActions?.right?.filter((action) => !action.disabled) ?? []
  const touchSwipe = !selectionMode && isMobileDeviceClass(deviceClass)
  const hasLeftSwipeActions = leftSwipeActions.length > 0 && touchSwipe
  const hasRightSwipeActions = rightSwipeActions.length > 0 && touchSwipe
  const hasSwipeActions = hasLeftSwipeActions || hasRightSwipeActions
  const maxLeftSwipeOffset = clamp(leftSwipeActions.length * 76, 76, 280)
  const maxRightSwipeOffset = clamp(rightSwipeActions.length * 76, 76, 280)
  const swipeOpen = swipeOffset <= -44 ? 'left' : swipeOffset >= 44 ? 'right' : undefined
  const swipeShellRef = useRef<HTMLSpanElement>(null)
  const [compactSwipeLabel, setCompactSwipeLabel] = useState(false)
  useEffect(() => {
    if (!hasSwipeActions) return
    const el = swipeShellRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompactSwipeLabel(entry.contentRect.height < 54)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSwipeActions])

  const touchContextMenu = useTouchContextMenu<HTMLButtonElement>({
    onContextMenu: buttonProps.onContextMenu,
    disabled: (item.disabled ?? rowDisabled) === true,
  })

  function beginSwipe(event: PointerEvent<HTMLButtonElement>) {
    if (!hasSwipeActions || (item.disabled ?? rowDisabled)) return
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return
    if (event.button !== 0) return
    swipeStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId, active: false, moved: false, initialOffset: swipeOffset }
  }

  function moveSwipe(event: PointerEvent<HTMLButtonElement>) {
    const start = swipeStartRef.current
    if (!start || event.pointerId !== start.pointerId) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.active && Math.abs(dx) < 12) return
    if (!start.active && Math.abs(dy) > Math.abs(dx)) {
      swipeStartRef.current = null
      return
    }
    if (!start.active && start.initialOffset === 0 && ((dx > 0 && !hasRightSwipeActions) || (dx < 0 && !hasLeftSwipeActions))) return
    start.active = true
    start.moved = true
    touchContextMenu.onPointerCancel()
    setSwiping(true)
    const min = hasLeftSwipeActions ? -maxLeftSwipeOffset : 0
    const max = hasRightSwipeActions ? maxRightSwipeOffset : 0
    let next = start.initialOffset + dx
    // One gesture stays on the side it opened, so closing does not reveal the other side.
    if (start.initialOffset < 0) next = Math.min(0, next)
    else if (start.initialOffset > 0) next = Math.max(0, next)
    setSwipeOffset(Math.min(max, Math.max(min, next)))
  }

  function endSwipe() {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    setSwiping(false)
    if (!start?.moved) return
    suppressClickAfterSwipeRef.current = true
    setSwipeOffset((current) => {
      // A short move back toward the row closes it. The 44px snap would otherwise
      // reopen a left row after a small swipe right.
      if (start.initialOffset <= -44 && current > start.initialOffset) return 0
      if (start.initialOffset >= 44 && current < start.initialOffset) return 0
      if (current <= -44 && hasLeftSwipeActions) return -maxLeftSwipeOffset
      if (current >= 44 && hasRightSwipeActions) return maxRightSwipeOffset
      return 0
    })
  }

  const disabled = item.disabled ?? rowDisabled ?? false
  // A11-2 (D2): the row is one button and holds no other control (person pills are spans,
  // FR66). Option-arrows on it move a reorderable row (X8, J12-1).
  const rowButton = (
    <button
      {...buttonProps}
      type="button"
      disabled={disabled}
      className={cx(
        'dock-row',
        disabled && 'dock-row-disabled',
        hasSwipeActions && 'dock-row-swipe-enabled',
        objectListRowsMultiline(item.kind) && 'dock-row-multiline',
        item.icon && 'dock-row-with-icon',
        selectionMode && 'dock-row-selection-mode',
        selected && 'dock-row-bulk-selected',
        contextHighlighted && 'context-menu-target',
        item.className,
        rowClassName,
      )}
      aria-keyshortcuts={move ? move.moves.map((wanted) => `Alt+${Object.keys(rowMoveKeys).find((key) => rowMoveKeys[key] === wanted)}`).join(' ') : undefined}
      onKeyDown={(event) => {
        const wanted = rowMoveForKey(event, move)
        // Option-arrow is the row move even when the browser would treat it as history.
        // preventDefault stops that navigation; a parent that already cancelled the key must not swallow the move.
        if (wanted && move) {
          event.preventDefault()
          event.stopPropagation()
          runRowMove(move, wanted, item.title, onMoveAnnounce)
          return
        }
        buttonProps.onKeyDown?.(event)
      }}
      data-swipe-active={swiping ? 'true' : undefined}
      data-motion-key={`${item.kind}:${item.id}`}
      data-object-kind={item.kind}
      data-object-id={item.id}
      data-tree-level={item.projectTree ? item.level ?? 0 : undefined}
      // A project tree row is a treeitem at its real depth (A7; the indent is capped, the level is not).
      role={item.projectTree ? 'treeitem' : buttonProps.role}
      aria-level={item.projectTree ? item.projectTree.depth + 1 : undefined}
      aria-expanded={item.projectTree?.hasChildren ? item.projectTree.expanded : undefined}
      // In selection mode a row says whether it is selected: a treeitem's aria-selected, a button's pressed state.
      aria-selected={item.projectTree && selectionMode ? Boolean(selected) : undefined}
      aria-pressed={!item.projectTree && selectionMode ? Boolean(selected) : undefined}
      style={{ '--level': item.level ?? 0, '--dock-row-swipe-offset': `${swipeOffset}px`, ...rowStyle } as CSSProperties}
      onClick={(event) => {
        if (touchContextMenu.suppressClickAfterLongPress(event)) return
        if (suppressClickAfterSwipeRef.current || swipeOpen) {
          suppressClickAfterSwipeRef.current = false
          setSwipeOffset(0)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        buttonProps.onClick?.(event)
      }}
      onPointerDown={(event) => {
        buttonProps.onPointerDown?.(event)
        touchContextMenu.onPointerDown(event)
        beginSwipe(event)
      }}
      onPointerMove={(event) => {
        buttonProps.onPointerMove?.(event)
        touchContextMenu.onPointerMove(event)
        moveSwipe(event)
      }}
      onPointerUp={(event) => {
        buttonProps.onPointerUp?.(event)
        touchContextMenu.onPointerUp()
        endSwipe()
      }}
      onPointerCancel={(event) => {
        buttonProps.onPointerCancel?.(event)
        touchContextMenu.onPointerCancel()
        endSwipe()
      }}
      onPointerLeave={(event) => {
        buttonProps.onPointerLeave?.(event)
        touchContextMenu.onPointerLeave()
        endSwipe()
      }}
    >
      {item.icon}
      {children}
      {selectionCheckbox}
      {/* The drag grip of a reorderable row; the keyboard moves it with Option-arrows. */}
      {move && !disabled ? <span className="dock-row-move-handle" aria-hidden="true"><GripVertical size={14} /></span> : null}
    </button>
  )
  // The row's one action (A2 Fix parent) is a sibling of the row's button, never inside it (N26).
  const rowAction = item.rowAction
  const row = rowAction ? (
    <span className="dock-row-action-shell">
      {rowButton}
      <TextButton className="dock-row-action" disabled={disabled} aria-label={`${rowAction.label}: ${item.title}`} onClick={rowAction.onClick}>{rowAction.label}</TextButton>
    </span>
  ) : rowButton

  if (!hasSwipeActions) return row

  const renderSwipeActions = (actions: typeof leftSwipeActions, side: 'left' | 'right') => {
    const open = swipeOpen === side
    return (
      <span
        className={cx('dock-row-swipe-actions', side === 'left' ? 'dock-row-swipe-actions-end' : 'dock-row-swipe-actions-start')}
        aria-hidden={!open}
        style={{ '--dock-row-swipe-action-count': actions.length } as CSSProperties}
      >
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            className={cx('dock-row-swipe-action', action.tone && `is-${action.tone}`)}
            tabIndex={open ? 0 : -1}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              playHaptic(action.haptic ?? 'medium')
              action.onClick()
              setSwipeOffset(0)
            }}
          >
            {action.icon}
            {compactSwipeLabel ? null : <span>{action.label}</span>}
          </button>
        ))}
      </span>
    )
  }

  return (
    <span
      ref={swipeShellRef}
      className="dock-row-swipe-shell"
      data-swipe-open={swipeOpen}
    >
      {hasRightSwipeActions ? renderSwipeActions(rightSwipeActions, 'right') : null}
      {hasLeftSwipeActions ? renderSwipeActions(leftSwipeActions, 'left') : null}
      {row}
    </span>
  )
}

export function ObjectListScroller<T>({
  className,
  items,
  itemKey,
  estimateRowHeight,
  emptyLabel = 'No matches',
  footer,
  role,
  ariaLabel,
  roving,
  children,
}: ObjectListScrollerProps<T>) {
  return (
    <div className="object-list-motion-root">
      <VirtualizedDockList
        className={cx('dock-list', className)}
        items={items}
        itemKey={itemKey}
        estimateRowHeight={estimateRowHeight}
        motionSelector=".dock-row[data-motion-key]"
        empty={<EmptyState {...(isReadModelFailedCopy(emptyLabel) ? { actions: <ReadModelFailedActions /> } : {})}>{emptyLabel}</EmptyState>}
        footer={footer}
        role={role}
        ariaLabel={ariaLabel}
        roving={roving}
      >
        {children}
      </VirtualizedDockList>
    </div>
  )
}

export function ObjectListPanel({ children, className, onDragOverCapture, onDropCapture }: {
  children: ReactNode
  className?: string
  onDragOverCapture?: (event: DragEvent<HTMLDivElement>) => void
  onDropCapture?: (event: DragEvent<HTMLDivElement>) => void
}) {
  return <div className={cx('object-list-panel', className)} onDragOverCapture={onDragOverCapture} onDropCapture={onDropCapture}>{children}</div>
}

export function ObjectListToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('object-list-toolbar dock-list-controls', className)}>{children}</div>
}

export function ObjectFilterButton({ label, active = false, expanded = false, onClick }: ObjectFilterButtonProps) {
  return (
    <button
      type="button"
      className={cx('button-base button-icon-action list-filter-button', active && 'is-active button-selected')}
      aria-label={`${label} filter options`}
      aria-expanded={expanded}
      data-tooltip="Filter"
      onClick={onClick}
    >
      <ListFilter size={13} aria-hidden="true" />
    </button>
  )
}

export function ObjectFilterPopover({
  kind,
  label,
  x,
  y,
  children,
  onClick,
  motionState,
}: {
  kind: ObjectKind | 'search'
  label: string
  x: number
  y: number
  children: ReactNode
  onClick?: MouseEventHandler<HTMLDivElement>
  motionState?: MotionPresenceState
}) {
  void kind
  return (
    <AnchoredPopover
      className="list-filter-popover"
      role="dialog"
      aria-label={`${label} filters`}
      anchorRect={anchoredPointRect(x, y)}
      placement="bottom-start"
      offset={0}
      maxWidth={560}
      motionState={motionState}
      onClick={onClick}
    >
      {children}
    </AnchoredPopover>
  )
}

export function RelatedObjectList({ label, heading, children, actions, compactHeader = true, className }: RelatedObjectListProps) {
  return (
    <div className={cx('related-list', compactHeader && 'related-list-compact', className)} aria-label={label}>
      <div className="related-list-header">
        <h2>{heading}</h2>
        {actions ? <span className="related-list-header-actions">{actions}</span> : null}
      </div>
      {children}
    </div>
  )
}
