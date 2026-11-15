import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { cancelFrame, requestFrame } from '../platform/animationFrame'

const dismissGestureDefaultThreshold = 72
const dismissGestureDefaultIntentThreshold = 10
export const dismissGestureSettleMs = 220

type DismissGestureAxis = 'x' | 'y'
type DismissGestureDirection = 'positive' | 'negative'

type DismissGestureState = {
  pointerId: number | undefined
  startX: number
  startY: number
  dragging: boolean
  scrollContainer: HTMLElement | null
}

type DismissGestureEvent<T extends HTMLElement = HTMLElement> = PointerEvent<T> | MouseEvent<T>

export type UseDismissGestureOptions = {
  axis: DismissGestureAxis
  direction: DismissGestureDirection
  enabled?: boolean
  threshold?: number
  intentThreshold?: number
  maxOffset?: number
  scrollContainerSelector?: string
  dismissFocusableRootRef?: RefObject<HTMLElement | null>
  onDismiss: () => void
  onDismissCommitted?: () => void
  onDragCancel?: () => void
}

function pointerIdForGesture(event: DismissGestureEvent) {
  return 'pointerId' in event ? event.pointerId : undefined
}

function clientPoint(event: DismissGestureEvent) {
  return {
    x: event.clientX || event.pageX || event.screenX || 0,
    y: event.clientY || event.pageY || event.screenY || 0,
  }
}

function findScrollContainer(target: EventTarget | null, selector?: string) {
  if (!selector || !(target instanceof Element)) return null
  return target.closest<HTMLElement>(selector)
}

function blurFocusedElement(root: HTMLElement | null) {
  const active = document.activeElement
  if (active instanceof HTMLElement && (!root || root.contains(active))) active.blur()
}

export function useDismissGesture<T extends HTMLElement = HTMLElement>({
  axis,
  direction,
  enabled = true,
  threshold = dismissGestureDefaultThreshold,
  intentThreshold = dismissGestureDefaultIntentThreshold,
  maxOffset = threshold * 1.7,
  scrollContainerSelector,
  dismissFocusableRootRef,
  onDismiss,
  onDismissCommitted,
  onDragCancel,
}: UseDismissGestureOptions) {
  const dragRef = useRef<DismissGestureState | null>(null)
  const offsetRef = useRef(0)
  const suppressNextClickRef = useRef(false)
  const clearSuppressClickTimerRef = useRef<number | null>(null)
  const [offset, setOffset] = useState(0)

  useEffect(() => () => {
    if (clearSuppressClickTimerRef.current !== null) cancelFrame(clearSuppressClickTimerRef.current)
  }, [])

  const clearSuppressedClickSoon = () => {
    if (clearSuppressClickTimerRef.current !== null) cancelFrame(clearSuppressClickTimerRef.current)
    clearSuppressClickTimerRef.current = requestFrame(() => {
      suppressNextClickRef.current = false
      clearSuppressClickTimerRef.current = null
    })
  }

  const resetCommittedOffset = () => {
    offsetRef.current = 0
    setOffset(0)
  }

  const commitDismiss = () => {
    blurFocusedElement(dismissFocusableRootRef?.current ?? null)
    onDismissCommitted?.()
    onDismiss()
    clearSuppressedClickSoon()
  }

  const begin = (event: DismissGestureEvent) => {
    if (!enabled) return
    const point = clientPoint(event)
    dragRef.current = {
      pointerId: pointerIdForGesture(event),
      startX: point.x,
      startY: point.y,
      dragging: false,
      scrollContainer: findScrollContainer(event.target, scrollContainerSelector),
    }
    if ('pointerId' in event) event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const update = (event: DismissGestureEvent) => {
    const drag = dragRef.current
    const pointerId = pointerIdForGesture(event)
    if (!drag || (drag.pointerId !== undefined && drag.pointerId !== pointerId)) return
    const point = clientPoint(event)
    const deltaX = point.x - drag.startX
    const deltaY = point.y - drag.startY
    const primaryDelta = axis === 'x' ? deltaX : deltaY
    const secondaryDelta = axis === 'x' ? deltaY : deltaX
    const directionMatches = direction === 'positive' ? primaryDelta > 0 : primaryDelta < 0
    const dominant = Math.abs(primaryDelta) >= Math.abs(secondaryDelta)
    if (!directionMatches || !dominant) {
      if (offsetRef.current !== 0) resetCommittedOffset()
      return
    }
    if (!drag.dragging && Math.abs(primaryDelta) < intentThreshold) return
    if (
      !drag.dragging
      && axis === 'y'
      && direction === 'positive'
      && drag.scrollContainer
      && drag.scrollContainer.scrollTop > 0
    ) return
    drag.dragging = true
    suppressNextClickRef.current = true
    event.preventDefault()
    const signedMax = direction === 'positive' ? maxOffset : -maxOffset
    const nextOffset = direction === 'positive'
      ? Math.min(primaryDelta, signedMax)
      : Math.max(primaryDelta, signedMax)
    offsetRef.current = nextOffset
    setOffset(nextOffset)
  }

  const finish = (event: DismissGestureEvent) => {
    const drag = dragRef.current
    const pointerId = pointerIdForGesture(event)
    if (!drag || (drag.pointerId !== undefined && drag.pointerId !== pointerId)) return
    dragRef.current = null
    if ('pointerId' in event) event.currentTarget.releasePointerCapture?.(event.pointerId)
    const finalOffset = offsetRef.current
    if (Math.abs(finalOffset) >= threshold) {
      commitDismiss()
      return
    }
    resetCommittedOffset()
    onDragCancel?.()
    clearSuppressedClickSoon()
  }

  const cancel = (event: DismissGestureEvent<T>) => {
    const drag = dragRef.current
    const pointerId = pointerIdForGesture(event)
    if (!drag || (drag.pointerId !== undefined && drag.pointerId !== pointerId)) return
    dragRef.current = null
    resetCommittedOffset()
    onDragCancel?.()
    clearSuppressedClickSoon()
  }

  const onClickCapture = (event: MouseEvent<T>) => {
    if (!suppressNextClickRef.current) return
    event.preventDefault()
    event.stopPropagation()
    suppressNextClickRef.current = false
  }

  return {
    offset,
    isDragging: offset !== 0,
    resetCommittedOffset,
    commitDismiss,
    bind: {
      onPointerDown: begin,
      onPointerMove: update,
      onPointerUp: finish,
      onPointerCancel: cancel,
      onMouseDown: begin,
      onMouseMove: update,
      onMouseUp: finish,
      onClickCapture,
    },
  }
}
