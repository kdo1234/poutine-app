import type { ReactNode, Ref } from 'react'
import type { ObjectKind } from '../domain/types'
import type { useTranscription } from '../app/useTranscription'
import type { ObjectEditorState } from '../app/types'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import type { TextSelectionRange } from '../domain/transcriptText'
import type { ObjectHeaderCommands, ObjectHeaderExtraAction } from './phoneActionBarModel'

export type PeopleObjectReferenceInputOptions = {
  label: string
  emptyLabel: string
  dictationId: string
  dictationLabel: string
  items: Array<{ id: string; label: string; openPersonId?: string }>
  inputValue: string
  onInputChange: (value: string) => void
  onDictation: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void
  onAdd: (value: string) => void
  onRemove: (id: string) => void
  /** The input lost focus: ends the field's undo session (a field input must forward it). */
  onBlur: () => void
  addMenuOptionLabel?: string
  onAddMenuOption?: (value: string) => void
  error?: string
}

export type SchemaInputOptions = {
  field: ObjectFieldSchema
  value: string | boolean
  dictationId: string
  dictationLabel: string
  onChange: (value: string | boolean) => void
  onBlur?: (value: string | boolean) => void
  /** Draft key whose field-undo session ends when this input blurs (FR75). */
  sessionKey?: string
  referenceOptions?: readonly string[]
  excludeReferenceIds?: ReadonlySet<string>
  /** Rows ahead of the search results (a project parent's Top level). */
  leadingOptions?: readonly { key: string; label: string; pickValue: string; disabledReason?: string }[]
  /** Why a reference row cannot be chosen. Empty when it can. Project parent only. */
  referenceOptionDisabledReason?: (reference: ResolvedObjectReference) => string
  inputRef?: Ref<HTMLInputElement>
  referenceMenuAction?: {
    label: string
    onSelect: (value: string, input: HTMLInputElement) => void
  }
  disabled?: boolean
  invalid?: boolean
  error?: string
  inline?: boolean
  errorPlacement?: 'field' | 'control'
  referenceAction?: ReactNode
  preview?: boolean
  displayLabel?: string
  fullWidth?: boolean
  /** Focus this field when the control mounts. New task Name uses this. */
  autoFocus?: boolean
  /** The panel's title field: the Rename command focuses and selects it (src/app/renameFlow.ts). */
  renameTarget?: boolean
  /** False draws no mic. Default true. */
  dictation?: boolean
  /** A select's option text. Default `enumOptionLabel`. */
  enumOptionLabel?: (value: string) => string
}

export type ObjectHeaderActionsOptions = {
  kind: ObjectKind
  objectKey?: string
  save: () => unknown
  state: ObjectEditorState
  saved: boolean
  record?: { id?: string; createdAt?: string; updatedAt?: string }
  onDelete?: () => void
  onClone?: () => void
  onClose?: () => void
  onSnoozeTomorrow?: () => void
  showSnooze?: boolean
  onSaveAttempt?: () => void
  pinned?: boolean
  onTogglePinned?: () => void
  archived?: boolean
  onToggleArchived?: () => void
  objectId?: { label: string; value: string; title: string }
  history?: { id: string; title: string; filePath: string }
  raw?: { onClick: () => void }
  onDiscardDraftAndReloadSavedObject?: () => void
  onSaveDraftOverLatestBase?: () => void
  /**
   * The panel's own editors around the default "Discard Changes" (the file is read
   * first, then the draft is discarded): `beforeDiscard` drops edits an editor has not
   * committed yet, `reloaded` gets the file's object (null: none) so the editors show it.
   */
  draftReload?: { beforeDiscard?: () => void; reloaded?: (object: unknown) => void }
  /** After a field undo of this object's draft, so editors that hold their own text show the restored draft. */
  onFieldUndone?: () => void
  /** Panel-specific actions rendered first in the header overflow (see `ObjectHeaderExtraAction`). */
  extraActions?: readonly ObjectHeaderExtraAction[]
  /** Handlers for the kind commands the kind's object-actions.yaml `actionBar` lists (see `ObjectHeaderCommand`). */
  commands?: ObjectHeaderCommands
}

export type TranscriptionApi = ReturnType<typeof useTranscription>

/** The people field an "Add person" writes to (KIND-2: one shape for every kind; the
 *  field and its draft conventions come from `peopleFieldDraftBinding(kind)`). */
export type PeopleFieldTarget = {
  kind: ObjectKind
  /** The object's id: saved, or the provisional id of a new panel (APP-2). */
  recordId: string
  /** The schema field this list edits. */
  field: string
  /** The draft key its panel edits under (its object id). */
  draftKey: string
  /** The saved people (person ids) the draft starts from. */
  people: readonly string[]
}

export type PendingSingleReferenceTarget = {
  objectKey: string
  recordId: string
  fieldKey: string
  draftFieldName: string
  refKind: ObjectKind
}
