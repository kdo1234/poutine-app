import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from 'react'
import { Check } from 'lucide-react'
import { cx } from '../app/uiText'
import { intakeFileList } from '../domain/fileIntake'
import { useFieldError } from './useFieldError'
import { clearTransientBoolean, expireTransientBooleanSoon, readTransientBoolean, readTransientOpenedAt, writeTransientBoolean } from './transientControlState'
import { nowMs } from '../domain/dateKeys'

type SelectInputProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & {
  label: string
  value: string
  icon?: ReactNode
  controlClassName?: string
  /** Class for the `<select>` itself (`className` goes on the wrapper). */
  inputClassName?: string
  invalid?: boolean
  /** A validation message shown under the field and tied to it (A11-14); it also makes the field invalid. */
  error?: string
  onChange: (value: string) => void
}

export function SelectInput({ label, value, icon, className, controlClassName = 'field-control text-input-control schema-icon-control schema-select-control', inputClassName, invalid: invalidProp = false, error, onChange, children, ...props }: SelectInputProps) {
  const { invalid, describedBy, message } = useFieldError(error, props['aria-describedby'], invalidProp)
  return (
    <>
    <span className={cx(controlClassName, props.disabled && 'is-disabled', invalid && 'is-invalid', className)}>
      {icon}
      <select {...props} className={inputClassName} value={value} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} onChange={(event) => onChange(event.currentTarget.value)}>
        {children}
      </select>
    </span>
    {message}
    </>
  )
}

type DateInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> & {
  label: string
  value: string
  icon?: ReactNode
  controlClassName?: string
  inputClassName?: string
  invalid?: boolean
  pickerPersistKey?: string
  onChange: (value: string) => void
}

export function DateInput({ label, value, icon, className, controlClassName = 'field-control text-input-control date-picker-control schema-icon-control', inputClassName, invalid = false, pickerPersistKey, onChange, ...props }: DateInputProps) {
  const isEmpty = !value || !String(value).trim()
  // Track the last value we forwarded upstream so the spurious-empty-event guard
  // below stays accurate even before React re-renders with the new prop value.
  const lastSentRef = useRef(value)
  const pickerActiveRef = useRef(readTransientBoolean(pickerPersistKey, false))
  // Use an UNCONTROLLED input (defaultValue, no value prop) so React never calls
  // node.value = ... after the initial mount. React's controlled-value reconciliation
  // always overwrites the DOM value to match the prop — even when the new and old prop
  // are identical — because it compares the prop against what React *last set*, not the
  // current DOM value. iOS WKWebView interprets any programmatic write to node.value
  // while the native date picker is open as "selection confirmed" and closes the picker.
  //
  // With an uncontrolled input, iOS freely controls node.value while the picker is
  // open. We sync the parent prop → DOM imperatively via a ref, but only when the
  // picker is idle. All change events during picking are buffered in pendingValueRef
  // and committed to the parent in a single onChange call on blur (picker close).
  const inputRef = useRef<HTMLInputElement>(null)
  const pendingValueRef = useRef<string | null>(null)

  useEffect(() => {
    lastSentRef.current = value
  }, [value])

  // Imperatively sync parent value → DOM when the picker is not active.
  // React won't do this automatically because the input is uncontrolled.
  useEffect(() => {
    if (pickerActiveRef.current) return
    const el = inputRef.current
    if (el && el.value !== value) el.value = value
  }, [value])

  useEffect(() => {
    return () => {
      if (pickerActiveRef.current) expireTransientBooleanSoon(pickerPersistKey)
      else clearTransientBoolean(pickerPersistKey)
    }
  }, [pickerPersistKey])
  useEffect(() => {
    if (!pickerPersistKey) return
    if (!pickerActiveRef.current) return
    // Guard: if the picker was opened less than 300 ms ago, showPicker() is already
    // in flight from the original tap. Calling it a second time while the iOS native
    // picker is already open can cause iOS to close it.
    const openedAt = readTransientOpenedAt(pickerPersistKey)
    const msSinceOpen = openedAt !== null ? nowMs() - openedAt : Infinity
    if (msSinceOpen < 300) {
      return
    }
    const escape = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape
      : (value: string) => value.replace(/["\\]/g, '\\$&')
    const input = document.querySelector<HTMLInputElement>(`input[data-picker-persist-key="${escape(pickerPersistKey)}"]`)
    if (!input) return
    input.focus({ preventScroll: true })
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker()
      } catch {
        // best-effort: showPicker needs a live user activation in some WebViews; focus still restores the field
        // Some WebViews require a live user activation for showPicker(). Focus
        // still restores the field after an autosave remount.
      }
    }
  }, [pickerPersistKey])
  return (
    <span className={cx(controlClassName, props.disabled && 'is-disabled', invalid && 'is-invalid', className)}>
      {icon}
      <input {...props} ref={inputRef} type="date" defaultValue={value} className={inputClassName} data-empty={isEmpty ? 'true' : undefined} data-picker-persist-key={pickerPersistKey} aria-label={label} aria-invalid={invalid || undefined} onPointerDown={(event) => {
        // Arm the buffer BEFORE any other events fire.
        // On iOS WKWebView the native picker fires a change event (auto-init with
        // today's date) before the JS focus event propagates — so pickerActiveRef
        // would still be false when that change arrives if we only set it in onFocus.
        // pointerdown always precedes change in the tap event sequence, so setting
        // pickerActiveRef here ensures the initial change is buffered rather than
        // propagated to the parent (which would flip isEmpty, drop the is-empty CSS
        // class, resize the input, and cause iOS to close the picker immediately).
        pickerActiveRef.current = true
        writeTransientBoolean(pickerPersistKey, true)
        props.onPointerDown?.(event)
      }} onFocus={(event) => {
        pickerActiveRef.current = true
        writeTransientBoolean(pickerPersistKey, true)
        props.onFocus?.(event)
      }} onBlur={(event) => {
        pickerActiveRef.current = false
        clearTransientBoolean(pickerPersistKey)
        const pending = pendingValueRef.current
        pendingValueRef.current = null
        if (pending !== null) {
          lastSentRef.current = pending
          onChange(pending)
        }
        props.onBlur?.(event)
      }} onChange={(event) => {
        const next = event.currentTarget.value
        // Buffer all changes while the picker is active (armed by onPointerDown
        // before the tap event sequence begins, so this is always true by the time
        // any change fires — including the iOS auto-init change that precedes focus).
        if (pickerActiveRef.current) {
          pendingValueRef.current = next
          return
        }
        // Reached only when change fires without a preceding pointer interaction
        // (e.g. keyboard navigation, programmatic update). Guard against spurious
        // empty events.
        const guard = next !== '' || lastSentRef.current === ''
        if (guard) {
          lastSentRef.current = next
          onChange(next)
        }
      }} />
    </span>
  )
}

type CheckboxInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'children'> & {
  label: string
  checked: boolean
  icon?: ReactNode
  controlClassName?: string
  /** Visible label text, drawn after the box inside the same `<label>` (a filter chip, a settings row). */
  children?: ReactNode
  onChange: (checked: boolean) => void
}

export function CheckboxInput({ label, checked, icon, className, controlClassName = 'icon-checkbox-control', children, onChange, ...props }: CheckboxInputProps) {
  // Local state for immediate visual feedback on iOS WKWebView, where the
  // checked prop arriving from parent contexts can lag by several render cycles.
  const [localCheckedState, setLocalCheckedState] = useState(() => ({ prop: checked, value: checked }))
  const localChecked = localCheckedState.prop === checked ? localCheckedState.value : checked
  const controlRef = useRef<HTMLLabelElement>(null)
  return (
    <label ref={controlRef} className={cx(controlClassName, className)} data-checked={localChecked || undefined}>
      <span className="icon-checkbox-content">
        {icon}
        <input {...props} type="checkbox" className="box-input" checked={localChecked} aria-label={label} onChange={(event) => {
          const next = event.currentTarget.checked
          // Update the DOM attribute synchronously so the red color applies on the
          // same event dispatch, before React's async re-render commits on iOS WKWebView.
          if (controlRef.current) {
            if (next) controlRef.current.setAttribute('data-checked', '')
            else controlRef.current.removeAttribute('data-checked')
          }
          setLocalCheckedState({ prop: checked, value: next })
          onChange(next)
        }} />
      </span>
      {children === undefined || children === null ? null : <span className="checkbox-input-text">{children}</span>}
    </label>
  )
}

type SettingsToggleRowProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange' | 'title' | 'children'> & {
  /** The row's title; also the control's accessible name. */
  title: string
  /** Secondary line under the title; describes the control (`aria-describedby`). */
  description?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
}

/**
 * A settings on/off row: the box (or a switch, with `role="switch"`), a title and an optional
 * description, in the shared `settings-security-auth-row` layout (44 pt tall on iPhone/iPad).
 * Strictly controlled, unlike `CheckboxInput`: a setting the host refuses (a denied permission,
 * a failed save) snaps back to the host's value.
 */
export function SettingsToggleRow({ title, description, checked, className, onChange, ...props }: SettingsToggleRowProps) {
  const descriptionId = useId()
  return (
    <label className={cx('settings-security-auth-row', className)}>
      <input
        {...props}
        type="checkbox"
        className="box-input"
        checked={checked}
        aria-label={title}
        aria-describedby={description ? descriptionId : undefined}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="settings-security-auth-copy">
        <strong>{title}</strong>
        {description ? <small id={descriptionId}>{description}</small> : null}
      </span>
    </label>
  )
}

