import type { ReactNode } from 'react'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { quickAddTagSearch } from '../app/quickAddTagSearch'
import { useReadModelView } from '../app/readModel/hooks'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { withFormLabel } from '../domain/objectFormFields'
import { TagSetInput } from './TagSetInput'

/** A tag-list field in the form: `TagSetInput` over the field's draft. */
export function FormTagsControl({ errorKey, field, value, disabled, onChange }: {
  errorKey: string; field: ObjectFieldSchema; value: unknown; disabled: boolean
  onChange: (key: string, value: unknown) => void
}): ReactNode {
  const { markObjectFieldTouched } = useVaultDrafts()
  const readModel = useReadModelView()
  return (
    <TagSetInput
      label={withFormLabel(field).label}
      tags={Array.isArray(value) ? value : []}
      disabled={disabled}
      tagSearch={quickAddTagSearch(readModel)}
      onChange={(tags) => {
        markObjectFieldTouched(errorKey, field.key)
        onChange(field.key, tags)
      }}
    />
  )
}
