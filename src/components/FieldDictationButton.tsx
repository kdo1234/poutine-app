import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from '../app/uiText'
import { InlineIconButton } from './InlineIconButton'

type FieldDictationButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-label'> & {
  'aria-label': string
  children: ReactNode
}

export function FieldDictationButton({ children, className, ...props }: FieldDictationButtonProps) {
  return (
    <InlineIconButton {...props} className={cx('field-dictation-button', className)}>
      <span className="field-dictation-button-icon">{children}</span>
    </InlineIconButton>
  )
}
