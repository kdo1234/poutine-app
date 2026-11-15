import type { FocusEventHandler, KeyboardEventHandler, ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { cx } from '../app/uiText'
import { blurInputOnEnter } from './inputKeyHandlers'
import type { ComboboxFieldProps } from './comboboxKeys'

type SearchInputProps = {
  label: string
  value: string
  placeholder?: string
  disabled?: boolean
  className?: string
  dictationButton?: ReactNode
  onChange: (value: string) => void
}

type SearchInputChromeProps = {
  label: string
  value: string
  placeholder?: string
  disabled?: boolean
  className?: string
  dictationButton?: ReactNode
  as?: 'div' | 'span'
  inputRef?: SearchInputChromeRef<HTMLInputElement>
  rootRef?: SearchInputChromeRef<HTMLDivElement | HTMLSpanElement>
  /** The combobox owner's field ARIA (`useComboboxKeys(...).fieldProps`) when this field drives a list. */
  combobox?: ComboboxFieldProps
  onFocus?: FocusEventHandler<HTMLInputElement>
  onBlur?: FocusEventHandler<HTMLInputElement>
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
  onChange: (value: string) => void
}

type SearchInputChromeRef<T> = { current: T | null } | ((value: T | null) => void)

function setSearchInputChromeRef<T>(ref: SearchInputChromeRef<T> | undefined, value: T | null) {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
    return
  }
  ref.current = value
}

export function SearchInputChrome({
  label,
  value,
  placeholder = 'Search',
  disabled = false,
  className,
  dictationButton,
  as = 'div',
  inputRef,
  rootRef,
  combobox,
  onFocus,
  onBlur,
  onKeyDown,
  onChange,
}: SearchInputChromeProps) {
  const content = (
    <>
      <span className="sr-only">{label}</span>
      <Search size={15} aria-hidden="true" />
      <span className="search-input-control">
        <input
          dir="auto"
          ref={(node) => setSearchInputChromeRef(inputRef, node)}
          disabled={disabled}
          type="text"
          value={value}
          placeholder={placeholder}
          aria-label={label}
          role="searchbox"
          {...combobox}
          enterKeyHint="search"
          onFocus={onFocus}
          onBlur={onBlur}
          onKeyDown={onKeyDown ?? blurInputOnEnter}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
        {value ? (
          <button type="button" className="button-base button-icon-inline button-x search-input-clear" aria-label={`Clear ${label}`} disabled={disabled} onClick={() => onChange('')}>
            <X aria-hidden="true" />
          </button>
        ) : null}
        {dictationButton}
      </span>
    </>
  )
  const rootClassName = cx('field-control search-input', disabled && 'is-disabled', className)
  if (as === 'span') {
    return (
      <span
        ref={(node) => setSearchInputChromeRef(rootRef, node)}
        className={rootClassName}
      >
        {content}
      </span>
    )
  }
  return (
    <div
      ref={(node) => setSearchInputChromeRef(rootRef, node)}
      className={rootClassName}
    >
      {content}
    </div>
  )
}

export function SearchInput({ label, value, placeholder = 'Search', disabled = false, className, dictationButton, onChange }: SearchInputProps) {
  return (
    <SearchInputChrome
      className={className}
      disabled={disabled}
      label={label}
      value={value}
      placeholder={placeholder}
      onChange={onChange}
      dictationButton={dictationButton}
    />
  )
}
