import { useId, useMemo, useRef, useState } from 'react'
import { createObjectLinkSearch } from '../app/objectLinkSearch'
import { useReadModelView } from '../app/readModel/hooks'
import { isCommitKey, isEnterKey } from '../app/keyboardMatch'
import type { InlineNoteCreate, InlineNoteScope } from '../domain/inlineNoteScope'
import { QuickAddFieldTail, quickAddDictationButton, useQuickAddField, type QuickAddDictation, type QuickAddSearches, type QuickAddTagSearch } from './QuickAddField'
import { TextareaInput } from './TextareaInput'

/** The first line of `text` and where it ends. */
function firstLine(text: string) {
  const end = text.search(/\r?\n/u)
  return end < 0 ? text : text.slice(0, end)
}

/**
 * The "Add note…" row (docs/quick-add-design.md, unit 5), a quick-add field: the first line is
 * the note's title. `^` picks the project, `@` adds a person, `#` tags it; a note has no due date
 * or urgency, so date words stay words. Enter saves, Shift-Enter starts a short body, ⌘↩ saves
 * and opens the note, Esc closes a popup and then clears.
 */
export function AddNoteRow({ scope, disabled, searches = {}, tagSearch, dictation, onCreate }: {
  scope: InlineNoteScope
  disabled?: boolean
  /** The `@` person and `^` project searches (READ-1). */
  searches?: QuickAddSearches
  tagSearch?: QuickAddTagSearch
  /** The mic and the dictated names' choosing moment (unit 6). */
  dictation?: QuickAddDictation
  onCreate: InlineNoteCreate
}) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const title = firstLine(value)
  const dictationId = `quick-add:note:${useId()}`
  const readModel = useReadModelView()
  // `[[` links an object, as in the note editor (the same bounded search, READ-1).
  const linkSearch = useMemo(() => createObjectLinkSearch(readModel), [readModel])
  const field = useQuickAddField({
    text: value,
    titleText: title,
    linkSearch,
    onTextChange: setValue,
    inputRef,
    searches,
    tagSearch,
    cutTags: true,
    readDueAndUrgency: false,
    creates: { '@': true, '^': true },
    disabled,
  })

  function save(open: boolean) {
    const body = `${field.parse.title}${value.slice(title.length)}`.trim()
    if (!body || disabled) return
    const people = field.picks.filter((pick) => pick.trigger === '@').map((pick) => pick.id)
    const project = field.picks.filter((pick) => pick.trigger === '^').at(-1)
    const tags = [...new Set([...(scope.tags ?? []), ...field.parse.tags])]
    const merged: InlineNoteScope = {
      ...scope,
      ...(project ? { projectId: project.id } : {}),
      ...(people.length > 0 || scope.people?.length ? { people: [...new Set([...(scope.people ?? []), ...people])] } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    }
    const created = field.picks.filter((pick) => pick.created)
    const typed = { value, picks: field.picks, ignoredTokens: field.ignoredTokens }
    setValue('')
    field.reset()
    void Promise.resolve(onCreate(body, merged, { ignoredTokens: field.ignoredTokens, open, created: created.map((pick) => ({ trigger: pick.trigger, id: pick.id, name: pick.label })) })).catch(() => {
      setValue(typed.value)
      field.restore(typed)
    })
    inputRef.current?.focus()
  }

  return (
    <div className="add-task-row-field add-note-row-field">
      <TextareaInput
        ref={inputRef}
        label="Add note"
        placeholder="Add note…"
        value={value}
        rows={value.includes('\n') ? 3 : 1}
        disabled={disabled}
        className="add-task-row add-note-row"
        {...field.fieldProps}
        dictationButton={quickAddDictationButton(dictation, dictationId, 'note', field, setValue)}
        onChange={setValue}
        onKeyDown={(event) => {
          if (field.onKeyDown(event)) {
            event.stopPropagation()
            return
          }
          if (field.clearOnEscape(event, () => setValue(''))) return
          if (isCommitKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            save(true)
            return
          }
          if (!isEnterKey(event) || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
          event.preventDefault()
          event.stopPropagation()
          save(false)
        }}
      />
      <QuickAddFieldTail field={field} disabled={disabled} />
    </div>
  )
}
