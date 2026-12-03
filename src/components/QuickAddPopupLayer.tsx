import { useRef, type ReactNode, type RefObject } from 'react'
import { useOverlayLayer } from './modalLayer'
import { AnchoredPopover } from './AnchoredPopover'
import { AppShellLayer } from './overlayPortal'

/**
 * The quick-add field's one owner (docs/ui-component-strategy.md "Quick Add Field"): the `@` and
 * `^` popups, the picks, the chips and the keys, for any text field ("Add task…", Quick Entry).
 * The host keeps its own input and text; this reads the text and the caret.
 */

export type QuickAddInput = HTMLInputElement | HTMLTextAreaElement

/**
 * Where a quick-add popup's rows draw: an AnchoredPopover under the field on the Mac; on iPhone
 * and iPad a tray pinned above the keyboard (--mobile-scroll-end-inset), as the picker's sheet is,
 * but not modal: the user keeps typing in the field, so a tap on the tray keeps the field's focus.
 */
export function QuickAddPopupLayer({ tray, label, anchorRef, onDismiss, children }: {
  tray: boolean
  label: string
  anchorRef: RefObject<QuickAddInput | null>
  onDismiss: () => void
  children: ReactNode
}) {
  if (!tray) {
    return (
      <AnchoredPopover className="reference-picker-popover quick-add-popover" role="dialog" aria-label={label} anchorRef={anchorRef} placement="bottom-start" onDismiss={onDismiss}>
        {children}
      </AnchoredPopover>
    )
  }
  return <QuickAddTray label={label} onDismiss={onDismiss}>{children}</QuickAddTray>
}

/** The phone's popup tray: a non-modal layer in the modal owner, so Escape reaches `onDismiss` like the anchored popup. */
function QuickAddTray({ label, onDismiss, children }: { label: string; onDismiss: () => void; children: ReactNode }) {
  const trayRef = useRef<HTMLDivElement>(null)
  useOverlayLayer(trayRef, true, { onEscape: onDismiss })
  return (
    <AppShellLayer>
      <div
        ref={trayRef}
        className="quick-add-tray"
        role="dialog"
        aria-label={label}
        onPointerDown={(event) => {
          // Keep the field's focus (and the keyboard): the row under the finger is chosen here, on
          // the press, and the click that ends the press must not reach what the closed tray uncovers.
          event.preventDefault()
          const option = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="option"]') : null
          if (!option) return
          option.click()
          swallowPressClick(event.currentTarget.ownerDocument)
        }}
      >
        {children}
      </div>
    </AppShellLayer>
  )
}

/**
 * Swallows the click that ends the current press. A prevented pointerdown keeps the focus, but
 * Pointer Events still send the press's click (WebKit 27 does), and it lands on whatever is under
 * the finger once the tray has closed: a tap on a project opened the task row beneath it. A
 * keyboard click (detail 0) passes, and the next press disarms it when no click came.
 */
function swallowPressClick(doc: Document): void {
  const disarm = () => {
    doc.removeEventListener('click', onClick, true)
    doc.removeEventListener('pointerdown', disarm, true)
  }
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0) return
    event.preventDefault()
    event.stopPropagation()
    disarm()
  }
  doc.addEventListener('click', onClick, true)
  doc.addEventListener('pointerdown', disarm, true)
}
