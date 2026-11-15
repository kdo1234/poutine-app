import { Fragment, type ReactNode } from 'react'
import { rawObjectSourceId } from '../app/rawPanelSource'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { RelatedObjectSection } from './RelatedObjectSection'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { relatedSourceSectionHidden } from '../app/relatedSourceSection'
import { objectKindRelatedSections } from '../domain/objectKindRelatedSections'
import type { WorkspacePanel } from '../app/types'
import {
  taskPanelFieldRules,
  taskInNotesSection,
  taskNoteBacklinkRows,
  taskRelatedCreateOptions,
  taskRelatedSectionModels,
  taskStatusPanelDraftPatch,
} from '../app/taskPanelModel'
import { useReferences } from '../app/contexts/ReferencesContextHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useVaultRecordPanelHelpers } from '../app/contexts/VaultRecordsHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { draftChildrenField } from '../domain/draftFirst'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { localDateKey } from '../app/uiText'
import { patchRelatedSearch } from '../app/relatedListFilters'
import { projectBreadcrumbReference } from '../app/projectBreadcrumbRecords'
import { useObjectReferenceResolution } from '../app/useObjectReferenceResolution'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { objectRecordForIdFromReadModel } from '../app/readModelListRows'
import type { TaskRecord } from '../domain/types'
import { listRowItem } from './dockItem'
import { useReadModelQuery, useReadModelView } from '../app/readModel/hooks'
import { runPanelAction } from '../app/panelLifecycle'
import { openObjectAction } from '../app/actions/objectActions'

