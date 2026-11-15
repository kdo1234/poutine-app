import type { ReactNode } from 'react'
import { cx } from '../app/uiText'

type InlineNoticeProps = {
  children: ReactNode
  /** A message that changes while the panel is open is announced (`role="status"`); a fixed one is a `role="note"`. */
  live?: boolean
  className?: string
  /** The longer explanation, shown on hover (`data-tooltip`). */
  tooltip?: string
}

/**
 * The inline information line inside a panel: why an editor or list is limited, what it leaves
 * out. Not an error (NoticeCard) and not a field's validation message (FieldError).
 */
export function InlineNotice({ children, live = false, className, tooltip }: InlineNoticeProps) {
  return <p className={cx('inline-notice', className)} role={live ? 'status' : 'note'} data-tooltip={tooltip}>{children}</p>
}
