import { forwardRef, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { cx } from '../app/uiText'
import { ActionIconButton } from './ActionIconButton'
import { useFieldError } from './useFieldError'
import { textareaCanExpand, textareaRows } from './textareaInputModel'

type TextareaInputProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange'> & {
  label: string
  value: string
  dictationButton?: ReactNode
  copyButton?: ReactNode
  /** Drawn over the textarea inside its frame, such as the `TextLinkLayer` of a plain text field. */
  overlay?: ReactNode
  expanded?: boolean
  expandable?: boolean
  invalid?: boolean
  /** A validation message shown under the field and tied to it (A11-14); it also makes the field invalid. */
  error?: string
  controlClassName?: string
  textareaClassName?: string
  onChange: (value: string) => void
  onToggleExpanded?: () => void
}

export const TextareaInput = forwardRef<HTMLTextAreaElement, TextareaInputProps>(function TextareaInput({
  label,
  value,
  dictationButton,
  copyButton,
  overlay,
  expanded = false,
  expandable = false,
  invalid: invalidProp = false,
  error,
  controlClassName = 'field-control textarea-control dictatable-control multiline-textarea-control',
  textareaClassName = 'textarea-control-input multiline-textarea',
  className,
  rows,
  onChange,
  onToggleExpanded,
  ...props
}, ref) {
  const canExpand = expandable && textareaCanExpand(value)
  const { invalid, describedBy, message } = useFieldError(error, props['aria-describedby'], invalidProp)
  return (
    <>
    <span className={cx(controlClassName, props.disabled && 'is-disabled', invalid && 'is-invalid', className)}>
      <textarea
        dir="auto"
        {...props}
        ref={ref}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={textareaClassName}
        rows={rows ?? textareaRows(value, expanded)}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {overlay}
      {canExpand ? (
        <ActionIconButton className="textarea-expand-button" label={expanded ? 'Collapse text area' : 'Expand text area'} onClick={onToggleExpanded}>
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </ActionIconButton>
      ) : null}
      {copyButton}
      {dictationButton}
    </span>
    {message}
    </>
  )
})

/**
 * A hidden or off-screen textarea that mirrors an editor surface for assistive tech and tests.
 * It is not a visible field, so it takes no field chrome (UI-1).
 */
export function EditorTextBridge({
  label,
  value,
  className,
  readOnly,
  disabled,
  hidden = false,
  onChange,
  onFocus,
}: {
  label: string
  value: string
  className: string
  readOnly?: boolean
  disabled?: boolean
  /** Out of the tab order and the accessibility tree. */
  hidden?: boolean
  onChange?: (value: string) => void
  onFocus?: () => void
}) {
  return (
    <textarea
      aria-label={label}
      className={className}
      value={value}
      readOnly={readOnly}
      disabled={disabled}
      tabIndex={hidden ? -1 : undefined}
      aria-hidden={hidden ? true : undefined}
      onChange={onChange ? (event) => onChange(event.target.value) : undefined}
      onFocus={onFocus}
    />
  )
}
