import { useCallback, useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { ActionIconButton } from './ActionIconButton'
import { useOverlayLayer } from './modalLayer'

/**
 * A dialog drawn over ONE panel (`scope`), not the app: the panel's content is inert while it is open,
 * every other panel, tab and tab group stays usable, and Escape closes it only when focus is inside it.
 * Same frame, header and actions as `CenteredPopup`. It takes focus only when focus was already in that
 * panel (or nowhere), so a dialog for one chat never pulls the person out of another panel.
 */
export function PanelScopedPopup({
  scope,
  title,
  children,
  actions,
  closeLabel = 'Close',
  initialFocusRef,
  onClose,
}: {
  scope: HTMLElement
  title: string
  children: ReactNode
  actions?: ReactNode
  closeLabel?: string
  /** The control focused on open (when the panel had focus). */
  initialFocusRef?: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const overlayRef = useRef<HTMLDivElement>(null)
  // The layer stack owns Escape (IME-safe) and the panel-only inert hold (modalLayer `scope`).
  const scopeOf = useCallback(() => scope, [scope])
  useOverlayLayer(overlayRef, true, { scope: scopeOf, inertRef: overlayRef, restoreFocus: false, onEscape: onClose })

  useEffect(() => {
    const active = document.activeElement
    if (!active || active === document.body || scope.contains(active)) (initialFocusRef?.current ?? overlayRef.current)?.focus()
  }, [scope, initialFocusRef])

  return createPortal(
    <div
      ref={overlayRef}
      className="popup-backdrop popup-backdrop-panel"
      role="presentation"
      tabIndex={-1}
    >
      <section className="popup-frame popup-frame-sm" role="dialog" aria-modal="true" aria-label={title}>
        <header className="popup-header">
          <h2 className="popup-title">{title}</h2>
          <ActionIconButton label={closeLabel} variant="panel" className="button-x" onClick={onClose}>
            <X />
          </ActionIconButton>
        </header>
        <div className="popup-body">{children}</div>
        {actions ? <footer className="popup-actions">{actions}</footer> : null}
      </section>
    </div>,
    scope,
  )
}
