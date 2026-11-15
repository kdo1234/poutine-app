import { forwardRef, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type InputHTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type RefObject, type TouchEvent } from 'react'
import { isEnterKey } from '../app/keyboardMatch'
import { Check, Pin, Plus, Search, X } from 'lucide-react'
import { isMobileDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { cx } from '../app/uiText'
import { AnchoredPopover } from './AnchoredPopover'
import { useOverlayLayer } from './modalLayer'
import { MenuItem } from './FormAtoms'
import { blurInputOnEnter } from './inputKeyHandlers'
import { useMotionPresence } from './motionHooks'
import { SearchInputChrome } from './SearchInput'
import { objectReferenceSearchEmptyLabel, type ObjectReferenceSearch } from '../app/objectLinkSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { clearTransientBoolean, expireTransientBooleanSoon, readTransientBoolean, writeTransientBoolean } from './transientControlState'
import { requestFrame } from '../platform/animationFrame'
import { useObjectPickerSearch } from './objectPicker'
import { useComboboxKeys, type ComboboxOptionProps } from './comboboxKeys'
import { clamp } from '../domain/clamp'
import { stripSpacedSuffix } from '../domain/trailingTrim'

type DynamicPickerInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'list' | 'onChange' | 'onSelect'> & {
  value: string
  options?: readonly string[]
  /** Read-model search for the referenced kind (debounced here); its results replace `options`. */
  referenceSearch?: ObjectReferenceSearch
  /** Static reference options (rows keyed by id), instead of `options` strings. */
  references?: readonly ResolvedObjectReference[]
  /** The search result the user picked (with `referenceSearch` or `references`). */
  onReferenceSelect?: (reference: ResolvedObjectReference) => void
  /**
   * The reference the user picked (with `referenceSearch` or `references`): its id is
   * the field's value from now on (KIND-3). A picked row never reports its label
   * through `onChange` — a name is never a value.
   */
  onReferencePick?: (reference: ResolvedObjectReference) => void
  /** The id the field holds, so its row shows as selected. */
  selectedReferenceId?: string
  /** Rows shown before search results (project parent: Top level). */
  leadingOptions?: readonly PickerLeadingOption[]
  /** Why a reference row cannot be chosen. Empty when it can. */
  optionDisabledReason?: (reference: ResolvedObjectReference) => string
  idPrefixes?: readonly string[]
  noMatchesLabel?: string
  menuAction?: {
    label: string
    onSelect: (value: string, input: HTMLInputElement) => void
  }
  popupPersistKey?: string
  keepOpenOnSelect?: boolean
  pickerAnchorRef?: RefObject<Element | null>
  /**
   * The field this picker types into is not shown (a chip set's collapsed input, opened by its
   * Add button): the desktop popover then carries its own search field at the top, as the
   * iPhone/iPad sheet always does, so the filter is visible everywhere.
   */
  searchInMenu?: boolean
  onChange: (value: string) => void
  onOptionSelect?: (value: string, input: HTMLInputElement) => void
}

const mobileSheetDismissDistance = 72
const mobileSheetDismissIntentDistance = 10

type MobileSheetDragState = {
  pointerId: number
  startX: number
  startY: number
  dragging: boolean
  scrollContainer: HTMLElement | null
}

/** One picker row: a static string option, a reference keyed by its id, or a synthetic value such as Top level. */
/** A row of the list: an option, or the trailing menu action ("Create …"). */
type PickerRow = { kind: 'option'; option: PickerOption } | { kind: 'action' }

type PickerOption = {
  key: string
  label: string
  reference?: ResolvedObjectReference
  disabledReason?: string
  /** When set, choosing the row stores this value instead of a reference id. */
  pickValue?: string
}

/** A row pinned ahead of search results. `pickValue` '' is top level. */
type PickerLeadingOption = {
  key: string
  label: string
  pickValue: string
  disabledReason?: string
}

/**
 * Reference rows for `references`: one row per id, labelled by its title; objects that
 * share a title are told apart by their id (two "Garden" projects are two rows).
 */
function referencePickerOptions(references: readonly ResolvedObjectReference[]): PickerOption[] {
  const seen = new Set<string>()
  const unique = references.filter((reference) => !seen.has(reference.id) && Boolean(seen.add(reference.id)))
  const titleCounts = new Map<string, number>()
  for (const reference of unique) {
    const key = (reference.title || reference.id).toLowerCase()
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1)
  }
  return unique.map((reference) => {
    const title = reference.title || reference.id
    const shared = (titleCounts.get(title.toLowerCase()) ?? 0) > 1 && title !== reference.id
    return { key: `${reference.kind}:${reference.id}`, label: shared ? `${title} · ${reference.id}` : title, reference }
  })
}

