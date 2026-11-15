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
          // Keep the field's focus (and the keyboard): a prevented touch sends no click, so the
          // row under the finger is chosen here.
          event.preventDefault()
          if (event.target instanceof Element) event.target.closest<HTMLElement>('[role="option"]')?.click()
        }}
      >
        {children}
      </div>
    </AppShellLayer>
  )
}
