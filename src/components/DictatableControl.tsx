import type { ReactNode } from 'react'
import { cx } from '../app/uiText'

type DictatableControlProps = {
  children: ReactNode
  className?: string
  dictationButton: ReactNode
  referenceAction?: ReactNode
}

export function DictatableControl({ children, className, dictationButton, referenceAction }: DictatableControlProps) {
  return (
    <span className={cx('field-control text-input-control dictatable-control dictatable-text-control', referenceAction && 'reference-input-control', className)}>
      {children}
      {referenceAction}
      {dictationButton}
    </span>
  )
}