export function TaskObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'task' }> }): ReactNode {
  const {
    renderObjectHeaderMeta, renderPanelExpandAction,
    renderPanelFindBar, renderObjectHeaderActions,
    renderRelatedNewButton,
    renderRelatedSection,
  } = usePanelKit()
  const {
    relatedFilters,
    objectRepository,
  } = useWorkspace()
  const readModel = useReadModelView()
  const noteBacklinks = useReadModelQuery('noteBacklinks', { toId: panel.taskId })
  const {
    openRawObjectText,
    setFocusedWorkspacePanelId, navActions,
  } = useNavigation()
  const taskNoteFilters = relatedFilters.get('task', 'note')
  const taskSubtaskFilters = relatedFilters.get('task', 'task')
  const taskTranscriptFilters = relatedFilters.get('task', 'transcript')
  const taskSourceFilters = relatedFilters.get('task', 'source')
  const {
    draftField, shouldShowObjectFieldError, markObjectFieldTouched, patchDraft,
    objectSaveErrors, editorStates: { task: taskEditorState },
    markObjectSaveAttempted,
  } = useVaultDrafts()
  const {
    recordForPanel,
    compareNotesByTaskSequence, compareTasksBySequence,
    rawPathForObject,
    isWorkspaceObjectPersisted,
  } = useVaultRecordPanelHelpers()
  const {
    crud,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    snoozeTaskToTomorrow,
    updateTaskDraft,
    toggleObjectPinned,
    toggleObjectArchived,
  } = useRecordActions()
  const { personCurrentId } = useReferences()
  const { workspaceReady, vaultSettings } = useVaultSettings()
      const definition = objectPanelDefinition('task')
      const persisted = isWorkspaceObjectPersisted(panel.taskId)
      const today = localDateKey()
      const indexedTask = objectRecordForIdFromReadModel(readModel, {
        kind: 'task',
        id: panel.taskId,
        today,
      })
      const fallbackTask = persisted && indexedTask ? indexedTask : recordForPanel('task', panel.taskId)
      const lazyTask = useLazyWorkspaceObject<TaskRecord>(objectRepository, 'task', panel.taskId, { enabled: persisted })
      const mutationReady = isLazyWorkspaceObjectMutationReady(persisted, lazyTask)
      usePublishLoadedWorkspaceObject(lazyTask, 'task', publishLoadedWorkspaceObject)
      const task = lazyTask.status === 'loaded' ? lazyTask.object : fallbackTask
      const title = (draftField(panel.taskId, 'name', '') as string) || task.name || 'New task'
      const objectKey = `task:${task.id}`
      const formDraft = kindFormDraft('task', task, draftField)
      const fieldError = (fieldKey: string, message = '') => shouldShowObjectFieldError(objectKey, fieldKey) ? message : ''
      // Reference labels, picker exclusions and cycle checks come from the read model (whole vault).
      const references = useObjectReferenceResolution(readModel)
      const taskLoadError = lazyTask.status === 'error' || lazyTask.status === 'missing'
        ? lazyTask.error
        : references.error
      const relatedSectionModels = taskRelatedSectionModels({
        task,
        readModel,
        filtersByKind: {
          note: taskNoteFilters,
          task: taskSubtaskFilters,
          transcript: taskTranscriptFilters,
          source: taskSourceFilters,
        },
        configs: objectKindRelatedSections('task'),
        compareNotesByTaskSequence,
        compareTasksBySequence,
        currentUserId: personCurrentId(vaultSettings.currentUserId),
      })
      const inNotes = taskInNotesSection(definition.panel.relatedSections)
      const inNotesRows = taskNoteBacklinkRows(noteBacklinks.status === 'success' ? noteBacklinks.data ?? [] : [])
      const inNotesFailure = noteBacklinks.status === 'error'
        ? `Couldn't load ${inNotes?.title.toLowerCase() ?? 'notes'}: ${typeof noteBacklinks.error === 'string' && noteBacklinks.error ? noteBacklinks.error : 'unavailable'}`
        : ''
      const inNotesList = inNotes && (inNotesFailure || inNotesRows.length > 0) ? renderRelatedSection({
        label: inNotes.title,
        heading: inNotes.title,
        items: inNotesRows.map((row) => listRowItem({
          id: row.noteId,
          title: row.title,
          meta: inNotes.action ?? '',
          open: (id, mode) => openObjectAction(navActions, { kind: inNotes.objectType, id, highlightLine: row.lineIndex, mode }),
        })),
        total: inNotesRows.length,
        emptyLabel: inNotesFailure || 'No notes',
      }) : null
      // The project draft holds the picked id (KIND-3); the field shows its current label.
      const { linkedProjectId: breadcrumbProjectId } = projectBreadcrumbReference(referenceDraftValueId(formDraft.projectId, 'project'), { references, readModel, today })
      const taskWithResolvedProject = {
        ...task,
        projectId: breadcrumbProjectId,
      }
      const invalidateTaskObject = () => invalidateWorkspaceObject('task', task.id)
      return (
        <ObjectPanelRenderer
          key={panel.id}
          definition={definition}
          record={task}
          title={title}
          newObject={!persisted || lazyTask.status === 'loaded'}
          draft={formDraft}
          errors={kindFormErrors('task', task, formDraft, fieldError)}
          disabled={!workspaceReady || !mutationReady}
          saveError={objectSaveErrors[objectKey] || taskLoadError}
          metadata={renderObjectHeaderMeta(task)}
          expandAction={renderPanelExpandAction(panel)}
          findBar={renderPanelFindBar(panel.id)}
          actions={renderObjectHeaderActions({
            kind: 'task',
            objectKey: task.id,
            record: task,
            save: () => {
              if (!mutationReady) return
              invalidateTaskObject()
              return crud.save('task', task)
            },
            state: taskEditorState(task),
            saved: persisted && mutationReady,
            history: { id: task.id, title, filePath: rawPathForObject('task', task.id) },
            raw: { onClick: () => openRawObjectText(`Raw ${title}`, rawObjectSourceId('task', panel.taskId), rawPathForObject('task', panel.taskId)) },
            objectId: { label: 'Task', value: task.id, title },
            pinned: task.pinned,
            onTogglePinned: () => {
              if (!mutationReady) return
              invalidateTaskObject()
              toggleObjectPinned('task', task.id)
            },
            archived: task.archived,
            onToggleArchived: () => {
              if (!mutationReady) return
              invalidateTaskObject()
              toggleObjectArchived('task', task.id)
            },
            onDelete: () => {
              if (!mutationReady) return
              invalidateTaskObject()
              return crud.delete('task', task)
            },
            onClone: () => mutationReady ? crud.clone('task', task) : undefined,
            onClose: () => runPanelAction(navActions, 'panel.close', panel.id),
            onSnoozeTomorrow: () => {
              if (!mutationReady) return
              invalidateTaskObject()
              snoozeTaskToTomorrow(task.id)
            },
            showSnooze: true,
            onSaveAttempt: () => markObjectSaveAttempted(`task:${task.id}`),
          })}
          onChange={(key, value) => {
            markObjectFieldTouched(objectKey, key)
            if (key === taskPanelFieldRules.status.field) {
              updateTaskDraft(task, taskStatusPanelDraftPatch(String(value), {
                previousStatus: formDraft.status as TaskRecord['status'],
                assignees: formDraft.assignees as readonly string[],
                assigneeTeams: (formDraft.assigneeTeams ?? task.assigneeTeams ?? []) as readonly string[],
                currentUserId: personCurrentId(vaultSettings.currentUserId),
              }))
            } else {
              updateTaskDraft(task, { [key]: value })
            }
          }}
          relatedSections={<>
            {definition.panel.relatedSections.map((section) => {
              if (section.backlinks) return inNotesList ? <Fragment key={section.id}>{inNotesList}</Fragment> : null
              const model = relatedSectionModels.find((item) => item.relatedKind === section.objectType && item.heading === section.title)
              if (!model || relatedSourceSectionHidden(model)) return null
              const relatedKind = model.relatedKind
              return (
                <RelatedObjectSection
                  key={section.id}
                  parentKind="task"
                  parentId={model.parentId}
                  config={model.config}
                  options={{
                    label: model.label,
                    heading: model.heading,
                    records: model.records,
                    rows: model.rows,
                    total: model.total,
                    reorderTaskId: model.reorderTaskId,
                    reorderContext: model.reorderContext,
                    hiddenPreviewContext: model.hiddenPreviewContext,
                    showCount: model.showCount,
                    compactHeader: model.compactHeader,
                    className: model.className,
                    action: relatedKind === 'source' ? undefined : renderRelatedNewButton(model.createLabel, !workspaceReady, () => { patchDraft(taskWithResolvedProject.id, draftChildrenField, true); void crud.create(relatedKind, taskRelatedCreateOptions(relatedKind, taskWithResolvedProject)) }),
                    filter: {
                      value: model.filterValue,
                      onChange: (value) => relatedFilters.set('task', model.relatedKind, patchRelatedSearch(task.id, value)),
                      placeholder: model.filterPlaceholder,
                    },
                  }}
                />
              )
            })}
          </>}
          onFocusCapture={() => setFocusedWorkspacePanelId(panel.id)}
          onPointerDown={(event) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panel.id))}
        />
      )
}
