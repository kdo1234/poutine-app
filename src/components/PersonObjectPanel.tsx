import { type ReactNode } from 'react'
import { rawObjectSourceId } from '../app/rawPanelSource'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { RelatedObjectSection } from './RelatedObjectSection'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { relatedSourceSectionHidden } from '../app/relatedSourceSection'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import {
  personDraftFieldErrors,
  personDraftModel,
  personPanelFallbackRecord,
  personRecordFromSummary,
  personRelatedCreateAction,
  personRelatedFilterPatch,
  personRelatedFiltersByKind,
  personRelatedSectionModels,
  runPersonRelatedCreateAction,
} from '../app/personPanelModel'
import type { WorkspacePanel } from '../app/types'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { personSummaryForIdFromReadModel } from '../app/personReferenceReadModel'
import { personDisplayName } from '../app/appHelpers'
import { localDateKey } from '../app/uiText'
import type { PersonRecord } from '../domain/types'
import { kindFormDraft } from '../app/objectFormModel'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { personManagedFields } from '../domain/peopleDirectoryMapping'
import { useReadModelView } from '../app/readModel/hooks'
import { kindNewLabel } from '../domain/kindLabels'
import { runPanelAction } from '../app/panelLifecycle'

export function PersonObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'person' }> }): ReactNode {
  const {
    renderObjectHeaderActions,
    renderRelatedNewButton,
    renderObjectHeaderMeta,
    renderPanelExpandAction, renderPanelFindBar,
  } = usePanelKit()
  const {
    objectRepository,
    relatedFilters,
  } = useWorkspace()
  const readModel = useReadModelView()
  const {
    openNamedObjectDraft, openRawObjectText,
    setFocusedWorkspacePanelId, navActions,
  } = useNavigation()
  const {
    draftField, editorStates: { person: personEditorState },
    shouldShowObjectFieldError, objectSaveErrors,
    markObjectSaveAttempted, patchDraft,
    markObjectFieldTouched, patchDrafts,
  } = useVaultDrafts()
  const {
    panelPersonName,
    isWorkspaceObjectPersisted,
    rawPathForObject, personPanelId,
  } = useVaultRecords()
  const {
    crud,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    toggleObjectPinned,
    toggleObjectArchived,
  } = useRecordActions()
  const { workspaceReady, vaultSettings } = useVaultSettings()
  const definition = objectPanelDefinition('person')
  const persisted = isWorkspaceObjectPersisted(panel.personId)
  const personSummary = personSummaryForIdFromReadModel(readModel, panel.personId, localDateKey())
  const summaryPerson = personSummary?.kind === 'person' ? personRecordFromSummary(personSummary) : undefined
  const fallbackName = summaryPerson ? personDisplayName(summaryPerson) : panelPersonName(panel)
  const fallbackPerson = personPanelFallbackRecord({
    personId: panel.personId,
    persisted,
    summary: personSummary?.kind === 'person' ? personSummary : null,
    name: fallbackName,
  })
  const lazyPerson = useLazyWorkspaceObject<PersonRecord>(objectRepository, 'person', panel.personId, { enabled: persisted })
  const mutationReady = isLazyWorkspaceObjectMutationReady(persisted, lazyPerson)
  usePublishLoadedWorkspaceObject(lazyPerson, 'person', publishLoadedWorkspaceObject)
  const existingPerson = lazyPerson.status === 'loaded' ? lazyPerson.object : fallbackPerson
  const personLoadError = lazyPerson.status === 'error' || lazyPerson.status === 'missing' ? lazyPerson.error : ''
  const name = existingPerson ? personDisplayName(existingPerson) : fallbackName
  const title = name || kindNewLabel('person')
  // Drafts, editor state and related filters are keyed by the person's id —
  // two people may share a name and must never share a draft.
  const personId = panel.personId
  const personDraft = personDraftModel(personId, {
    existingPerson,
    draftField,
  })
  const { key: personKey, firstName: firstNameDraft, lastName: lastNameDraft, favorite: favoriteDraft } = personDraft
  const personErrors = personDraftFieldErrors(personDraft, { shouldShowObjectFieldError })
  const relatedSectionModels = personRelatedSectionModels({
    personId: existingPerson?.id,
    filterKey: personKey,
    readModel,
    filtersByKind: personRelatedFiltersByKind({ getRelatedFilters: relatedFilters.get }),
    configs: objectKindRelatedSections('person'),
    currentUserId: vaultSettings.currentUserId,
  })
  const savedPerson = persisted && lazyPerson.status === 'loaded' ? lazyPerson.object : undefined
  const managedFields = personManagedFields(savedPerson)
  const createRelatedObject = (relatedKind: (typeof relatedSectionModels)[number]['relatedKind']) => {
    // A source is made by importing or dropping a file: its section has no create button.
    if (!existingPerson || relatedKind === 'source') return
    const action = personRelatedCreateAction(relatedKind, existingPerson)
    void runPersonRelatedCreateAction(action, {
      createObject: crud.create,
      openNamedObjectDraft,
      patchDraft,
    })
  }
  const personRecord = existingPerson ?? createBlankObjectRecord('person', { id: personId })
  return (
    <ObjectPanelRenderer
      definition={definition}
      record={personRecord}
      draft={{ ...kindFormDraft('person', personRecord, draftField), firstName: firstNameDraft, lastName: lastNameDraft, favorite: favoriteDraft }}
      errors={personErrors}
      disabled={!workspaceReady || !mutationReady}
      saveError={personLoadError || objectSaveErrors[personKey]}
      readOnlyFields={[...managedFields].filter((key) => key === 'firstName' || key === 'lastName')}
      title={title}
      actions={renderObjectHeaderActions({
        kind: 'person',
        objectKey: personKey,
        record: existingPerson,
        save: () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('person', existingPerson?.id || panel.personId)
          return crud.save('person', personId)
        },
        state: personEditorState(personId),
        saved: persisted && mutationReady,
        history: existingPerson ? { id: existingPerson.id, title, filePath: rawPathForObject('person', existingPerson.id) } : undefined,
        raw: { onClick: () => openRawObjectText(`Raw ${title}`, rawObjectSourceId('person', panel.personId), rawPathForObject('person', panel.personId)) },
        objectId: { label: 'Person', value: personPanelId(personId), title },
        pinned: existingPerson?.pinned ?? false,
        onTogglePinned: existingPerson ? () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('person', existingPerson.id)
          return toggleObjectPinned('person', existingPerson.id)
        } : undefined,
        archived: existingPerson?.archived ?? false,
        onToggleArchived: existingPerson ? () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('person', existingPerson.id)
          return toggleObjectArchived('person', existingPerson.id)
        } : undefined,
        onDelete: () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('person', existingPerson?.id || panel.personId)
          return crud.delete('person', existingPerson?.id || personId)
        },
        onClose: () => runPanelAction(navActions, 'panel.close', panel.id),
        onSaveAttempt: () => markObjectSaveAttempted(personKey),
      })}
      relatedSections={<>
        {relatedSectionModels.filter((model) => !relatedSourceSectionHidden(model)).map((model) => (
          <RelatedObjectSection
            key={model.relatedKind}
            parentKind="person"
            parentId={model.parentId}
            config={model.config}
            options={{
              label: model.label,
              records: model.records,
              rows: model.rows,
              total: model.total,
              hiddenPreviewContext: model.hiddenPreviewContext,
              showCount: model.showCount,
              compactHeader: model.compactHeader,
              className: model.className,
              action: model.relatedKind === 'source' ? undefined : renderRelatedNewButton(model.createLabel, !workspaceReady || !mutationReady || !existingPerson?.id, () => createRelatedObject(model.relatedKind)),
              filter: {
                value: model.filterValue,
                onChange: (value: string) => relatedFilters.set('person', model.relatedKind, personRelatedFilterPatch(personKey, value)),
                placeholder: model.filterPlaceholder,
              },
            }}
          />
        ))}
      </>}
      metadata={renderObjectHeaderMeta(existingPerson)}
      expandAction={renderPanelExpandAction(panel)}
      findBar={renderPanelFindBar(panel.id)}
      onFocusCapture={() => setFocusedWorkspacePanelId(panel.id)}
      onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panel.id))}
      draftSessionKey={personKey}
      onChange={(key, value) => {
        markObjectFieldTouched(personKey, key)
        patchDrafts(personKey, { [key]: value })
      }}
    />
  )
}
