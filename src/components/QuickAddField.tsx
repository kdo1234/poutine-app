import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { isEscapeKey } from '../app/keyboardMatch'
import { objectReferenceSearchEmptyLabel, type ObjectReferenceSearch } from '../app/objectLinkSearch'
import { createShortId } from '../domain/ids'
import { quickAddChips, quickAddDateMarkAt, quickAddQueryAt, quickAddTagQueryAt, quickAddLinkQueryAt, quickAddTriggerKind, withoutQuery, type QuickAddChip, type QuickAddPick, type QuickAddTrigger } from '../domain/quickAddChips'
import { parseQuickAdd } from '../domain/quickAddTokens'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { AnchoredPopover } from './AnchoredPopover'
import { useComboboxKeys } from './comboboxKeys'
import { ObjectReferenceDisplay, ReferenceResultList } from './ObjectReferenceDisplay'
import { OptionalDatePicker } from './OptionalDatePicker'
import { QuickAddChips } from './QuickAddChips'
import { ResultList } from './ResultList'
import { useObjectPickerSearch } from './objectPicker'
import { objectPickerSizes } from '../domain/objectPickerSizes'
import { isMobileDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { spokenQuickAddPhrases, withoutSpokenPhrases } from '../domain/spokenQuickAdd'
import { objectReferenceMarkdown } from '../domain/objectReferenceLinks'
import { type QuickAddInput, QuickAddPopupLayer } from './QuickAddPopupLayer'

export type QuickAddSearches = Partial<Record<QuickAddTrigger, ObjectReferenceSearch>>

/** The tags in use that start with `prefix` (the read model's `tagSuggestions`), most used first. */
export type QuickAddTagSearch = (prefix: string, limit: number) => readonly { tag: string; count: number }[]

export type QuickAddFieldState = {
  /** The parse of `titleText` with the removed chips ignored: the title, date and urgency to save. */
  parse: ReturnType<typeof parseQuickAdd>
  picks: readonly QuickAddPick[]
  /** Token keys the user turned back into text. */
  ignoredTokens: readonly string[]
  chips: QuickAddChip[]
  removeChip: (chip: QuickAddChip) => void
  /** Spread on the input: combobox ARIA, caret tracking and IME composition. */
  fieldProps: {
    role?: 'combobox'
    'aria-expanded'?: boolean
    'aria-controls'?: string
    'aria-autocomplete'?: 'list'
    'aria-activedescendant'?: string
    onSelect: () => void
    onClick: () => void
    onCompositionStart: () => void
    onCompositionEnd: () => void
    onFocus: () => void
    onBlur: () => void
  }
  /** iPhone and iPad, while the field has focus: a row of the trigger keys (`^` is on the second symbols page there). */
  keyRow: ReactNode
  /** Handles the popup's keys and Backspace on a chip; true when the key was used. */
  onKeyDown: (event: KeyboardEvent<QuickAddInput>) => boolean
  /** The `@`/`^` popup, or null. */
  popup: ReactNode
  /** Clears the picks and the removed chips (after a save, or Esc). */
  reset: () => void
  /** Esc: runs `clearText`, resets the picks and chips and swallows the key; true when the key was Esc. */
  clearOnEscape: (event: KeyboardEvent<QuickAddInput>, clearText: () => void) => boolean
  /** Puts picks and removed chips back (a save that failed). */
  restore: (state: { picks: readonly QuickAddPick[]; ignoredTokens: readonly string[] }) => void
  /** Adds picks made elsewhere (dictated names the dictation chooser resolved). */
  addPicks: (picks: readonly QuickAddPick[]) => void
}

/**
 * Dictation into a quick-add field (unit 6): the shared field dictation button, and the
 * choosing moment for a dictated name (the person or project id, or '' when it does not resolve).
 */
export type QuickAddDictation = {
  button: (id: string, label: string, apply: (text: string) => void) => ReactNode
  choose: (trigger: QuickAddTrigger, name: string) => Promise<string>
}

/**
 * The field's dictation button: the dictated text's spoken phrases become chips when they resolve
 * ("for Maria", "in the Garden project"), "tag x" a #tag and "due Friday" a date word; the rest
 * is appended to the field. Nothing is saved until the user presses Enter.
 */
export function quickAddDictationButton(
  dictation: QuickAddDictation | undefined,
  id: string,
  label: string,
  field: Pick<QuickAddFieldState, 'addPicks'>,
  setText: (update: (current: string) => string) => void,
): ReactNode {
  if (!dictation) return null
  return dictation.button(id, label, (spoken) => {
    void (async () => {
      const { text, phrases } = spokenQuickAddPhrases(spoken)
      const ids = await Promise.all(phrases.map((phrase) => dictation.choose(phrase.trigger, phrase.name)))
      const resolved = phrases.filter((_phrase, index) => Boolean(ids[index]))
      field.addPicks(phrases.flatMap((phrase, index) => (ids[index] ? [{ trigger: phrase.trigger, id: ids[index], label: phrase.name }] : [])))
      const words = withoutSpokenPhrases(text, resolved)
      if (words) setText((current) => (current.trim() ? `${current.trimEnd()} ${words}` : words))
    })()
  })
}

/** The key row's keys (docs/quick-add-design.md, unit 3). */
const quickAddKeys: readonly { key: string; label: string; forTasksOnly?: boolean }[] = [
  { key: '@', label: 'Type @ (person)' },
  { key: '^', label: 'Type ^ (project)' },
  { key: '#', label: 'Type # (tag)' },
  { key: '*', label: 'Type * (due date)', forTasksOnly: true },
  { key: '!', label: 'Type ! (urgent)', forTasksOnly: true },
]

const popupLabels: Record<QuickAddTrigger, { label: string; empty: string; create: string }> = {
  '@': { label: 'People', empty: 'No people match', create: 'Create person' },
  '^': { label: 'Projects', empty: 'No projects match', create: 'Create project' },
}

/** A popup row: a search result, or the trailing "Create …" row for the typed name. */
type PopupRow = { kind: 'reference'; reference: ResolvedObjectReference } | { kind: 'create'; name: string }

/** The typed name a "Create …" row offers, or '' when a result already has that name. */
function createName(query: string | null, results: readonly ResolvedObjectReference[]): string {
  const name = query?.trim() ?? ''
  if (!name || results.some((result) => result.title.trim().toLowerCase() === name.toLowerCase())) return ''
  return name
}

/** What every quick-add row draws under its input: the iPhone key row, the chips the save will store, the popup. */
export function QuickAddFieldTail({ field, disabled }: { field: QuickAddFieldState; disabled?: boolean }) {
  return (
    <>
      {field.keyRow}
      <QuickAddChips chips={field.chips} disabled={disabled} onRemove={field.removeChip} />
      {field.popup}
    </>
  )
}

export function useQuickAddField({
  text,
  titleStart = 0,
  titleText = text.slice(titleStart),
  onTextChange,
  onPick,
  inputRef,
  searches,
  tagSearch,
  linkSearch,
  cutTags = false,
  readDueAndUrgency = true,
  creates = {},
  today,
  disabled = false,
  resetKey,
}: {
  text: string
  /** Where the title starts in `text` (Quick Entry: its first non-blank line). Default: 0. */
  titleStart?: number
  /** The title: `text` from `titleStart` (Quick Entry: to the end of that line). Default: the rest. */
  titleText?: string
  onTextChange: (text: string) => void
  /** A host that stores a pick itself (Quick Entry's project field) returns true: no chip is made. */
  onPick?: (pick: QuickAddPick) => boolean
  inputRef: RefObject<QuickAddInput | null>
  searches: QuickAddSearches
  /** `#` completes from the tags in use; without it a typed #tag is still read. */
  tagSearch?: QuickAddTagSearch
  /** `[[` (anywhere in the text) opens the object link popup and inserts the picked link (a note's body). */
  linkSearch?: ObjectReferenceSearch
  /** The record has a tags field: `#tag` chips leave the title (the parse's `cutTags`). */
  cutTags?: boolean
  /** False for a note: no due date or urgency, so those words are not chips. */
  readDueAndUrgency?: boolean
  /** Which popups end with "Create person/project '…'": the save creates that record (default none). */
  creates?: Partial<Record<QuickAddTrigger, boolean>>
  today?: Date
  disabled?: boolean
  /** The picks and removed chips belong to this (Quick Entry: its request); a new key starts empty. */
  resetKey?: unknown
}): QuickAddFieldState {
  const [picks, setPicks] = useState<readonly QuickAddPick[]>([])
  const [ignoredTokens, setIgnoredTokens] = useState<readonly string[]>([])
  const [stateKey, setStateKey] = useState(resetKey)
  if (stateKey !== resetKey) {
    setStateKey(resetKey)
    setPicks([])
    setIgnoredTokens([])
  }
  const [caret, setCaret] = useState<number | null>(null)
  const [composing, setComposing] = useState(false)
  const [focused, setFocused] = useState(false)
  const deviceClass = useDeviceClass()
  // iPhone and iPad: the popups are a tray above the keyboard, not a popover over the field.
  const mobileTray = isMobileDeviceClass(deviceClass)
  // Esc closes the popup for the token it was open on, until the caret leaves that token.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)

  const inTitle = caret !== null && caret >= titleStart && caret <= titleStart + titleText.length
  const titleQuery = !disabled && !composing && inTitle ? quickAddQueryAt(titleText, caret - titleStart) : null
  const atCaret = titleQuery ? { ...titleQuery, start: titleQuery.start + titleStart, end: titleQuery.end + titleStart } : null
  const search = atCaret ? searches[atCaret.trigger] : undefined
  const open = Boolean(atCaret && search && dismissedAt !== atCaret.start)
  const query = open && atCaret ? atCaret.query : null
  const picker = useObjectPickerSearch(search, query, 'quickAdd')
  // "@maria lo" may search past one space; when that finds nobody, the space ended the token.
  const spentOnSpace = Boolean(query?.includes(' ') && picker.current && picker.results.length === 0)
  const offerCreate = Boolean(atCaret && creates[atCaret.trigger]) && picker.current
  const newName = offerCreate ? createName(query, picker.results) : ''
  const popupOpen = open && (!spentOnSpace || Boolean(newName))
  const rows: PopupRow[] = popupOpen
    ? [...picker.results.map((reference) => ({ kind: 'reference' as const, reference })), ...(newName ? [{ kind: 'create' as const, name: newName }] : [])]
    : []
  // `#` completes a tag from the tags in use (not while the @/^ popup is open).
  const tagQuery = !disabled && !composing && inTitle && tagSearch && !popupOpen ? quickAddTagQueryAt(titleText, caret - titleStart) : null
  const tagAt = tagQuery ? { ...tagQuery, start: tagQuery.start + titleStart, end: tagQuery.end + titleStart } : null
  const tagRows = tagAt && tagSearch && dismissedAt !== tagAt.start
    ? tagSearch(tagAt.query, objectPickerSizes.quickAdd).filter((suggestion) => suggestion.tag !== tagAt.query.toLowerCase())
    : []
  const tagPopupOpen = tagRows.length > 0
  // `[[` opens the object link search; the pick replaces `[[query` with the object's link.
  const linkAt = !disabled && !composing && linkSearch && caret !== null && !popupOpen ? quickAddLinkQueryAt(text, caret) : null
  const linkOpen = Boolean(linkAt && dismissedAt !== linkAt.start)
  const linkQuery = linkOpen && linkAt ? linkAt.query : null
  const linkPicker = useObjectPickerSearch(linkSearch, linkQuery, 'objectLink')
  // `*` right before the caret opens the date picker; the date it picks replaces the `*`.
  const dateMark = !disabled && !composing && inTitle && caret !== null ? quickAddDateMarkAt(text, caret) : null
  const datePickerOpen = dateMark !== null && dismissedAt !== dateMark
  const dateInputId = `quick-add-date-${useId()}`

  function readCaret() {
    const input = inputRef.current
    setCaret(input && input === input.ownerDocument.activeElement ? input.selectionStart : null)
  }
  // A pick or a picked day rewrote the text: the caret goes where that edit ended, as soon as the
  // input shows the new text and before the next key (a frame later, a fast key landed before it).
  const pendingCaret = useRef<{ text: string; caret: number; focus: boolean } | null>(null)
  // Typing moves the caret without a select event: read it after every change of the text.
  useLayoutEffect(() => {
    const pending = pendingCaret.current
    const input = inputRef.current
    if (pending && input && input.value === pending.text) {
      pendingCaret.current = null
      if (pending.focus) input.focus()
      input.setSelectionRange(pending.caret, pending.caret)
    }
    setCaret(input && input === input.ownerDocument.activeElement ? input.selectionStart : null)
  }, [inputRef, text])

  function choose(row: PopupRow) {
    if (!atCaret) return
    const trigger = atCaret.trigger
    const next = withoutQuery(text, atCaret)
    const pick: QuickAddPick = row.kind === 'create'
      ? { trigger, id: createShortId(quickAddTriggerKind(trigger)), label: row.name, created: true }
      : { trigger, id: row.reference.id, label: row.reference.title || row.reference.id }
    if (!onPick?.(pick)) setPicks((current) => [...current.filter((item) => !(item.trigger === trigger && item.id === pick.id)), pick])
    pendingCaret.current = { text: next.text, caret: next.caret, focus: false }
    onTextChange(next.text)
    setCaret(next.caret)
  }

  function chooseLink(reference: ResolvedObjectReference) {
    if (!linkAt) return
    const link = objectReferenceMarkdown({ id: reference.id, kind: reference.kind, title: reference.title })
    const after = text.slice(linkAt.end).replace(/^\]\]/u, '')
    const next = `${text.slice(0, linkAt.start)}${link} ${after.replace(/^[ \t]+/u, '')}`
    const caretAfter = linkAt.start + link.length + 1
    pendingCaret.current = { text: next, caret: caretAfter, focus: false }
    onTextChange(next)
    setCaret(caretAfter)
  }

  function chooseTag(tag: string) {
    if (!tagAt) return
    const after = text.slice(tagAt.end).replace(/^[ \t]+/u, '')
    const next = `${text.slice(0, tagAt.start)}#${tag} ${after}`
    const caretAfter = tagAt.start + tag.length + 2
    pendingCaret.current = { text: next, caret: caretAfter, focus: false }
    onTextChange(next)
    setCaret(caretAfter)
  }

  /** A key row tap: the key at the caret, with a space before a trigger that follows a word. */
  function insertKey(key: string) {
    const input = inputRef.current
    const at = input?.selectionStart ?? text.length
    const before = text.slice(0, at)
    const lead = before && !/\s$/u.test(before) ? ' ' : ''
    const next = `${before}${lead}${key}${text.slice(at)}`
    const caretAfter = at + lead.length + key.length
    pendingCaret.current = { text: next, caret: caretAfter, focus: true }
    onTextChange(next)
    setCaret(caretAfter)
  }

  function chooseDate(day: string) {
    if (dateMark === null || !day) return
    const after = text.slice(dateMark + 1).replace(/^[ \t]+/u, '')
    const next = `${text.slice(0, dateMark)}${day} ${after}`
    const caretAfter = dateMark + day.length + 1
    pendingCaret.current = { text: next, caret: caretAfter, focus: true }
    onTextChange(next)
    setCaret(caretAfter)
  }

  const keys = useComboboxKeys({
    items: rows,
    open: popupOpen,
    search: { query, ...picker },
    onChoose: (row) => choose(row),
    onClose: () => setDismissedAt(atCaret?.start ?? null),
  })
  const linkKeys = useComboboxKeys({
    items: linkOpen ? linkPicker.results : [],
    open: linkOpen,
    search: { query: linkQuery, ...linkPicker },
    onChoose: (reference) => chooseLink(reference),
    onClose: () => setDismissedAt(linkAt?.start ?? null),
  })
  const tagKeys = useComboboxKeys({
    items: tagRows,
    open: tagPopupOpen,
    onChoose: (row) => chooseTag(row.tag),
    onClose: () => setDismissedAt(tagAt?.start ?? null),
  })

  const parse = useMemo(() => parseQuickAdd(titleText, { today, ignore: ignoredTokens, cutTags, readDueAndUrgency }), [cutTags, ignoredTokens, readDueAndUrgency, titleText, today])
  // A picked name's text is gone from the field; an unpicked @name the save resolves stays a chip.
  const chips = useMemo(() => quickAddChips(parse, picks), [parse, picks])

  function removeChip(chip: QuickAddChip) {
    if (chip.pick) {
      const removed = chip.pick
      setPicks((current) => current.filter((pick) => pick !== removed))
      return
    }
    // A read chip's words stay in the text; the save no longer reads them.
    setIgnoredTokens((current) => (current.includes(chip.key) ? current : [...current, chip.key]))
  }

  function onKeyDown(event: KeyboardEvent<QuickAddInput>): boolean {
    if (popupOpen && keys.onKeyDown(event, atCaret?.query ?? null)) return true
    if (tagPopupOpen && tagKeys.onKeyDown(event)) return true
    if (linkOpen && linkKeys.onKeyDown(event, linkAt?.query ?? null)) return true
    if (datePickerOpen && isEscapeKey(event)) {
      setDismissedAt(dateMark)
      event.preventDefault()
      return true
    }
    // Tab moves into the date picker, which sits in the popup layer outside the tab order.
    if (datePickerOpen && event.key === 'Tab' && !event.shiftKey) {
      event.currentTarget.ownerDocument.getElementById(dateInputId)?.focus()
      event.preventDefault()
      return true
    }
    const input = event.currentTarget
    // Backspace before the first character turns the last picked chip back into its text.
    if (event.key === 'Backspace' && input.selectionStart === titleStart && input.selectionEnd === titleStart && picks.length > 0) {
      const last = picks[picks.length - 1]
      if (!last) return false
      const restored = `${last.trigger}${last.label}`
      const rest = text.slice(titleStart)
      setPicks(picks.slice(0, -1))
      onTextChange(`${text.slice(0, titleStart)}${rest ? `${restored} ${rest}` : restored}`)
      event.preventDefault()
      return true
    }
    return false
  }

  const popupCopy = atCaret ? popupLabels[atCaret.trigger] : null
  const popup = popupOpen && popupCopy ? (
    <QuickAddPopupLayer tray={mobileTray} label={popupCopy.label} anchorRef={inputRef} onDismiss={() => setDismissedAt(atCaret?.start ?? null)}>
      <ResultList
        className="dynamic-picker-menu reference-result-list"
        optionClassName="dynamic-picker-option"
        emptyClassName="dynamic-picker-option dynamic-picker-option-empty"
        label={popupCopy.label}
        items={rows}
        itemKey={(row) => (row.kind === 'create' ? `create:${row.name}` : `${row.reference.kind}:${row.reference.id}`)}
        renderItem={(row) => (row.kind === 'create' ? <span className="quick-add-create-row">{`${popupCopy.create} “${row.name}”`}</span> : <ObjectReferenceDisplay reference={row.reference} />)}
        empty={objectReferenceSearchEmptyLabel(search, popupCopy.empty)}
        combobox={keys.listbox}
        onSelect={choose}
      />
    </QuickAddPopupLayer>
  ) : linkOpen ? (
    <QuickAddPopupLayer tray={mobileTray} label="Link an object" anchorRef={inputRef} onDismiss={() => setDismissedAt(linkAt?.start ?? null)}>
      <ReferenceResultList options={linkPicker.results} combobox={linkKeys.listbox} emptyLabel={objectReferenceSearchEmptyLabel(linkSearch, 'No matches')} onSelect={chooseLink} />
    </QuickAddPopupLayer>
  ) : tagPopupOpen ? (
    <QuickAddPopupLayer tray={mobileTray} label="Tags" anchorRef={inputRef} onDismiss={() => setDismissedAt(tagAt?.start ?? null)}>
      <ResultList
        className="dynamic-picker-menu reference-result-list"
        optionClassName="dynamic-picker-option"
        emptyClassName="dynamic-picker-option dynamic-picker-option-empty"
        label="Tags"
        items={tagRows}
        itemKey={(row) => `tag:${row.tag}`}
        renderItem={(row) => <span className="quick-add-tag-row">{`#${row.tag}`}<small>{row.count}</small></span>}
        empty="No tags"
        combobox={tagKeys.listbox}
        onSelect={(row) => chooseTag(row.tag)}
      />
    </QuickAddPopupLayer>
  ) : datePickerOpen ? (
    <AnchoredPopover
      className="reference-picker-popover quick-add-popover quick-add-date-popover"
      role="dialog"
      aria-label="Due date"
      anchorRef={inputRef}
      placement="bottom-start"
      onDismiss={() => setDismissedAt(dateMark)}
    >
      <OptionalDatePicker
        id={dateInputId}
        aria-label="Due date"
        onChange={chooseDate}
      />
    </AnchoredPopover>
  ) : null

  function reset() {
    setPicks([])
    setIgnoredTokens([])
    setDismissedAt(null)
  }

  return {
    parse,
    picks,
    ignoredTokens,
    chips,
    removeChip,
    fieldProps: {
      ...(popupOpen ? keys.fieldProps : linkOpen ? linkKeys.fieldProps : tagPopupOpen ? tagKeys.fieldProps : {}),
      onSelect: readCaret,
      onClick: readCaret,
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: () => {
        setComposing(false)
        readCaret()
      },
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
    },
    keyRow: focused && !disabled && isMobileDeviceClass(deviceClass) ? (
      <div className="quick-add-key-row" role="toolbar" aria-label="Quick add keys">
        {(readDueAndUrgency ? quickAddKeys : quickAddKeys.filter((key) => key.forTasksOnly !== true)).map((key) => (
          <button
            key={key.key}
            type="button"
            className="button-base button-chip quick-add-key"
            aria-label={key.label}
            // The key types on pointerdown, whose default is prevented so the field keeps its focus
            // (and the keyboard stays up); a touch then sends no click. Enter or Space on the
            // focused key (a click with no pointer, detail 0) types it too.
            onPointerDown={(event) => {
              event.preventDefault()
              insertKey(key.key)
            }}
            onClick={(event) => {
              if (event.detail === 0) insertKey(key.key)
            }}
          >
            {key.key}
          </button>
        ))}
      </div>
    ) : null,
    onKeyDown,
    popup,
    reset,
    clearOnEscape: (event, clearText) => {
      if (!isEscapeKey(event)) return false
      event.preventDefault()
      event.stopPropagation()
      clearText()
      reset()
      return true
    },
    restore: (state) => {
      setPicks(state.picks)
      setIgnoredTokens(state.ignoredTokens)
    },
    addPicks: (added) => {
      setPicks((current) => [...current.filter((pick) => !added.some((item) => item.trigger === pick.trigger && item.id === pick.id)), ...added])
    },
  }
}
