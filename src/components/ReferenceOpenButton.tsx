import { ArrowUpRight } from 'lucide-react'
import type { WorkspaceOpenMode } from '../app/types'
import { useObjectLink, type ObjectLinkSubject } from './useObjectLink'

/**
 * A reference field's open (↗) button: it opens the referenced object the way every object link
 * does (`useObjectLink`: the click mapping, middle-click, the object menu on right-click or
 * long-press). It keeps the field's input focused and its click from reaching the field.
 */
export function ReferenceOpenButton({ label, target, onOpen }: { label: string; target: ObjectLinkSubject; onOpen: (mode: WorkspaceOpenMode) => void }) {
  const link = useObjectLink(target, onOpen)
  return (
    <button
      type="button"
      className="button-base button-icon-inline field-inline-icon-button hover-action-layer hover-action-inline reference-open-button"
      aria-label={label}
      {...link}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        link.onClick?.(event)
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <ArrowUpRight size={14} />
    </button>
  )
}
