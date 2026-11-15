import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { BottomSheet } from './BottomSheet'
import { TextButton } from './TextButton'

/**
 * iPhone/iPad note details (N1; docs/ui-component-strategy.md "Mobile Note Editor
 * Chrome"). The note's project, task, transcript, people and source chat live in
 * this sheet instead of a chip row above the text; the sheet composes the same
 * field components the Mac panel shows inline.
 */
export function NoteDetailsSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <BottomSheet open={open} title="Details" ariaLabel="Note details" size="lg" dismissGesture onClose={onClose} className="note-details-sheet" bodyClassName="note-details-sheet-body">
      {children}
    </BottomSheet>
  )
}

/** Compact line under the title, shown only when at least one detail is set; tapping it opens the sheet. */
export function NoteDetailsLine({ parts, onOpen }: { parts: readonly string[]; onOpen: () => void }) {
  const visible = parts.map((part) => part.trim()).filter(Boolean)
  if (visible.length === 0) return null
  const summary = visible.join(' · ')
  return (
    <TextButton
      className="button-borderless note-summary-line"
      labelClassName="note-summary-line-text"
      icon={<Info />}
      aria-label={`Details: ${summary}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        onOpen()
      }}
    >
      {summary}
    </TextButton>
  )
}
