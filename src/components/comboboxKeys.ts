import { useInsertionEffect, useCallback, useEffect, useId, useRef, useState } from 'react'
import { isEscapeKey, isImeCompositionKeyEvent } from '../app/keyboardMatch'

/**
 * The one combobox keyboard owner (B6, KF11, UI-5; docs/ui-component-strategy.md "Combobox
 * Keyboard Owner"). Every field that drives a list of choices (the command palette, the object
 * pickers, the reference fields, the chat composer's slash and /model menus) takes its keys and its
 * ARIA wiring from `useComboboxKeys`: focus stays in the field, the highlighted row is the field's
 * `aria-activedescendant`, and the options are not Tab stops. The object picker's stale-result
 * guard (B7) is the `search` option.
 */

export type ComboboxKeyEvent = {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  timeStamp?: number
  preventDefault: () => void
  stopPropagation: () => void
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean }
}

/** A search whose rows can lag the typed query (`useObjectPickerSearch`'s answer, plus the query typed now). */
type ComboboxSearch = {
  /** The query typed now, or null when the picker is closed. */
  query: string | null
  /** The query the rows answer. */
  answeredQuery: string | null
  /** True when the rows answer the query typed now. */
  current: boolean
  /** Settles `query` now, skipping the rest of the debounce. */
  settle: (query?: string) => void
}

export type ComboboxKeysOptions<Item> = {
  /** The rows shown, in order. */
  items: readonly Item[]
  /** Whether the list is shown; keys pass through while it is closed (except `onOpen`'s arrows). */
  open: boolean
  /** The highlight goes back to its start when this changes (the query the rows answer). Default: `search.answeredQuery`. */
  resetKey?: unknown
  /** Chooses a row. `event` is the key that chose it (⌘Enter opens in a new group), null for a pending choice that landed. */
  onChoose: (item: Item, event: ComboboxKeyEvent | null) => void
  /** Escape closes the list; leave it out when the list's popover layer owns Escape. */
  onClose?: () => void
  /** ArrowDown/ArrowUp on a closed list open it on its first or last row. */
  onOpen?: () => void
  /** 'first' highlights the first row of every answer; 'none' (manual selection) waits for an arrow. */
  highlight?: 'first' | 'none'
  /** Tab chooses the highlighted row (default true). */
  tabChooses?: boolean
  /** Alt-Enter chooses too (default false): the palette's Opt-Enter is the Opt-click open. */
  altChooses?: boolean
  /** A select-only combobox (no text field): printable keys move the highlight to the row whose label starts with them. */
  typeaheadLabel?: (item: Item) => string
  /** The stale-result guard (B7): an Enter before the rows answer the typed query chooses from that answer when it lands. */
  search?: ComboboxSearch
}

/** ARIA for the field that drives the list (spread on an input or textarea). */
export type ComboboxFieldProps = {
  role: 'combobox'
  'aria-expanded': boolean
  'aria-controls': string
  'aria-autocomplete': 'list'
  'aria-activedescendant': string | undefined
}

/** ARIA for one option: its id, whether it is highlighted, and no Tab stop. */
export type ComboboxOptionProps = {
  id: string
  role: 'option'
  'aria-selected': boolean
  tabIndex: -1
  onMouseEnter: () => void
}

/** What a list needs from the owner (`ResultList`'s `combobox` prop). */
export type ComboboxListbox = {
  id: string
  highlightedIndex: number
  optionProps: (index: number) => ComboboxOptionProps
}

export type ComboboxKeys = {
  /** The highlighted row, or -1 when no row is highlighted. */
  highlightedIndex: number
  setHighlightedIndex: (index: number) => void
  /**
   * Handles a combobox key and returns true (default prevented, propagation stopped); false lets
   * it through to the field. `typed` is the query in the field now when the caller's search query
   * follows the field later (the caret `[[` picker reads it a frame after each keystroke).
   */
  onKeyDown: (event: ComboboxKeyEvent, typed?: string | null) => boolean
  fieldProps: ComboboxFieldProps
  listbox: ComboboxListbox
}

const typeAheadWindowMs = 500

/** The type-ahead text after `key`: it extends the last text when typed within half a second. */
export function typeAheadText(last: { text: string; at: number }, key: string, at: number): { text: string; at: number } {
  return { text: at - last.at < typeAheadWindowMs ? last.text + key.toLowerCase() : key.toLowerCase(), at }
}

/** The next label after `current` (wrapping) that starts with `text`, or `current` when none does. */
export function typeAheadMatch(labels: readonly string[], current: number, text: string): number {
  const order = labels.map((_, offset) => (current + 1 + offset) % labels.length)
  return order.find((index) => labels[index]?.trim().toLowerCase().startsWith(text)) ?? current
}

const hasModifier = (event: ComboboxKeyEvent) => Boolean(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)

/**
 * +1 for ArrowDown, -1 for ArrowUp, 0 for any other key: a field's own use of the arrows while its
 * list is closed (the chat composer's prompt history), so arrow keys are read only here.
 */
