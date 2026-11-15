import { useEffect, useMemo, useRef, useState } from 'react'
import { objectReferenceSearchEmptyLabel, type ObjectReferenceSearch } from '../app/objectLinkSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { AnchoredPopover } from './AnchoredPopover'
import { useComboboxKeys } from './comboboxKeys'
import { ReferenceResultList } from './ObjectReferenceDisplay'
import { useObjectPickerSearch } from './objectPicker'
import { TextInput } from './TextInput'
import { cancelFrame, requestFrame } from '../platform/animationFrame'

/**
 * The project picker a task row's "Pick project ^name" pill opens: the shared picker parts
 * (useObjectPickerSearch, useComboboxKeys, ReferenceResultList in an AnchoredPopover), with the
 * `^name` as the first query. A pick is the project's id (KIND-3).
 */
export function ProjectPickPopover({ anchor, name, search, onPick, onDismiss }: {
  anchor: HTMLElement
  name: string
  search: ObjectReferenceSearch | undefined
  onPick: (reference: ResolvedObjectReference) => void
  onDismiss: () => void
}) {
  const [query, setQuery] = useState(name)
  const inputRef = useRef<HTMLInputElement>(null)
  // The pill's click ends after this opens (and the row may take focus): focus the field a frame later.
  useEffect(() => {
    const frame = requestFrame(() => inputRef.current?.focus())
    return () => cancelFrame(frame)
  }, [])
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor])
  const picker = useObjectPickerSearch(search, query, 'quickAdd')
  const keys = useComboboxKeys({ items: picker.results, open: true, search: { query, ...picker }, onChoose: (reference) => onPick(reference) })
  return (
    <AnchoredPopover className="reference-picker-popover quick-add-popover project-pick-popover" role="dialog" aria-label={`Pick a project for ^${name}`} anchorRef={anchorRef} placement="bottom-start" onDismiss={onDismiss}>
      <TextInput
        ref={inputRef}
        label="Search projects"
        value={query}
        blurOnEnter={false}
        {...keys.fieldProps}
        onKeyDown={(event) => { keys.onKeyDown(event) }}
        onChange={setQuery}
      />
      <ReferenceResultList options={picker.results} combobox={keys.listbox} emptyLabel={objectReferenceSearchEmptyLabel(search, 'No projects match')} onSelect={onPick} />
    </AnchoredPopover>
  )
}
