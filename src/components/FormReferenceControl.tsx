import type { ReactNode } from 'react'
import { useReadModelView } from '../app/readModel/hooks'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { isObjectKind } from '../domain/objectKindConfig'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { withFormLabel } from '../domain/objectFormFields'
import { ReferenceField } from './ReferenceField'

/** A single-reference field in the form: `ReferenceField` with the draft id as its value (KIND-3). */
export function FormReferenceControl({ kind, recordId, errorKey, field, value, error, disabled, onChange }: {
  kind: ObjectKind; recordId: string; errorKey: string; field: ObjectFieldSchema; value: string; error: string; disabled: boolean
  onChange: (key: string, value: unknown) => void
}): ReactNode {
  const references = useObjectReferenceResolution(useReadModelView())
  const refKind = field.references as ObjectReferenceKind
  const labelFor = (id: string) => (isObjectKind(refKind) ? references.forKind(refKind).labelFor(id) : id)
  const suffix = field.key.replace(/Id$/u, '')
  const shown = withFormLabel(field)
  return (
    <ReferenceField
      objectKey={errorKey}
      recordId={recordId}
      field={shown}
      refKind={refKind}
      draftFieldName={field.key}
      value={value}
      error={error}
      disabled={disabled}
      inline={field.ui.inline === true}
      errorPlacement={field.ui.inline === true ? 'control' : 'field'}
      dictationId={`${kind}:${recordId}:${suffix}`}
      dictationLabel={`${kind} ${suffix}`}
      labelForId={labelFor}
      onValueChange={(next) => onChange(field.key, next)}
    />
  )
}
