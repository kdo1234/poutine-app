import { useState, type ReactNode } from 'react'
import { openChatAction } from '../app/actions/chatActions'
import { rawObjectSourceId } from '../app/rawPanelSource'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { CheckboxInput } from './FormAtoms'
import { RelatedObjectSection } from './RelatedObjectSection'
import { chatDockItem } from './dockItem'
import { chatPreviewMetaItems } from '../app/listMetaBuilders'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { editableFields, objectSchemas } from '../domain/objectSchemas'
import { duplicateFieldMessage } from '../app/appHelpers'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import { projectDraftModel, projectPanelFieldRules, projectReferenceFieldRules, projectRelatedCreateOptions, projectRelatedSectionModels, type ProjectRelatedKind } from '../app/projectPanelModel'
import { EmptyRelatedSectionsLine } from './ObjectPanelShared'
import { SectionGroup } from './SectionStack'
import { projectNameAvailabilityFromReadModel } from '../app/projectNameReadModel'
import type { WorkspacePanel } from '../app/types'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { isInboxProjectId } from '../domain/inboxProject'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { patchRelatedSearch } from '../app/relatedListFilters'
import { nextChatId, setVaultChatProject } from '../services/chatVault'
import { chatMetadataFromReadModelRow, queryChatReadModelRows } from '../app/chatReadModelRows'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { localDateKey } from '../app/uiText'
import { objectRecordForIdFromReadModel, READ_MODEL_RELATED_LIST_LIMIT, readModelListAvailabilityLabel } from '../app/readModelListRows'
import type { ProjectRecord } from '../domain/types'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { kindFormDraft } from '../app/objectFormModel'
import { ObjectMetadataLine } from './ObjectDetailPanel'
import { useReadModelView } from '../app/readModel/hooks'
import { kindNewLabel } from '../domain/kindLabels'
import { recordWithDefaults } from '../domain/newRecord'
import { untitledChatTitle } from '../domain/chatSearch'
import { runPanelAction } from '../app/panelLifecycle'

function projectPanelRecordForDisplay(
  loadedProject: ProjectRecord | undefined,
  indexedProject: ProjectRecord | null,
  fallbackProject: ProjectRecord | undefined,
) {
  if (!loadedProject) return indexedProject ?? fallbackProject
  if (!indexedProject) return loadedProject
  if (indexedProject.updatedAt > loadedProject.updatedAt || indexedProject.name !== loadedProject.name) {
    return { ...loadedProject, ...indexedProject }
  }
  return loadedProject
}

