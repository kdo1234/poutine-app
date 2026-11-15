import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { cx } from '../app/uiText'
import { isObjectKind, objectKindIdPrefixes } from '../domain/objectKindConfig'
import { referenceDraftValueId } from '../domain/referenceDraft'
import type { ObjectReferenceKind, ResolvedObjectReference } from '../domain/objectReferences'
import { uniqueObjectReferenceIds } from '../domain/objectReferenceSets'
import { ActionIconButton } from './ActionIconButton'
import { FieldError } from './FieldError'
import { DictatableControl } from './DictatableControl'
import { DynamicPickerInput } from './DynamicPickerInput'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import { ObjectReferenceKindIcon } from './ObjectKindIcon'
import { logUiPromiseFailure } from '../app/appNoticeStore'
import { requestFrame } from '../platform/animationFrame'
import { useObjectPickerSearch } from './objectPicker'
import { ObjectReferenceChip, type ObjectReferenceOpenHandler } from './ObjectReferenceDisplay'

type MultiReferenceMeasuredStyle = CSSProperties & {
  '--object-reference-measured-width'?: string
}

type MultiObjectReferenceInputProps = {
  label: string
  /** The referenced kind: draws the set's leading icon, also while the set and its options are empty. */
  kind: ObjectReferenceKind
  selectedReferences: readonly ResolvedObjectReference[]
  options?: readonly ResolvedObjectReference[]
  /** Read-model search for the referenced kind (debounced here); its results replace `options`. */
  search?: ObjectReferenceSearch
  query?: string
  disabled?: boolean
  placeholder?: string
  emptyLabel?: string
  noMatchesLabel?: string
  error?: string
  input?: ReactNode
  trailingControls?: ReactNode
  menuAction?: {
    label: string
    onSelect: (value: string) => void
  }
  onQueryChange?: (value: string) => void
  /** The field lost focus: the owner ends the field's undo session (the field-input contract). */
  onBlur?: () => void
  onAdd?: (reference: ResolvedObjectReference) => void
  onRemove?: (reference: ResolvedObjectReference) => void
  onOpen?: ObjectReferenceOpenHandler
}

function uniqueResolvedReferences(references: readonly ResolvedObjectReference[]) {
  const referencesById = new Map<string, ResolvedObjectReference>()
  for (const reference of references) {
    if (!referencesById.has(reference.id)) referencesById.set(reference.id, reference)
  }
  return uniqueObjectReferenceIds(references.map((reference) => reference.id)).flatMap((id) => {
    const reference = referencesById.get(id)
    return reference ? [reference] : []
  })
}

