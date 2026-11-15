import { useId, useRef, useState } from 'react'
import { isEnterKey } from '../app/keyboardMatch'
import type { InlineTaskCreate, InlineTaskScope } from '../domain/inlineTaskScope'
import { quickAddLeavesList, quickAddTaskScope, quickAddTriggerKind } from '../domain/quickAddChips'
import { QuickAddFieldTail, quickAddDictationButton, useQuickAddField, type QuickAddDictation, type QuickAddSearches, type QuickAddTagSearch } from './QuickAddField'
import { TextInput } from './TextInput'

/**
 * The "Add task…" row, a quick-add field (docs/quick-add-design.md): `@` picks a person, `^` a
 * project; dates and urgency are read from the words. Enter saves and stays ready for the next
 * title. Esc closes the popup, then clears.
 */
export function AddTaskRow({
  scope,
  disabled,
  searches = {},
  tagSearch,
  dictation,
  onCreate,
}: {
  scope: InlineTaskScope
  disabled?: boolean
  /** The read-model searches the `@` and `^` popups run (READ-1). */
  searches?: QuickAddSearches
  /** The `#` popup's tags in use (READ-1). */
  tagSearch?: QuickAddTagSearch
  /** The mic and the dictated names' choosing moment (unit 6). */
  dictation?: QuickAddDictation
  onCreate: InlineTaskCreate
}) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const dictationId = `quick-add:task:${useId()}`
  const field = useQuickAddField({ text: value, onTextChange: setValue, inputRef, searches, tagSearch, cutTags: true, creates: { '@': true, '^': true }, disabled })

  return (
    <div className="add-task-row-field">
      <TextInput
        ref={inputRef}
        label="Add task"
        placeholder="Add task…"
        value={value}
        disabled={disabled}
        blurOnEnter={false}
        className="add-task-row"
        {...field.fieldProps}
        dictationButton={quickAddDictationButton(dictation, dictationId, 'task', field, setValue)}
        onChange={setValue}
        onKeyDown={(event) => {
          if (field.onKeyDown(event)) {
            event.stopPropagation()
            return
          }
          if (field.clearOnEscape(event, () => setValue(''))) return
          if (!isEnterKey(event) || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
          const title = field.parse.title.trim() || value.trim()
          if (!title || disabled) return
          event.preventDefault()
          event.stopPropagation()
          const merged = quickAddTaskScope(scope, field.parse, field.picks)
          const created = field.picks.filter((pick) => pick.created).map((pick) => ({ kind: quickAddTriggerKind(pick.trigger), id: pick.id, name: pick.label }))
          const options = { ignoredTokens: field.ignoredTokens, notShownHere: quickAddLeavesList(scope, merged), ...(created.length > 0 ? { created } : {}) }
          const typed = { value, picks: field.picks, ignoredTokens: field.ignoredTokens }
          setValue('')
          field.reset()
          // A failed save puts the text and its chips back.
          void Promise.resolve(onCreate(title, merged, options)).catch(() => {
            setValue(typed.value)
            field.restore(typed)
          })
          inputRef.current?.focus()
        }}
      />
      <QuickAddFieldTail field={field} disabled={disabled} />
    </div>
  )
}
