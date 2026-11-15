import type { ReactNode } from 'react'
import { unknownScalarText } from '../../domain/unknownText'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { useReadModelView } from '../../app/readModel/hooks'
import { projectBreadcrumbReference } from '../../app/projectBreadcrumbRecords'
import { localDateKey } from '../../app/uiText'
import { useObjectReferenceResolution } from '../../app/useObjectReferenceResolution'
import { renderProjectLocationLine } from '../projectLocationLine'
import type { WidgetProps } from './widgetTypes'
import { openObjectAction } from '../../app/actions/objectActions'

export default function ProjectLocationWidget({ kind, recordId, errorKey, field, value, error, disabled, onChange }: WidgetProps): ReactNode {
  const readModel = useReadModelView()
  const references = useObjectReferenceResolution(readModel)
  const { navActions } = useNavigation()
  const draft = unknownScalarText(value)
  const { records, resolver } = projectBreadcrumbReference(draft, { references, readModel, today: localDateKey() })
  return renderProjectLocationLine({
    objectKey: errorKey, recordId, field, refKind: 'project', draftFieldName: field.key, value: draft, error, disabled,
    dictationId: `${kind}:${recordId}:project`, dictationLabel: `${kind} project`,
    labelForId: resolver.labelFor, onValueChange: (next) => onChange(field.key, next),
    projectRecords: records, label: field.label,
    onOpenProject: (projectId, mode) => openObjectAction(navActions, { kind: 'project', id: projectId }, mode),
  })
}
