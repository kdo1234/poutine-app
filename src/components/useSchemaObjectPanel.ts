import { singleDeleteLabel } from '../domain/deleteWording'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { fileBackedObjectHeaderActions } from './objectHeaderActionOptions'
import type { ObjectHeaderCommands, ObjectHeaderExtraAction } from './phoneActionBarModel'
import type { ObjectKindRecordMap } from '../domain/types'
import type { ObjectEditorState, WorkspacePanel } from '../app/types'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useDeleteObjectNow } from '../app/actions/useDeleteObjectNow'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useWorkspace } from '../app/contexts/WorkspaceContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { focusPanelOnPointerDown } from '../app/panelFocusEvents'
import { isLazyWorkspaceObjectMutationReady, useLazyWorkspaceObject, usePublishLoadedWorkspaceObject } from '../app/useLazyWorkspaceObject'
import { objectRecordForIdFromReadModel } from '../app/readModelListRows'
import { useReadModelView } from '../app/readModel/hooks'
import { openedDraftRecord } from '../app/openedDrafts'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { runPanelAction } from '../app/panelLifecycle'

/** Kinds whose detail panel is a file-backed schema object panel. */
export type SchemaObjectPanelKind = Parameters<typeof fileBackedObjectHeaderActions>[0]

export type SchemaObjectPanelInput<K extends SchemaObjectPanelKind> = {
  kind: K
  panel: WorkspacePanel
  objectId: string
  /** The record shown before the lazy load resolves when no read-model row is used. */
  blankRecord: () => ObjectKindRecordMap[K]
  /** 'persisted' (default): use the read-model row only for saved objects; 'always': whenever one exists. */
  indexedFallback?: 'persisted' | 'always'
  /** Passed to the read-model lookup for kinds whose rows depend on the date. */
  readModelToday?: string
}

export type SchemaObjectPanelHeaderActionsInput = {
  title: string
  editorState: ObjectEditorState
  /** Handlers for the kind commands in the kind's object-actions.yaml `actionBar`. */
  commands?: ObjectHeaderCommands
  /** Panel-owned header actions beside the kind's own (UI-3): a source's Add Pages and Keep as Source. */
  extraActions?: readonly ObjectHeaderExtraAction[]
}

/**
 * The shared scaffold of a schema object detail panel (file-backed kinds):
 * read-model fallback + lazy load + publish, mutation readiness, draft
 * patching with touched-field tracking, field-error gating, and the header
 * actions (save/raw/pin/archive, confirm-then-delete, close, save attempt)
 * plus the panel chrome (metadata, expand, find bar, focus handlers).
 * Panels keep their own model, fields and related sections.
 */
