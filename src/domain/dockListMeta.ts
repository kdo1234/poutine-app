import type { ReactNode } from 'react'

export type DockListMetaItem = {
  id: string
  label: string
  icon?: ReactNode
  tone?: 'default' | 'info' | 'muted' | 'urgent' | 'success'
  className?: string
  personId?: string
  /** A tag pill: a list that can filter by tag shows it as a button. */
  tag?: string
  /** A `^name` left in a task's title (a native capture's): the pill opens the project picker. */
  pickProject?: string
  iconOnly?: boolean
  ariaLabel?: string
}