function measuredObjectReferenceSetWidth(control: HTMLElement) {
  const { gap, horizontalChrome } = objectReferenceSetChrome(control)
  const visibleChildren = Array.from(control.children).filter((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false
    if (child.classList.contains('object-reference-set-line-break')) return false
    const childStyle = window.getComputedStyle(child)
    if (childStyle.position === 'absolute' || childStyle.display === 'none') return false
    const rect = child.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  const childWidth = visibleChildren.reduce((total, child) => total + child.getBoundingClientRect().width, 0)
  if (childWidth <= 0) return null
  return Math.ceil(horizontalChrome + childWidth + Math.max(0, visibleChildren.length - 1) * gap + Math.max(4, gap))
}

function shouldBreakBeforeLastReferenceChip(control: HTMLElement) {
  const addButton = control.querySelector<HTMLElement>('.object-reference-set-add-button')
  const chips = Array.from(control.querySelectorAll<HTMLElement>('.object-reference-chip'))
  if (!addButton || chips.length < 2) return false

  const { gap, horizontalChrome } = objectReferenceSetChrome(control)
  const availableWidth = Math.max(0, control.getBoundingClientRect().width - horizontalChrome)
  const orderedItems = [
    ...Array.from(control.querySelectorAll<HTMLElement>('.object-reference-set-icon')),
    ...chips,
    addButton,
  ].map((node) => ({ node, width: node.getBoundingClientRect().width })).filter((item) => item.width > 0)

  let rowWidth = 0
  let rowItems: HTMLElement[] = []
  for (const item of orderedItems) {
    const nextWidth = rowItems.length === 0 ? item.width : rowWidth + gap + item.width
    if (rowItems.length > 0 && nextWidth > availableWidth) {
      rowWidth = item.width
      rowItems = [item.node]
    } else {
      rowWidth = nextWidth
      rowItems.push(item.node)
    }
  }

  return rowItems.length === 1 && rowItems[0] === addButton
}

function objectReferenceSetChrome(control: HTMLElement) {
  const style = window.getComputedStyle(control)
  return {
    gap: Number.parseFloat(style.columnGap || style.gap || '0') || 0,
    horizontalChrome: (
      (Number.parseFloat(style.paddingLeft) || 0)
      + (Number.parseFloat(style.paddingRight) || 0)
      + (Number.parseFloat(style.borderLeftWidth) || 0)
      + (Number.parseFloat(style.borderRightWidth) || 0)
    ),
  }
}

export function MultiObjectReferenceInput({
  label,
  kind,
  selectedReferences,
  options: staticOptions = [],
  search,
  query = '',
  disabled = false,
  placeholder,
  emptyLabel,
  noMatchesLabel,
  error,
  input,
  trailingControls,
  menuAction,
  onQueryChange,
  onBlur,
  onAdd,
  onRemove,
  onOpen,
}: MultiObjectReferenceInputProps) {
  const controlRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const skipNextPickerDisarmRef = useRef(false)
  const [pickerArmed, setPickerArmed] = useState(false)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)
  const [breakBeforeLastChip, setBreakBeforeLastChip] = useState(false)
  const searchedOptions = useObjectPickerSearch(search, search ? query : null, 'referencePicker').results
  const options = search ? searchedOptions : staticOptions
  const selected = uniqueResolvedReferences(selectedReferences)
  const selectedIds = new Set(selected.map((reference) => reference.id))
  // Options are references keyed by id: two objects with one name are two options (KIND-3).
  const selectableOptions = options.filter((reference) => !selectedIds.has(reference.id))
  const inputLabel = label
  const emptyPlaceholder = emptyLabel ?? placeholder ?? label
  const hasAddButton = !input && Boolean(onAdd)
  const isEmpty = selected.length === 0
  const widthStyle: MultiReferenceMeasuredStyle | undefined = measuredWidth
    ? { '--object-reference-measured-width': `${measuredWidth}px` }
    : undefined

  useLayoutEffect(() => {
    const control = controlRef.current
    if (!control) return
    let frame = 0
    const measure = () => {
      const nextWidth = measuredObjectReferenceSetWidth(control)
      if (nextWidth) {
        setMeasuredWidth((current) => current && Math.abs(current - nextWidth) < 1 ? current : nextWidth)
      }
      setBreakBeforeLastChip(shouldBreakBeforeLastReferenceChip(control))
    }
    const scheduleMeasure = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(measure)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return () => window.cancelAnimationFrame(frame)
    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(control)
    Array.from(control.children).forEach((child) => observer.observe(child))
    const pending = document.fonts?.ready
    if (pending !== undefined) void (async () => {
      try {
        await pending
        return scheduleMeasure()
      } catch (error: unknown) {
        return logUiPromiseFailure(error)
      }
    })()
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [emptyPlaceholder, hasAddButton, input, options, kind, selected, trailingControls])

  const addReference = (reference: ResolvedObjectReference) => {
    if (selectedIds.has(reference.id)) return
    onAdd?.(reference)
  }
  const focusPicker = () => {
    skipNextPickerDisarmRef.current = true
    setPickerArmed(true)
    requestFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }
  const disarmPickerAfterFocusSettles = (event: FocusEvent<HTMLInputElement>) => {
    const nextTarget = event.relatedTarget
    requestFrame(() => {
      if (skipNextPickerDisarmRef.current) {
        skipNextPickerDisarmRef.current = false
        return
      }
      if (document.activeElement === inputRef.current) return
      if (nextTarget instanceof HTMLElement && nextTarget.closest('.reference-picker')) return
      setPickerArmed(false)
    })
  }

  return (
    <div className={cx('array-reference-field object-reference-field', error && 'field-invalid')} style={widthStyle}>
      <span className="sr-only">{label}</span>
      <div className="array-reference-editor">
        <div
          ref={controlRef}
          className={cx('field-control array-reference-chip-input object-reference-set-input', selected.length > 0 && 'has-items', isEmpty && 'is-empty', error && 'is-invalid')}
          aria-label={label}
        >
          <span className="object-reference-set-icon" aria-hidden="true"><ObjectReferenceKindIcon kind={kind} size={15} /></span>
          {isEmpty && emptyPlaceholder ? (
            // Always in the accessibility tree: hidden when it repeated the label (Assignees), the iOS audit
            // saw the visible text missing from the tree (elementDetection).
            <span className="object-reference-set-placeholder">{emptyPlaceholder}</span>
          ) : null}
          {selected.map((reference, index) => (
            <Fragment key={`${reference.kind}:${reference.id}`}>
              {breakBeforeLastChip && index === selected.length - 1 ? <span className="object-reference-set-line-break" aria-hidden="true" /> : null}
              <ObjectReferenceChip
                reference={reference}
                removable={Boolean(onRemove)}
                onOpen={onOpen}
                onRemove={onRemove}
                hideIcon
              />
            </Fragment>
          ))}
          {input ?? (
            <DynamicPickerInput
              ref={inputRef}
              disabled={disabled}
              aria-label={inputLabel}
              // Collapsed (0 × 0, no taps) until Add arms it: keep it out of the VoiceOver order and Tab
              // order so assistive tech lands on "Add <label>" instead of a dead text field.
              aria-hidden={pickerArmed ? undefined : true}
              tabIndex={pickerArmed ? undefined : -1}
              references={pickerArmed ? selectableOptions : undefined}
              noMatchesLabel={noMatchesLabel}
              keepOpenOnSelect
              menuAction={menuAction ? {
                label: menuAction.label,
                onSelect: (value) => menuAction.onSelect(value),
              } : undefined}
              placeholder=""
              value={query}
              pickerAnchorRef={hasAddButton ? addButtonRef : undefined}
              searchInMenu={hasAddButton}
              onChange={(value) => onQueryChange?.(value)}
              onBlur={(event) => {
                disarmPickerAfterFocusSettles(event)
                onBlur?.()
              }}
              onReferencePick={addReference}
            />
          )}
          {trailingControls}
          {hasAddButton ? (
            <ActionIconButton ref={addButtonRef} label={`Add ${label}`} className="button-icon-inline button-borderless object-reference-set-add-button" onClick={focusPicker}>
              <Plus size={14} />
            </ActionIconButton>
          ) : null}
        </div>
      </div>
      {/* While the chooser is open, typed text is its filter, not a name left unpicked. */}
      <FieldError>{pickerArmed ? undefined : error}</FieldError>
    </div>
  )
}


type SingleReferenceInputProps = {
  label: string
  value: string
  options?: readonly string[]
  /** Read-model search for the options (READ-1), instead of a static list. */
  referenceSearch?: ObjectReferenceSearch
  idPrefixes?: readonly string[]
  icon?: ReactNode
  disabled?: boolean
  placeholder?: string
  dictationButton?: ReactNode
  referenceAction?: ReactNode
  onChange: (value: string) => void
  onBlur?: (value: string) => void
  onOptionSelect?: (value: string) => void
  /** With `referenceSearch`: the picked object (its id is the value, KIND-3). */
  onReferencePick?: (reference: ResolvedObjectReference) => void
  /** The id the field holds, so its row shows as selected. */
  selectedReferenceId?: string
}

export function SingleReferenceInput({ label, value, options, referenceSearch, idPrefixes, icon, disabled = false, placeholder, dictationButton, referenceAction, onChange, onBlur, onOptionSelect, onReferencePick, selectedReferenceId = '' }: SingleReferenceInputProps) {
  // A just-picked object's title shows until the caller's label for its id arrives.
  const [picked, setPicked] = useState<{ id: string; title: string } | null>(null)
  if (picked && picked.id !== selectedReferenceId) setPicked(null)
  return (
    <DictatableControl className="schema-icon-control" dictationButton={dictationButton} referenceAction={referenceAction}>
      {icon ? <span className="schema-control-icon">{icon}</span> : null}
      <DynamicPickerInput
        disabled={disabled}
        aria-label={label}
        options={options}
        referenceSearch={referenceSearch}
        idPrefixes={idPrefixes}
        placeholder={placeholder ?? label}
        value={picked && value === selectedReferenceId ? picked.title : value}
        onChange={onChange}
        onReferencePick={onReferencePick ? (reference) => {
          setPicked({ id: reference.id, title: reference.title })
          onReferencePick(reference)
        } : undefined}
        selectedReferenceId={selectedReferenceId}
        onOptionSelect={(next) => {
          onOptionSelect?.(next)
          if (!onOptionSelect) onChange(next)
        }}
        onBlur={(event) => onBlur?.(event.currentTarget.value)}
      />
    </DictatableControl>
  )
}

type MultiReferenceInputProps = {
  label: string
  kind: ObjectReferenceKind
  references: readonly ResolvedObjectReference[]
  input?: ReactNode
  onOpen?: ObjectReferenceOpenHandler
  onRemove?: (reference: ResolvedObjectReference) => void
}

export function MultiReferenceInput({ label, kind, references, input, onOpen, onRemove }: MultiReferenceInputProps) {
  return (
    <MultiObjectReferenceInput label={label} kind={kind} selectedReferences={references} input={input} onOpen={onOpen} onRemove={onRemove} />
  )
}

type ObjectReferenceFieldProps = {
  multiple?: boolean
  kind: ObjectReferenceKind
  label: string
  value?: string
  options?: readonly string[]
  /** Read-model search for the options (READ-1), instead of a static list. */
  referenceSearch?: ObjectReferenceSearch
  references?: readonly ResolvedObjectReference[]
  input?: ReactNode
  icon?: ReactNode
  /** A single reference's value is an id or unresolved text (KIND-3); this labels the id. */
  labelForId?: (id: string) => string
  onChange?: (value: string) => void
  onOpen?: ObjectReferenceOpenHandler
  onRemove?: (reference: ResolvedObjectReference) => void
}

export function ObjectReferenceField({ multiple = false, kind, label, value = '', options, referenceSearch, references = [], input, icon, labelForId, onChange, onOpen, onRemove }: ObjectReferenceFieldProps) {
  if (multiple) return <MultiReferenceInput label={label} kind={kind} references={references} input={input} onOpen={onOpen} onRemove={onRemove} />
  const objectKind = isObjectKind(kind) ? kind : undefined
  const selectedId = objectKind && referenceSearch ? referenceDraftValueId(value, objectKind) : ''
  return (
    <SingleReferenceInput
      label={label}
      value={selectedId ? labelForId?.(selectedId) || selectedId : value}
      selectedReferenceId={selectedId}
      onReferencePick={referenceSearch ? (reference) => onChange?.(reference.id) : undefined}
      options={options}
      referenceSearch={referenceSearch}
      placeholder={label}
      icon={icon}
      onChange={(next) => onChange?.(next)}
      idPrefixes={kind === 'day' || kind === 'chat' ? undefined : objectKindIdPrefixes(kind)}
    />
  )
}
