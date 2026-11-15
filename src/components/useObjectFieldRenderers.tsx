import { Suspense, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react'
import { MultiObjectReferenceInput, SchemaFieldInput } from './lazyFieldInputs'
import { schemaFieldIcon } from './SchemaFieldIcons'
import { enumOptionLabel, isMultilineStringField, renderMarkdownPreview } from '../app/appHelpers'
import { resolvedObjectReference, type ResolvedObjectReference } from '../domain/objectReferences'
import { objectKindIdPrefixes } from '../domain/objectKindConfig'
import { validateFieldWithSchema, type ObjectFieldSchema } from '../domain/objectSchemas'
import { insertTranscriptValue, type TextSelectionRange } from '../domain/transcriptText'
import { isObjectKind } from '../domain/objectKindConfig'
import { referenceDraftDisplay, referenceDraftValueId, unresolvedReferenceMessage, unresolvedReferenceText } from '../domain/referenceDraft'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceOpenMode } from '../app/types'
import type { ReferenceSearches } from '../app/referenceOptionSearch'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import { reportUiPromiseFailure } from '../app/appNoticeStore'

type DictationButton = (
  id: string,
  label: string,
  apply: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void,
) => ReactNode

export type SchemaInputRenderer = ReturnType<typeof useObjectFieldRenderers>['renderSchemaInput']

export interface UseObjectFieldRenderersDeps {
  workspaceReady: boolean
  /** Options, labels and dictation matches for any referenced kind, from the read model. */
  referenceSearches: ReferenceSearches
  /** A picked reference that is not loaded yet: hydrate it so the panel's resolvers know it. */
  loadReferencedObject: (kind: ObjectKind, id: string) => void
  expandedTextareas: Record<string, boolean>
  setExpandedTextareas: Dispatch<SetStateAction<Record<string, boolean>>>
  dictationButton: DictationButton
  openPersonPanel: (personId: string, mode?: WorkspaceOpenMode) => void
  /**
   * A choosing moment (KIND-3): dictated text for a `kind` reference field, resolved once
   * through the one resolver (src/app/referenceChoosing.ts) into the draft value the field
   * stores — the id, or the text itself, unresolved, when it names no single object.
   */
  chooseReferenceDraftValue: (kind: ObjectKind, text: string) => Promise<string>
}

function excludingReferences(search: ObjectReferenceSearch, excluded: ReadonlySet<string> | undefined): ObjectReferenceSearch {
  if (!excluded?.size) return search
  const narrowed: ObjectReferenceSearch = (query, limit) => search(query, limit + excluded.size).filter((reference) => !excluded.has(reference.id)).slice(0, limit)
  // The picker keeps its last rows while `loading()` is true; dropping these left the rows empty for a frame
  // after each debounced query, so a click begun on an option landed on a replaced row.
  narrowed.unavailable = search.unavailable
  narrowed.loading = search.loading
  return narrowed
}