function optionMatchesQuery(option: string, query: string) {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true
  return option.toLowerCase().includes(trimmed)
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else ref.current = value
}

function pickerInitials(label: string) {
  const words = label
    .replace(/^person[_:-]/i, '')
    .split(/[\s_-]+/)
    .map((word) => word.trim())
    .filter(Boolean)
  if (words.length === 0) return '?'
  return words.slice(0, 2).map((word) => word[0]?.toUpperCase()).join('')
}

function isPeoplePickerLabel(label: unknown) {
  if (typeof label !== 'string') return false
  return /\b(person|people|assignee|assignees|participant|participants|member|members|owner)\b/i.test(label)
}

const desktopReferencePickerPreferredMaxWidth = 320

function ReferencePickerRow({
  label,
  selected = false,
  peopleStyle = false,
  action = false,
  disabledReason = '',
  onMouseDown,
  onClick,
  onBlur,
  refCallback,
  comboboxOption,
}: {
  label: string
  selected?: boolean
  peopleStyle?: boolean
  action?: boolean
  disabledReason?: string
  onMouseDown: (event: MouseEvent<HTMLButtonElement>) => void
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  onBlur: (event: FocusEvent<HTMLButtonElement>) => void
  refCallback: (button: HTMLButtonElement | null) => void
  /** The combobox owner's option ARIA: id, highlight (`aria-selected`), no Tab stop. */
  comboboxOption: ComboboxOptionProps
}) {
  const looksPinned = /\bpinned\b/i.test(label)
  const title = action ? label : stripSpacedSuffix(label, 'Pinned')
  return (
    <MenuItem
      {...comboboxOption}
      buttonRef={refCallback}
      bare
      className={cx('reference-picker-row', action && 'reference-picker-row-create', selected && 'is-selected button-selected')}
      aria-label={label}
      aria-current={selected || undefined}
      disabled={Boolean(disabledReason)}
      tooltip={disabledReason || undefined}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onBlur={onBlur}
    >
      {action ? (
        <span className="reference-picker-avatar reference-picker-avatar-action"><Plus size={14} aria-hidden="true" /></span>
      ) : peopleStyle ? (
        <span className="reference-picker-avatar" aria-hidden="true">{pickerInitials(title)}</span>
      ) : (
        <span className="reference-picker-avatar reference-picker-avatar-generic" aria-hidden="true"><Search size={13} /></span>
      )}
      <span className="reference-picker-row-main">
        <span className="reference-picker-row-title" dir="auto">{title}</span>
        {disabledReason ? <span className="reference-picker-row-reason">{disabledReason}</span> : null}
      </span>
      {looksPinned ? <span className="reference-picker-row-badge"><Pin size={11} aria-hidden="true" />Pinned</span> : null}
      {selected ? <Check className="reference-picker-row-check" size={14} aria-hidden="true" /> : null}
    </MenuItem>
  )
}

