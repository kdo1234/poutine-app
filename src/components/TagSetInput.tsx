import { useRef, useState, type ReactNode } from 'react'
import { isEnterKey } from '../app/keyboardMatch'
import { objectPickerSizes } from '../domain/objectPickerSizes'
import { normalizedTags } from '../domain/taskNoteTags'
import { AnchoredPopover } from './AnchoredPopover'
import { useComboboxKeys } from './comboboxKeys'
import { QuickAddChips } from './QuickAddChips'
import { type QuickAddTagSearch } from './QuickAddField'
import { ResultList } from './ResultList'
import { TextInput } from './TextInput'

/**
 * A task's or note's tags in a panel (docs/ui-component-strategy.md "Tag Set Input"): the tags as
 * chips (QuickAddChips, so ✕ removes one), a field that adds the typed tag on Enter or a comma,
 * and the tags in use as suggestions. Tags are lower case and once each (taskNoteTags.ts).
 */
export function TagSetInput({ label, tags, disabled, tagSearch, onChange }: {
  label: string
  tags: readonly string[]
  disabled?: boolean
  /** The tags in use (READ-1); without it, no suggestions. */
  tagSearch?: QuickAddTagSearch
  onChange: (tags: string[]) => void
}): ReactNode {
  const shown = tags.filter((tag): tag is string => typeof tag === 'string')
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const prefix = normalizedTags([draft])[0] ?? ''
  const suggestions = !disabled && tagSearch && prefix
    ? tagSearch(prefix, objectPickerSizes.quickAdd).filter((suggestion) => !shown.includes(suggestion.tag))
    : []
  const open = suggestions.length > 0

  function add(value: string) {
    const next = normalizedTags([...shown, value])
    if (next.length !== shown.length) onChange(next)
    setDraft('')
  }

  const keys = useComboboxKeys({ items: suggestions, open, onChoose: (suggestion) => add(suggestion.tag), onClose: () => setDraft('') })
  const chips = shown.map((tag) => ({ key: `tag:${tag}`, kind: 'tag' as const, label: `#${tag}` }))

  return (
    <div className="tag-set-input" role="group" aria-label={label}>
      <QuickAddChips chips={chips} disabled={disabled} onRemove={(chip) => onChange(shown.filter((tag) => `tag:${tag}` !== chip.key))} />
      <TextInput
        ref={inputRef}
        label={`Add to ${label.toLowerCase()}`}
        placeholder="Add tag"
        value={draft}
        disabled={disabled}
        blurOnEnter={false}
        {...(open ? keys.fieldProps : {})}
        onChange={setDraft}
        onKeyDown={(event) => {
          if (open && keys.onKeyDown(event)) return
          if ((isEnterKey(event) || event.key === ',') && prefix) {
            event.preventDefault()
            add(prefix)
          }
        }}
      />
      {open ? (
        <AnchoredPopover className="reference-picker-popover quick-add-popover" role="dialog" aria-label="Tags" anchorRef={inputRef} placement="bottom-start" onDismiss={() => setDraft('')}>
          <ResultList
            className="dynamic-picker-menu reference-result-list"
            optionClassName="dynamic-picker-option"
            emptyClassName="dynamic-picker-option dynamic-picker-option-empty"
            label="Tags"
            items={suggestions}
            itemKey={(row) => `tag:${row.tag}`}
            renderItem={(row) => <span className="quick-add-tag-row">{`#${row.tag}`}<small>{row.count}</small></span>}
            empty="No tags"
            combobox={keys.listbox}
            onSelect={(row) => add(row.tag)}
          />
        </AnchoredPopover>
      ) : null}
    </div>
  )
}
