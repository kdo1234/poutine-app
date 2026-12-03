import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useFlipLayout } from './motionHooks'
import { listWindowSegments, renderedRowIndexes } from './listWindowModel'
import { listWindowFocusFor, useListWindow } from './useListWindow'
import { createRovingTypeAhead, rovingIndexForKey } from './rovingFocus'
import {
  defaultVirtualizedDockListEstimateRowHeight,
  defaultVirtualizedDockListOverscan,
  fallbackVirtualizedDockListInitialRows,
} from './virtualizedDockListModel'

type VirtualizedDockListProps<T> = {
  className?: string
  items: T[]
  itemKey: (item: T, index: number) => string
  estimateRowHeight?: number
  overscan?: number
  /** Rows matching this selector inside the list animate a reorder (FLIP), over the rendered rows only. */
  motionSelector?: string
  children: (item: T, index: number, row: VirtualizedDockRow) => ReactNode
  /**
   * The list is one Tab stop (R7c): only the row with `tabStop` takes Tab, and Up/Down, Home/End
   * and type-ahead (by `label`) move focus to the element matching `selector` in another row, read
   * from the list's rows (a windowed list mounts the target first). `onMove` hears each move (a
   * Shift range selection).
   */
  roving?: VirtualizedDockRoving<T>
  empty?: ReactNode
  footer?: ReactNode
  role?: string
  ariaLabel?: string
}

/** What a rendered row learns from the list: whether it holds the list's one Tab stop. */
export type VirtualizedDockRow = { tabStop: boolean }

export type VirtualizedDockRoving<T> = {
  selector: string
  label?: (item: T) => string
  onMove?: (from: number, to: number, event: KeyboardEvent<HTMLElement>) => void
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
}

function rowGapOf(element: HTMLElement) {
  const gap = Number.parseFloat(getComputedStyle(element).rowGap)
  return Number.isFinite(gap) ? gap : 0
}

/** A scrolling dock list that renders only the rows in view (PF10, Z15), through useListWindow. */
export function VirtualizedDockList<T>({ className, items, itemKey, estimateRowHeight = defaultVirtualizedDockListEstimateRowHeight, overscan = defaultVirtualizedDockListOverscan, motionSelector, children, empty, footer, role, ariaLabel, roving }: VirtualizedDockListProps<T>) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [gap, setGap] = useState(0)
  useLayoutEffect(() => {
    if (hostRef.current) setGap(rowGapOf(hostRef.current))
  }, [className])
  const keys = useMemo(() => items.map((item, index) => itemKey(item, index)), [itemKey, items])
  // The row holding the list's one Tab stop: the last focused row while it is in the list, else the first.
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null)
  const tabStopKey = focusedRowKey !== null && keys.includes(focusedRowKey) ? focusedRowKey : keys[0]
  const [typeAhead] = useState(createRovingTypeAhead)
  const rowKeyOf = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey ?? null : null)
  const onRovingKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!roving) return
    roving.onKeyDown?.(event)
    if (event.defaultPrevented || !(event.target instanceof Element) || !event.target.matches(roving.selector)) return
    const from = keys.indexOf(rowKeyOf(event.target) ?? '')
    if (from < 0) return
    const to = rovingIndexForKey(event, from, keys.length, { orientation: 'vertical' })
      ?? (roving.label && !event.shiftKey ? typeAhead(event, items.map(roving.label), from) : null)
    if (to === null) return
    event.preventDefault()
    if (to === from) return
    const toKey = keys[to]
    if (toKey === undefined) return
    listWindowFocusFor(hostRef.current)?.focusRow(toKey, roving.selector)
    roving.onMove?.(from, to, event)
  }
  const { windowed, range, pinned, starts, totalHeight, viewport, measureRow } = useListWindow({
    listRef: hostRef,
    keys,
    estimateRowHeight,
    overscan,
    gap,
    enabled: items.length > fallbackVirtualizedDockListInitialRows,
    unmeasured: { from: 'head', rows: fallbackVirtualizedDockListInitialRows },
    holdEnd: Boolean(footer),
  })
  const shouldWindow = windowed && viewport.height > 0
  // The motion key is the rendered rows' keys, so a reorder animates only what is on screen.
  useFlipLayout(hostRef, [keys.slice(range.start, range.end).join('|')], {
    selector: motionSelector ?? '',
    disabled: !motionSelector,
  })
  // A spacer is a grid item too, so the gap after it is part of the space it stands for. A pinned row
  // (the focused one) renders at its own offset, between spacers.
  const rendered = renderedRowIndexes(range, pinned)
  const segments = shouldWindow
    ? listWindowSegments({ rendered, starts, totalHeight, gap, count: items.length })
    : rendered.map((index) => ({ kind: 'row' as const, index }))

  return (
    <div
      ref={hostRef}
      className={className}
      data-virtualized={shouldWindow || undefined}
      role={role}
      aria-label={ariaLabel}
      onKeyDown={roving ? onRovingKeyDown : undefined}
      onFocus={roving ? (event) => {
        const key = rowKeyOf(event.target)
        if (key !== null && key !== focusedRowKey) setFocusedRowKey(key)
      } : undefined}
    >
      {items.length > 0 ? (
        segments.map((segment) => {
          if (segment.kind === 'spacer') return <div key={segment.key} aria-hidden="true" className="virtualized-dock-spacer" style={{ height: segment.height }} />
          const item = items[segment.index]
          const key = keys[segment.index] ?? String(segment.index)
          return item === undefined ? null : <div className="virtualized-dock-row" key={key} ref={measureRow(key)} data-row-key={roving ? key : undefined}>{children(item, segment.index, { tabStop: key === tabStopKey })}</div>
        })
      ) : empty}
      {footer}
    </div>
  )
}
