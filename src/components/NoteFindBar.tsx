import { useState } from 'react'
import { useSyncExternalStore } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { noteFindCountCopy } from '../domain/noteFeatureCopy'
import { noteFindFor, noteFindSnapshot, subscribeNoteFind } from '../app/noteFind'
import { TextButton } from './TextButton'
import { TextInput } from './TextInput'

/**
 * In-editor find for a note (NF9): the query updates as you type, next and previous
 * move the match, and Replace / Replace All are separate undo steps.
 */
export function NoteFindBar({
  panelId,
  query,
  onQuery,
  onClose,
}: {
  panelId: string
  query: string
  onQuery: (query: string) => void
  onClose: () => void
}) {
  const [replacement, setReplacement] = useState('')
  const snapshot = useSyncExternalStore(subscribeNoteFind, () => noteFindSnapshot(panelId), () => noteFindSnapshot(panelId))
  const countLabel = noteFindCountCopy(snapshot.index, snapshot.count)

  return (
    <form
      className="panel-find-bar note-find-bar"
      role="search"
      aria-label="Find in note"
      onSubmit={(event) => {
        event.preventDefault()
        noteFindFor(panelId)?.go(false)
      }}
    >
      <Search size={14} />
      <TextInput
        controlClassName="field-bare"
        label="Find in note"
        blurOnEnter={false}
        value={query}
        onChange={onQuery}
        placeholder="Find"
      />
      <span className="note-find-count" role="status">{countLabel}</span>
      <TextButton className="button-subtle" aria-label="Previous match" onClick={() => noteFindFor(panelId)?.go(true)}>
        <ChevronUp size={14} />
      </TextButton>
      <TextButton className="button-subtle" aria-label="Next match" onClick={() => noteFindFor(panelId)?.go(false)}>
        <ChevronDown size={14} />
      </TextButton>
      <TextInput
        controlClassName="field-bare"
        label="Replace with"
        blurOnEnter={false}
        value={replacement}
        onChange={setReplacement}
        placeholder="Replace"
      />
      <TextButton className="button-subtle" onClick={() => noteFindFor(panelId)?.replace(replacement)}>Replace</TextButton>
      <TextButton className="button-subtle" onClick={() => noteFindFor(panelId)?.replaceAll(replacement)}>Replace All</TextButton>
      <TextButton className="button-subtle button-x" aria-label="Close find" onClick={onClose}>
        <X size={14} />
      </TextButton>
    </form>
  )
}
