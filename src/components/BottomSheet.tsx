import { useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cx } from '../app/uiText'
import { useRegisterNativeOverlay } from '../app/nativeOverlayRegistry'
import { ActionIconButton } from './ActionIconButton'
import { useOverlayLayer } from './modalLayer'
import { useMotionPresence } from './motionHooks'
import { useDismissGesture } from './useDismissGesture'

type BottomSheetSize = 'sm' | 'md' | 'lg'

export interface BottomSheetProps {
  open: boolean
  title: string
  ariaLabel?: string
  size?: BottomSheetSize
  children: ReactNode
  actions?: ReactNode
  closeLabel?: string
  onClose: () => void
  hideTitle?: boolean
  /** Swipe-down-to-dismiss (mobile direct manipulation). Off by default — pass true for sheets that should track the finger, per `useDismissGesture`. */
  dismissGesture?: boolean
  className?: string
  bodyClassName?: string
  actionsClassName?: string
}

/**
 * Shared bottom sheet primitive (docs/ui-component-strategy.md "Overlays"):
 * a portaled, bottom-anchored modal surface for phone/tablet-style
 * confirmations and short flows that don't fit an anchored popover. Mirrors
 * `CenteredPopup`'s shell (portal into `.app-shell`, header/body/actions,
 * motion presence) but slides up from the bottom using the existing
 * `.motion-sheet` keyframes instead of `.motion-modal-*`.
 *
 * Reference pickers (`DynamicPickerInput`) render their own inline mobile
 * sheet because they need popover/sheet parity behind one `pickerMenu`
 * function; this component is for standalone sheets such as Learn's
 * QuickCheckSheet.
 */
export function BottomSheet({
  open,
  title,
  ariaLabel,
  size = 'md',
  children,
  actions,
  closeLabel = 'Close',
  onClose,
  hideTitle = false,
  dismissGesture = false,
  className,
  bodyClassName,
  actionsClassName,
}: BottomSheetProps) {
  const presence = useMotionPresence(open)
  const backdropRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLElement>(null)
  const gesture = useDismissGesture({
    axis: 'y',
    direction: 'positive',
    enabled: dismissGesture && open,
    onDismiss: onClose,
  })
  // The in-app browser view paints above the DOM, so it hides while this sheet is on screen.
  useRegisterNativeOverlay(presence.render)
  // The modal owner (modalLayer.ts) holds Escape (iOS Close dispatches it on document), the
  // Tab trap and the inert page while the sheet is open, and gives focus back as soon as it
  // starts closing: the exit animation never holds input.
  useOverlayLayer(frameRef, open && presence.render, { modal: true, inertRef: backdropRef, onEscape: onClose })

  if (!presence.render) return null

  // Portaled to the app shell root for the same reason CenteredPopup is:
  // panels create their own stacking contexts, so a sheet mounted inside a
  // panel subtree would paint below sibling panels regardless of z-index.
  return createPortal(
    <div
      ref={backdropRef}
      className="popup-backdrop bottom-sheet-backdrop motion-modal-backdrop"
      data-motion-state={presence.state}
      role="presentation"
      onPointerDown={onClose}
    >
      <section
        ref={frameRef}
        tabIndex={-1}
        className={cx('popup-frame', 'bottom-sheet-frame', `bottom-sheet-frame-${size}`, `popup-frame-${size}`, 'motion-sheet', className)}
        style={dismissGesture && gesture.offset ? ({ '--motion-sheet-offset-y': `${gesture.offset}px` } as CSSProperties) : undefined}
        data-motion-state={presence.state}
        role="dialog"
        aria-modal="true"
        aria-hidden={presence.state === 'exiting'}
        aria-label={ariaLabel ?? title}
        {...(dismissGesture ? gesture.bind : {})}
        onPointerDown={(event) => {
          // Pressing inside the sheet never reaches the backdrop's close handler,
          // including when the dismiss gesture tracks the same pointerdown.
          event.stopPropagation()
          if (dismissGesture) gesture.bind.onPointerDown(event)
        }}
      >
        {hideTitle ? null : (
          <header className="popup-header bottom-sheet-header">
            <h2 className="popup-title">{title}</h2>
            <ActionIconButton label={closeLabel} variant="panel" className="button-x" onClick={onClose}>
              <X />
            </ActionIconButton>
          </header>
        )}

        <div className={cx('popup-body bottom-sheet-body', bodyClassName)}>{children}</div>

        {actions ? <footer className={cx('popup-actions bottom-sheet-actions', actionsClassName)}>{actions}</footer> : null}
      </section>
    </div>,
    document.querySelector('.app-shell') ?? document.body,
  )
}
