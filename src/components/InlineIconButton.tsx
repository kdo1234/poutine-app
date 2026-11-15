import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ActionIconButton } from './ActionIconButton'

type InlineIconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & {
  /** Required (Y15): an icon-only button is named by its label, never by an empty string. */
  'aria-label': string
  children: ReactNode
  buttonClassName?: string
  instantTooltip?: boolean
}

export function InlineIconButton({
  children,
  buttonClassName = 'field-inline-icon-button',
  className,
  instantTooltip = true,
  type = 'button',
  title,
  'aria-label': ariaLabel,
  ...props
}: InlineIconButtonProps) {
  return (
    <ActionIconButton
      {...props}
      label={ariaLabel}
      type={type}
      buttonClassName={buttonClassName}
      className={className}
      tooltip={title}
      instantTooltip={instantTooltip}
    >
      {children}
    </ActionIconButton>
  )
}
