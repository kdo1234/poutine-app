import { useEffect, useId, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../app/uiText'

// The optional-date field primitive for iPhone/iPad (docs/ui-component-strategy.md,
// Mobile-Specific Shared Primitives). It owns its native date input rather than composing
// DateInput: a native Reset (clearing a set date) must reach the parent at once, while
// DateInput buffers picker changes until blur and drops a spurious empty change.

export type OptionalDatePickerProps = {
  value?: string
  label?: string
  icon?: ReactNode
  disabled?: boolean
  id?: string
  invalid?: boolean
  inputClassName?: string
  onChange: (value: string) => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void
  'aria-describedby'?: string
  'aria-label'?: string
  'data-tooltip'?: string
}

export function OptionalDatePicker({
  value = '',
  label,
  icon,
  disabled,
  id,
  invalid,
  inputClassName,
  onChange,
  onKeyDown,
  onBlur,
  'aria-describedby': ariaDescribedBy,
  'aria-label': ariaLabel,
  'data-tooltip': dataTooltip,
}: OptionalDatePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const generatedId = useId()
  const inputId = id ?? `optional-date-picker-${generatedId}`
  // The visible placeholder label is the input's name while it shows; hidden from the tree it was
  // text the iOS audit saw on screen but not in the accessibility tree (elementDetection).
  const labelId = `${inputId}-label`
  const showsLabel = !value && Boolean(label)
  const namedByLabel = showsLabel && !ariaLabel

  // Sync parent value → DOM when changed externally (e.g. clear from another panel)
  // while the picker is not open. Using defaultValue keeps the input uncontrolled so
  // React never writes node.value during a render, which would close the iOS picker.
  useEffect(() => {
    const el = inputRef.current
    if (el && document.activeElement !== el) el.value = value
  }, [value])

  return (
    <span
      className={cx('field-control text-input-control date-picker-control', disabled && 'is-disabled', invalid && 'is-invalid')}
      data-tooltip={dataTooltip}
    >
      {icon ? (
        <span aria-hidden="true" style={{ display: 'inline-grid', placeItems: 'center', width: 'var(--icon-inline-size)', height: 'var(--icon-inline-size)', flexShrink: 0, color: value ? 'var(--field-text)' : 'var(--field-placeholder)', lineHeight: '1', pointerEvents: 'none' }}>
          {icon}
        </span>
      ) : null}
      {showsLabel ? (
        <span id={labelId} style={{ position: 'absolute', insetInlineStart: 'calc(var(--icon-inline-size, 15px) + 18px)', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: 'var(--field-placeholder)', fontSize: 'var(--type-control-size)', fontWeight: 'var(--type-control-weight)', userSelect: 'none', whiteSpace: 'nowrap', right: 'var(--button-inline-size, 24px)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {label}
        </span>
      ) : null}
      <input
        ref={inputRef}
        id={inputId}
        type="date"
        defaultValue={value}
        disabled={disabled}
        aria-label={namedByLabel ? undefined : (ariaLabel ?? label)}
        aria-labelledby={namedByLabel ? labelId : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
        className={inputClassName}
        style={{ border: 'none', background: 'transparent', paddingInlineStart: 'var(--space-1-5)', paddingInlineEnd: 'var(--button-inline-size)', minWidth: '10ch' }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onChange={(e) => {
          const next = e.currentTarget.value
          if (next !== '' || value !== '') onChange(next)
        }}
      />
      {/* position:absolute keeps the button out of flex flow so the field-control
          width never changes when a value appears or is cleared. */}
      <button
        type="button"
        className="button-base button-icon-inline button-x"
        aria-label="Clear date"
        aria-hidden={!value || undefined}
        tabIndex={value ? 0 : -1}
        disabled={disabled}
        style={{ position: 'absolute', insetInlineEnd: 0, top: '50%', transform: 'translateY(-50%)', display: value ? 'flex' : 'none', alignItems: 'center', justifyContent: 'center', width: 'var(--button-inline-size)', height: 'var(--button-inline-size)', padding: 0, cursor: 'pointer', color: 'var(--field-text)', fontSize: 'var(--icon-inline-size)', lineHeight: '1' }}
        onClick={() => { if (inputRef.current) inputRef.current.value = ''; onChange('') }}
      >
        <X aria-hidden="true" />
      </button>
    </span>
  )
}
