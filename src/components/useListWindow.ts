import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { cancelFrame, requestFrame } from '../platform/animationFrame'
import { adjustedScrollTopForMeasuredHeightChange, rowStarts, windowRange, type ListWindowRange, type UnmeasuredRows } from './listWindowModel'

/** What a row's keyboard handler reaches through the list element: focus any row, mounted or not. */
export type ListWindowFocus = {
  /**
   * Focuses the element matching `selector` in the row `key` (or the row itself), mounting the row
   * first when it is out of the window, and scrolls it into view. False when the list has no such key.
   */
  focusRow: (key: string, selector: string) => boolean
}

const listWindowFocusByElement = new WeakMap<Element, ListWindowFocus>()

/** The windowed list holding `element`, for keyboard moves to rows that may not be mounted. */
export function listWindowFocusFor(element: Element | null): ListWindowFocus | null {
  for (let current = element; current; current = current.parentElement) {
    const focus = listWindowFocusByElement.get(current)
    if (focus) return focus
  }
  return null
}

function focusTargetIn(row: HTMLElement, selector: string): HTMLElement | null {
  return row.matches(selector) ? row : row.querySelector<HTMLElement>(selector)
}

export type ListViewport = { scrollTop: number; height: number }

/**
 * Size changes of `elements`. This does not read a scroll viewport: a pin to the bottom
 * subscribes here and reads `scrollTop` in its own file, so it is not a second list windower (Z15).
 */
export function observeResize(elements: readonly Element[], onResize: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  const observer = new ResizeObserver(onResize)
  for (const element of elements) observer.observe(element)
  return () => observer.disconnect()
}

/** A rendered row's measured height changed; `adjustedScrollTop` is where the scroll anchor puts the view. */
type ListRowHeightChange = {
  key: string
  index: number
  rowTop: number
  previousHeight: number
  nextHeight: number
  scrollTop: number
  adjustedScrollTop: number
}

export type ListWindowOptions = {
  /**
   * The element that scrolls the rows, when the list knows it (a chat's message scroller): its
   * scrollTop and clientHeight are the viewport. Without it the viewport is where `listRef` meets its
   * nearest scrolling ancestor (itself, a panel or the page), found again on every read, so a list
   * that grows inside a phone's screen scroller windows the same as one that scrolls itself.
   */
  scrollRef?: RefObject<HTMLElement | null>
  /** The element holding the rows; their offsets start at its top. */
  listRef: RefObject<HTMLElement | null>
  keys: readonly string[]
  estimateRowHeight: number
  overscan: number
  /** Window the rows; off renders every row (the hook still tracks the viewport). */
  enabled: boolean
  /** The space between rows (a grid or flex gap), counted in each row's offset. */
  gap?: number
  unmeasured: UnmeasuredRows
  /** A list with a footer: while the view is at the scroller's end it stays there as rows mount and are measured. */
  holdEnd?: boolean
  onScroll?: (element: HTMLElement) => void
  onViewportChange?: (viewport: ListViewport, element: HTMLElement) => void
  onRowHeightChange?: (change: ListRowHeightChange) => void
}

