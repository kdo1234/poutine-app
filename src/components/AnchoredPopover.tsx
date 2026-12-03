import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type RefObject,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  anchoredPopoverPosition,
  type AnchoredPlacement,
  type AnchoredPopoverPosition,
  type AnchoredRect,
  type AnchoredSizePolicy,
} from './anchoredPopoverPosition'
import { deepEqual } from '../domain/deepEqual'
import { useOverlayLayer } from './modalLayer'
import { MotionPopover } from './Motion'
import type { MotionPresenceState } from './motionHooks'
import { useRegisterNativeOverlay } from '../app/nativeOverlayRegistry'
import { viewportLayerPortalTarget } from './overlayPortal'
import { rectMetricsFromDOMRect } from './rectGeometry'
import { currentMobileKeyboardState, subscribeMobileKeyboardInsets } from '../platform/mobileKeyboardInsets'

function visibleViewportHeight(): number {
  const keyboard = currentMobileKeyboardState()
  const keyboardHeight = keyboard.visible ? keyboard.height : 0
  return Math.max(0, window.innerHeight - keyboardHeight)
}

type AnchoredPopoverProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  anchorRef?: RefObject<Element | null>
  anchorRect?: AnchoredRect
  portalRootHint?: Element | null
  placement?: AnchoredPlacement
  fallbackPlacements?: readonly AnchoredPlacement[]
  margin?: number
  offset?: number
  minWidth?: AnchoredSizePolicy
  maxWidth?: AnchoredSizePolicy
  motionState?: MotionPresenceState
  /**
   * Shared dismissal: called on Escape (through the modal owner's one Escape
   * stack, modalLayer.ts, so only the topmost layer closes), and on a
   * pointerdown (window, capture phase) outside the popover, its `anchorRef`
   * element and `dismissIgnoreRefs`. Inactive while the popover is exiting.
   */
  onDismiss?: () => void
  /** Set false for popovers that close only on Escape (a click-catching layer or form handles the rest). */
  dismissOnOutsidePointer?: boolean
  /** A combobox's list: Escape (through `onDismiss`) gives focus back to the field that opened it. */
  returnFocusOnEscape?: boolean
  /**
   * A menu a tap opens from a text editor's own toolbar (the note toolbar): it leaves focus in
   * the text being typed, so the on-screen keyboard stays up. Other menus take focus (and so
   * close the keyboard, which would cover their rows).
   */
  keepTextFocusOnTouch?: boolean
  /** Elements a pointerdown may land in without dismissing (e.g. the toolbar that opened the popover). */
  dismissIgnoreRefs?: readonly RefObject<Element | null>[]
  children: ReactNode
  style?: CSSProperties
}

