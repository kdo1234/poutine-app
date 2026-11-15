import type { ReactNode } from 'react'
import { cx } from '../app/uiText'
import { PersonNamePill } from './PersonNamePill'

type PreviewMetaPillItem = {
  id: string
  label: string
  icon?: ReactNode
  tone?: 'default' | 'info' | 'muted' | 'urgent' | 'success'
  className?: string
  personId?: string
  tag?: string
  pickProject?: string
  iconOnly?: boolean
  ariaLabel?: string
}

type PreviewMetaPillsProps = {
  items: PreviewMetaPillItem[]
  className?: string
  onOpenPerson?: (personId: string) => void
  /** Filters the list to a tag pill's tag (only a list that can filter passes it). */
  onSelectTag?: (tag: string) => void
  /** Opens the project picker for a `^name` left in the title, at the pill. */
  onPickProject?: (name: string, anchor: HTMLElement) => void
}

export function PreviewMetaPills({ items, className, onOpenPerson, onSelectTag, onPickProject }: PreviewMetaPillsProps) {
  const visibleItems = items.filter((item) => item.label || item.iconOnly)
  if (visibleItems.length === 0) return null

  return (
    <span className={cx('preview-meta-pills dock-row-meta', className)}>
      {visibleItems.map((item) => {
        const className = cx('preview-meta-pill dock-row-chip', `is-${item.tone ?? 'default'}`, item.className)
        // A list row is one button (A11-2): these pills are spans that take the click, as
        // PersonNamePill does; the row's context menu is the keyboard path.
        if (item.pickProject && onPickProject) {
          const name = item.pickProject
          return (
            <span
              className={cx(className, 'preview-meta-pill-action')}
              key={item.id}
              title={`Pick a project for ^${name}`}
              data-pick-project={name}
              onClick={(event) => {
                // Stop the click from also opening the row's own object.
                event.stopPropagation()
                event.preventDefault()
                onPickProject(name, event.currentTarget)
              }}
            >
              {item.icon}
              {item.label}
            </span>
          )
        }
        if (item.tag && onSelectTag) {
          const tag = item.tag
          return (
            <span
              className={cx(className, 'preview-meta-pill-action')}
              key={item.id}
              title={`Show only tag ${tag}`}
              data-select-tag={tag}
              onClick={(event) => {
                event.stopPropagation()
                event.preventDefault()
                onSelectTag(tag)
              }}
            >
              {item.icon}
              {item.label}
            </span>
          )
        }
        return item.personId ? (
          <PersonNamePill
            className={className}
            icon={item.icon}
            key={item.id}
            label={item.label}
            personId={item.personId}
            onOpenPerson={onOpenPerson}
          />
        ) : (
          <span className={className} aria-label={item.iconOnly ? item.ariaLabel || item.label : undefined} key={item.id}>
            {item.icon}
            {item.iconOnly ? <span className="sr-only">{item.ariaLabel || item.label}</span> : item.label}
          </span>
        )
      })}
    </span>
  )
}