export function useObjectFieldRenderers(deps: UseObjectFieldRenderersDeps) {
  const {
    workspaceReady,
    referenceSearches,
    loadReferencedObject,
    expandedTextareas,
    setExpandedTextareas,
    dictationButton,
    openPersonPanel,
    chooseReferenceDraftValue,
  } = deps

  function renderSchemaInput(options: {
    field: ObjectFieldSchema
    value: string | boolean
    dictationId: string
    dictationLabel: string
    onChange: (value: string | boolean) => void
    onBlur?: (value: string | boolean) => void
    sessionKey?: string
    referenceOptions?: readonly string[]
    /** Objects the picker must not offer (a parent picker's own object and its descendants). */
    excludeReferenceIds?: ReadonlySet<string>
    /** Rows ahead of the search results (a project parent's Top level). */
    leadingOptions?: readonly { key: string; label: string; pickValue: string; disabledReason?: string }[]
    /** Why a reference row cannot be chosen. Empty when it can. */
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
    placeholder?: string
    fullWidth?: boolean
    autoFocus?: boolean
    /** The panel's title field (the Rename command's target). */
    renameTarget?: boolean
    /** False draws no mic. Default true. */
    dictation?: boolean
    /** A select's option text. Default `enumOptionLabel`. */
    enumOptionLabel?: (value: string) => string
  }) {
    const { field, value, dictationId, dictationLabel, onChange, onBlur, sessionKey, referenceOptions, excludeReferenceIds, leadingOptions, referenceOptionDisabledReason, inputRef, referenceMenuAction, disabled = false, invalid = false, error = '', inline = false, errorPlacement = 'field', referenceAction, preview = true, displayLabel = field.label, placeholder, fullWidth = false, autoFocus = false, renameTarget = false, dictation = true, enumOptionLabel: optionLabel = enumOptionLabel } = options
    const fieldError = error || (invalid ? validateFieldWithSchema(field, value) : '')
    const isInvalid = invalid || Boolean(fieldError)
    const referenceKind = field.references && isObjectKind(field.references) ? field.references : undefined
    // A single-reference field holds an id (KIND-3): it shows that id's current label, a
    // pick stores the picked id, and typed text that was never picked shows as unresolved.
    // (An id[] field is a MultiObjectReferenceInput, never this text control.)
    const singleReferenceKind = referenceKind && field.type === 'id' && !referenceOptions ? referenceKind : undefined
    const referenceSearch = singleReferenceKind ? excludingReferences(referenceSearches.forKind(singleReferenceKind), excludeReferenceIds) : undefined
    const onReferenceSelect = singleReferenceKind ? (reference: ResolvedObjectReference) => loadReferencedObject(singleReferenceKind, reference.id) : undefined
    const selectedReferenceId = singleReferenceKind ? referenceDraftValueId(value, singleReferenceKind) : ''
    const shownValue = singleReferenceKind ? referenceDraftDisplay(value, singleReferenceKind, (id) => referenceSearches.labelForId(singleReferenceKind, id)) : value
    const unresolvedText = singleReferenceKind ? unresolvedReferenceText(value, singleReferenceKind) : ''
    const unresolvedError = singleReferenceKind && unresolvedText ? unresolvedReferenceMessage(singleReferenceKind, unresolvedText) : ''
    const onReferencePick = singleReferenceKind ? (reference: ResolvedObjectReference) => onChange(reference.id) : undefined
    // Dictation is a choosing moment: the dictated text resolves once, to an id or unresolved text.
    const dictateIntoReference = (text: string) => {
      if (!singleReferenceKind) return
      void (async () => {
        try {
          const next = await chooseReferenceDraftValue(singleReferenceKind, text)
          return onChange(next)
        } catch (error: unknown) {
          return reportUiPromiseFailure(error)
        }
      })()
    }
    const sharedInputProps = {
      field,
      disabled: !workspaceReady || disabled,
      invalid: isInvalid,
      error: fieldError,
      inline,
      errorPlacement,
      referenceAction,
      displayLabel,
      placeholder,
      fullWidth,
      icon: schemaFieldIcon(field, value),
      popupPersistKey: `schema:${dictationId}`,
      referenceOptions,
      referenceSearch,
      onReferenceSelect,
      inputRef,
      autoFocus,
      renameTarget,
      referenceMenuAction,
      idPrefixes: objectKindIdPrefixes(field.references),
      onChange,
      onBlur,
      draftSessionKey: sessionKey,
      enumOptionLabel: optionLabel,
    }
    if (field.ui.control === 'textarea') {
      const textValue = String(value)
      const textareaId = `schema:${dictationId}`
      return <Suspense fallback={null}><SchemaFieldInput
        {...sharedInputProps}
        value={value}
        previewNode={preview && isMultilineStringField(field) ? renderMarkdownPreview(textValue) : null}
        dictationButton={dictation === false ? null : dictationButton(dictationId, dictationLabel, (text, selection, currentValue) => onChange(insertTranscriptValue(currentValue ?? String(value), text, isMultilineStringField(field) ? '\n' : ' ', selection)))}
        textareaExpanded={Boolean(expandedTextareas[textareaId])}
        onToggleTextareaExpanded={() => setExpandedTextareas((current) => ({ ...current, [textareaId]: !current[textareaId] }))}
      /></Suspense>
    }
    return (
      <Suspense fallback={null}><SchemaFieldInput
        {...sharedInputProps}
        value={shownValue}
        unresolvedError={unresolvedError}
        selectedReferenceId={selectedReferenceId}
        leadingOptions={leadingOptions}
        referenceOptionDisabledReason={referenceOptionDisabledReason}
        onReferencePick={onReferencePick}
        dictationButton={dictation === false || field.ui.control === 'checkbox' ? null : dictationButton(dictationId, dictationLabel, (text, selection, currentValue) => {
          if (singleReferenceKind) dictateIntoReference(text)
          else onChange(insertTranscriptValue(currentValue ?? String(value), text, field.type === 'id[]' || field.type === 'string[]' ? ', ' : ' ', selection))
        })}
      /></Suspense>
    )
  }

  function renderPeopleObjectReferenceInput(options: {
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
    onBlur: () => void
    addMenuOptionLabel?: string
    onAddMenuOption?: (value: string) => void
    error?: string
  }) {
    const {
      label,
      emptyLabel,
      dictationId,
      dictationLabel,
      items,
      inputValue,
      onInputChange,
      onDictation,
      onAdd,
      onRemove,
      onBlur,
      addMenuOptionLabel,
      onAddMenuOption,
      error,
    } = options
    const selectedOriginalIds = new Map(items.map((item) => [item.openPersonId ?? item.id, item.id]))
    const selectedReferences: ResolvedObjectReference[] = items.map((item) => resolvedObjectReference('person', item.openPersonId ?? item.id, item.label, Boolean(item.openPersonId)))
    return (
      <Suspense fallback={null}><MultiObjectReferenceInput
        label={label}
        kind="person"
        selectedReferences={selectedReferences}
        search={referenceSearches.forKind('person')}
        query={inputValue}
        emptyLabel={emptyLabel}
        placeholder=""
        disabled={!workspaceReady}
        error={error}
        menuAction={onAddMenuOption && addMenuOptionLabel ? {
          label: addMenuOptionLabel,
          onSelect: onAddMenuOption,
        } : undefined}
        trailingControls={dictationButton(dictationId, dictationLabel, onDictation)}
        onQueryChange={onInputChange}
        onBlur={onBlur}
        onAdd={(reference) => onAdd(reference.id)}
        onRemove={(reference) => onRemove(selectedOriginalIds.get(reference.id) ?? reference.id)}
        onOpen={(reference, mode) => openPersonPanel(reference.id, mode)}
      /></Suspense>
    )
  }

  return { renderSchemaInput, renderPeopleObjectReferenceInput }
}
