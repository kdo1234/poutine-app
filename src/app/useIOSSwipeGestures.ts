import { useEffect, useLayoutEffect, useRef } from 'react'

const EDGE_ZONE_PX = 24
const HORIZONTAL_SWIPE_MIN_DELTA_PX = 64
const HORIZONTAL_SWIPE_MAX_CROSS_AXIS_PX = 84

type GestureKind = 'left' | 'right'

type GestureState = {
  kind: GestureKind
  startX: number
  startY: number
  lastX: number
  lastY: number
  handled: boolean
}

type IOSSwipeGestureOptions = {
  enabled: boolean
  onBack: () => void
  onForward: () => void
  onPreview?: (preview: { direction: 'back' | 'forward'; offset: number } | null) => void
  onDiagnostic?: (event: string, details?: Record<string, unknown>) => void
}

function isTextEntryTarget(target: EventTarget | null) {
  return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'))
}

function gestureKindForStart(touch: Touch) {
  const width = window.innerWidth || document.documentElement.clientWidth || 0
  if (touch.clientX <= EDGE_ZONE_PX) return 'left'
  if (touch.clientX >= width - EDGE_ZONE_PX) return 'right'
  return null
}

function gestureStateTriggered(gesture: GestureState) {
  const dx = gesture.lastX - gesture.startX
  const dy = gesture.lastY - gesture.startY
  switch (gesture.kind) {
    case 'left':
      return dx >= HORIZONTAL_SWIPE_MIN_DELTA_PX && Math.abs(dy) <= HORIZONTAL_SWIPE_MAX_CROSS_AXIS_PX
    case 'right':
      return dx <= -HORIZONTAL_SWIPE_MIN_DELTA_PX && Math.abs(dy) <= HORIZONTAL_SWIPE_MAX_CROSS_AXIS_PX
  }
}

export function useIOSSwipeGestures({ enabled, onBack, onForward, onPreview, onDiagnostic }: IOSSwipeGestureOptions) {
  const callbacksRef = useRef({ onBack, onForward, onPreview, onDiagnostic })
  const gestureRef = useRef<GestureState | null>(null)
  useLayoutEffect(() => {
    callbacksRef.current = { onBack, onForward, onPreview, onDiagnostic }
  }, [onBack, onDiagnostic, onForward, onPreview])

  useEffect(() => {
    if (!enabled) return

    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || isTextEntryTarget(event.target)) {
        callbacksRef.current.onDiagnostic?.('gesture_start_ignored', {
          touchCount: event.touches.length,
          isTextEntry: isTextEntryTarget(event.target),
        })
        gestureRef.current = null
        return
      }
      const touch = event.touches[0]
      const kind = touch ? gestureKindForStart(touch) : null
      callbacksRef.current.onPreview?.(null)
      callbacksRef.current.onDiagnostic?.('gesture_start', {
        kind,
        x: touch?.clientX,
        y: touch?.clientY,
        viewportWidth: window.innerWidth || document.documentElement.clientWidth || 0,
      })
      gestureRef.current = kind && touch ? {
        kind,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        handled: false,
      } : null
    }

    const handleTouchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current
      const touch = event.touches[0]
      if (!gesture || !touch || gesture.handled) return
      const dx = touch.clientX - gesture.startX
      const dy = touch.clientY - gesture.startY
      gesture.lastX = touch.clientX
      gesture.lastY = touch.clientY
      if (Math.abs(dy) > HORIZONTAL_SWIPE_MAX_CROSS_AXIS_PX) {
        callbacksRef.current.onDiagnostic?.('gesture_move_rejected_cross_axis', {
          kind: gesture.kind,
          dx,
          dy,
        })
        callbacksRef.current.onPreview?.(null)
        return
      }
      const offset = gesture.kind === 'left' ? Math.max(0, dx) : Math.min(0, dx)
      if (Math.abs(offset) > 2) {
        callbacksRef.current.onDiagnostic?.('gesture_preview', {
          kind: gesture.kind,
          direction: gesture.kind === 'left' ? 'back' : 'forward',
          dx,
          dy,
          offset,
          triggered: gestureStateTriggered(gesture),
        })
        callbacksRef.current.onPreview?.({
          direction: gesture.kind === 'left' ? 'back' : 'forward',
          offset,
        })
        event.preventDefault()
      }
    }

    const finishGesture = (event: TouchEvent) => {
      const gesture = gestureRef.current
      if (gesture && !gesture.handled) {
        const touch = event.changedTouches?.[0]
        if (touch) {
          gesture.lastX = touch.clientX
          gesture.lastY = touch.clientY
        }
      }
      callbacksRef.current.onDiagnostic?.('gesture_finish', {
        eventType: event.type,
        kind: gesture?.kind ?? null,
        handled: gesture?.handled ?? false,
        dx: gesture ? gesture.lastX - gesture.startX : null,
        dy: gesture ? gesture.lastY - gesture.startY : null,
        triggered: gesture ? gestureStateTriggered(gesture) : false,
      })
      if (gesture && !gesture.handled && gestureStateTriggered(gesture)) {
        gesture.handled = true
        callbacksRef.current.onDiagnostic?.('gesture_commit', {
          eventType: event.type,
          kind: gesture.kind,
          direction: gesture.kind === 'left' ? 'back' : 'forward',
          dx: gesture.lastX - gesture.startX,
          dy: gesture.lastY - gesture.startY,
        })
        if (gesture.kind === 'left') callbacksRef.current.onBack()
        else callbacksRef.current.onForward()
      }
      gestureRef.current = null
      callbacksRef.current.onPreview?.(null)
    }

    window.addEventListener('touchstart', handleTouchStart, { passive: true })
    window.addEventListener('touchmove', handleTouchMove, { passive: false })
    window.addEventListener('touchend', finishGesture, { passive: true })
    window.addEventListener('touchcancel', finishGesture, { passive: true })
    return () => {
      window.removeEventListener('touchstart', handleTouchStart)
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', finishGesture)
      window.removeEventListener('touchcancel', finishGesture)
    }
  }, [enabled])
}
