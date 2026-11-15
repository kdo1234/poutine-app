import { useRef, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cx } from '../app/uiText'
import { useRegisterNativeOverlay } from '../app/nativeOverlayRegistry'
import { ActionIconButton } from './ActionIconButton'
import { useOverlayLayer } from './modalLayer'
import { useMotionPresence } from './motionHooks'

type CenteredPopupSize = 'sm' | 'md' | 'lg'

function stopFramePress(event: SyntheticEvent) {
  event.stopPropagation()
}

type CenteredPopupProps = {
  open: boolean
  title: string
  ariaLabel?: string
  size?: CenteredPopupSize
  children: ReactNode
  actions?: ReactNode
  closeLabel?: string
  onClose: () => void
  hideTitle?: boolean
  className?: string
  bodyClassName?: string
  actionsClassName?: string
}

export function CenteredPopup({
  open,
  title,
  ariaLabel,
  size = 'md',
  children,
  actions,
  closeLabel = 'Close',
  onClose,
  hideTitle = false,
  className,
  bodyClassName,
  actionsClassName,
}: CenteredPopupProps) {
  const presence = useMotionPresence(open)
  const backdropDismissed = useRef(false)
  const backdropRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLElement>(null)
  // The modal owner (modalLayer.ts): Escape from anywhere closes it unless a control inside
  // handled Escape itself (it prevents default), Tab stays inside, the app behind is inert
  // and its key commands wait, and focus goes back to the invoker on close.
  // Open only while `open`: the exit animation never holds the app inert or its keys (a key
  // typed right after a palette choice reaches its target).
  useOverlayLayer(frameRef, open && presence.render, { modal: true, inertRef: backdropRef, onEscape: onClose })
  // A modal always paints above every native child view (e.g. the in-app
  // browser's WebContentsView), which ignores DOM z-index entirely — such
  // owners hide themselves while this is registered (nativeOverlayRegistry).
  useRegisterNativeOverlay(presence.render)
  if (!presence.render) return null

  // Portaled to the app shell root: panels create their own stacking
  // contexts (motion transforms), so a modal rendered inside a panel subtree
  // paints BELOW sibling panels regardless of z-index. The target must stay
  // inside .app-shell — theme variables (--panel, --z-modal) are scoped to it,
  // so a document.body portal renders transparent and unstacked.
  return createPortal(
    <div
      ref={backdropRef}
      className="popup-backdrop motion-modal-backdrop"
      data-motion-state={presence.state}
      role="presentation"
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return
        backdropDismissed.current = false
        event.preventDefault()
      }}
      onPointerUp={(event) => {
        if (event.target !== event.currentTarget) return
        backdropDismissed.current = true
        onClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        if (backdropDismissed.current) {
          backdropDismissed.current = false
          return
        }
        onClose()
      }}
    >
      <section
        ref={frameRef}
        tabIndex={-1}
        className={cx('popup-frame motion-modal-frame', `popup-frame-${size}`, hideTitle && 'popup-frame-headerless', className)}
        role="dialog"
        aria-modal="true"
        aria-hidden={presence.state === 'exiting'}
        aria-label={ariaLabel ?? title}
        onPointerDown={stopFramePress}
        onPointerUp={stopFramePress}
        onClick={stopFramePress}
      >
        {hideTitle ? null : (
          <header className="popup-header">
            <h2 className="popup-title">{title}</h2>
            <ActionIconButton label={closeLabel} variant="panel" className="button-x" onClick={onClose}>
              <X />
            </ActionIconButton>
          </header>
        )}

        <div className={cx('popup-body', bodyClassName)}>{children}</div>

        {actions ? <footer className={cx('popup-actions', actionsClassName)}>{actions}</footer> : null}
      </section>
    </div>
, document.querySelector('.app-shell') ?? document.body)
}
