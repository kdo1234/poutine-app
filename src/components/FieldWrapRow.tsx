import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../app/uiText'

type FieldWrapRowProps = {
  children: ReactNode
  className?: string
  /** Override CSS gap. Defaults to --density-field-gap (set per device class on app-shell). */
  gap?: number | string
}

export function FieldWrapRow({ children, className, gap }: FieldWrapRowProps) {
  const style: CSSProperties | undefined = gap !== undefined ? { gap } : undefined
  return (
    <div
      className={cx('form-field-grid natural-width-grid field-wrap-row', className)}
      style={style}
    >
      {children}
    </div>
  )
}