export function ProjectObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'project' }> }): ReactNode {
  const {
    renderObjectHeaderActions,
    renderRelatedNewButton,
    renderRelatedSection,
    renderPanelExpandAction,
    renderPanelFindBar,
  } = usePanelKit()
  const {
    objectRepository,
    relatedFilters,
  } = useWorkspace()
  const readModel = useReadModelView()
  const {
    openRawObjectText,
    setFocusedWorkspacePanelId, navActions,
  } = useNavigation()
  const projectProjectFilters = relatedFilters.get('project', 'project')
  const projectTaskFilters = relatedFilters.get('project', 'task')
  const projectTranscriptFilters = relatedFilters.get('project', 'transcript')
  const projectNoteFilters = relatedFilters.get('project', 'note')
  const projectSourceFilters = relatedFilters.get('project', 'source')
  const {
    draftField,
    shouldShowObjectFieldError, markObjectFieldTouched,
    patchDraft, objectSaveErrors, editorStates: { project: projectEditorState },
    markObjectSaveAttempted,
  } = useVaultDrafts()
  const {
    panelProjectName,
    projectParticipantIdsFor,
    compareTasksBySequence,
    isWorkspaceObjectPersisted, rawPathForObject,
  } = useVaultRecords()
  const {
    crud,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    toggleObjectPinned,
    toggleObjectArchived,
  } = useRecordActions()
  const { workspaceReady, vaultPath, vaultSettings } = useVaultSettings()
  const [chatSearch, setChatSearch] = useState('')
  const [includeSubprojects, setIncludeSubprojects] = useState(true)
  const today = localDateKey()
  const persisted = isWorkspaceObjectPersisted(panel.projectId)
  const stableProjectId = persisted ? panel.projectId : undefined
  const indexedProject = objectRecordForIdFromReadModel(readModel, {
    kind: 'project',
    id: panel.projectId,
    today,
  })
  const fallbackName = indexedProject?.name || panelProjectName(panel)
  const fallbackProject = indexedProject ?? (persisted ? recordWithDefaults('project', {
    id: panel.projectId,
    name: fallbackName,
    description: '',
    favorite: false,
    members: [],
    createdAt: '',
    updatedAt: '',
  }) : undefined)
  const lazyProject = useLazyWorkspaceObject<ProjectRecord>(objectRepository, 'project', panel.projectId, { enabled: persisted })
  const mutationReady = isLazyWorkspaceObjectMutationReady(persisted, lazyProject)
  usePublishLoadedWorkspaceObject(lazyProject, 'project', publishLoadedWorkspaceObject)
  const existingProject = projectPanelRecordForDisplay(
    lazyProject.status === 'loaded' ? lazyProject.object : undefined,
    indexedProject,
    fallbackProject,
  )
  const projectLoadError = lazyProject.status === 'error' || lazyProject.status === 'missing' ? lazyProject.error : ''
  const name = existingProject?.name || fallbackName
  const references = useObjectReferenceResolution(readModel)
  const definition = objectPanelDefinition('project')
  const title = name || kindNewLabel('project')
  const isInbox = isInboxProjectId(existingProject?.id)
  const projectDraft = projectDraftModel(panel.projectId, name, {
    existingProject,
    references,
    projectNameAvailability: projectNameAvailabilityFromReadModel(readModel),
    draftField,
    projectParticipantIdsFor,
  })
  const {
    key: projectKey,
    name: nameDraft,
    description: descriptionDraft,
    favorite: favoriteDraft,
    currentProjectId,
  } = projectDraft
  const projectNameField = editableFields(objectSchemas.project).find((field) => field.key === projectPanelFieldRules.name.field)
  const projectNameError = shouldShowObjectFieldError(projectKey, projectPanelFieldRules.name.field)
    ? projectDraft.fieldErrors.name || (projectDraft.nameInvalid && projectNameField ? duplicateFieldMessage(projectNameField) : '')
    : ''
  // Unpicked text in the owner or parent field shows its own unresolved error (renderSchemaInput).
  const ownerError = shouldShowObjectFieldError(projectKey, projectReferenceFieldRules.owner.field) ? projectDraft.fieldErrors.ownerId ?? '' : ''
  const projectRecord = existingProject ?? createBlankObjectRecord('project', { id: panel.projectId })
  const relatedSectionModels = projectRelatedSectionModels({
    projectId: currentProjectId,
    readModel,
    filtersByKind: {
      project: projectProjectFilters,
      task: projectTaskFilters,
      note: projectNoteFilters,
      transcript: projectTranscriptFilters,
      source: projectSourceFilters,
    },
    configs: objectKindRelatedSections('project'),
    compareTasksBySequence,
    currentUserId: vaultSettings.currentUserId,
    includeSubprojects,
  })
  const childProjectIds = currentProjectId ? readModel.read('objectDescendantIds', { kind: 'project', id: currentProjectId }) : undefined
  const hasChildProjects = Array.isArray(childProjectIds) && childProjectIds.length > 0
  // The project's chats: one bounded read-model query, project and search in SQL (READ-1).
  const relatedChatResult = workspaceReady && currentProjectId
    ? queryChatReadModelRows(readModel, { search: chatSearch.trim(), filters: { projectId: currentProjectId }, limit: READ_MODEL_RELATED_LIST_LIMIT })
    : undefined
  const relatedChatModels = (relatedChatResult?.rows ?? []).map(chatMetadataFromReadModelRow)
  const relatedChatItems = relatedChatModels.map((chat) => chatDockItem({
    remoteId: chat.remoteId,
    title: chat.title || untitledChatTitle,
    metadata: chat,
    metaItems: chatPreviewMetaItems(chat),
  }, { openChatPanel: (chatId) => openChatAction(navActions, chatId) }))
  async function createProjectChat() {
    if (!workspaceReady || !currentProjectId) return
    const chatId = nextChatId()
    await setVaultChatProject(vaultPath, chatId, currentProjectId)
    openChatAction(navActions, chatId)
  }
  // A source is made by importing or dropping a file, so its section has no create button.
  const createRequest = (relatedKind: ProjectRelatedKind) => relatedKind === 'source' ? undefined : { kind: relatedKind, options: projectRelatedCreateOptions(relatedKind, projectDraft) }
  const runCreate = (relatedKind: ProjectRelatedKind) => {
    const request = createRequest(relatedKind)
    if (request) void crud.create(request.kind, request.options)
  }
  const relatedCreateDisabled = (relatedKind: string) => !workspaceReady || !mutationReady || !currentProjectId || (relatedKind === 'project' && !stableProjectId)
  return (
    <ObjectPanelRenderer
      key={panel.id}
      definition={definition}
      record={projectRecord}
      draft={{ ...kindFormDraft('project', projectRecord, draftField), name: nameDraft, description: descriptionDraft, favorite: favoriteDraft }}
      errors={{ name: projectNameError, ownerId: ownerError }}
      disabled={!workspaceReady || !mutationReady}
      saveError={projectLoadError || objectSaveErrors[projectKey]}
      title={title}
      actions={renderObjectHeaderActions({
        kind: 'project',
        objectKey: projectKey,
        record: existingProject,
        save: () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('project', existingProject?.id || panel.projectId)
          return crud.save('project', panel.projectId)
        },
        state: projectEditorState(panel.projectId),
        saved: persisted && mutationReady,
        history: existingProject ? { id: existingProject.id, title, filePath: rawPathForObject('project', existingProject.id) } : undefined,
        raw: { onClick: () => openRawObjectText(`Raw ${title}`, rawObjectSourceId('project', panel.projectId), rawPathForObject('project', panel.projectId)) },
        objectId: { label: 'Project', value: currentProjectId, title },
        pinned: existingProject?.pinned ?? false,
        onTogglePinned: existingProject && !isInbox ? () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('project', existingProject.id)
          return toggleObjectPinned('project', existingProject.id)
        } : undefined,
        archived: existingProject?.archived ?? false,
        onToggleArchived: existingProject && !isInbox ? () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('project', existingProject.id)
          return toggleObjectArchived('project', existingProject.id)
        } : undefined,
        onDelete: () => {
          if (!mutationReady) return
          invalidateWorkspaceObject('project', existingProject?.id || panel.projectId)
          return crud.delete('project', existingProject?.id || panel.projectId)
        },
        onClose: () => runPanelAction(navActions, 'panel.close', panel.id),
        onSaveAttempt: () => markObjectSaveAttempted(projectKey),
      })}
      relatedSections={<>
        {(() => {
          const collapsed = relatedSectionModels.filter((model) => model.collapsible)
          const includeToggle = hasChildProjects ? (
            <CheckboxInput label="Include subprojects" checked={includeSubprojects} onChange={setIncludeSubprojects}>
              Include subprojects
            </CheckboxInput>
          ) : null
          const taskCollapsed = collapsed.some((model) => model.relatedKind === 'task')
          return (
            <>
              {relatedSectionModels.filter((model) => !model.collapsible).map((model) => (
                <RelatedObjectSection
                  key={model.relatedKind}
                  parentKind="project"
                  parentId={model.parentId}
                  config={model.config}
                  options={{
                    label: model.label,
                    heading: model.label,
                    listKind: model.relatedKind,
                    records: model.records,
                    rows: model.rows,
                    reorderContext: model.reorderContext,
                    hiddenPreviewContext: model.hiddenPreviewContext,
                    total: model.total,
                    showCount: model.showCount,
                    compactHeader: model.compactHeader,
                    action: (
                      <>
                        {model.relatedKind === 'task' ? includeToggle : null}
                        {createRequest(model.relatedKind) ? renderRelatedNewButton(
                          model.createLabel,
                          relatedCreateDisabled(model.relatedKind),
                          () => runCreate(model.relatedKind),
                        ) : null}
                      </>
                    ),
                    filter: {
                      value: model.filterValue,
                      onChange: (value) => relatedFilters.set('project', model.relatedKind, patchRelatedSearch(model.parentId, value)),
                      placeholder: model.filterPlaceholder,
                    },
                  }}
                />
              ))}
              {/* UI-6: the collapsed sections' add line (and the subprojects toggle with it) is one group. */}
              {collapsed.length > 0 ? (
                <SectionGroup>
                  {taskCollapsed ? includeToggle : null}
                  <EmptyRelatedSectionsLine
                    actions={collapsed.filter((model) => createRequest(model.relatedKind)).map((model) => ({
                      key: model.relatedKind,
                      label: model.collapsedLabel ?? model.label,
                      disabled: relatedCreateDisabled(model.relatedKind),
                      onClick: () => runCreate(model.relatedKind),
                    }))}
                  />
                </SectionGroup>
              ) : null}
            </>
          )
        })()}
        {currentProjectId ? renderRelatedSection({
          label: 'Chats',
          heading: 'Chats',
          items: relatedChatItems,
          total: relatedChatModels.length,
          emptyLabel: readModelListAvailabilityLabel(relatedChatResult) ?? (chatSearch.trim() ? 'No chats match' : 'No chats'),
          action: renderRelatedNewButton(
            'New chat',
            !workspaceReady || !mutationReady || !currentProjectId,
            () => { void createProjectChat() },
          ),
          filter: {
            value: chatSearch,
            onChange: setChatSearch,
            placeholder: 'Search',
          },
          paginationKey: `project:${currentProjectId}:chats:${relatedChatItems.length}:${relatedChatItems.slice(0, 8).map((item) => item.id).join(',')}`,
        }) : null}
      </>}
      metadata={<ObjectMetadataLine record={existingProject} />}
      expandAction={renderPanelExpandAction(panel)}
      findBar={renderPanelFindBar(panel.id)}
      onFocusCapture={() => setFocusedWorkspacePanelId(panel.id)}
      onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panel.id))}
      draftSessionKey={projectKey}
      onChange={(key, value) => {
        markObjectFieldTouched(projectKey, key)
        patchDraft(projectKey, key, value)
      }}
    />
  )
}
