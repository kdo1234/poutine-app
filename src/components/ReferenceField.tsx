import { objectSchemas } from '../domain/objectSchemas'
import { objectTitleFieldsFromText } from '../domain/objectTitles'
import type { ReactNode, Ref } from 'react'
import { createdReferencePanelId } from '../app/pendingReferenceTargets'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import type { ObjectReferenceKind, ResolvedObjectReference } from '../domain/objectReferences'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { isObjectKind, objectKindUiLabel } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { openObjectAction } from '../app/actions/objectActions'

export interface ReferenceFieldProps {
  objectKey: string
  recordId: string
  field: ObjectFieldSchema
  refKind: ObjectReferenceKind
  draftFieldName: string
  /** The draft value (KIND-3): '', the picked object's id, or typed text never picked (unresolved). */
  value: string
  error?: string
  dictationId: string
  dictationLabel: string
  /** The current label of an id (display only). */
  labelForId: (id: string) => string
  openLabelForId?: (id: string) => string
  referenceAction?: ReactNode
  referenceOptions?: readonly string[]
  /** Objects the read-model picker must not offer (e.g. a parent picker's own object and descendants). */
  excludeReferenceIds?: ReadonlySet<string>
  /** Rows ahead of the search results (a project parent's Top level). */
  leadingOptions?: readonly { key: string; label: string; pickValue: string; disabledReason?: string }[]
  /** Why a reference row cannot be chosen. Empty when it can. Project parent only. */
  referenceOptionDisabledReason?: (reference: ResolvedObjectReference) => string
  inputRef?: Ref<HTMLInputElement>
  disabled?: boolean
  onValueChange?: (value: string) => void
  onValueBlur?: (value: string) => void
  inline?: boolean
  errorPlacement?: 'field' | 'control'
}

export function ReferenceField({
  objectKey,
  recordId,
  field,
  refKind,
  draftFieldName,
  value,
  error = '',
  dictationId,
  dictationLabel,
  labelForId,
  openLabelForId,
  referenceAction,
  referenceOptions,
  excludeReferenceIds,
  leadingOptions,
  referenceOptionDisabledReason,
  inputRef,
  disabled,
  onValueChange,
  onValueBlur,
  inline,
  errorPlacement,
}: ReferenceFieldProps): ReactNode {
  const { renderSchemaInput, renderReferenceOpenButton } = usePanelKit()
  const { markObjectFieldTouched, patchDraft, patchDrafts, pendingSingleReferenceTargets } = useVaultDrafts()
  const { openNamedObjectDraft, navActions } = useNavigation()
  const { crud } = useRecordActions()
  const linkedId = isObjectKind(refKind) ? referenceDraftValueId(value, refKind) : ''
  const typedText = linkedId ? '' : value.trim()
  const openAction = referenceAction ?? (linkedId ? renderReferenceOpenButton(openLabelForId?.(linkedId) ?? `Open ${field.label.toLowerCase()} ${labelForId(linkedId)}`, { kind: refKind, id: linkedId, title: labelForId(linkedId) }, (mode) => {
    openObjectAction(navActions, { kind: refKind, id: linkedId }, mode)
  }) : null)
  const referenceTarget = referenceTargetConfig(refKind)
  const canCreateReference = Boolean(referenceTarget?.creatable)
  const addReferenceLabel = canCreateReference
    ? `Add ${objectKindUiLabel(refKind as ObjectKind).toLowerCase()}${typedText ? ` "${typedText}"` : ''}`
    : ''
  const createReference = (rawValue: string) => {
    if (!canCreateReference || !isObjectKind(refKind)) return
    const name = rawValue.trim()
    markObjectFieldTouched(objectKey, field.key)
    // The target waits on the new object's draft panel (APP-2): two panels
    // creating references at once never fill each other's field.
    const target = { objectKey, recordId, fieldKey: field.key, draftFieldName, refKind }
    if (referenceTarget?.createFrom === 'namedDraft') {
      // A named draft panel (person): the text fills its title fields; it saves once named.
      // Its drafts and the waiting target are keyed by the panel's provisional id (APP-2).
      const provisionalId = openNamedObjectDraft(refKind as Parameters<typeof openNamedObjectDraft>[0])
      if (!provisionalId) return
      const createdPanelId = `${refKind}:${provisionalId}`
      patchDrafts(provisionalId, { name, ...objectTitleFieldsFromText(refKind, name), ...schemaFlagDefaults(refKind) })
      pendingSingleReferenceTargets.set(createdPanelId, target)
      return
    }
    const created = crud.create(refKind, { display: name })
    const waitOnCreatedPanel = (createdId: unknown) => {
      const createdPanelId = createdReferencePanelId(refKind, createdId)
      if (createdPanelId) pendingSingleReferenceTargets.set(createdPanelId, target)
    }
    // A create that resolves its id through the read-model client answers with a promise of it.
    if (typeof (created as PromiseLike<unknown> | undefined)?.then === 'function') {
      void (async () => {
        const pending = Promise.resolve(created)
        let value: Awaited<typeof pending>
        try {
          value = await pending
        } catch (error) {
          reportUiPromiseFailure(error)
          return
        }
        return waitOnCreatedPanel(value)
      })()
    } else {
      waitOnCreatedPanel(created)
    }
  }

  return renderSchemaInput({
    field,
    value,
    error,
    disabled,
    inline,
    errorPlacement,
    referenceOptions,
    excludeReferenceIds,
    leadingOptions,
    referenceOptionDisabledReason,
    inputRef,
    referenceMenuAction: canCreateReference ? {
      label: addReferenceLabel,
      onSelect: (next) => createReference(next),
    } : undefined,
    dictationId,
    dictationLabel,
    sessionKey: recordId,
    onChange: (next) => {
      markObjectFieldTouched(objectKey, field.key)
      if (onValueChange) {
        onValueChange(String(next))
        return
      }
      patchDraft(recordId, draftFieldName, String(next))
    },
    // Leaving the field resolves nothing: typed text that was never picked stays unresolved (KIND-3).
    onBlur: onValueBlur ? (next) => onValueBlur(String(next)) : undefined,
    referenceAction: openAction,
  })
}

/** The referenced kind's `referenceTarget` (descriptor `[referenceTarget]`; KIND-2), none for chats and days. */
function referenceTargetConfig(kind: ObjectReferenceKind) {
  return isObjectKind(kind) ? objectSchemas[kind].referenceTarget : undefined
}

/** A new draft's flags start at their schema defaults (person: not a favorite). */
function schemaFlagDefaults(kind: ObjectKind): Record<string, unknown> {
  return Object.fromEntries(objectSchemas[kind].fields
    .filter((field) => field.type === 'boolean' && field.default !== undefined && field.key !== 'pinned' && field.key !== 'archived')
    .map((field) => [field.key, field.default]))
}
