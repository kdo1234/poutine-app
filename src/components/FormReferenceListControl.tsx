import { Suspense, type ReactNode } from 'react'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { referenceSearchesFor } from '../app/referenceOptionSearch'
import { useReadModelView } from '../app/readModel/hooks'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { isObjectKind } from '../domain/objectKindConfig'
import { resolvedObjectReference, type ObjectReferenceKind } from '../domain/objectReferences'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { unresolvedReferenceMessage } from '../domain/referenceDraft'
import { MultiObjectReferenceInput } from './lazyFieldInputs'
import { finishFieldUndoSession } from '../app/fieldUndoSession'
import { withFormLabel } from '../domain/objectFormFields'
import { openObjectAction } from '../app/actions/objectActions'

/**
 * A list of references that are not people (teams, projects…): the picker over the read model.
 * Text typed and never picked is the `<key>Input` draft, so it shows as unresolved (KIND-3).
 */
export function FormReferenceListControl({ recordId, errorKey, field, value, error, disabled, onChange }: {
  recordId: string; errorKey: string; field: ObjectFieldSchema; value: unknown; error: string; disabled: boolean
  onChange: (key: string, value: unknown) => void
}): ReactNode {
  const { draftField, patchDraft, markObjectFieldTouched } = useVaultDrafts()
  const { navActions } = useNavigation()
  const readModel = useReadModelView()
  const references = useObjectReferenceResolution(readModel)
  const refKind = field.references as ObjectReferenceKind
  const labelFor = (id: string) => (isObjectKind(refKind) ? references.forKind(refKind).labelFor(id) : id)
  const shown = withFormLabel(field)
  const inputKey = `${field.key}Input`
  const query = draftField<string>(recordId, inputKey, '')
  const ids = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  const setIds = (next: string[]) => {
    markObjectFieldTouched(errorKey, field.key)
    onChange(field.key, [...new Set(next)])
  }
  const unresolved = query.trim() && isObjectKind(refKind) ? unresolvedReferenceMessage(refKind, query) : undefined
  return (
    <Suspense fallback={null}>
      <MultiObjectReferenceInput
        label={shown.label}
        kind={refKind}
        emptyLabel={field.ui.placeholder ?? shown.label}
        placeholder=""
        selectedReferences={ids.map((id) => resolvedObjectReference(refKind, id, labelFor(id), true))}
        search={isObjectKind(refKind) ? referenceSearchesFor(readModel).forKind(refKind) : undefined}
        query={query}
        disabled={disabled}
        error={error || unresolved}
        onQueryChange={(next) => patchDraft(recordId, inputKey, next)}
        onBlur={() => finishFieldUndoSession(recordId)}
        onAdd={(reference) => {
          setIds([...ids, reference.id])
          patchDraft(recordId, inputKey, '')
        }}
        onRemove={(reference) => setIds(ids.filter((id) => id !== reference.id))}
        onOpen={(reference, mode) => openObjectAction(navActions, { kind: refKind, id: reference.id }, mode)}
      />
    </Suspense>
  )
}