function scrollsVertically(element: HTMLElement) {
  const overflow = getComputedStyle(element).overflowY
  return (overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight + 1
}

/** Within two pixels of the end: fractional row heights leave a remainder. */
function isAtScrollEnd(element: HTMLElement) {
  return element.scrollHeight > element.clientHeight && element.scrollHeight - element.scrollTop - element.clientHeight <= 2
}

function scrollingAncestor(list: HTMLElement): HTMLElement | null {
  for (let element: HTMLElement | null = list; element; element = element.parentElement) {
    if (scrollsVertically(element)) return element
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null
}

/** The scroller and the viewport in the list's own coordinates (0 = the list's top). */
function readListViewport(list: HTMLElement | null, knownScroller: HTMLElement | null | undefined): { scroller: HTMLElement; viewport: ListViewport } | null {
  if (knownScroller) return { scroller: knownScroller, viewport: { scrollTop: knownScroller.scrollTop, height: knownScroller.clientHeight } }
  if (!list) return null
  const scroller = scrollingAncestor(list)
  if (!scroller) return null
  if (scroller === list) return { scroller, viewport: { scrollTop: list.scrollTop, height: list.clientHeight } }
  const listTop = list.getBoundingClientRect().top
  const page = scroller === document.scrollingElement
  const clipTop = page ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop
  const height = page ? window.innerHeight : scroller.clientHeight
  return { scroller, viewport: { scrollTop: clipTop - listTop, height } }
}

function rowHeightOf(entry: ResizeObserverEntry) {
  const box = entry.borderBoxSize?.[0]
  return box ? box.blockSize : entry.target.getBoundingClientRect().height
}

/**
 * The one windowing hook (Z15, windowing-owner). It tracks the scroll element's viewport (scroll and
 * resize, one update per frame), measures each rendered row with one shared ResizeObserver, keeps
 * the rows above the viewport still when a measured height changes, and returns the row range to
 * render with each row's offset. Lists render the range their own way (spacers or a positioned stage).
 */
export function useListWindow(options: ListWindowOptions) {
  const { scrollRef, listRef, keys, estimateRowHeight, overscan, enabled, gap = 0, unmeasured } = options
  const latestRef = useRef(options)
  useLayoutEffect(() => {
    latestRef.current = options
  })
  const windowed = enabled && typeof ResizeObserver !== 'undefined'
  const [viewport, setViewport] = useState<ListViewport>({ scrollTop: 0, height: 0 })
  const viewportRef = useRef(viewport)
  const frameRef = useRef<number | null>(null)
  const [heights, setHeights] = useState(() => new Map<string, number>())
  const starts = useMemo(() => rowStarts(keys, heights, estimateRowHeight, gap), [estimateRowHeight, gap, heights, keys])
  const count = keys.length
  const totalHeight = count > 0 ? Math.max(0, (starts[count] ?? 0) - gap) : 0
  const range: ListWindowRange = useMemo(
    () => windowed
      ? windowRange({ starts, count, scrollTop: viewport.scrollTop, viewportHeight: viewport.height, overscan, unmeasured: { from: unmeasured.from, rows: unmeasured.rows } })
      : { start: 0, end: count },
    [count, overscan, starts, unmeasured.from, unmeasured.rows, viewport.height, viewport.scrollTop, windowed],
  )

  const stateRef = useRef({ starts, heights, estimateRowHeight })
  useLayoutEffect(() => {
    stateRef.current = { starts, heights, estimateRowHeight }
  })
  const indexByKey = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys])
  const indexByKeyRef = useRef(indexByKey)
  useLayoutEffect(() => {
    indexByKeyRef.current = indexByKey
  })

  // The focused row and a row about to take focus stay mounted outside the range (pinned), placed at
  // their own offsets, so scrolling never unmounts the focused element and drops focus to the body.
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [pendingFocus, setPendingFocus] = useState<{ key: string; selector: string } | null>(null)
  const pinned = useMemo(() => {
    if (!windowed) return []
    const indexes = new Set<number>()
    for (const key of [focusedKey, pendingFocus?.key]) {
      const index = key === null || key === undefined ? undefined : indexByKey.get(key)
      if (index !== undefined && (index < range.start || index >= range.end)) indexes.add(index)
    }
    return [...indexes].sort((left, right) => left - right)
  }, [focusedKey, indexByKey, pendingFocus?.key, range.end, range.start, windowed])

  const scrollerRef = useRef<HTMLElement | null>(null)
  const readViewport = useCallback(() => {
    frameRef.current = null
    const read = readListViewport(listRef.current, scrollRef?.current)
    if (!read) return
    scrollerRef.current = read.scroller
    const next = read.viewport
    const current = viewportRef.current
    if (Math.round(next.scrollTop) === Math.round(current.scrollTop) && Math.round(next.height) === Math.round(current.height)) return
    viewportRef.current = next
    latestRef.current.onViewportChange?.(next, read.scroller)
    setViewport(next)
  }, [listRef, scrollRef])

  useEffect(() => {
    const knownScroller = scrollRef?.current
    const list = listRef.current
    if (!knownScroller && !list) return undefined
    readViewport()
    const schedule = () => {
      if (frameRef.current === null) frameRef.current = requestFrame(readViewport)
    }
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined
    for (const element of [knownScroller, list, scrollerRef.current]) if (element) resizeObserver?.observe(element)
    // Scroll does not bubble: a list in an ancestor scroller hears it in the capture phase.
    const scrollTarget: HTMLElement | Document = knownScroller ?? document
    const handleScroll = (event: Event) => {
      const element = knownScroller ?? (event.target instanceof HTMLElement ? event.target : scrollerRef.current)
      if (!knownScroller && element !== scrollerRef.current && !(element instanceof HTMLElement && list && element.contains(list))) return
      // Where the user (or a scroll into view) left it, before the rows there mount and are measured.
      if (element) atEndRef.current = isAtScrollEnd(element)
      if (element) latestRef.current.onScroll?.(element)
      schedule()
    }
    scrollTarget.addEventListener('scroll', handleScroll, { passive: true, capture: !knownScroller })
    return () => {
      scrollTarget.removeEventListener('scroll', handleScroll, { capture: !knownScroller })
      resizeObserver?.disconnect()
      if (frameRef.current !== null) {
        cancelFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [listRef, readViewport, scrollRef])

  // The scroll anchor's correction waits for the commit that resizes the rows above, so the view
  // and the content move in the same frame.
  const pendingScrollDeltaRef = useRef(0)
  useLayoutEffect(() => {
    const delta = pendingScrollDeltaRef.current
    if (delta === 0) return
    pendingScrollDeltaRef.current = 0
    const element = scrollerRef.current
    if (element) element.scrollTop = Math.max(0, element.scrollTop + delta)
  }, [heights])

  // The footer under a pointer must not move between a press and its release: rows mounting and
  // being measured at the end change the height above it for several frames, and a click whose
  // release lands on another element is lost. At the end, the end is what stays still.
  const atEndRef = useRef(false)
  useLayoutEffect(() => {
    const element = scrollerRef.current
    if (!latestRef.current.holdEnd || !atEndRef.current || !element) return
    pendingScrollDeltaRef.current = 0
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight)
  }, [heights, range.end, range.start])

  const keyByElementRef = useRef(new WeakMap<Element, string>())
  const rowObserverRef = useRef<ResizeObserver | null>(null)
  const onRowsResized = useCallback((entries: readonly ResizeObserverEntry[]) => {
    const { starts: currentStarts, heights: currentHeights, estimateRowHeight: estimate } = stateRef.current
    let next: Map<string, number> | null = null
    // Row offsets and the anchor compare in the list's coordinates; the correction moves the scroller.
    const listScrollTop = readListViewport(listRef.current, scrollRef?.current)?.viewport.scrollTop ?? viewportRef.current.scrollTop
    let scrollTop = listScrollTop + pendingScrollDeltaRef.current
    for (const entry of entries) {
      const key = keyByElementRef.current.get(entry.target)
      const index = key === undefined ? undefined : indexByKeyRef.current.get(key)
      if (key === undefined || index === undefined) continue
      const height = rowHeightOf(entry)
      if (!Number.isFinite(height) || height < 1) continue
      const previousHeight = (next ?? currentHeights).get(key) ?? estimate
      if ((next ?? currentHeights).has(key) && Math.abs(previousHeight - height) < 1) continue
      const rowTop = currentStarts[index] ?? 0
      const adjustedScrollTop = adjustedScrollTopForMeasuredHeightChange({ currentScrollTop: scrollTop, rowTop, previousHeight, nextHeight: height })
      latestRef.current.onRowHeightChange?.({ key, index, rowTop, previousHeight, nextHeight: height, scrollTop, adjustedScrollTop })
      scrollTop = adjustedScrollTop
      next ??= new Map(currentHeights)
      next.set(key, height)
    }
    if (!next) return
    pendingScrollDeltaRef.current = scrollTop - listScrollTop
    setHeights(next)
  }, [listRef, scrollRef])

  const onRowsResizedRef = useRef(onRowsResized)
  useLayoutEffect(() => {
    onRowsResizedRef.current = onRowsResized
  })
  // Created on the first row's ref (refs attach before effects run), disconnected on unmount.
  const rowObserver = useCallback(() => {
    if (typeof ResizeObserver === 'undefined') return null
    rowObserverRef.current ??= new ResizeObserver((entries) => onRowsResizedRef.current(entries))
    return rowObserverRef.current
  }, [])
  useEffect(() => () => {
    rowObserverRef.current?.disconnect()
    rowObserverRef.current = null
  }, [])

  // One stable ref callback per row key, so a re-render does not re-observe every row.
  const rowRefsRef = useRef(new Map<string, (element: HTMLElement | null) => (() => void) | undefined>())
  const rowElementsRef = useRef(new Map<string, HTMLElement>())
  const measureRow = useCallback((key: string) => {
    const cached = rowRefsRef.current.get(key)
    if (cached) return cached
    const ref = (element: HTMLElement | null) => {
      if (!element) return undefined
      keyByElementRef.current.set(element, key)
      rowElementsRef.current.set(key, element)
      rowObserver()?.observe(element)
      return () => {
        rowObserverRef.current?.unobserve(element)
        rowRefsRef.current.delete(key)
        if (rowElementsRef.current.get(key) === element) rowElementsRef.current.delete(key)
      }
    }
    rowRefsRef.current.set(key, ref)
    return ref
  }, [rowObserver])

  // Focus entering a row pins it; focus leaving every row unpins it.
  useEffect(() => {
    const list = listRef.current
    if (!list) return undefined
    const rowKeyOf = (target: EventTarget | null) => {
      for (let element = target instanceof Element ? target : null; element && element !== list; element = element.parentElement) {
        const key = keyByElementRef.current.get(element)
        if (key !== undefined) return key
      }
      return null
    }
    const handleFocusIn = (event: FocusEvent) => setFocusedKey(rowKeyOf(event.target))
    const handleFocusOut = (event: FocusEvent) => {
      if (rowKeyOf(event.relatedTarget) === null) setFocusedKey(null)
    }
    list.addEventListener('focusin', handleFocusIn)
    list.addEventListener('focusout', handleFocusOut)
    return () => {
      list.removeEventListener('focusin', handleFocusIn)
      list.removeEventListener('focusout', handleFocusOut)
    }
  }, [listRef])

  const focusMountedRow = useCallback((key: string, selector: string) => {
    const row = rowElementsRef.current.get(key)
    const target = row ? focusTargetIn(row, selector) : null
    if (!target) return false
    target.focus()
    target.scrollIntoView?.({ block: 'nearest' })
    return true
  }, [])

  // A pinned row mounts in the commit after focusRow asked for it; focus it then.
  useLayoutEffect(() => {
    if (!pendingFocus) return
    focusMountedRow(pendingFocus.key, pendingFocus.selector)
    setPendingFocus(null)
  }, [focusMountedRow, pendingFocus])

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return undefined
    listWindowFocusByElement.set(list, {
      focusRow: (key, selector) => {
        if (!indexByKeyRef.current.has(key)) return false
        if (!focusMountedRow(key, selector)) setPendingFocus({ key, selector })
        return true
      },
    })
    return () => {
      listWindowFocusByElement.delete(list)
    }
  }, [focusMountedRow, listRef])

  return { windowed, range, pinned, starts, totalHeight, viewport, measureRow }
}
