import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../app/uiText'
import { textButtonClassName, type TextButtonVariant } from './textButtonDom'

type TextButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** The label. Omit for an icon-only text button (give it an `aria-label`). */
  children?: ReactNode
  /** Leading icon, rendered in the shared `.text-button-icon` slot at `--icon-action-size`. */
  icon?: ReactNode
  /** Trailing icon (a chevron, a "next" arrow), rendered after the label in the same icon slot. */
  trailingIcon?: ReactNode
  /** Extra class for the `.text-button-label` span (a feature's ellipsis or width hook). */
  labelClassName?: string
  /**
   * Render `children` straight into the button instead of the `.text-button-label` slot, for a
   * row button whose CSS lays out several parts itself (title + meta, a badge pushed to the end).
   */
  unwrappedChildren?: boolean
  variant?: TextButtonVariant
  ref?: Ref<HTMLButtonElement>
}

export function TextButton({
  children,
  className,
  icon,
  trailingIcon,
  labelClassName,
  unwrappedChildren = false,
  type = 'button',
  variant = 'default',
  ...props
}: TextButtonProps) {
  const hasLabel = children !== undefined && children !== null && children !== false
  return (
    <button {...props} type={type} className={cx(textButtonClassName(variant), className)}>
      {icon ? <span className="text-button-icon" aria-hidden="true">{icon}</span> : null}
      {unwrappedChildren
        ? children
        : hasLabel ? <span className={cx('text-button-label', labelClassName)}>{children}</span> : null}
      {trailingIcon ? <span className="text-button-icon text-button-icon-end" aria-hidden="true">{trailingIcon}</span> : null}
    </button>
  )
}
