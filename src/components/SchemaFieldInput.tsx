import { useState, type FocusEvent as ReactFocusEvent, type ReactNode, type Ref } from 'react'
import { renameTargetProps } from '../app/renameFlow'
import { isMobileDeviceClass } from '../app/deviceClass'
import { cx } from '../app/uiText'
import { useDeviceClass } from '../app/deviceClassContext'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { FieldError } from './FieldError'
import { CheckboxInput, DateInput, SelectInput } from './FormAtoms'
import { DictatableControl } from './DictatableControl'
import { DynamicPickerInput } from './DynamicPickerInput'
import { OptionalDatePicker } from './OptionalDatePicker'
import { RecurrencePicker } from './RecurrencePicker'
import { TextareaInput } from './TextareaInput'
import { TextLinkLayer } from './TextLinkLayer'
import { blurInputOnEnter } from './inputKeyHandlers'
import { asciiIdPart } from '../domain/ids'
import { finishFieldUndoSession } from '../app/fieldUndoSession'

export type SchemaFieldInputProps = {
  field: ObjectFieldSchema
  value: string | boolean
  disabled?: boolean
  invalid?: boolean
  error?: string
  inline?: boolean
  errorPlacement?: 'field' | 'control'
  referenceAction?: ReactNode
  previewNode?: ReactNode
  displayLabel?: string
  placeholder?: string
  fullWidth?: boolean
  icon: ReactNode
  referenceOptions?: readonly string[]
  /** Read-model search for the field's referenced kind; used when no explicit `referenceOptions`. */
  referenceSearch?: ObjectReferenceSearch
  onReferenceSelect?: (reference: ResolvedObjectReference) => void
  /**
   * A reference field (KIND-3): the picked object. Its id becomes the field's value;
   * `value` is then what the field shows (the id's current label, or unresolved text).
   */
  onReferencePick?: (reference: ResolvedObjectReference) => void
  /** The id a reference field holds ('' when empty or unresolved). */
  selectedReferenceId?: string
  /** Rows ahead of the search results (a project parent's Top level). */
  leadingOptions?: readonly { key: string; label: string; pickValue: string; disabledReason?: string }[]
  /** Why a reference row cannot be chosen. Empty when it can. Project parent only. */
  referenceOptionDisabledReason?: (reference: ResolvedObjectReference) => string
  /** Typed text that was never picked (KIND-3): shown as the field's error until a pick. */
  unresolvedError?: string
  referenceMenuAction?: {
    label: string
    onSelect: (value: string, input: HTMLInputElement) => void
  }
  idPrefixes?: readonly string[]
  dictationButton?: ReactNode
  popupPersistKey?: string
  inputRef?: Ref<HTMLInputElement>
  textareaExpanded?: boolean
  /** The panel's title field: the Rename command focuses and selects it (src/app/renameFlow.ts). */
  renameTarget?: boolean
  onToggleTextareaExpanded?: () => void
  onChange: (value: string | boolean) => void
  onBlur?: (value: string | boolean) => void
  /** Draft key whose field-undo session ends when this input blurs (FR75). */
  draftSessionKey?: string
  onOptionSelect?: (value: string) => void
  enumOptionLabel?: (value: string) => string
  autoFocus?: boolean
}

function isNameTextField(field: ObjectFieldSchema) {
  return field.ui.control === 'text' && (field.key === 'name' || field.key === 'firstName' || field.key === 'lastName')
}