type RadioGroupOption<Value extends string> = {
  value: Value
  /** Accessible name of the radio. */
  label: string
  /** Visible content; defaults to `label`. */
  content?: ReactNode
}

type RadioGroupProps<Value extends string> = {
  /** Accessible name of the group. */
  label: string
  /** Shared `name` of the radios. */
  name: string
  /** The checked option; `undefined` checks none. */
  value: Value | undefined
  options: readonly RadioGroupOption<Value>[]
  className?: string
  /** Extra class on every option (`button-base button-option` is always applied). */
  optionClassName?: string
  disabled?: boolean
  onChange: (value: Value) => void
}

/** A single-choice group drawn as option buttons, each a native radio inside its `<label>`. */
export function RadioGroup<Value extends string>({ label, name, value, options, className, optionClassName, disabled, onChange }: RadioGroupProps<Value>) {
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label className={cx('button-base button-option', optionClassName, value === option.value && 'selected button-selected')} key={option.value}>
          <input
            aria-label={option.label}
            className="box-input"
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          <span>{option.content ?? option.label}</span>
        </label>
      ))}
    </div>
  )
}

type NumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> & {
  label: string
  value: number | string
  onChange: (value: string) => void
}

export function NumberInput({ label, value, className, onChange, ...props }: NumberInputProps) {
  return (
    <input {...props} type="number" className={cx('number-input', className)} value={value} aria-label={label} onChange={(event) => onChange(event.currentTarget.value)} />
  )
}

type RangeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  /** Accessible name. Omit only when a visible `<label htmlFor>` or `aria-labelledby` names the slider. */
  label?: string
  value: number
  onChange: (value: number) => void
}

/** A native range slider reporting numbers (sliders in Settings, Learn visualisations and notebooks). */
export function RangeInput({ label, value, className, onChange, ...props }: RangeInputProps) {
  return (
    <input {...props} type="range" className={cx('range-input', className)} value={value} aria-label={label} onChange={(event) => onChange(Number(event.currentTarget.value))} />
  )
}

type FileInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  /** The hidden `<input>`; a visible command opens the picker with `ref.current.click()`. */
  ref?: Ref<HTMLInputElement>
  onFiles: (files: File[]) => void
}

/**
 * A hidden native file picker opened from a visible command (the note editor's Attach sheet).
 * It is out of the tab order and the accessibility tree (the command is the control), reports
 * the chosen files, and clears itself so choosing the same file again fires once more.
 */
export function FileInput({ className, onFiles, ...props }: FileInputProps) {
  return (
    <input
      {...props}
      type="file"
      className={cx('sr-only', className)}
      tabIndex={-1}
      aria-hidden="true"
      onChange={(event) => {
        const files = intakeFileList(event.currentTarget.files)
        event.currentTarget.value = ''
        if (files.length > 0) onFiles(files)
      }}
    />
  )
}

type ToggleInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> & {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}

/** A list row's selection mark: a drawn box (a check in it when selected), not a form control, so the row button holds no interactive content. The row's pressed state is the control. */
export function SelectionCheckbox({ selected }: { selected: boolean }) {
  return <span className="dock-row-select-box" aria-hidden="true" data-selected={selected}><span className="dock-row-select-mark">{selected ? <Check size={12} strokeWidth={3} /> : null}</span></span>
}

/** One side of a conflict field. It sits in the diff head beside that side's value, not in a RadioGroup. */
export function ConflictChoiceRadio({ name, checked, onChange }: { name: string; checked: boolean; onChange: () => void }) {
  return <input type="radio" name={name} checked={checked} onChange={onChange} />
}

export function ToggleInput({ label, checked, className, onChange, ...props }: ToggleInputProps) {
  return (
    <label className={cx('toggle-input', className)}>
      <input {...props} type="checkbox" role="switch" className="box-input" checked={checked} aria-label={label} onChange={(event) => onChange(event.currentTarget.checked)} />
      <span aria-hidden="true" />
    </label>
  )
}

type PillProps = {
  children: ReactNode
  className?: string
  title?: string
  ariaLabel?: string
}

export function Pill({ children, className, title, ariaLabel }: PillProps) {
  return (
    <span className={cx('pill', className)} title={title} aria-label={ariaLabel}>
      {children}
    </span>
  )
}

type EmptyStateProps = {
  children: ReactNode
  className?: string
  /** Buttons that get out of the empty state (Retry, Rebuild Index…), under its text. */
  actions?: ReactNode
}

export function EmptyState({ children, className, actions }: EmptyStateProps) {
  if (!actions) return <p className={cx('dock-empty', className)}>{children}</p>
  return (
    <div className={cx('dock-empty', 'dock-empty-with-actions', className)}>
      <p className="dock-empty-text">{children}</p>
      <div className="dock-empty-actions">{actions}</div>
    </div>
  )
}

