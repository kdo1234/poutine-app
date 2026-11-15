import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'

type PersonNamePillProps = {
  label: string
  personId?: string
  className: string
  icon?: ReactNode
  trailing?: ReactNode
  truncateLabel?: boolean
  onOpenPerson?: (personId: string) => void
}

export function PersonNamePill({ label, personId, className, icon, trailing, truncateLabel = false, onOpenPerson }: PersonNamePillProps) {
  const canOpen = Boolean(personId && onOpenPerson)
  const openLabel = `Open ${label}`
  const content = (
    <span className={className}>
      {icon}
      {truncateLabel ? <span className="person-pill-label">{label}</span> : label}
      {trailing}
    </span>
  )

  if (!canOpen) {
    return (
      <span className="hover-action-container person-pill-wrapper">
        {content}
      </span>
    )
  }

  // The pill only ever sits inside a preview row, which is itself the row's button element:
  // a button element here would nest one button inside another (FR66). So it is part of the
  // row control: a click or tap anywhere on the pill opens the person (and not the
  // row's object); keyboard users reach the person through the row's context menu ("Open <person>", panelMenuActions rowPeople).
  return (
    <span
      className="hover-action-container person-pill-wrapper person-pill-button"
      title={openLabel}
      data-person-open={personId}
      onClick={(event) => {
        // Stop the click from also opening the row's own object.
        event.stopPropagation()
        event.preventDefault()
        if (personId) onOpenPerson?.(personId)
      }}
    >
      {content}
      <span
        className="button-base button-icon-inline field-inline-icon-button hover-action-layer hover-action-overlay-end person-pill-open-button"
        aria-hidden="true"
      >
        <ArrowUpRight size={13} />
      </span>
    </span>
  )
}