export function SchemaFieldInput({
  field,
  value,
  disabled = false,
  invalid = false,
  error: errorProp = '',
  inline = false,
  errorPlacement = 'field',
  referenceAction,
  previewNode,
  displayLabel = field.label,
  placeholder: placeholderOverride,
  fullWidth = false,
  icon,
  referenceOptions,
  referenceSearch,
  onReferenceSelect,
  onReferencePick,
  selectedReferenceId = '',
  leadingOptions,
  referenceOptionDisabledReason,
  unresolvedError = '',
  referenceMenuAction,
  idPrefixes,
  dictationButton,
  popupPersistKey,
  inputRef,
  textareaExpanded = false,
  renameTarget = false,
  onToggleTextareaExpanded,
  onChange,
  onBlur,
  draftSessionKey,
  onOptionSelect,
  enumOptionLabel = (item) => item,
  autoFocus = false,
}: SchemaFieldInputProps) {
  // Native empty date inputs render with no visible text on iOS WebView, so on
  // mobile (non-Mac) the date field uses the OptionalDatePicker primitive, which
  // shows a "No date" placeholder + add-date flow when unset. Desktop keeps the
  // native picker, whose ::-webkit-datetime-edit placeholder already shows.
  const isMobile = isMobileDeviceClass(useDeviceClass())
  // A just-picked object's title shows until the read model answers the id's label.
  const [picked, setPicked] = useState<{ id: string; title: string } | null>(null)
  if (picked && picked.id !== selectedReferenceId) setPicked(null)
  const error = errorProp || unresolvedError
  const isInvalid = invalid || Boolean(error)
  const errorId = error ? `field-error-${field.key}-${asciiIdPart(String(displayLabel), '-', '_-')}` : undefined
  const isFullWidth = fullWidth || isNameTextField(field)
  const fieldClassName = cx('schema-field', isFullWidth && 'schema-field-full', isInvalid && 'field-error') || undefined
  const shouldPlaceErrorInControl = inline && errorPlacement === 'control'
  // Data-driven fallback chain: explicit override > schema's ui.placeholder > field.label.
  // (displayLabel is reserved for the visible/aria label and is intentionally NOT a
  // placeholder source — panels often override displayLabel with a longer phrase like
  // "Task Name" / "Transcript Name" but the placeholder should stay the bare field
  // name from the schema.)
  const schemaPlaceholder = typeof field.ui.placeholder === 'string' && field.ui.placeholder.trim() ? field.ui.placeholder : undefined
  const placeholder = typeof placeholderOverride === 'string' && placeholderOverride.trim()
    ? placeholderOverride
    : schemaPlaceholder ?? field.label
  const hiddenLabel = <span className="sr-only">{displayLabel}</span>
  const controlIcon = <span className="schema-control-icon">{icon}</span>
  const errorMessage = <FieldError id={errorId}>{error}</FieldError>

  const handleFieldBlur = (event: ReactFocusEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    if (draftSessionKey) finishFieldUndoSession(draftSessionKey)
    if (!onBlur) return
    if (event.currentTarget instanceof HTMLInputElement && event.currentTarget.type === 'checkbox') onBlur(event.currentTarget.checked)
    else onBlur(event.currentTarget.value)
  }
  const common = {
    disabled,
    'data-tooltip': field.label,
    'aria-label': field.label,
    onBlur: handleFieldBlur,
    ...renameTargetProps(renameTarget),
  }

  if (field.ui.control === 'checkbox') {
    return (
      <div className={cx(fieldClassName, 'icon-checkbox-field')}>
        <CheckboxInput
          {...common}
          label={field.label}
          checked={Boolean(value)}
          aria-describedby={errorId}
          icon={<span className="icon-checkbox-icon">{icon}</span>}
          onChange={(checked) => onChange(checked)}
        />
        {errorMessage}
      </div>
    )
  }

  if (field.ui.control === 'select') {
    return (
      <div className={fieldClassName}>
        {hiddenLabel}
        <SelectInput
          {...common}
          label={field.label}
          icon={controlIcon}
          value={String(value)}
          invalid={isInvalid}
          aria-describedby={errorId}
          data-empty={String(value).trim() ? undefined : 'true'}
          onChange={onChange}
        >
          {field.enumValues?.map((item) => <option key={item} value={item}>{enumOptionLabel(item)}</option>)}
        </SelectInput>
        {errorMessage}
      </div>
    )
  }

  if (field.ui.control === 'textarea') {
    const textValue = String(value)
    return (
      <div className={fieldClassName}>
        {hiddenLabel}
        <TextareaInput
          {...common}
          label={field.label}
          value={textValue}
          invalid={isInvalid}
          aria-describedby={errorId}
          placeholder={placeholder}
          expandable
          expanded={textareaExpanded}
          dictationButton={dictationButton}
          onToggleExpanded={onToggleTextareaExpanded}
          overlay={<TextLinkLayer value={textValue} multiline />}
          onChange={onChange}
        />
        {previewNode}
        {errorMessage}
      </div>
    )
  }

  if (field.ui.control === 'date') {
    const dateValue = String(value)
    const dateControl = isMobile ? (
      <OptionalDatePicker
        {...common}
        label={field.label}
        icon={icon}
        value={dateValue}
        invalid={isInvalid}
        aria-describedby={errorId}
        inputClassName="schema-date-picker"
        onKeyDown={blurInputOnEnter}
        onChange={onChange}
      />
    ) : (
      <DateInput
        {...common}
        label={field.label}
        icon={controlIcon}
        value={dateValue}
        invalid={isInvalid}
        aria-describedby={errorId}
        inputClassName="schema-date-picker"
        pickerPersistKey={popupPersistKey}
        data-empty={dateValue.trim() ? undefined : 'true'}
        onKeyDown={blurInputOnEnter}
        onChange={onChange}
      />
    )
    return (
      <div className={fieldClassName}>
        {hiddenLabel}
        {dateControl}
        {errorMessage}
      </div>
    )
  }

  if (field.format === 'recurrence' || field.format === 'cron') {
    return (
      <div className={fieldClassName}>
        {hiddenLabel}
        <RecurrencePicker
          format={field.format}
          label={field.label}
          value={String(value)}
          disabled={disabled}
          invalid={isInvalid}
          icon={controlIcon}
          describedBy={errorId}
          onChange={onChange}
          onBlur={(next) => {
            if (draftSessionKey) finishFieldUndoSession(draftSessionKey)
            onBlur?.(next)
          }}
        />
        {errorMessage}
      </div>
    )
  }

  // A plain text field (not a reference picker or a date-time) shows its web addresses as links while it is not edited.
  const plainText = field.ui.control === 'text' && !referenceOptions && !referenceSearch && !onReferencePick
  const textControl = (
    <DictatableControl className="schema-icon-control" referenceAction={referenceAction} dictationButton={dictationButton}>
      {controlIcon}
      <DynamicPickerInput
        {...common}
        ref={inputRef}
        autoFocus={autoFocus}
        aria-describedby={errorId}
        aria-invalid={isInvalid || undefined}
        type={field.ui.control === 'datetime' ? 'datetime-local' : 'text'}
        options={referenceOptions}
        referenceSearch={referenceOptions ? undefined : referenceSearch}
        onReferenceSelect={onReferenceSelect}
        leadingOptions={leadingOptions}
        optionDisabledReason={referenceOptionDisabledReason}
        onReferencePick={onReferencePick ? (reference) => {
          setPicked({ id: reference.id, title: reference.title })
          onReferencePick(reference)
        } : undefined}
        selectedReferenceId={selectedReferenceId}
        menuAction={referenceMenuAction}
        idPrefixes={idPrefixes}
        popupPersistKey={popupPersistKey}
        placeholder={placeholder}
        value={picked && selectedReferenceId && String(value) === selectedReferenceId ? picked.title : String(value)}
        onChange={(next) => onChange(next)}
        onOptionSelect={(next) => {
          onOptionSelect?.(next)
          if (!onOptionSelect) onChange(next)
        }}
      />
      {plainText ? <TextLinkLayer value={String(value)} /> : null}
    </DictatableControl>
  )

  return (
    <div className={fieldClassName}>
      {hiddenLabel}
      {shouldPlaceErrorInControl ? (
        <span className="schema-control-stack">
          {textControl}
          {errorMessage}
        </span>
      ) : (
        textControl
      )}
      {shouldPlaceErrorInControl ? null : errorMessage}
    </div>
  )
}