export function useSchemaObjectPanel<K extends SchemaObjectPanelKind>({
  kind,
  panel,
  objectId,
  blankRecord,
  indexedFallback = 'persisted',
  readModelToday,
}: SchemaObjectPanelInput<K>) {
  const {
    renderObjectHeaderMeta,
    renderPanelExpandAction,
    renderPanelFindBar,
    renderObjectHeaderActions,
  } = usePanelKit()
  const { confirmDelete, objectRepository } = useWorkspace()
  const readModel = useReadModelView()
  const { patchDraft, shouldShowObjectFieldError, markObjectFieldTouched, markObjectSaveAttempted, objectSaveErrors } = useVaultDrafts()
  const { rawPathForObject, isWorkspaceObjectPersisted } = useVaultRecords()
  const { openRawObjectText, setFocusedWorkspacePanelId, navActions } = useNavigation()
  const { crud, publishLoadedWorkspaceObject, invalidateWorkspaceObject, toggleObjectPinned, toggleObjectArchived } = useRecordActions()
  const deleteObjectWithoutConfirm = useDeleteObjectNow()

  const persisted = isWorkspaceObjectPersisted(objectId)
  // Not answered yet: null, so the panel shows its blank record until the row (or the lazy load) arrives.
  const indexed = objectRecordForIdFromReadModel(readModel, {
    kind,
    id: objectId,
    ...(readModelToday ? { today: readModelToday } : {}),
  })
  const useIndexed = indexedFallback === 'always' ? Boolean(indexed) : persisted && Boolean(indexed)
  const fallbackRecord = useIndexed && indexed ? indexed : openedDraftRecord(kind, objectId) ?? blankRecord()
  const lazyObject = useLazyWorkspaceObject<ObjectKindRecordMap[K]>(objectRepository, kind, objectId, { enabled: persisted })
  const mutationReady = isLazyWorkspaceObjectMutationReady(persisted, lazyObject)
  usePublishLoadedWorkspaceObject(lazyObject, kind, publishLoadedWorkspaceObject)
  const record = lazyObject.status === 'loaded' ? lazyObject.object : fallbackRecord
  const objectKey = `${kind}:${record.id}`
  /** The lazy load's error while it failed or the file is missing; undefined otherwise. */
  const lazyLoadError = lazyObject.status === 'error' || lazyObject.status === 'missing' ? lazyObject.error : undefined
  const invalidate = () => invalidateWorkspaceObject(kind, record.id)
  const panelId = panel.id

  return {
    /** The panel's read-model view (its own models read through it too). */
    readModel,
    record,
    persisted,
    mutationReady,
    objectKey,
    lazyLoadError,
    invalidate,
    /** `message` when the field's error should show (touched or save attempted), else ''. */
    fieldError: (fieldKey: string, message = '') => shouldShowObjectFieldError(objectKey, fieldKey) ? message : '',
    /** Marks the field touched and patches its draft value; a field in the draft counts as edited, so a save drops its out-of-shape mark (dropEditedInvalidFields) even when the value is the stand-in. */
    patchFieldDraft: (fieldKey: string, value: unknown) => {
      markObjectFieldTouched(objectKey, fieldKey)
      patchDraft(record.id, fieldKey, value)
    },
    /** The save error to show: a failed save first, then `loadError`. */
    saveError: (loadError: string) => objectSaveErrors[objectKey] || loadError,
    headerActions: ({ title, editorState, commands, extraActions }: SchemaObjectPanelHeaderActionsInput): ReactNode => renderObjectHeaderActions({
      ...fileBackedObjectHeaderActions(
        kind,
        record,
        title,
        editorState,
        isWorkspaceObjectPersisted(record.id) && mutationReady,
        mutationReady,
        rawPathForObject,
        openRawObjectText,
        // The draft over the latest copy: the repository's (every save and file change caches it).
        () => crud.save(kind, (objectRepository.peekObject?.(kind, record.id) as ObjectKindRecordMap[K] | undefined) ?? record),
        invalidate,
        toggleObjectPinned,
        toggleObjectArchived,
      ),
      onDelete: () => {
        if (!mutationReady) return
        void (async () => {
          try {
            const confirmed = await confirmDelete(singleDeleteLabel(kind, title))
            if (confirmed) {
              invalidate()
              void deleteObjectWithoutConfirm(kind, record.id)
            }
          } catch (error: unknown) {
            return reportUiPromiseFailure(error)
          }
        })()
      },
      onClose: () => runPanelAction(navActions, 'panel.close', panelId),
      onSaveAttempt: () => markObjectSaveAttempted(objectKey),
      commands,
      ...(extraActions ? { extraActions } : {}),
    }),
    /** Header chrome and focus handlers, spread onto `ObjectPanelRenderer`. */
    panelChrome: {
      metadata: renderObjectHeaderMeta(record),
      expandAction: renderPanelExpandAction(panel),
      findBar: renderPanelFindBar(panelId),
      onFocusCapture: () => setFocusedWorkspacePanelId(panelId),
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => focusPanelOnPointerDown(event, () => setFocusedWorkspacePanelId(panelId)),
    },
  }
}
