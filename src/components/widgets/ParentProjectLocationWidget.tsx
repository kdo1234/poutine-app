import type { ReactNode } from 'react'
import { unknownScalarText } from '../../domain/unknownText'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../../app/contexts/VaultRecordsHooks'
import { projectBreadcrumbReference, projectParentOptionReason } from '../../app/projectBreadcrumbRecords'
import { projectMoveTargetReason } from '../../app/projectLocation'
import { projectNameAvailabilityFromReadModel } from '../../app/projectNameReadModel'
import { projectDraftModel, projectReferenceFieldRules } from '../../app/projectPanelModel'
import { useReadModelView } from '../../app/readModel/hooks'
import { localDateKey } from '../../app/uiText'
import { useObjectReferenceResolution } from '../../app/useObjectReferenceResolution'
import { isInboxProjectId } from '../../domain/inboxProject'
import { renderProjectLocationLine } from '../projectLocationLine'
import type { WidgetProps } from './widgetTypes'
import { openObjectAction } from '../../app/actions/objectActions'

/** The project's parent line. `record.id` is '' for a project not loaded yet: `recordId` then keys its draft. */
export default function ParentProjectLocationWidget({ record, recordId, errorKey, field, value, onChange }: WidgetProps<'project'>): ReactNode {
  const readModel = useReadModelView()
  const references = useObjectReferenceResolution(readModel)
  const { navActions } = useNavigation()
  const { draftField, shouldShowObjectFieldError, markObjectFieldTouched } = useVaultDrafts()
  const { projectParticipantIdsFor } = useVaultRecords()
  const parentRule = projectReferenceFieldRules.parent
  const existingProject = record.id ? record : undefined
  const projectDraft = projectDraftModel(recordId, existingProject?.name ?? '', {
    existingProject,
    references,
    projectNameAvailability: projectNameAvailabilityFromReadModel(readModel),
    draftField,
    projectParticipantIdsFor,
  })
  const { records, resolver } = projectBreadcrumbReference(projectDraft.parentReferenceId, { references, readModel, today: localDateKey() })
  const sourceLocked = Boolean(existingProject && (existingProject.system || isInboxProjectId(existingProject.id)))
  // Unpicked text in the parent field shows its own unresolved error (renderSchemaInput).
  const parentProjectError = (shouldShowObjectFieldError(errorKey, parentRule.field)
    ? projectDraft.parentInvalid
      ? parentRule.blockedMessage
      : projectDraft.fieldErrors.parentProjectId
    : '') || references.error
  return renderProjectLocationLine({
    objectKey: errorKey,
    recordId,
    field,
    refKind: parentRule.kind,
    draftFieldName: parentRule.draftFieldName,
    value: unknownScalarText(value),
    error: parentProjectError,
    dictationId: `${errorKey}:${parentRule.dictationSuffix}`,
    dictationLabel: parentRule.dictationLabel,
    moveDisabledReason: sourceLocked ? projectMoveTargetReason({
      sourceId: projectDraft.currentProjectId,
      targetId: '',
      sourceLocked: true,
      targetLocked: false,
      parentCheck: 'ok',
      targetAncestorCount: null,
    }) : '',
    excludeReferenceIds: projectDraft.blockedParentProjectIds,
    leadingOptions: sourceLocked ? undefined : [{ key: 'top-level', label: 'Top level', pickValue: '' }],
    referenceOptionDisabledReason: (reference) => projectParentOptionReason({
      sourceId: projectDraft.currentProjectId,
      sourceLocked,
      targetId: reference.id,
      readModel,
      parentCheck: (parentId) => references.parentCheck('project', projectDraft.currentProjectId, parentId),
    }),
    labelForId: resolver.labelFor,
    onValueChange: (next) => {
      markObjectFieldTouched(errorKey, field.key)
      onChange(field.key, next)
    },
    projectRecords: records,
    label: field.label,
    onOpenProject: (projectId, mode) => openObjectAction(navActions, { kind: 'project', id: projectId }, mode),
  })
}
