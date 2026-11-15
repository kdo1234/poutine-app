import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { useFieldError } from './useFieldError'
import { cx } from '../app/uiText'
import { blurInputOnEnter } from './inputKeyHandlers'

type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  /** The `<input>` element (focus, select, measure). */
  ref?: Ref<HTMLInputElement>
  label: string
  value: string
  icon?: ReactNode
  rightAction?: ReactNode
  dictationButton?: ReactNode
  controlClassName?: string
  inputClassName?: string
  invalid?: boolean
  /** A validation message shown under the field and tied to it (A11-14); it also makes the field invalid. */
  error?: string
  blurOnEnter?: boolean
  onChange: (value: string) => void
}

export function TextInput({
  label,
  value,
  icon,
  rightAction,
  dictationButton,
  className,
  controlClassName = 'field-control text-input-control schema-icon-control',
  inputClassName,
  invalid: invalidProp = false,
  error,
  blurOnEnter = true,
  type = 'text',
  onChange,
  onKeyDown,
  ...props
}: TextInputProps) {
  const { invalid, describedBy, message } = useFieldError(error, props['aria-describedby'], invalidProp)
  return (
    <>
    <span className={cx(controlClassName, dictationButton && 'dictatable-control dictatable-text-control', props.disabled && 'is-disabled', invalid && 'is-invalid', className)}>
      {icon}
      <input
        dir="auto"
        {...props}
        type={type}
        value={value}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={inputClassName}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          if (!event.defaultPrevented && blurOnEnter) blurInputOnEnter(event)
        }}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {rightAction}
      {dictationButton}
    </span>
    {message}
    </>
  )
}
