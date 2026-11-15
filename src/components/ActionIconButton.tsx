import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../app/uiText'

export type ActionIconButtonVariant = 'inline' | 'panel' | 'toolbar' | 'plain'

type ActionIconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-label'> & {
  children: ReactNode
  label: string
  tooltip?: string
  variant?: ActionIconButtonVariant
  buttonClassName?: string
  instantTooltip?: boolean
  type?: ButtonHTMLAttributes<HTMLButtonElement>['type']
}

function classNameForVariant(variant: ActionIconButtonVariant) {
  if (variant === 'panel') return 'button-base button-icon-action panel-raw-button'
  if (variant === 'toolbar') return 'button-base button-icon-toolbar icon-button'
  if (variant === 'plain') return 'button-base'
  return 'button-base button-icon-inline field-inline-icon-button'
}

export const ActionIconButton = forwardRef<HTMLButtonElement, ActionIconButtonProps>(function ActionIconButton({
  children,
  className,
  label,
  tooltip: _tooltip,
  variant = 'inline',
  buttonClassName,
  instantTooltip: _instantTooltip = true,
  type = 'button',
  title: _title,
  ...props
}, ref) {
  void _tooltip
  void _instantTooltip
  void _title
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={cx(classNameForVariant(variant), buttonClassName, className)}
      aria-label={label}
    >
      {children}
    </button>
  )
})