function useAnchoredPopoverDismiss({ active, onDismiss, outsidePointer, popoverRef, anchorRef, ignoreRefs }: {
  active: boolean
  onDismiss: (() => void) | undefined
  outsidePointer: boolean
  popoverRef: RefObject<Element | null>
  anchorRef: RefObject<Element | null> | undefined
  ignoreRefs: readonly RefObject<Element | null>[] | undefined
}) {
  const latest = useRef({ onDismiss, anchorRef, ignoreRefs })
  useLayoutEffect(() => {
    latest.current = { onDismiss, anchorRef, ignoreRefs }
  })
  const enabled = active && Boolean(onDismiss)
  useEffect(() => {
    if (!enabled || !outsidePointer) return undefined
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const { anchorRef: anchor, ignoreRefs: ignore } = latest.current
      if (popoverRef.current?.contains(target) || anchor?.current?.contains(target)) return
      if (ignore?.some((ref) => ref.current?.contains(target))) return
      latest.current.onDismiss?.()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [enabled, outsidePointer, popoverRef])
}

function elementRect(element: Element): AnchoredRect {
  return rectMetricsFromDOMRect(element.getBoundingClientRect())
}

function stylePx(value: number | undefined) {
  return value === undefined ? undefined : `${Math.max(0, value)}px`
}

export const AnchoredPopover = forwardRef<HTMLDivElement, AnchoredPopoverProps>(function AnchoredPopover({
  anchorRef,
  anchorRect,
  portalRootHint,
  placement = 'bottom-start',
  fallbackPlacements,
  margin = 8,
  offset = 4,
  minWidth = 'none',
  maxWidth = 'viewport',
  motionState = 'entered',
  onDismiss,
  dismissOnOutsidePointer = true,
  dismissIgnoreRefs,
  returnFocusOnEscape = false,
  keepTextFocusOnTouch = false,
  children,
  style,
  ...props
}, forwardedRef) {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  useAnchoredPopoverDismiss({
    active: motionState !== 'exiting',
    onDismiss,
    outsidePointer: dismissOnOutsidePointer,
    popoverRef,
    anchorRef,
    ignoreRefs: dismissIgnoreRefs,
  })
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState<AnchoredPopoverPosition | null>(null)

  // Re-bound on every render: the first render portals nothing, so a handle captured
  // only then would stay null (and outside-click checks would close menus before their
  // items' clicks land).
  useImperativeHandle(forwardedRef, () => popoverRef.current as HTMLDivElement)

  const resolveAnchorRect = useCallback(() => {
    if (anchorRect) return anchorRect
    const anchor = anchorRef?.current
    return anchor ? elementRect(anchor) : null
  }, [anchorRect, anchorRef])

  const updatePosition = useCallback(() => {
    const resolvedAnchorRect = resolveAnchorRect()
    const element = popoverRef.current
    if (!resolvedAnchorRect || !element) {
      setPosition(null)
      return
    }
    // The layout size, not the painted one: the entry motion scales the popover while it is first
    // measured, and a transform fires no later resize. A box without layout (tests) reads its rect.
    const rect = element.getBoundingClientRect()
    const next = anchoredPopoverPosition({
      anchorRect: resolvedAnchorRect,
      popoverWidth: element.offsetWidth || rect.width,
      popoverHeight: element.offsetHeight || rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: visibleViewportHeight(),
      margin,
      offset,
      preferredPlacement: placement,
      fallbackPlacements,
      minWidth,
      maxWidth,
    })
    // An unchanged placement keeps the old state, so a re-measure (every render of a menu's owner) costs no second render.
    setPosition((previous) => (deepEqual(previous, next) ? previous : next))
  }, [fallbackPlacements, margin, maxWidth, minWidth, offset, placement, resolveAnchorRect])

  useLayoutEffect(() => {
    const anchor = anchorRef?.current
    const hint = portalRootHint ?? anchor
    setPortalTarget(viewportLayerPortalTarget(hint))
  }, [anchorRef, portalRootHint])

  useLayoutEffect(() => {
    updatePosition()
  }, [updatePosition, portalTarget, children])

  useLayoutEffect(() => subscribeMobileKeyboardInsets(updatePosition), [updatePosition])

  useLayoutEffect(() => {
    const anchor = anchorRef?.current
    const element = popoverRef.current
    if (!element) return undefined

    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(updatePosition)
      : null
    if (resizeObserver) {
      resizeObserver.observe(element)
      if (anchor instanceof Element) resizeObserver.observe(anchor)
    }

    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [anchorRef, updatePosition, portalTarget])

  // Parents mount an AnchoredPopover only while it should be shown, so its
  // own lifetime is the open signal — an owner of a native child view (e.g.
  // the in-app browser's WebContentsView, which always paints above the DOM)
  // hides itself while this is registered (nativeOverlayRegistry).
  useRegisterNativeOverlay(true)

  const positioned = position !== null
  // One layer in the modal owner from the first visible frame: Escape reaches `onDismiss`
  // only while this is the topmost layer, focus goes back to the invoker on close, and a
  // `role="menu"` popover takes focus on its first item with arrow, Home/End and
  // type-ahead keys (KF8, KF9).
  useOverlayLayer(popoverRef, motionState !== 'exiting' && positioned, {
    menu: props.role === 'menu',
    keepTextFocusOnTouch,
    // A menu or a popover dialog owns focus and hands it back; a picker's list leaves it to its combobox.
    restoreFocus: props.role === 'menu' || props.role === 'dialog' || (returnFocusOnEscape && 'after-escape'),
    onEscape: onDismiss,
  })

  if (!portalTarget) return null

  const popover = (
    <MotionPopover
      {...props}
      ref={popoverRef}
      x={position?.left ?? 0}
      y={position?.top ?? 0}
      margin={0}
      portal={false}
      motionState={motionState}
      data-placement={position?.placement ?? placement}
      data-positioned={positioned ? 'true' : 'false'}
      aria-hidden={motionState === 'exiting' ? true : props['aria-hidden']}
      style={{
        ...style,
        position: 'fixed',
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: positioned ? style?.visibility ?? 'visible' : 'hidden',
        minWidth: style?.minWidth ?? stylePx(position?.minWidth),
        maxWidth: style?.maxWidth ?? stylePx(position?.maxWidth),
        maxHeight: style?.maxHeight ?? stylePx(position?.maxHeight),
      }}
    >
      {children}
    </MotionPopover>
  )

  return createPortal(popover, portalTarget)
})
