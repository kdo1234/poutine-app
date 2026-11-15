import { type MutableRefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

export const motionExitDurationMs = 180

export type MotionPresenceState = 'entered' | 'exiting'

export function useMotionPresence(open: boolean, exitDurationMs = motionExitDurationMs) {
  const [render, setRender] = useState(open)
  const timeoutRef = useRef<number | null>(null)

  useEffect(() => {
    let disposed = false
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current)
      timeoutRef.current = null
    }
    if (open) {
      queueMicrotask(() => {
        if (disposed) return
        setRender(true)
      })
      return () => { disposed = true }
    }
    if (!render) return undefined
    timeoutRef.current = window.setTimeout(() => {
      setRender(false)
      timeoutRef.current = null
    }, exitDurationMs)
    return () => {
      disposed = true
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }
    }
  }, [exitDurationMs, open, render])

  return { render: open || render, state: open ? 'entered' as const : 'exiting' as const }
}

export function useMotionPresenceValue<T>(
  value: T | null | undefined,
  exitDurationMs = motionExitDurationMs,
) {
  const [present, setPresent] = useState<T | null>(value ?? null)
  const timeoutRef = useRef<number | null>(null)

  useEffect(() => {
    let disposed = false
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current)
      timeoutRef.current = null
    }
    if (value !== null && value !== undefined) {
      queueMicrotask(() => {
        if (disposed) return
        setPresent(value)
      })
      return () => { disposed = true }
    }
    if (present === null) return undefined
    timeoutRef.current = window.setTimeout(() => {
      setPresent(null)
      timeoutRef.current = null
    }, exitDurationMs)
    return () => {
      disposed = true
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }
    }
  }, [exitDurationMs, present, value])

  return { present: value ?? present, state: value !== null && value !== undefined ? 'entered' as const : 'exiting' as const }
}

export type FlipLayoutOptions = {
  selector: string
  keyAttribute?: string
  disabled?: boolean
  className?: string
}

type FlipRect = {
  left: number
  top: number
  width: number
  height: number
}

/** The one JS read of the Reduce Motion preference (CSS reads it only in src/styles/motion.css). */
function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** A11-12: every JS smooth scroll asks here, so Reduce Motion jumps instead of gliding. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth'
}

function readFlipRects(root: HTMLElement, selector: string, keyAttribute: string) {
  const rects = new Map<string, FlipRect>()
  for (const element of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
    const key = element.getAttribute(keyAttribute)
    if (!key) continue
    const rect = element.getBoundingClientRect()
    rects.set(key, { left: rect.left, top: rect.top, width: rect.width, height: rect.height })
  }
  return rects
}

/** The class useFlipLayout puts on an element while its FLIP transition runs. */
export const flipActiveClassName = 'motion-flip-active'

export function useFlipLayout(
  rootRef: MutableRefObject<HTMLElement | null>,
  deps: readonly unknown[],
  {
    selector,
    keyAttribute = 'data-motion-key',
    disabled = false,
    className = flipActiveClassName,
  }: FlipLayoutOptions,
) {
  const previousRectsRef = useRef<Map<string, FlipRect>>(new Map())

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root || disabled || prefersReducedMotion()) {
      previousRectsRef.current = new Map()
      return undefined
    }

    // Read every rect first, then write every transform, so a reorder costs one forced layout
    // instead of one per moved element (PF10).
    const previousRects = previousRectsRef.current
    const moves: { element: HTMLElement; transform: string }[] = []
    for (const element of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      const key = element.getAttribute(keyAttribute)
      if (!key) continue
      const previous = previousRects.get(key)
      if (!previous) continue
      const next = element.getBoundingClientRect()
      const deltaX = previous.left - next.left
      const deltaY = previous.top - next.top
      const scaleX = next.width > 0 ? previous.width / next.width : 1
      const scaleY = next.height > 0 ? previous.height / next.height : 1
      if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5 && Math.abs(scaleX - 1) < 0.01 && Math.abs(scaleY - 1) < 0.01) continue
      moves.push({ element, transform: `translate(${deltaX}px, ${deltaY}px) scale(${scaleX}, ${scaleY})` })
    }
    for (const { element, transform } of moves) {
      element.classList.remove(className)
      element.style.transformOrigin = 'top left'
      element.style.transform = transform
      element.style.willChange = 'transform'
    }
    if (moves.length > 0) root.getBoundingClientRect()
    for (const { element } of moves) {
      element.classList.add(className)
      element.style.transform = ''
      const clear = () => {
        element.classList.remove(className)
        element.style.transformOrigin = ''
        element.style.willChange = ''
        element.removeEventListener('transitionend', clear)
      }
      element.addEventListener('transitionend', clear)
      window.setTimeout(clear, 260)
    }

    const currentRoot = rootRef.current
    return () => {
      previousRectsRef.current = currentRoot && !disabled
        ? readFlipRects(currentRoot, selector, keyAttribute)
        : new Map<string, FlipRect>()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
