import type { ReactNode } from 'react'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { taskParentReferenceModel, taskReferenceFieldRules } from '../../app/taskPanelModel'
import { useObjectReferenceResolution } from '../../app/useObjectReferenceResolution'
import { objectSchemas, validateObjectFields } from '../../domain/objectSchemas'
import { ReferenceField } from '../ReferenceField'
import { unknownScalarText } from '../../domain/unknownText'
import type { WidgetProps } from './widgetTypes'

/** The task's parent line: the picker excludes tasks that would close a cycle, and a blocked pick shows the rule's message. */
export default function TaskParentWidget({ record, recordId, errorKey, field, value, disabled, onChange }: WidgetProps<'task'>): ReactNode {
  const references = useObjectReferenceResolution(useReadModelView())
  const { shouldShowObjectFieldError } = useVaultDrafts()
  const rule = taskReferenceFieldRules.parentTask
  const parent = taskParentReferenceModel(record, { parentTaskId: unknownScalarText(value) }, references)
  // FR33: a field the file holds out of shape shows its read error until it is edited.
  const formatError = validateObjectFields(objectSchemas.task, { parentTaskId: parent.parentTaskId, invalidFields: record.invalidFields })[field.key] ?? ''
  const message = parent.blocked ? rule.blockedMessage : formatError
  return (
    <ReferenceField
      objectKey={errorKey}
      recordId={recordId}
      field={field}
      refKind={rule.kind}
      draftFieldName={rule.draftFieldName}
      value={parent.value}
      inline={rule.inline}
      errorPlacement={rule.errorPlacement}
      error={shouldShowObjectFieldError(errorKey, field.key) ? message : ''}
      disabled={disabled}
      dictationId={`task:${recordId}:${rule.dictationSuffix}`}
      dictationLabel={rule.dictationLabel}
      excludeReferenceIds={parent.blockedParentTaskIds}
      labelForId={references.forKind('task').labelFor}
      onValueChange={(next) => onChange(field.key, next)}
    />
  )
}
