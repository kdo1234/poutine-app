import { playHaptic } from '../platform/haptics'

/** The pointer fields a long-press reads: a React or a DOM pointer event. */
export type LongPressPointer = { pointerType: string; button: number; clientX: number; clientY: number; pointerId: number }

/**
 * Touch/pen long-press timing, the one owner (docs/ui-component-strategy.md "Context Menu
 * System"): a touch or pen press held `delayMs` without moving `moveThresholdPx` plays the
 * selection haptic and fires; the click that ends it is then swallowed (`consumeFired`).
 * `useTouchContextMenu` (React rows) and `ObjectLinkMenuListener` (rendered markdown links) both
 * run on it.
 */
export function createLongPress(options: { delayMs?: number; moveThresholdPx?: number } = {}) {
  const { delayMs = 425, moveThresholdPx = 8 } = options
  let timer: number | null = null
  let start: { x: number; y: number; pointerId: number } | null = null
  let fired = false
  const clearTimer = () => {
    if (timer === null) return
    window.clearTimeout(timer)
    timer = null
  }
  return {
    /** A pointer went down: a touch or pen primary press starts the timer, which calls `onLongPress`. */
    down(event: LongPressPointer, onLongPress: () => void) {
      if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return
      if (event.button !== 0) return
      clearTimer()
      fired = false
      start = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
      timer = window.setTimeout(() => {
        timer = null
        fired = true
        playHaptic('selection')
        onLongPress()
      }, delayMs)
    },
    /** Moving past the threshold cancels the press (a scroll or a swipe). */
    move(event: LongPressPointer) {
      if (!start || event.pointerId !== start.pointerId) return
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > moveThresholdPx) {
        clearTimer()
        start = null
      }
    },
    /** The press ended (up, cancel, leave) or its owner went away. */
    end() {
      clearTimer()
      start = null
    },
    /** True once after a long-press fired: the click that ends the press is swallowed. */
    consumeFired(): boolean {
      if (!fired) return false
      fired = false
      return true
    },
  }
}
