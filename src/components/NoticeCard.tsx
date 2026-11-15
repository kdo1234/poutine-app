import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Copy, X } from 'lucide-react'
import { TextButton } from './TextButton'
import { errorRefLabel } from '../domain/errorRef'

type NoticeCardProps = {
  title: string
  heading?: string
  message: string
  onCopy?: () => void
  onDismiss: () => void
  dismissLabel?: string
  /** One fix the user can apply directly (e.g. "Open Settings" for a missing permission). */
  action?: { label: string; onClick: () => void }
  /** A second answer beside `action`, for a notice that asks a question. */
  secondaryAction?: { label: string; onClick: () => void }
  /** The error's reference id (OB3), shown as "Ref …"; Copy then reads "Copy details". */
  reference?: string
  /** `info`: something that happened, not an error (a status, neutral colors, Dismiss). */
  tone?: 'info'
  /**
   * Goes away by itself (`onDismiss`) after this long. The pointer over it or focus inside it holds
   * it, and the full time starts again once both have left, so the user never loses Undo mid-reach.
   */
  autoDismissMs?: number
  /** A timed notice with nothing to press: it shows as a toast whose only button is its close X; the rest never takes a click, so it cannot cover a control under it. */
  toast?: boolean
}

export function NoticeCard({ heading = 'Error', message, onCopy, onDismiss, dismissLabel, action, secondaryAction, reference, tone, autoDismissMs, toast }: NoticeCardProps) {
  const errorClass = tone === 'info' ? '' : ' button-error'
  const dismissName = dismissLabel ?? (tone === 'info' ? 'Dismiss' : 'Dismiss error')
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const held = hovered || focused
  const onDismissRef = useRef(onDismiss)
  useEffect(() => { onDismissRef.current = onDismiss }, [onDismiss])
  useEffect(() => {
    if (!autoDismissMs || held) return
    const timer = setTimeout(() => onDismissRef.current(), autoDismissMs)
    return () => clearTimeout(timer)
    // A new message (the notice published again) starts the full time again.
  }, [autoDismissMs, held, message])
  const swipeStartRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const [swipeOffset, setSwipeOffset] = useState<{ x: number; y: number } | null>(null)
  const [swiping, setSwiping] = useState(false)
  const swipeStyle: CSSProperties | undefined = swipeOffset
    ? {
        transform: `translate(${swipeOffset.x}px, ${Math.max(0, swipeOffset.y)}px)`,
        opacity: Math.max(0.35, 1 - (Math.abs(swipeOffset.x) + Math.max(0, swipeOffset.y)) / 260),
      }
    : undefined

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('button')) return
    swipeStartRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = swipeStartRef.current
    if (!start || start.pointerId !== event.pointerId) return
    const x = event.clientX - start.x
    const y = event.clientY - start.y
    if (Math.abs(x) < 8 && Math.abs(y) < 8) return
    setSwiping(true)
    setSwipeOffset({ x, y: Math.max(0, y) })
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    const start = swipeStartRef.current
    if (!start || start.pointerId !== event.pointerId) return
    const x = event.clientX - start.x
    const y = event.clientY - start.y
    swipeStartRef.current = null
    setSwiping(false)
    setSwipeOffset(null)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    if (Math.abs(x) >= 72 || y >= 72) onDismiss()
  }

  return (
    <div
      className="error-notice"
      role={tone === 'info' ? 'status' : 'alert'}
      data-tone={tone}
      data-toast={toast ? 'true' : undefined}
      data-swipe-active={swiping ? 'true' : undefined}
      style={swipeStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <strong>{heading}</strong>
      <div className="error-notice-actions">
        {toast ? null : [action, secondaryAction].map((button) => (button ? (
          <TextButton key={button.label} className={errorClass.trim() || undefined} onClick={button.onClick}>
            {button.label}
          </TextButton>
        ) : null))}
        {onCopy && !toast ? (
          <button type="button" className={`button-base button-icon-inline button-x${errorClass}`} aria-label={reference ? 'Copy details' : 'Copy'} data-tooltip={reference ? 'Copy details' : undefined} onClick={onCopy}>
            <Copy />
          </button>
        ) : null}
        <button type="button" className={`button-base button-icon-inline button-x${errorClass}`} aria-label={dismissName} onClick={onDismiss}>
          <X />
        </button>
      </div>
      <span>
        {message}
      </span>
      {reference ? <small className="error-notice-ref">{errorRefLabel(reference)}</small> : null}
    </div>
  )
}