type ProgressIndicatorProps = {
  label: ReactNode
  className?: string
}

export function ProgressIndicator({ label, className }: ProgressIndicatorProps) {
  return (
    <div className={cx('progress-indicator', className)} role="status" aria-live="polite" aria-busy="true" aria-label={typeof label === 'string' ? label : undefined}>
      <span className="progress-indicator-mark" aria-hidden="true" />
      <span className="progress-indicator-label">{label}</span>
    </div>
  )
}

type StatusLineProps = HTMLAttributes<HTMLElement> & { error?: boolean }

/**
 * A Settings section's one result line under its controls ("Saved.", "Connected.", or what failed),
 * `error` styles it as a failure. The caller picks `role` (`status` or `alert`) when the line changes while open.
 */
export function StatusLine({ error = false, className, children, ...props }: StatusLineProps) {
  return <small {...props} className={cx('settings-status-message', error && 'is-error', className)}>{children}</small>
}

export function Divider({ className }: { className?: string }) {
  return <div className={cx('section-divider', className)} aria-hidden="true" />
}

type SectionHeaderProps = {
  title: ReactNode
  actions?: ReactNode
  className?: string
}

export function SectionHeader({ title, actions, className }: SectionHeaderProps) {
  return (
    <div className={cx('section-header', className)}>
      <h2>{title}</h2>
      {actions ? <span className="section-header-actions">{actions}</span> : null}
    </div>
  )
}

type MenuItemProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'role' | 'className' | 'children'> & {
  children: ReactNode
  icon?: ReactNode
  className?: string
  disabled?: boolean
  tooltip?: string
  /** A key chord's hint at the row end (`ActionMenu` entries), as the menu bar writes it ("⌘W"). */
  shortcut?: string
  /** The same chord in the ARIA form ("Meta+W", `ariaKeyShortcut`): the row's `aria-keyshortcuts`, never the glyph text. */
  keyShortcuts?: string
  /** A click hint at the row end ("⌘-click"): shown only, never an `aria-keyshortcuts` (a click is not a key). */
  hint?: string
  /**
   * The row's ARIA role. Menus use `menuitem` (default), `menuitemcheckbox` or
   * `menuitemradio`; listbox result rows (`ResultList`, `DynamicPickerInput`) use
   * `option`; `null` renders no role (action rows in a `role="group"` sheet).
   */
  role?: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio' | 'option' | null
  /**
   * `row` (default) is the `button-menu-row` menu row; `toolbar-icon` is a compact
   * `button-icon-toolbar` item for icon-grid menus (the heading-level menu);
   * `toolbar-text` is an opaque `button-text` item for button-bar menus with words (Insert view).
   */
  variant?: 'row' | 'toolbar-icon' | 'toolbar-text'
  /**
   * Render `children` as the row's whole content instead of wrapping them in the
   * `menu-item-icon` / `menu-item-label` spans, for rows that lay out their own
   * columns (`PhoneOverflowItem`, reference picker rows, outline rows).
   */
  bare?: boolean
  buttonRef?: Ref<HTMLButtonElement>
}

/**
 * The one menu-row button (docs/ui-component-strategy.md "Atom Controls" → MenuItem):
 * every `button-menu-row` and every `role="menuitem"` button is a MenuItem
 * (`poutine/no-raw-menuitem`, UI-1).
 */
export function MenuItem({ children, icon, className, disabled = false, tooltip, shortcut, keyShortcuts, hint, role = 'menuitem', variant = 'row', bare = false, buttonRef, ...buttonProps }: MenuItemProps) {
  const reasonId = useId()
  const rowHint = shortcut || hint
  return (
    <>
      <button
        {...buttonProps}
        ref={buttonRef}
        title={tooltip || buttonProps.title}
        aria-describedby={tooltip ? reasonId : buttonProps['aria-describedby']}
        aria-keyshortcuts={keyShortcuts || buttonProps['aria-keyshortcuts']}
        type="button"
        role={role ?? undefined}
        className={variant === 'row'
          ? cx('button-menu-row', className, className?.includes('menu-item-danger') && 'button-menu-row-danger')
          : cx('button-base', variant === 'toolbar-text' ? 'button-text' : 'button-icon-toolbar', className)}
        disabled={disabled}
      >
        {bare ? children : (
          <>
            {icon ? <span className="menu-item-icon" aria-hidden="true">{icon}</span> : null}
            <span className="menu-item-label">{children}{rowHint ? <kbd className="menu-item-shortcut" aria-hidden="true">{rowHint}</kbd> : null}</span>
          </>
        )}
      </button>
      {tooltip ? <span id={reasonId} className="sr-only">{tooltip}</span> : null}
    </>
  )
}