export function verticalArrowStep(event: Pick<ComboboxKeyEvent, 'key'>): -1 | 0 | 1 {
  return event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
}

export function useComboboxKeys<Item>({
  items,
  open,
  resetKey: resetKeyOption,
  onChoose,
  onClose,
  onOpen,
  highlight: highlightMode = 'first',
  tabChooses = true,
  altChooses = false,
  typeaheadLabel,
  search,
}: ComboboxKeysOptions<Item>): ComboboxKeys {
  const id = useId()
  const listboxId = `${id}listbox`
  const resetKey = search ? search.answeredQuery : resetKeyOption
  const start = highlightMode === 'first' ? 0 : -1
  const [highlight, setHighlight] = useState<{ resetKey: unknown; index: number }>({ resetKey, index: start })
  const raw = highlight.resetKey === resetKey ? highlight.index : start
  const index = items.length === 0 ? -1 : Math.min(Math.max(raw, start), items.length - 1)
  const setHighlightedIndex = useCallback((next: number) => setHighlight({ resetKey, index: next }), [resetKey])
  const [pendingChoice, setPendingChoice] = useState<string | null>(null)
  const typeAhead = useRef({ text: '', at: Number.NEGATIVE_INFINITY })
  const onChooseRef = useRef(onChoose)
  useInsertionEffect(() => { onChooseRef.current = onChoose })
  const query = search?.query ?? null
  const current = search?.current ?? true
  useEffect(() => {
    if (pendingChoice === null) return
    if (pendingChoice !== query) {
      setPendingChoice(null)
      return
    }
    if (!current) return
    setPendingChoice(null)
    const item = items[Math.max(index, 0)]
    if (item !== undefined) onChooseRef.current(item, null)
  }, [current, index, pendingChoice, query, items])

  const onKeyDown = (event: ComboboxKeyEvent, typed: string | null = query): boolean => {
    if (isImeCompositionKeyEvent(event)) return false
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
      return true
    }
    const vertical = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    if (!open) {
      if (!onOpen || !vertical || hasModifier(event)) return false
      onOpen()
      setHighlightedIndex(event.key === 'ArrowDown' ? 0 : items.length - 1)
      return handled()
    }
    if (search && typed === null) return false
    if (isEscapeKey(event)) {
      if (!onClose) return false
      onClose()
      return handled()
    }
    const chooses = event.key === 'Enter'
      ? !event.shiftKey && (altChooses || !event.altKey)
      : event.key === 'Tab' && tabChooses && !hasModifier(event)
    if (chooses) {
      if (search && (!search.current || typed !== search.query)) {
        if (typed !== null) search.settle(typed)
        setPendingChoice(typed)
        return handled()
      }
      const item = index < 0 ? undefined : items[index]
      if (item === undefined) return false
      onChoose(item, event)
      return handled()
    }
    if (items.length === 0 || hasModifier(event)) return false
    if (vertical) {
      const step = event.key === 'ArrowDown' ? 1 : -1
      const from = index < 0 ? (step === 1 ? -1 : items.length) : index
      setHighlightedIndex((from + step + items.length) % items.length)
      return handled()
    }
    if (event.key === 'Home' || event.key === 'End') {
      setHighlightedIndex(event.key === 'Home' ? 0 : items.length - 1)
      return handled()
    }
    if (typeaheadLabel && event.key.length === 1 && event.key !== ' ') {
      typeAhead.current = typeAheadText(typeAhead.current, event.key, event.timeStamp ?? 0)
      const text = typeAhead.current.text
      setHighlightedIndex(typeAheadMatch(items.map(typeaheadLabel), text.length > 1 ? Math.max(index - 1, -1) : index, text))
      return handled()
    }
    return false
  }

  const optionId = (row: number) => `${id}option-${row}`
  return {
    highlightedIndex: index,
    setHighlightedIndex,
    onKeyDown,
    fieldProps: {
      role: 'combobox',
      'aria-expanded': open,
      'aria-controls': listboxId,
      'aria-autocomplete': 'list',
      'aria-activedescendant': open && index >= 0 ? optionId(index) : undefined,
    },
    listbox: {
      id: listboxId,
      highlightedIndex: index,
      optionProps: (row) => ({
        id: optionId(row),
        role: 'option',
        'aria-selected': row === index,
        tabIndex: -1,
        onMouseEnter: () => setHighlightedIndex(row),
      }),
    },
  }
}

/**
 * Puts the combobox ARIA on a field the caller does not render (the note editor's Lexical root
 * drives the caret `[[` picker), and takes it off again when `props` is null.
 */
export function applyComboboxFieldAttributes(element: Element | null | undefined, props: Pick<ComboboxFieldProps, 'aria-controls' | 'aria-activedescendant'> | null): void {
  if (!element) return
  for (const [name, value] of [['aria-controls', props?.['aria-controls']], ['aria-activedescendant', props?.['aria-activedescendant']]] as const) {
    if (value === undefined) element.removeAttribute(name)
    else element.setAttribute(name, value)
  }
}
