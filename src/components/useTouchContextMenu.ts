import { useCallback, useEffect, useState, type PointerEvent } from 'react'
import { createLongPress } from './longPress'

/**
 * Touch/pen long-press → contextmenu synthesizer for a React element (the timing is `createLongPress`).
 *
 * Extracted from `ObjectList.tsx`'s `ObjectPreviewRow` so non-object list
 * rows (e.g. chat list) can get the same long-press → context-menu
 * behavior without duplicating the timer/movement-cancel logic.
 *
 * Usage:
 *   const press = useTouchContextMenu({ onContextMenu, disabled })
 *   <button
 *     onClick={(e) => { if (press.suppressClickAfterLongPress(e)) return; ... }}
 *     onContextMenu={onContextMenu}
 *     onPointerDown={press.onPointerDown}
 *     onPointerMove={press.onPointerMove}
 *     onPointerUp={press.onPointerUp}
 *     onPointerCancel={press.onPointerCancel}
 *     onPointerLeave={press.onPointerLeave}
 *   />
 */
export function useTouchContextMenu<T extends Element>(opts: {
  onContextMenu: ((event: PointerEvent<T>) => void) | undefined
  disabled?: boolean
  delayMs?: number
  moveThresholdPx?: number
}) {
  const { onContextMenu, disabled = false, delayMs, moveThresholdPx } = opts
  const [press] = useState(() => createLongPress({ delayMs, moveThresholdPx }))

  useEffect(() => () => press.end(), [press])

  const onPointerDown = useCallback((event: PointerEvent<T>) => {
    if (disabled || !onContextMenu) return
    press.down(event, () => onContextMenu(event))
  }, [disabled, onContextMenu, press])

  const onPointerMove = useCallback((event: PointerEvent<T>) => press.move(event), [press])

  const endPress = useCallback(() => press.end(), [press])

  /** Call from `onClick`. Returns true if the click should be swallowed because
   * a long-press just fired. */
  const suppressClickAfterLongPress = useCallback((event: { preventDefault: () => void; stopPropagation: () => void }) => {
    if (!press.consumeFired()) return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }, [press])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: endPress,
    onPointerCancel: endPress,
    onPointerLeave: endPress,
    suppressClickAfterLongPress,
  }
}