export const DynamicPickerInput = forwardRef<HTMLInputElement, DynamicPickerInputProps>(function DynamicPickerInput({
  value,
  options: staticOptions,
  referenceSearch,
  references: staticReferences,
  onReferenceSelect,
  onReferencePick,
  selectedReferenceId,
  leadingOptions,
  optionDisabledReason,
  idPrefixes = [],
  noMatchesLabel = 'No matches',
  menuAction,
  popupPersistKey,
  keepOpenOnSelect = false,
  pickerAnchorRef,
  searchInMenu = false,
  onChange,
  onOptionSelect,
  onFocus,
  onBlur,
  onKeyDown,
  ...props
}, forwardedRef) {
  const deviceClass = useDeviceClass()
  const isMobile = isMobileDeviceClass(deviceClass)
  // The menu has its own search field: always in the mobile sheet, on the desktop when the field is hidden.
  const menuSearch = isMobile || searchInMenu
  const inputRef = useRef<HTMLInputElement | null>(null)
  const sheetInputRef = useRef<HTMLInputElement | null>(null)
  const latestValueRef = useRef(value)
  const menuRef = useRef<HTMLElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const mobileCloseConsumedRef = useRef(false)
  const mobileSheetDragRef = useRef<MobileSheetDragState | null>(null)
  const mobileSheetDragOffsetRef = useRef(0)
  const [mobileSheetDragOffset, setMobileSheetDragOffset] = useState(0)
  const [open, setOpenState] = useState(() => readTransientBoolean(popupPersistKey, false))
  const openRef = useRef(open)
  const setOpen = (next: boolean) => {
    openRef.current = next
    writeTransientBoolean(popupPersistKey, next)
    setOpenState(next)
  }
  const placeholder = props.placeholder ?? (typeof props['aria-label'] === 'string' ? props['aria-label'] : undefined)
  const pickerLabel = typeof props['aria-label'] === 'string' ? props['aria-label'] : placeholder ?? 'Reference'
  const peopleStyle = isPeoplePickerLabel(pickerLabel) || isPeoplePickerLabel(menuAction?.label)
  const inputSize = props.size ?? clamp((value || placeholder || '').length + 1, 4, 48)
  const searchedReferences = useObjectPickerSearch(referenceSearch, referenceSearch && open ? value : null, 'referencePicker').results
  const options = useMemo<readonly PickerOption[] | undefined>(() => {
    const withReason = (rows: readonly PickerOption[]) => rows.map((option) => {
      if (!option.reference || !optionDisabledReason) return option
      const disabledReason = optionDisabledReason(option.reference)
      return disabledReason ? { ...option, disabledReason } : option
    })
    if (referenceSearch) return withReason(referencePickerOptions(searchedReferences))
    if (staticReferences) return withReason(referencePickerOptions(staticReferences))
    return staticOptions?.map((option) => ({ key: option, label: option }))
  }, [optionDisabledReason, referenceSearch, searchedReferences, staticOptions, staticReferences])
  const filteredOptions = useMemo(() => {
    const queryingId = idPrefixes.some((prefix) => value.trim().toLowerCase().startsWith(prefix.toLowerCase()))
    const matched = options?.filter((option) => {
      if (option.reference) {
        // A reference row matches by its title, or by its id once the query is an id (a debounced
        // answer to an earlier query is narrowed to what is typed now).
        return optionMatchesQuery(option.reference.title || option.label, value) || (queryingId && optionMatchesQuery(option.reference.id, value))
      }
      const isId = idPrefixes.some((prefix) => option.label.toLowerCase().startsWith(prefix.toLowerCase()))
      return (!isId || queryingId) && optionMatchesQuery(option.label, value)
    }) ?? []
    // Top level stays while the field shows its current value or is empty. A typed query filters it.
    const pinLeading = Boolean(selectedReferenceId) || !value.trim()
    const leading = (leadingOptions ?? [])
      .filter((option) => pinLeading || optionMatchesQuery(option.label, value))
      .map((option): PickerOption => ({
        key: option.key,
        label: option.label,
        pickValue: option.pickValue,
        disabledReason: option.disabledReason,
      }))
    return [...leading, ...matched]
  }, [leadingOptions, options, idPrefixes, selectedReferenceId, value])
  const showMenu = open && options !== undefined
  // Escape in the list goes through the modal owner (desktop popover and mobile sheet alike):
  // it closes the list and gives focus back to the field, which then stays closed.
  const closedByEscapeRef = useRef(false)
  const closeOnEscape = () => {
    closedByEscapeRef.current = document.activeElement !== inputRef.current
    setOpen(false)
  }
  useOverlayLayer(menuRef, showMenu && isMobile, { onEscape: closeOnEscape, restoreFocus: 'after-escape' })
  // The field (and the mobile sheet's search) is a combobox: focus stays in it and the owner moves
  // the highlight (aria-activedescendant). Nothing is highlighted until an arrow (manual
  // selection), so Enter with no row highlighted keeps the typed text.
  const pickerRows = useMemo<readonly PickerRow[]>(() => [
    ...filteredOptions.map((option): PickerRow => ({ kind: 'option', option })),
    ...(menuAction ? [{ kind: 'action' } as const] : []),
  ], [filteredOptions, menuAction])
  const keys = useComboboxKeys({
    items: pickerRows,
    open: showMenu,
    resetKey: value,
    highlight: 'none',
    tabChooses: false,
    onOpen: () => setOpen(true),
    onChoose: (row) => (row.kind === 'action' ? chooseMenuAction() : chooseOption(row.option)),
    onClose: isMobile ? undefined : () => setOpen(false),
  })
  const focusIsInsidePicker = () => {
    const active = document.activeElement
    return active === inputRef.current
      || active === sheetInputRef.current
      || (active instanceof Node && menuRef.current?.contains(active) === true)
  }
  const closeAfterFocusSettles = () => {
    requestFrame(() => {
      if (focusIsInsidePicker()) return
      setOpen(false)
    })
  }
  /** After a pick in a keep-open picker: empties the field, keeps the menu open and puts focus back on the search field. */
  const resetAndKeepOpen = (input: HTMLInputElement, focusedElement?: HTMLElement | null) => {
    latestValueRef.current = ''
    onChange('')
    input.value = ''
    setOpen(true)
    focusedElement?.blur()
    requestFrame(() => {
      const target = menuSearch ? sheetInputRef.current ?? inputRef.current : inputRef.current
      target?.focus({ preventScroll: true })
    })
  }
  const chooseOption = (picked: PickerOption, focusedElement?: HTMLElement | null) => {
    if (picked.disabledReason) return
    const option = picked.label
    const pickedReference = picked.reference
    if (picked.pickValue !== undefined) {
      setOpen(false)
      onChange(picked.pickValue)
      if (inputRef.current) {
        inputRef.current.value = picked.pickValue ? option : ''
        inputRef.current.blur()
      }
      focusedElement?.blur()
      return
    }
    if (pickedReference) {
      // A pick: the field's value becomes the picked object's id (KIND-3), never its label.
      onReferenceSelect?.(pickedReference)
      onReferencePick?.(pickedReference)
      if (keepOpenOnSelect && inputRef.current) {
        resetAndKeepOpen(inputRef.current, focusedElement)
        return
      }
      setOpen(false)
      if (inputRef.current) {
        // The field shows the picked object's title at once; its value is the id.
        inputRef.current.value = option
        inputRef.current.blur()
      }
      focusedElement?.blur()
      return
    }
    latestValueRef.current = option
    if (inputRef.current) {
      if (keepOpenOnSelect) {
        onOptionSelect?.(option, inputRef.current)
        resetAndKeepOpen(inputRef.current, focusedElement)
        return
      }
      setOpen(false)
      onChange(option)
      onOptionSelect?.(option, inputRef.current)
      inputRef.current.value = option
      inputRef.current.blur()
    }
    focusedElement?.blur()
  }
  const selectOption = (event: MouseEvent<HTMLButtonElement>, option: PickerOption) => {
    event.preventDefault()
    chooseOption(option, event.currentTarget)
  }
  const chooseMenuAction = (focusedElement?: HTMLElement | null) => {
    if (!menuAction || !inputRef.current) return
    const input = inputRef.current
    setOpen(false)
    menuAction.onSelect(latestValueRef.current, input)
    focusedElement?.blur()
  }
  const selectMenuAction = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    chooseMenuAction(event.currentTarget)
  }
  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    // Focus that Escape gave back to the field leaves the list closed.
    if (closedByEscapeRef.current) closedByEscapeRef.current = false
    else setOpen(true)
    onFocus?.(event)
  }
  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    if (event.relatedTarget && (
      optionRefs.current.some((button) => button === event.relatedTarget)
      || event.relatedTarget === sheetInputRef.current
      || (event.relatedTarget instanceof Node && menuRef.current?.contains(event.relatedTarget))
    )) return
    closeAfterFocusSettles()
    onBlur?.(event)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (options !== undefined && keys.onKeyDown(event)) return
    onKeyDown?.(event)
    if (isEnterKey(event)) {
      setOpen(false)
      blurInputOnEnter(event)
    }
  }
  const handleOptionBlur = (event: FocusEvent<HTMLButtonElement>) => {
    const nextTarget = event.relatedTarget
    if (
      nextTarget === inputRef.current
      || nextTarget === sheetInputRef.current
      || (nextTarget && optionRefs.current.some((button) => button === nextTarget))
      || (nextTarget instanceof Node && menuRef.current?.contains(nextTarget))
    ) return
    closeAfterFocusSettles()
  }
  const handleSheetInputBlur = (event: FocusEvent<HTMLInputElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget === inputRef.current || (nextTarget instanceof Node && menuRef.current?.contains(nextTarget))) return
    closeAfterFocusSettles()
  }
  const handleSheetInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (keys.onKeyDown(event)) return
    const [onlyOption] = filteredOptions
    if (isEnterKey(event) && filteredOptions.length === 1 && onlyOption) {
      event.preventDefault()
      chooseOption(onlyOption, event.currentTarget)
    }
  }
  const consumeMobileClosePress = (event: PointerEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }
  const blurMobilePickerInputs = () => {
    sheetInputRef.current?.blur()
    inputRef.current?.blur()
    if (document.activeElement instanceof HTMLElement && menuRef.current?.contains(document.activeElement)) {
      document.activeElement.blur()
    }
  }
  const closeMobilePicker = (event: PointerEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>) => {
    consumeMobileClosePress(event)
    mobileCloseConsumedRef.current = true
    requestFrame(() => {
      mobileCloseConsumedRef.current = false
    })
    blurMobilePickerInputs()
    setOpen(false)
    // Do NOT focus inputRef here: focusing it fires handleFocus -> setOpen(true),
    // which would immediately reopen the sheet.
  }
  const findPickerScrollContainer = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return null
    return target.closest<HTMLElement>('.reference-picker-list')
  }
  const startMobileSheetDrag = (event: PointerEvent<HTMLSpanElement>) => {
    if (!isMobile || event.isPrimary === false) return
    mobileSheetDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      scrollContainer: findPickerScrollContainer(event.target),
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const moveMobileSheetDrag = (event: PointerEvent<HTMLSpanElement>) => {
    const drag = mobileSheetDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const deltaY = event.clientY - drag.startY
    const deltaX = event.clientX - drag.startX
    if (deltaY <= 0 || Math.abs(deltaX) > deltaY) {
      if (mobileSheetDragOffsetRef.current !== 0) {
        mobileSheetDragOffsetRef.current = 0
        setMobileSheetDragOffset(0)
      }
      return
    }
    if (!drag.dragging && deltaY < mobileSheetDismissIntentDistance) return
    if (!drag.dragging && drag.scrollContainer && drag.scrollContainer.scrollTop > 0) return
    drag.dragging = true
    event.preventDefault()
    const nextOffset = Math.min(deltaY, mobileSheetDismissDistance * 1.7)
    mobileSheetDragOffsetRef.current = nextOffset
    setMobileSheetDragOffset(nextOffset)
  }
  const finishMobileSheetDrag = (event: PointerEvent<HTMLSpanElement>) => {
    const drag = mobileSheetDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    mobileSheetDragRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    const finalOffset = mobileSheetDragOffsetRef.current
    if (finalOffset >= mobileSheetDismissDistance) {
      setMobileSheetDragOffset(finalOffset)
      blurMobilePickerInputs()
      setOpen(false)
      return
    }
    mobileSheetDragOffsetRef.current = 0
    setMobileSheetDragOffset(0)
  }
  const cancelMobileSheetDrag = (event: PointerEvent<HTMLSpanElement>) => {
    const drag = mobileSheetDragRef.current
    if (drag?.pointerId === event.pointerId) {
      mobileSheetDragRef.current = null
      mobileSheetDragOffsetRef.current = 0
      setMobileSheetDragOffset(0)
    }
  }

  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    latestValueRef.current = value
  }, [value])

  useEffect(() => {
    if (open && inputRef.current && document.activeElement !== inputRef.current) {
      inputRef.current.focus({ preventScroll: true })
    }
  }, [open])

  useEffect(() => {
    if (!showMenu || !menuSearch) return
    requestFrame(() => sheetInputRef.current?.focus({ preventScroll: true }))
  }, [menuSearch, showMenu])

  const menuPresence = useMotionPresence(showMenu)

  useEffect(() => {
    if (showMenu || menuPresence.render) return
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      mobileSheetDragOffsetRef.current = 0
      setMobileSheetDragOffset(0)
    })
    return () => { disposed = true }
  }, [menuPresence.render, showMenu])

  useEffect(() => {
    return () => {
      if (openRef.current) expireTransientBooleanSoon(popupPersistKey)
      else clearTransientBoolean(popupPersistKey)
    }
  }, [popupPersistKey])
  const mobileSheetStyle = isMobile && mobileSheetDragOffset > 0
    ? { '--reference-picker-sheet-drag-offset': `${mobileSheetDragOffset}px` } as CSSProperties
    : undefined

  const sheetSearch = (className: string): ReactNode => (
    <SearchInputChrome
      inputRef={sheetInputRef}
      as="span"
      className={className}
      label={`Search ${pickerLabel}`}
      value={value}
      placeholder={`Search ${pickerLabel}`}
      onChange={(nextValue) => {
        latestValueRef.current = nextValue
        setOpen(true)
        onChange(nextValue)
      }}
      combobox={keys.fieldProps}
      onBlur={handleSheetInputBlur}
      onKeyDown={handleSheetInputKeyDown}
    />
  )

  const pickerMenuContent = (): ReactNode => (
    <>
      {menuSearch && !isMobile ? sheetSearch('reference-picker-search') : null}
      {isMobile ? (
        <span className="reference-picker-sheet-header">
          <button
            type="button"
            className="button-base button-icon-action button-x reference-picker-sheet-close"
            aria-label={`Close ${pickerLabel} picker`}
            onPointerDown={consumeMobileClosePress}
            onMouseDown={consumeMobileClosePress}
            onTouchEnd={closeMobilePicker}
            onClick={(event) => {
              if (mobileCloseConsumedRef.current) {
                consumeMobileClosePress(event)
                return
              }
              closeMobilePicker(event)
            }}
          >
            <X aria-hidden="true" />
          </button>
          <span className="reference-picker-sheet-title">{pickerLabel}</span>
          {sheetSearch('reference-picker-sheet-search')}
        </span>
      ) : null}
      <span className="dynamic-picker-menu reference-picker-list" role="listbox" aria-label={`${pickerLabel} results`} id={keys.listbox.id}>
      {filteredOptions.length > 0 ? filteredOptions.map((option, index) => (
        <ReferencePickerRow
          refCallback={(button) => {
            optionRefs.current[index] = button
          }}
          key={option.key}
          label={option.label}
          disabledReason={option.disabledReason}
          selected={option.pickValue !== undefined
            ? option.pickValue === '' && !selectedReferenceId && !value.trim()
            : option.reference
              ? Boolean(selectedReferenceId) && option.reference.id === selectedReferenceId
              : option.label === value}
          peopleStyle={peopleStyle}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => selectOption(event, option)}
          onBlur={handleOptionBlur}
          comboboxOption={keys.listbox.optionProps(index)}
        />
      )) : (
        <span className="dynamic-picker-option dynamic-picker-option-empty" role="option" aria-disabled="true">
          {/* READ-5: an empty answer from a read model that could not answer is not "No matches". */}
          {objectReferenceSearchEmptyLabel(referenceSearch, noMatchesLabel)}
        </span>
      )}
      </span>
      {menuAction ? (
        <ReferencePickerRow
          refCallback={(button) => {
            optionRefs.current[filteredOptions.length] = button
          }}
          label={menuAction.label}
          peopleStyle={peopleStyle}
          action
          onMouseDown={(event) => event.preventDefault()}
          onClick={selectMenuAction}
          onBlur={handleOptionBlur}
          comboboxOption={keys.listbox.optionProps(filteredOptions.length)}
        />
      ) : null}
    </>
  )

  const pickerMenu = (style?: CSSProperties): ReactNode => (
    <span
      ref={menuRef}
      className={cx(
        'reference-picker',
        isMobile ? 'reference-picker-sheet motion-sheet' : 'reference-picker-popover motion-popover',
        peopleStyle && 'reference-picker-people',
      )}
      data-motion-state={menuPresence.state}
      data-dragging={isMobile && mobileSheetDragOffset > 0 ? 'true' : undefined}
      style={isMobile ? mobileSheetStyle : style}
      onPointerDown={isMobile ? startMobileSheetDrag : undefined}
      onPointerMove={isMobile ? moveMobileSheetDrag : undefined}
      onPointerUp={isMobile ? finishMobileSheetDrag : undefined}
      onPointerCancel={isMobile ? cancelMobileSheetDrag : undefined}
      role={isMobile ? 'dialog' : undefined}
      aria-label={`${pickerLabel} picker`}
    >
      {pickerMenuContent()}
    </span>
  )

  return (
    <>
      <input
        {...props}
        size={inputSize}
        ref={(input) => {
          inputRef.current = input
          assignRef(forwardedRef, input)
        }}
        {...(options ? keys.fieldProps : {})}
        data-empty={value.trim() ? undefined : 'true'}
        placeholder={placeholder}
        value={value}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onChange={(event) => {
          latestValueRef.current = event.currentTarget.value
          setOpen(true)
          onChange(event.currentTarget.value)
        }}
      />
      {menuPresence.render
        ? isMobile || typeof document === 'undefined'
          ? pickerMenu()
          : (
              <AnchoredPopover
                ref={(element) => {
                  menuRef.current = element
                }}
                anchorRef={pickerAnchorRef ?? inputRef}
                placement="bottom-start"
                minWidth="anchor"
                maxWidth={{ kind: 'anchor-or-number', value: desktopReferencePickerPreferredMaxWidth }}
                margin={8}
                offset={4}
                motionState={menuPresence.state}
                className={cx(
                  'reference-picker',
                  'reference-picker-popover',
                  peopleStyle && 'reference-picker-people',
                )}
                aria-label={`${pickerLabel} picker`}
                onDismiss={closeOnEscape}
                dismissOnOutsidePointer={false}
                returnFocusOnEscape
              >
                {pickerMenuContent()}
              </AnchoredPopover>
            )
        : null}
    </>
  )
})
