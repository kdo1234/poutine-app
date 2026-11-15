import type { ReactNode } from 'react'
import { cx } from '../app/uiText'

/**
 * UI-6: a vertical stack of groups, and the one owner of the lines between them. Each direct
 * child is a group; the stack draws one line between each two adjacent groups, never above the
 * first or below the last, so a section never draws its own line and a section that renders
 * nothing leaves no line behind. Things that read as one (a list and its status line) go in one
 * `SectionGroup`, which the stack treats as a single group.
 */
export function SectionStack({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx('section-stack', className)}>{children}</div>
}

/** Several elements the enclosing `SectionStack` treats as one group: no line between them. */
export function SectionGroup({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx('section-group', className)}>{children}</div>
}
