import { useState, type ReactNode } from 'react'
import { finishFieldUndoSession } from '../app/fieldUndoSession'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import type { PeopleFieldTarget } from './panelComposition'
import type { ObjectKind } from '../domain/types'
import { type ObjectFieldSchema } from '../domain/objectSchemas'
import { peopleFieldDraftBinding, resolvePeopleFieldConfig, type PeopleFieldConfig } from '../domain/objectKindPeopleConfig'
import { debugPeoplePickerFlow, peoplePickerTargetSummary } from '../app/peoplePickerFlowDebug'
import { peopleFieldDraftValues } from '../app/peopleFieldDraft'
import { ambiguousPersonMessage, unresolvedReferenceMessage } from '../domain/referenceDraft'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import {
  newPersonDraftFromName,
  peopleArrayFieldConfig,
  type PeopleArrayItem,
  peopleArrayReferenceError,
  peopleArraySchemaField,
} from './peopleArrayFieldModel'

export interface PeopleArrayFieldProps {
  kind: ObjectKind
  /** The object being edited; absent for an unsaved object the panel has no record
   *  for yet (a new project), whose id is then `objectId`. */
  record?: { id: string }
  /** The object's id when there is no record: a new panel's provisional id (APP-2). */
  objectId?: string
  field?: ObjectFieldSchema
  fieldConfig?: PeopleFieldConfig
  error?: string
  /** The draft key the panel edits under, when it is not the object id (project
   *  panels key drafts `project:<id>`). */
  draftKey?: string
}

/**
 * Generic people-array editor for any kind's people field (KIND-2): the schema's
 * people field (`peopleFieldKeyForKind`) and how its draft holds people
 * (`peopleFieldDraftBinding`) drive it, so a kind with a people field needs no code.
 */
export function PeopleArrayField({
  kind,
  record,
  objectId,
  field: fieldOverride,
  fieldConfig: fieldConfigOverride,
  error,
  draftKey,
}: PeopleArrayFieldProps): ReactNode {
  const { renderPeopleObjectReferenceInput, dictatePersonIntoField, addPeopleToField, removePersonFromField } = usePanelKit()
  const {
    draftField,
    patchDraft,
    patchDrafts,
    markObjectFieldTouched,
    shouldShowObjectFieldError,
    pendingPeopleArrayPersonTargets,
  } = useVaultDrafts()
  const { personReferenceLabel, personCurrentId, personLookupUnavailableMessage } = useReferences()
  const { openNamedObjectDraft } = useNavigation()
  // The dictated text several people matched (this field instance's own state): its error says so.
  const [ambiguousText, setAmbiguousText] = useState('')
  const binding = peopleFieldDraftBinding(kind, fieldOverride?.key)
  const fieldConfig = fieldConfigOverride
    ? resolvePeopleFieldConfig(kind, fieldConfigOverride)
    : fieldOverride && binding
      ? resolvePeopleFieldConfig(kind, { field: fieldOverride.key, inputDraftField: binding.inputDraftField, dictationEntrySuffix: binding.dictationEntrySuffix })
      : peopleArrayFieldConfig(kind)
  const field = fieldOverride ?? peopleArraySchemaField(kind, fieldConfig)
  if (!fieldConfig || !field || !binding) return null

  // The object's id (saved, or a new panel's provisional id) and the draft key its
  // panel edits under; touched/error state is keyed `<kind>:<id>` (APP-2).
  const recordId = record?.id ?? objectId ?? ''
  const stateKey = draftKey ?? recordId
  const objectKey = recordId ? `${kind}:${recordId}` : ''
  const savedPeople = record ? (record as Record<string, unknown>)[binding.field] : undefined
  // The dispatch target used by the mutators living on PanelHelpers.
  const target: PeopleFieldTarget = {
    kind,
    recordId,
    field: binding.field,
    draftKey: stateKey,
    people: Array.isArray(savedPeople) ? savedPeople.filter((value): value is string => typeof value === 'string') : [],
  }

  // The already-added people: the person ids the draft holds (KIND-3), shown by their current labels.
  const items: PeopleArrayItem[] = peopleFieldDraftValues(binding, target, { draftField }).map((id) => {
    const label = personReferenceLabel(id)
    return { id, label, openPersonId: label && label !== id && label !== missingObjectLabel ? personCurrentId(id) : undefined }
  })

  const inputValue = draftField(stateKey, fieldConfig.inputDraftField, '') as string
  const dictationId = `${stateKey}:${fieldConfig.dictationEntrySuffix}`

  const markTouched = () => {
    if (objectKey) markObjectFieldTouched(objectKey, field.key)
  }
  // Typed text that was never picked stays visible as unresolved (never matched by name later).
  const unresolvedText = inputValue.trim()
  const derivedError = peopleArrayReferenceError(
    field,
    items,
    objectKey ? shouldShowObjectFieldError(objectKey, field.key) : false,
  ) || (unresolvedText ? (ambiguousText === unresolvedText ? ambiguousPersonMessage(inputValue) : unresolvedReferenceMessage('person', unresolvedText)) : '')
    // READ-5: the people behind these labels can't be looked up right now (asked just above).
    || personLookupUnavailableMessage?.() || ''
  const addPersonOptionLabel = inputValue.trim() ? `Add person "${inputValue.trim()}"` : 'Add person'

  return renderPeopleObjectReferenceInput({
    label: field.label,
    emptyLabel: field.ui.placeholder ?? fieldConfig.emptyLabel,
    dictationId,
    dictationLabel: fieldConfig.dictationLabel,
    items,
    inputValue,
    error: error || derivedError,
    onInputChange: (value) => {
      markTouched()
      patchDraft(stateKey, fieldConfig.inputDraftField, value)
    },
    onDictation: (text, selection, currentValue) => {
      markTouched()
      void (async () => {
        try {
          const { ambiguous } = await dictatePersonIntoField(target, text, selection, currentValue)
          setAmbiguousText(ambiguous ? text.trim() : '')
        } catch (error: unknown) {
          reportUiPromiseFailure(error)
        }
      })()
    },
    onAdd: (value) => {
      markTouched()
      debugPeoplePickerFlow('peopleArrayField:onAdd:addPeopleToField', {
        kind,
        stateKey,
        inputDraftField: fieldConfig.inputDraftField,
        value,
        target: peoplePickerTargetSummary(target),
      })
      addPeopleToField(target, value)
    },
    addMenuOptionLabel: addPersonOptionLabel,
    onAddMenuOption: (value) => {
      markTouched()
      debugPeoplePickerFlow('peopleArrayField:onAddMenuOption:start', {
        kind,
        stateKey,
        inputDraftField: fieldConfig.inputDraftField,
        value,
        target: peoplePickerTargetSummary(target),
      })
      const personKey = openNamedObjectDraft('person')
      // The target waits on the new-person draft panel, keyed by its provisional id (APP-2).
      pendingPeopleArrayPersonTargets.set(`person:${personKey}`, target)
      const personDraft = newPersonDraftFromName(value)
      patchDrafts(personKey, personDraft)
      patchDraft(stateKey, fieldConfig.inputDraftField, '')
      debugPeoplePickerFlow('peopleArrayField:onAddMenuOption:personDraftOpened', {
        kind,
        stateKey,
        value,
        split: personDraft,
        target: peoplePickerTargetSummary(target),
      })
    },
    onRemove: (name) => {
      markTouched()
      removePersonFromField(target, name)
    },
    onBlur: () => finishFieldUndoSession(stateKey),
  })
}
